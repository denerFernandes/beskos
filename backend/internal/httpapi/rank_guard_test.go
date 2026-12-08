package httpapi

// Who may act on whom: the rank rules of every handler that administers another person. The fake
// database answers each read with the target person unless the case names a row for that query.

import (
	"context"
	"errors"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
)

// rankDB is fakeDB with per-query rows: a struct is scanned as a whole row, anything else as one column.
type rankDB struct {
	fakeDB
	rows map[string]any // sqlc query name -> row
}

func (f *rankDB) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	for name, v := range f.rows {
		if strings.Contains(sql, "name: "+name+" ") {
			return valueRow{v}
		}
	}
	return userRow{f.user}
}

// Query answers the alias list read with no rows (the account has no other aliases).
func (f *rankDB) Query(context.Context, string, ...any) (pgx.Rows, error) { return &fakeRows{}, nil }

type valueRow struct{ v any }

func (r valueRow) Scan(dest ...any) error {
	v := reflect.ValueOf(r.v)
	if v.Kind() != reflect.Struct {
		if len(dest) != 1 {
			return errors.New("rankDB: a scalar row scans into one column")
		}
		reflect.ValueOf(dest[0]).Elem().Set(v)
		return nil
	}
	if len(dest) != v.NumField() {
		return errors.New("rankDB: the query does not scan a whole row")
	}
	for i, d := range dest {
		reflect.ValueOf(d).Elem().Set(v.Field(i))
	}
	return nil
}

