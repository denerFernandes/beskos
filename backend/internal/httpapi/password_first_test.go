package httpapi

// The first-access password: who gets the flag, who loses it, and what a flagged session reaches.
// The database is a fake DBTX that answers every single-row read with one person and records every
// write; Stalwart is an httptest server that accepts every account update and rejects every login.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
	"github.com/beskosorg/beskos/backend/internal/stalwart"
)

type recordedExec struct {
	sql  string
	args []any
}

// fakeDB answers every QueryRow with `user` (columns in struct order, as sqlc's SELECT * scans them).
type fakeDB struct {
	user  db.MailUser
	execs []recordedExec
}

func (f *fakeDB) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	f.execs = append(f.execs, recordedExec{sql: sql, args: args})
	return pgconn.CommandTag{}, nil
}

func (f *fakeDB) Query(context.Context, string, ...any) (pgx.Rows, error) {
	return nil, errors.New("fakeDB: Query not supported")
}

func (f *fakeDB) QueryRow(context.Context, string, ...any) pgx.Row { return userRow{f.user} }

type userRow struct{ u db.MailUser }

func (r userRow) Scan(dest ...any) error {
	v := reflect.ValueOf(r.u)
	if len(dest) != v.NumField() {
		return errors.New("fakeDB: the query does not scan a whole mail_users row")
	}
	for i, d := range dest {
		reflect.ValueOf(d).Elem().Set(v.Field(i))
	}
	return nil
}

// mustChangeWrites returns the values written to must_change_password, in order.
func (f *fakeDB) mustChangeWrites() []bool {
	var out []bool
	for _, e := range f.execs {
		if strings.Contains(e.sql, "name: SetMustChangePassword") {
			out = append(out, e.args[0].(bool))
		}
	}
	return out
}

// fakeStalwart accepts every account update and refuses every login (so no new password equals the old one).
func fakeStalwart(t *testing.T) *stalwart.Client {
	t.Helper()
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"methodResponses":[["x:Account/set",{},"c0"]]}`))
	}))
	t.Cleanup(up.Close)
	return stalwart.New(up.URL, "", "")
}

func newFakeServer(t *testing.T, user db.MailUser) (*Server, *fakeDB) {
	f := &fakeDB{user: user}
	srv := NewServer(db.New(f), fakeStalwart(t), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	return srv, f
}

var (
	testTenant = uuid.New()
	acctID     = "acct1"
)

func person(role string, must bool) db.MailUser {
	return db.MailUser{ID: uuid.New(), TenantID: testTenant, Email: role + "@example.com", Role: role,
		Status: "active", StalwartAccountID: &acctID, MustChangePassword: must}
}

func call(h http.HandlerFunc, actor db.MailUser, body string, urlParams map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(body))
	rc := chi.NewRouteContext()
	for k, v := range urlParams {
		rc.URLParams.Add(k, v)
	}
	ctx := context.WithValue(withMailUser(r.Context(), actor), chi.RouteCtxKey, rc)
	w := httptest.NewRecorder()
	h(w, r.WithContext(ctx))
	return w
}

func errCode(w *httptest.ResponseRecorder) string {
	var b struct {
		Code string `json:"error_code"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &b)
	return b.Code
}

