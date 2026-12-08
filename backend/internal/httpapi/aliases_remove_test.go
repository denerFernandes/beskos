package httpapi

// Alias removal: the mail server is rewritten before the row is deleted, so a failure on either
// side leaves the alias in our table, and the removed address loses the person's sender identity.

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
	"github.com/beskosorg/beskos/backend/internal/stalwart"
)

// fakeRows serves the (local, stalwart domain id) rows of ListAliasesForStalwart.
type fakeRows struct {
	pgx.Rows
	data [][2]string
	i    int
}

func (r *fakeRows) Next() bool { r.i++; return r.i <= len(r.data) }
func (r *fakeRows) Close()     {}
func (r *fakeRows) Err() error { return nil }
func (r *fakeRows) Scan(dest ...any) error {
	*(dest[0].(*string)) = r.data[r.i-1][0]
	*(dest[1].(*string)) = r.data[r.i-1][1]
	return nil
}

// aliasDB is rankDB with the owner's remaining aliases and an optional delete failure.
type aliasDB struct {
	rankDB
	remaining [][2]string
	failExec  bool
}

func (f *aliasDB) Query(context.Context, string, ...any) (pgx.Rows, error) {
	return &fakeRows{data: f.remaining}, nil
}

func (f *aliasDB) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	if f.failExec && strings.Contains(sql, "name: DeleteEmailAlias") {
		return pgconn.CommandTag{}, errors.New("db down")
	}
	return f.fakeDB.Exec(ctx, sql, args...)
}

func (f *aliasDB) deletes() int {
	n := 0
	for _, e := range f.execs {
		if strings.Contains(e.sql, "name: DeleteEmailAlias") {
			n++
		}
	}
	return n
}

// mailServer records every JMAP request and refuses the alias rewrite when failAliases is set.
type mailServer struct {
	mu          sync.Mutex
	bodies      []string
	failAliases bool
	identities  string // Identity/get answer
}

func (m *mailServer) handler(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/jmap/session" {
		_, _ = w.Write([]byte(`{"primaryAccounts":{"urn:ietf:params:jmap:mail":"acc1"}}`))
		return
	}
	raw, _ := io.ReadAll(r.Body)
	body := string(raw)
	m.mu.Lock()
	m.bodies = append(m.bodies, body)
	m.mu.Unlock()
	switch {
	case strings.Contains(body, "x:Account/set") && m.failAliases:
		_, _ = w.Write([]byte(`{"methodResponses":[["x:Account/set",{"notUpdated":{"acct1":{"type":"invalidPatch"}}},"c0"]]}`))
	case strings.Contains(body, "x:Account/set"):
		_, _ = w.Write([]byte(`{"methodResponses":[["x:Account/set",{},"c0"]]}`))
	case strings.Contains(body, "Identity/get"):
		_, _ = w.Write([]byte(`{"methodResponses":[["Identity/get",` + m.identities + `,"i"]]}`))
	default:
		_, _ = w.Write([]byte(`{"methodResponses":[["Identity/set",{"destroyed":["i1"]},"d"]]}`))
	}
}

func (m *mailServer) sent(substr string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, b := range m.bodies {
		if strings.Contains(b, substr) {
			return true
		}
	}
	return false
}

