package httpapi

// What an administrator password reset ends, and which logins a new mailbox accepts. Uses the
// fakeDB and fake Stalwart of password_first_test.go.

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// queriesRun lists the sqlc query names the fake database executed, in order.
func (f *fakeDB) queriesRun() []string {
	var out []string
	for _, e := range f.execs {
		if i := strings.Index(e.sql, "name: "); i >= 0 {
			out = append(out, strings.Fields(e.sql[i+len("name: "):])[0])
		}
	}
	return out
}

func ran(names []string, want string) bool {
	for _, n := range names {
		if n == want {
			return true
		}
	}
	return false
}

func TestResetOfAnotherPersonEndsAllTheirSessions(t *testing.T) {
	target := person("member", false)
	resets := map[string]func(srv *Server) *httptest.ResponseRecorder{
		"users/reset-password": func(srv *Server) *httptest.ResponseRecorder {
			return call(srv.handleResetUserPassword, person("owner", false),
				`{"email":"member@example.com","password":"temporary-pass-1"}`, nil)
		},
		"mailboxes/{id}/password": func(srv *Server) *httptest.ResponseRecorder {
			return call(srv.handleResetMailboxPassword, person("admin", false),
				`{"password":"temporary-pass-1"}`, map[string]string{"id": target.ID.String()})
		},
	}
	for name, reset := range resets {
		srv, f := newFakeServer(t, target)
		if w := reset(srv); w.Code != http.StatusOK {
			t.Fatalf("%s: status = %d (%s)", name, w.Code, w.Body)
		}
		q := f.queriesRun()
		if !ran(q, "DeleteWebmailSessionsForUser") || !ran(q, "RevokeDeviceTokensForUser") {
			t.Fatalf("%s: queries = %v, want every session deleted and device tokens revoked", name, q)
		}
	}
}

// The owner's own reset (first-access wizard) keeps the session that made it.
func TestResettingYourOwnPasswordKeepsTheCurrentSession(t *testing.T) {
	self := person("owner", false)
	srv, f := newFakeServer(t, self)
	w := call(srv.handleResetUserPassword, self, `{"email":"owner@example.com","password":"my-own-pass-1"}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", w.Code, w.Body)
	}
	q := f.queriesRun()
	if ran(q, "DeleteWebmailSessionsForUser") || ran(q, "RevokeDeviceTokensForUser") || !ran(q, "DeleteUserWebmailSessionsExcept") {
		t.Fatalf("queries = %v, want only the other sessions dropped", q)
	}
}

func TestNormalizeLogin(t *testing.T) {
	good := map[string]string{"ana": "ana", " Ana.Souza ": "ana.souza", "j_doe-2": "j_doe-2", "x": "x"}
	for in, want := range good {
		if got, ok := normalizeLogin(in); !ok || got != want {
			t.Errorf("normalizeLogin(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
	for _, in := range []string{"", "ana@other.com", "a b", ".ana", "ana.", "a..b", "ana+tag", "a\u00e7b", strings.Repeat("a", 65)} {
		if _, ok := normalizeLogin(in); ok {
			t.Errorf("normalizeLogin(%q) accepted", in)
		}
	}
}