func TestAdminResetOfAnotherPersonSetsTheFlag(t *testing.T) {
	target := person("member", false)
	srv, f := newFakeServer(t, target)
	w := call(srv.handleResetUserPassword, person("owner", false), `{"email":"member@example.com","password":"temporary-pass-1"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", w.Code, w.Body)
	}
	if got := f.mustChangeWrites(); !reflect.DeepEqual(got, []bool{true}) {
		t.Fatalf("must_change_password writes = %v, want [true]", got)
	}
}

func TestMailboxResetOfAnotherPersonSetsTheFlag(t *testing.T) {
	target := person("member", false)
	srv, f := newFakeServer(t, target)
	w := call(srv.handleResetMailboxPassword, person("admin", false), `{"password":"temporary-pass-1"}`,
		map[string]string{"id": target.ID.String()})
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", w.Code, w.Body)
	}
	if got := f.mustChangeWrites(); !reflect.DeepEqual(got, []bool{true}) {
		t.Fatalf("must_change_password writes = %v, want [true]", got)
	}
}

// The owner's own first-access wizard resets their own password: that is their choice, not an admin's.
func TestResettingYourOwnPasswordDoesNotSetTheFlag(t *testing.T) {
	self := person("owner", false)
	srv, f := newFakeServer(t, self)
	w := call(srv.handleResetUserPassword, self, `{"email":"owner@example.com","password":"my-own-pass-1"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", w.Code, w.Body)
	}
	if got := f.mustChangeWrites(); len(got) != 0 {
		t.Fatalf("must_change_password writes = %v, want none", got)
	}
}

// stalwartAccepting accepts every account update and a login only with password `pw`.
func stalwartAccepting(t *testing.T, pw string) *stalwart.Client {
	t.Helper()
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			if _, got, ok := r.BasicAuth(); !ok || got != pw {
				w.WriteHeader(http.StatusUnauthorized)
			}
			return
		}
		_, _ = w.Write([]byte(`{"methodResponses":[["x:Account/set",{},"c0"]]}`))
	}))
	t.Cleanup(up.Close)
	return stalwart.New(up.URL, "", "")
}