func newRankServer(t *testing.T, target db.MailUser, rows map[string]any) *Server {
	f := &rankDB{fakeDB: fakeDB{user: target}, rows: rows}
	return NewServer(db.New(f), fakeStalwart(t), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
}

type rankCase struct {
	name          string
	actor, target string // roles; target "self" means the actor's own row
	owners        int64  // CountOwners answer
	newRole       string // role changes and invites
	wantStatus    int
	wantCode      string
}

// run builds actor and target, calls the handler and checks the status and error code.
func (c rankCase) run(t *testing.T, h func(*Server) http.HandlerFunc, body func(c rankCase, target db.MailUser) string, extra map[string]any) {
	t.Helper()
	actor := person(c.actor, false)
	target := person(c.target, false)
	if c.target == "self" {
		target = actor
	}
	rows := map[string]any{"CountOwners": c.owners,
		"UpdateUserRole": db.UpdateUserRoleRow{ID: target.ID, Email: target.Email, Role: c.newRole}}
	for k, v := range extra {
		rows[k] = v
	}
	srv := newRankServer(t, target, rows)
	w := call(h(srv), actor, body(c, target), map[string]string{"id": target.ID.String()})
	if w.Code != c.wantStatus || errCode(w) != c.wantCode {
		t.Errorf("%s: got %d %q, want %d %q (%s)", c.name, w.Code, errCode(w), c.wantStatus, c.wantCode, w.Body)
	}
}

func roleBody(c rankCase, _ db.MailUser) string { return `{"role":"` + c.newRole + `"}` }
func noBody(rankCase, db.MailUser) string       { return `{}` }

func TestChangeRoleRankRules(t *testing.T) {
	for _, c := range []rankCase{
		{name: "admin moves a member to billing", actor: "admin", target: "member", newRole: "billing", wantStatus: 200},
		{name: "admin on another admin", actor: "admin", target: "admin", newRole: "member", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "admin makes an admin", actor: "admin", target: "member", newRole: "admin", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "admin on an owner", actor: "admin", target: "owner", newRole: "admin", wantStatus: 403, wantCode: "members.owner_only"},
		{name: "admin makes an owner", actor: "admin", target: "member", newRole: "owner", wantStatus: 403, wantCode: "members.owner_only"},
		{name: "internal_admin on an owner", actor: "internal_admin", target: "owner", newRole: "admin", wantStatus: 403, wantCode: "members.owner_only"},
		{name: "owner makes an owner", actor: "owner", target: "member", newRole: "owner", wantStatus: 200},
		{name: "owner demotes a co-owner", actor: "owner", target: "owner", owners: 2, newRole: "admin", wantStatus: 200},
		{name: "owner demotes the last owner", actor: "owner", target: "owner", owners: 1, newRole: "admin", wantStatus: 409, wantCode: "members.last_owner"},
		{name: "owner makes an admin", actor: "owner", target: "member", newRole: "admin", wantStatus: 200},
	} {
		c.run(t, func(s *Server) http.HandlerFunc { return s.handleChangeRole }, roleBody, nil)
	}
}

func TestRemoveMemberRankRules(t *testing.T) {
	for _, c := range []rankCase{
		{name: "admin removes a member", actor: "admin", target: "member", wantStatus: 200},
		{name: "admin removes an admin", actor: "admin", target: "admin", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "admin removes an owner", actor: "admin", target: "owner", owners: 2, wantStatus: 403, wantCode: "members.owner_only"},
		{name: "internal_admin removes an owner", actor: "internal_admin", target: "owner", owners: 2, wantStatus: 403, wantCode: "members.owner_only"},
		{name: "owner removes a co-owner", actor: "owner", target: "owner", owners: 2, wantStatus: 200},
		{name: "owner removes the last owner", actor: "owner", target: "owner", owners: 1, wantStatus: 409, wantCode: "members.last_owner"},
		{name: "admin leaves", actor: "admin", target: "self", wantStatus: 200},
	} {
		c.run(t, func(s *Server) http.HandlerFunc { return s.handleRemoveMember }, noBody, nil)
	}
}

// Every lifecycle route resolves its mailbox through ownedMailbox, so each one refuses a target of
// equal or higher rank before looking at anything else.
func TestMailboxLifecycleRankRules(t *testing.T) {
	routes := map[string]struct {
		h    func(*Server) http.HandlerFunc
		body string
	}{
		"status":  {func(s *Server) http.HandlerFunc { return s.handleSetMailboxStatus }, `{"status":"suspended"}`},
		"delete":  {func(s *Server) http.HandlerFunc { return s.handleDeleteMailbox }, `{"confirm":true}`},
		"restore": {func(s *Server) http.HandlerFunc { return s.handleRestoreMailbox }, `{}`},
		"export":  {func(s *Server) http.HandlerFunc { return s.handleExportMailbox }, `{}`},
	}
	for name, rt := range routes {
		body := func(rankCase, db.MailUser) string { return rt.body }
		for _, c := range []rankCase{
			{name: name + ": admin on an owner", actor: "admin", target: "owner", wantStatus: 403, wantCode: "rbac.forbidden"},
			{name: name + ": admin on an admin", actor: "admin", target: "admin", wantStatus: 403, wantCode: "rbac.forbidden"},
			{name: name + ": owner on a co-owner", actor: "owner", target: "owner", wantStatus: 403, wantCode: "rbac.forbidden"},
		} {
			c.run(t, rt.h, body, nil)
		}
	}
	status := func(s *Server) http.HandlerFunc { return s.handleSetMailboxStatus }
	suspend := func(rankCase, db.MailUser) string { return `{"status":"suspended"}` }
	for _, c := range []rankCase{
		{name: "admin suspends a member", actor: "admin", target: "member", wantStatus: 200},
		{name: "admin suspends a mailbox with no panel role", actor: "admin", target: "user", wantStatus: 200},
		{name: "admin suspends themselves", actor: "admin", target: "self", wantStatus: 400, wantCode: "mailbox.cannot_suspend_self"},
	} {
		c.run(t, status, suspend, nil)
	}
}

func TestMailboxPasswordRankRules(t *testing.T) {
	pw := func(rankCase, db.MailUser) string { return `{"password":"temporary-pass-1"}` }
	h := func(s *Server) http.HandlerFunc { return s.handleResetMailboxPassword }
	for _, c := range []rankCase{
		{name: "admin on a member", actor: "admin", target: "member", wantStatus: 200},
		{name: "admin on an admin", actor: "admin", target: "admin", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "admin on an owner", actor: "admin", target: "owner", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "owner on a co-owner", actor: "owner", target: "owner", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "own password", actor: "admin", target: "self", wantStatus: 200},
	} {
		c.run(t, h, pw, nil)
	}
}

func TestInviteAndCreateUserRoleRules(t *testing.T) {
	invite := func(s *Server) http.HandlerFunc { return s.handleCreateInvite }
	inviteBody := func(c rankCase, _ db.MailUser) string {
		return `{"email":"new@example.com","role":"` + c.newRole + `"}`
	}
	inv := map[string]any{"CreateInvite": db.Invite{ID: uuid.New(), TenantID: testTenant, Email: "new@example.com"}}
	for _, c := range []rankCase{
		{name: "admin invites a member", actor: "admin", target: "member", newRole: "member", wantStatus: 201},
		{name: "admin invites an admin", actor: "admin", target: "member", newRole: "admin", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "admin invites an owner", actor: "admin", target: "member", newRole: "owner", wantStatus: 403, wantCode: "invites.owner_only"},
		{name: "owner invites an owner", actor: "owner", target: "member", newRole: "owner", wantStatus: 201},
	} {
		c.run(t, invite, inviteBody, inv)
	}
	create := func(s *Server) http.HandlerFunc { return s.handleCreateUser }
	userBody := func(c rankCase, _ db.MailUser) string {
		return `{"domain_id":"` + uuid.NewString() + `","login":"x","password":"p","role":"` + c.newRole + `"}`
	}
	for _, c := range []rankCase{
		{name: "admin creates an admin", actor: "admin", target: "member", newRole: "admin", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "admin creates an owner", actor: "admin", target: "member", newRole: "owner", wantStatus: 403, wantCode: "invites.owner_only"},
	} {
		c.run(t, create, userBody, nil)
	}
}

// Deleting an alias frees the address for a new alias pointing elsewhere, so it follows the rank of
// the person the alias delivers to.
func TestDeleteAliasRankRules(t *testing.T) {
	h := func(s *Server) http.HandlerFunc { return s.handleDeleteAlias }
	for _, c := range []rankCase{
		{name: "admin on a member's alias", actor: "admin", target: "member", wantStatus: 200},
		{name: "admin on an owner's alias", actor: "admin", target: "owner", wantStatus: 403, wantCode: "rbac.forbidden"},
		{name: "admin on their own alias", actor: "admin", target: "self", wantStatus: 200},
	} {
		actor := person(c.actor, false)
		target := person(c.target, false)
		if c.target == "self" {
			target = actor
		}
		srv := newRankServer(t, target, map[string]any{
			"GetEmailAlias": db.EmailAlias{ID: uuid.New(), TenantID: testTenant, MailUserID: target.ID, Address: "a@example.com"},
			"GetDomainByID": db.Domain{ID: uuid.New(), TenantID: testTenant, Domain: "example.com"},
		})
		w := call(h(srv), actor, `{}`, map[string]string{"id": uuid.NewString()})
		if w.Code != c.wantStatus || errCode(w) != c.wantCode {
			t.Errorf("%s: got %d %q, want %d %q (%s)", c.name, w.Code, errCode(w), c.wantStatus, c.wantCode, w.Body)
		}
	}
}
