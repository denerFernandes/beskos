package httpapi

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
	"github.com/beskosorg/beskos/backend/internal/rbac"
)

// emptyDB finds no row for any lookup and records every write.
type emptyDB struct{ fakeDB }

func (e *emptyDB) QueryRow(context.Context, string, ...any) pgx.Row { return noRow{} }

func TestCreateGroupRefusesMembersOutsideTheTenant(t *testing.T) {
	f := &emptyDB{}
	srv := NewServer(db.New(f), nil, nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	body := `{"name":"Sales","members":["` + uuid.NewString() + `"]}`
	w := call(srv.handleCreateGroup, person("admin", false), body, nil)
	if w.Code != http.StatusNotFound || errCode(w) != "members.not_found" {
		t.Fatalf("status = %d code = %q, want 404 members.not_found", w.Code, errCode(w))
	}
	if len(f.execs) != 0 {
		t.Fatalf("writes = %v, want none", f.queriesRun())
	}
}

func TestSetMemberPermissionsReplacesInOneStatement(t *testing.T) {
	srv, f := newFakeServer(t, person("member", false))
	p := string(rbac.Permissions(rbac.Role("admin"))[0])
	body := `{"allow":["` + p + `"],"deny":["` + p + `"]}`
	w := call(srv.handleSetMemberPermissions, person("owner", false), body, map[string]string{"id": uuid.NewString()})
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d (%s)", w.Code, w.Body)
	}
	q := f.queriesRun()
	if !ran(q, "ReplaceMemberPermissions") || ran(q, "DeleteMemberPermissions") || ran(q, "InsertMemberPermission") {
		t.Fatalf("queries = %v, want a single ReplaceMemberPermissions", q)
	}
}

func TestBuildOverrides(t *testing.T) {
	all := rbac.AllPermissions()
	a, b := all[0], all[1]
	mine := map[rbac.Permission]bool{a: true, b: true}

	perms, allows, _, code := buildOverrides([]string{string(a), string(b)}, []string{string(a)}, mine)
	if code != "" || len(perms) != 2 || allows[0] || !allows[1] {
		t.Fatalf("got %v %v %q, want a denied and b allowed", perms, allows, code)
	}
	perms, allows, _, code = buildOverrides(nil, nil, mine)
	if code != "" || perms == nil || allows == nil || len(perms) != 0 {
		t.Fatalf("empty request: got %v %v, want empty non-nil lists", perms, allows)
	}
	if _, _, st, code := buildOverrides([]string{"no.such"}, nil, mine); st != http.StatusBadRequest || code != "rbac.unknown_permission" {
		t.Fatalf("unknown: %d %q", st, code)
	}
	if _, _, st, code := buildOverrides(nil, []string{string(all[len(all)-1])}, map[rbac.Permission]bool{a: true}); st != http.StatusForbidden || code != "rbac.cannot_grant" {
		t.Fatalf("not held: %d %q", st, code)
	}
}