func newServerAccepting(t *testing.T, user db.MailUser, pw string) (*Server, *fakeDB) {
	f := &fakeDB{user: user}
	srv := NewServer(db.New(f), stalwartAccepting(t, pw), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	return srv, f
}

func TestFirstPasswordClearsTheFlag(t *testing.T) {
	u := person("member", true)
	srv, f := newServerAccepting(t, u, "temporary-pass-1")
	w := call(srv.handleFirstPassword, u, `{"current":"temporary-pass-1","new":"a-password-of-my-own"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", w.Code, w.Body)
	}
	if got := f.mustChangeWrites(); !reflect.DeepEqual(got, []bool{false}) {
		t.Fatalf("must_change_password writes = %v, want [false]", got)
	}
}

// Without the flag the endpoint would be a password change that skips the current password.
func TestFirstPasswordRefusedWithoutTheFlag(t *testing.T) {
	u := person("member", false)
	srv, f := newFakeServer(t, u)
	w := call(srv.handleFirstPassword, u, `{"new":"a-password-of-my-own"}`, nil)
	if w.Code != http.StatusForbidden || errCode(w) != "profile.password_change_not_required" {
		t.Fatalf("got %d %q, want 403 profile.password_change_not_required", w.Code, errCode(w))
	}
	if len(f.execs) != 0 {
		t.Fatalf("a refused request wrote to the database: %v", f.execs)
	}
}

func TestFirstPasswordAppliesTheMinimumLength(t *testing.T) {
	u := person("member", true)
	srv, _ := newFakeServer(t, u)
	w := call(srv.handleFirstPassword, u, `{"new":"short"}`, nil)
	if w.Code != http.StatusBadRequest || errCode(w) != "profile.password_weak" {
		t.Fatalf("got %d %q, want 400 profile.password_weak", w.Code, errCode(w))
	}
}

func TestSelfServiceChangeClearsTheFlag(t *testing.T) {
	u := person("member", true)
	f := &fakeDB{user: u}
	// This Stalwart accepts the current password, which the step-up of /api/me/password needs.
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.WriteHeader(http.StatusOK)
			return
		}
		_, _ = w.Write([]byte(`{"methodResponses":[["x:Account/set",{},"c0"]]}`))
	}))
	defer up.Close()
	srv := NewServer(db.New(f), stalwart.New(up.URL, "", ""), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	w := call(srv.handleChangeMyPassword, u, `{"current":"temporary-pass-1","new":"a-password-of-my-own"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", w.Code, w.Body)
	}
	if got := f.mustChangeWrites(); !reflect.DeepEqual(got, []bool{false}) {
		t.Fatalf("must_change_password writes = %v, want [false]", got)
	}
}

func TestFlaggedSessionReachesOnlyTheChangeScreen(t *testing.T) {
	srv, _ := newFakeServer(t, db.MailUser{})
	ok := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	h := srv.requirePasswordChosen(ok)
	cases := []struct {
		method, path string
		must         bool
		want         int
	}{
		{"GET", "/api/me", true, http.StatusNoContent},
		{"GET", "/api/settings", true, http.StatusNoContent},
		{"GET", "/api/branding", true, http.StatusNoContent},
		{"POST", "/api/me/password/first", true, http.StatusNoContent},
		{"POST", "/api/auth/logout", true, http.StatusNoContent},
		{"POST", "/api/webmail/logout", true, http.StatusNoContent},
		{"POST", "/api/me/password", true, http.StatusForbidden},
		{"PATCH", "/api/settings", true, http.StatusForbidden},
		{"GET", "/api/files", true, http.StatusForbidden},
		{"POST", "/api/mfa/totp/start", true, http.StatusForbidden},
		{"GET", "/api/files", false, http.StatusNoContent},
	}
	for _, c := range cases {
		r := httptest.NewRequest(c.method, c.path, nil)
		r = r.WithContext(withMailUser(r.Context(), db.MailUser{MustChangePassword: c.must}))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("%s %s (must=%v) = %d, want %d", c.method, c.path, c.must, w.Code, c.want)
		}
		if c.want == http.StatusForbidden && errCode(w) != "auth.password_change_required" {
			t.Errorf("%s %s: error_code = %q", c.method, c.path, errCode(w))
		}
	}
}

// The webmail reads mail through our JMAP proxy with the stored credential; a flagged session must
// not reach the mailbox through it either.
func TestJMAPProxyRefusesAFlaggedSession(t *testing.T) {
	srv, _ := newFakeServer(t, person("member", true))
	reached := false
	h := srv.jmapBrokerAuth(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
	r := httptest.NewRequest(http.MethodPost, "/jmap/api", nil)
	r.Header.Set("Authorization", "Bearer session-token")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if reached || w.Code != http.StatusForbidden || errCode(w) != "auth.password_change_required" {
		t.Fatalf("got %d %q (reached=%v), want 403 auth.password_change_required", w.Code, errCode(w), reached)
	}
}

// Sign-in reads the JMAP session resource before the app mounts; refusing it would fail the login
// itself and the person would never see the change screen.
func TestJMAPProxyLetsAFlaggedSessionReadTheSessionResource(t *testing.T) {
	srv, _ := newFakeServer(t, person("member", true))
	h := srv.jmapBrokerAuth(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	r := httptest.NewRequest(http.MethodGet, "/jmap/session", nil)
	r.Header.Set("Authorization", "Bearer session-token")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if errCode(w) == "auth.password_change_required" {
		t.Fatalf("the session resource was refused for a flagged session (%d)", w.Code)
	}
}

// A session alone is not enough: the temporary password has to come with the new one.
func TestFirstPasswordNeedsTheTemporaryPassword(t *testing.T) {
	for _, body := range []string{
		`{"new":"a-password-of-my-own"}`,
		`{"current":"a-wrong-guess-1","new":"a-password-of-my-own"}`,
	} {
		u := person("member", true)
		srv, f := newServerAccepting(t, u, "temporary-pass-1")
		w := call(srv.handleFirstPassword, u, body, nil)
		if w.Code != http.StatusForbidden || errCode(w) != "auth.invalid_credentials" {
			t.Fatalf("%s: got %d %q, want 403 auth.invalid_credentials", body, w.Code, errCode(w))
		}
		if len(f.execs) != 0 {
			t.Fatalf("%s: a refused request wrote to the database: %v", body, f.execs)
		}
	}
}

// Keeping the temporary password would leave the account with a password the administrator knows.
func TestFirstPasswordRefusesTheTemporaryOne(t *testing.T) {
	u := person("member", true)
	srv, f := newServerAccepting(t, u, "temporary-pass-1")
	w := call(srv.handleFirstPassword, u, `{"current":"temporary-pass-1","new":"temporary-pass-1"}`, nil)
	if w.Code != http.StatusBadRequest || errCode(w) != "profile.password_same" {
		t.Fatalf("got %d %q, want 400 profile.password_same", w.Code, errCode(w))
	}
	if len(f.execs) != 0 {
		t.Fatalf("a refused request wrote to the database: %v", f.execs)
	}
}