// aliasFixture builds a server whose owner has the alias a@example.com plus the one in `remaining`.
func aliasFixture(t *testing.T, ms *mailServer, credential string, f *aliasDB) (*Server, db.MailUser, *aliasDB) {
	t.Helper()
	up := httptest.NewServer(http.HandlerFunc(ms.handler))
	t.Cleanup(up.Close)
	owner := person("member", false)
	owner.JmapCred = credential
	stalwartID := "dom-sw"
	f.fakeDB = fakeDB{user: owner}
	f.rows = map[string]any{
		"GetEmailAlias": db.EmailAlias{ID: uuid.New(), TenantID: testTenant, MailUserID: owner.ID, Address: "a@example.com"},
		"GetDomainByID": db.Domain{ID: uuid.New(), TenantID: testTenant, Domain: "example.com", StalwartID: &stalwartID},
	}
	srv := NewServer(db.New(f), stalwart.New(up.URL, "", ""), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	return srv, owner, f
}

func deleteAlias(srv *Server) *httptest.ResponseRecorder {
	return call(srv.handleDeleteAlias, person("owner", false), `{}`, map[string]string{"id": uuid.NewString()})
}

func TestDeleteAliasKeepsRowWhenMailServerRefuses(t *testing.T) {
	ms := &mailServer{failAliases: true}
	srv, _, f := aliasFixture(t, ms, "cred", &aliasDB{})
	w := deleteAlias(srv)
	if w.Code != http.StatusBadGateway || errCode(w) != "aliases.provision_failed" {
		t.Fatalf("got %d %q (%s)", w.Code, errCode(w), w.Body)
	}
	if f.deletes() != 0 {
		t.Error("the row must still exist when the mail server refused the removal")
	}
	if ms.sent("Identity/") {
		t.Error("the identity must be left alone when the removal failed")
	}
}

func TestDeleteAliasRestoresMailServerWhenRowDeleteFails(t *testing.T) {
	ms := &mailServer{}
	srv, _, f := aliasFixture(t, ms, "cred", &aliasDB{failExec: true, remaining: [][2]string{{"a", "dom-sw"}}})
	w := deleteAlias(srv)
	if w.Code != http.StatusInternalServerError || errCode(w) != "aliases.failed" {
		t.Fatalf("got %d %q", w.Code, errCode(w))
	}
	if f.deletes() != 0 {
		t.Error("a failed delete must not be recorded as done")
	}
	// Two alias rewrites: the one without the alias, then the restore with it.
	n := 0
	for _, b := range ms.bodies {
		if strings.Contains(b, "x:Account/set") {
			n++
		}
	}
	if n != 2 || !strings.Contains(ms.bodies[len(ms.bodies)-1], `"name":"a"`) {
		t.Errorf("want rewrite then restore, got %v", ms.bodies)
	}
}

func TestDeleteAliasDestroysTheSenderIdentity(t *testing.T) {
	ms := &mailServer{identities: `{"list":[{"id":"i1","email":"a@example.com"},{"id":"i2","email":"member@example.com"}]}`}
	srv, _, f := aliasFixture(t, ms, "cred", &aliasDB{remaining: [][2]string{{"a", "dom-sw"}, {"b", "dom-sw"}}})
	w := deleteAlias(srv)
	if w.Code != http.StatusOK || f.deletes() != 1 {
		t.Fatalf("got %d, deletes %d (%s)", w.Code, f.deletes(), w.Body)
	}
	// The rewrite keeps b and drops the removed alias a.
	var rewrite string
	for _, b := range ms.bodies {
		if strings.Contains(b, "x:Account/set") {
			rewrite = b
		}
	}
	if strings.Contains(rewrite, `"name":"a"`) || !strings.Contains(rewrite, `"name":"b"`) {
		t.Errorf("rewrite should keep only b: %s", rewrite)
	}
	if !ms.sent(`"destroy":["i1"]`) {
		t.Errorf("identity of the removed address not destroyed: %v", ms.bodies)
	}
}

func TestDeleteAliasWithoutStoredCredentialSkipsTheIdentity(t *testing.T) {
	ms := &mailServer{}
	srv, _, _ := aliasFixture(t, ms, "", &aliasDB{})
	if w := deleteAlias(srv); w.Code != http.StatusOK {
		t.Fatalf("got %d (%s)", w.Code, w.Body)
	}
	if ms.sent("Identity/") {
		t.Error("no credential: no identity call")
	}
}

func TestDeleteAliasSucceedsWhenIdentityCleanupFails(t *testing.T) {
	ms := &mailServer{identities: `not json`}
	srv, _, f := aliasFixture(t, ms, "cred", &aliasDB{})
	if w := deleteAlias(srv); w.Code != http.StatusOK || f.deletes() != 1 {
		t.Fatalf("a cleanup failure must not fail the removal: %d (%s)", w.Code, w.Body)
	}
}
