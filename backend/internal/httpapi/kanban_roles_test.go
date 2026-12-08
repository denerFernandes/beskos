package httpapi

// Who may do what on a Kanban board: every column, automation and card sub-resource handler checks
// the caller's role on the board that owns the resource. The fake database answers each single-row
// read from a per-query table (a missing entry is "no rows"), every list with no rows, and records
// every statement it is sent.

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
)

type kanbanCall struct {
	name string
	args []any
}

type kanbanDB struct {
	rows  map[string]any
	calls []kanbanCall
}

func kanbanQueryName(sql string) string {
	i := strings.Index(sql, "name: ")
	if i < 0 {
		return ""
	}
	return strings.Fields(sql[i+len("name: "):])[0]
}

func (f *kanbanDB) Exec(_ context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	f.calls = append(f.calls, kanbanCall{kanbanQueryName(sql), args})
	return pgconn.CommandTag{}, nil
}

func (f *kanbanDB) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	f.calls = append(f.calls, kanbanCall{kanbanQueryName(sql), args})
	return &fakeRows{}, nil
}

func (f *kanbanDB) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	name := kanbanQueryName(sql)
	f.calls = append(f.calls, kanbanCall{name, args})
	if v, ok := f.rows[name]; ok {
		return valueRow{v}
	}
	return kanbanNoRow{}
}

func (f *kanbanDB) called(name string) *kanbanCall {
	for i := range f.calls {
		if f.calls[i].name == name {
			return &f.calls[i]
		}
	}
	return nil
}

type kanbanNoRow struct{}

func (kanbanNoRow) Scan(...any) error { return pgx.ErrNoRows }

// kanbanWrites are the statements that change board data; a refused request must send none of them.
var kanbanWrites = []string{
	"CreateCardComment", "DeleteCardComment", "EditCardComment", "CreateChecklistItem", "SetChecklistDone",
	"DeleteChecklistItem", "AttachFileToCard", "DetachCardAttachment", "AddCardAssignee", "RemoveCardAssignee",
	"AddCardDep", "RemoveCardDep", "CreateColumn", "UpdateColumn", "DeleteColumn", "ReorderColumn",
	"ReorderColumns", "CreateAutomation", "DeleteAutomation", "MoveCard", "UpdateCard", "LogCardActivity",
}

// kanbanFixture is one board with one column, one card and one automation.
type kanbanFixture struct {
	board, otherBoard uuid.UUID
	card              db.Card
	col               db.BoardColumn
	auto              db.BoardAutomation
}

func newKanbanFixture() kanbanFixture {
	board := uuid.New()
	col := db.BoardColumn{ID: uuid.New(), BoardID: board, TenantID: testTenant, Name: "To do"}
	return kanbanFixture{
		board: board, otherBoard: uuid.New(), col: col,
		card: db.Card{ID: uuid.New(), TenantID: testTenant, BoardID: board, ColumnID: col.ID,
			Title: "Card", Description: "stored description", Priority: "normal"},
		auto: db.BoardAutomation{ID: uuid.New(), BoardID: board, TenantID: testTenant, TriggerColumnID: col.ID, Action: "label"},
	}
}

// rows answers the reads every handler makes, with `role` as the caller's role on the board.
func (k kanbanFixture) rows(role int32) map[string]any {
	return map[string]any{
		"BoardRole":        role,
		"GetCard":          k.card,
		"CardBoard":        k.board,
		"GetColumn":        k.col,
		"GetAutomation":    k.auto,
		"CountColumnCards": int64(0),
	}
}

func newKanbanServer(t *testing.T, rows map[string]any) (*Server, *kanbanDB) {
	f := &kanbanDB{rows: rows}
	return NewServer(db.New(f), fakeStalwart(t), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities()), f
}

type kanbanRoute struct {
	name   string
	h      func(*Server) http.HandlerFunc
	params func(k kanbanFixture) map[string]string
	body   func(k kanbanFixture) string
	need   int32
}

func kbOnCard(extra ...string) func(kanbanFixture) map[string]string {
	return func(k kanbanFixture) map[string]string {
		p := map[string]string{"id": k.card.ID.String()}
		for _, e := range extra {
			p[e] = uuid.NewString()
		}
		return p
	}
}

func kbOnColumn(k kanbanFixture) map[string]string { return map[string]string{"id": k.col.ID.String()} }
func kbOnBoard(k kanbanFixture) map[string]string  { return map[string]string{"id": k.board.String()} }
func kbOnAuto(k kanbanFixture) map[string]string   { return map[string]string{"id": k.auto.ID.String()} }
func kbBody(s string) func(kanbanFixture) string   { return func(kanbanFixture) string { return s } }

func kanbanRoutes() []kanbanRoute {
	return []kanbanRoute{
		{"list comments", func(s *Server) http.HandlerFunc { return s.handleListCardComments }, kbOnCard(), kbBody(`{}`), boardRoleViewer},
		{"create comment", func(s *Server) http.HandlerFunc { return s.handleCreateCardComment }, kbOnCard(), kbBody(`{"body":"hi"}`), boardRoleEditor},
		{"edit own comment", func(s *Server) http.HandlerFunc { return s.handlePatchCardComment }, kbOnCard("cid"), kbBody(`{"body":"hi"}`), boardRoleViewer},
		{"delete own comment", func(s *Server) http.HandlerFunc { return s.handleDeleteCardComment }, kbOnCard("cid"), kbBody(`{}`), boardRoleViewer},
		{"list checklist", func(s *Server) http.HandlerFunc { return s.handleListChecklist }, kbOnCard(), kbBody(`{}`), boardRoleViewer},
		{"add checklist item", func(s *Server) http.HandlerFunc { return s.handleCreateChecklistItem }, kbOnCard(), kbBody(`{"text":"x"}`), boardRoleEditor},
		{"toggle checklist item", func(s *Server) http.HandlerFunc { return s.handleToggleChecklistItem }, kbOnCard("itemId"), kbBody(`{"done":true}`), boardRoleEditor},
		{"delete checklist item", func(s *Server) http.HandlerFunc { return s.handleDeleteChecklistItem }, kbOnCard("itemId"), kbBody(`{}`), boardRoleEditor},
		{"list attachments", func(s *Server) http.HandlerFunc { return s.handleListCardAttachments }, kbOnCard(), kbBody(`{}`), boardRoleViewer},
		{"attach file", func(s *Server) http.HandlerFunc { return s.handleAttachFile }, kbOnCard(), func(kanbanFixture) string { return `{"file_id":"` + uuid.NewString() + `"}` }, boardRoleEditor},
		{"detach file", func(s *Server) http.HandlerFunc { return s.handleDetachFile }, kbOnCard("attId"), kbBody(`{}`), boardRoleEditor},
		{"card activity", func(s *Server) http.HandlerFunc { return s.handleListCardActivity }, kbOnCard(), kbBody(`{}`), boardRoleViewer},
		{"add assignee", func(s *Server) http.HandlerFunc { return s.handleAddCardAssignee }, kbOnCard(), func(kanbanFixture) string { return `{"user_id":"` + uuid.NewString() + `"}` }, boardRoleEditor},
		{"remove assignee", func(s *Server) http.HandlerFunc { return s.handleRemoveCardAssignee }, kbOnCard("userId"), kbBody(`{}`), boardRoleEditor},
		{"add dependency", func(s *Server) http.HandlerFunc { return s.handleAddCardDep }, kbOnCard(), func(kanbanFixture) string { return `{"depends_on_id":"` + uuid.NewString() + `"}` }, boardRoleEditor},
		{"remove dependency", func(s *Server) http.HandlerFunc { return s.handleRemoveCardDep }, kbOnCard("depId"), kbBody(`{}`), boardRoleEditor},
		{"create column", func(s *Server) http.HandlerFunc { return s.handleCreateColumn }, kbOnBoard, kbBody(`{"name":"x"}`), boardRoleEditor},
		{"update column", func(s *Server) http.HandlerFunc { return s.handleUpdateColumn }, kbOnColumn, kbBody(`{"name":"x"}`), boardRoleEditor},
		{"delete empty column", func(s *Server) http.HandlerFunc { return s.handleDeleteColumn }, kbOnColumn, kbBody(`{}`), boardRoleEditor},
		{"reorder cards in column", func(s *Server) http.HandlerFunc { return s.handleReorderColumn }, kbOnColumn, kbBody(`{"card_ids":[]}`), boardRoleEditor},
		{"reorder columns", func(s *Server) http.HandlerFunc { return s.handleReorderColumns }, kbOnBoard, kbBody(`{"column_ids":[]}`), boardRoleEditor},
		{"list archived cards", func(s *Server) http.HandlerFunc { return s.handleListArchivedCards }, kbOnBoard, kbBody(`{}`), boardRoleViewer},
		{"list automations", func(s *Server) http.HandlerFunc { return s.handleListAutomations }, kbOnBoard, kbBody(`{}`), boardRoleViewer},
		{"create automation", func(s *Server) http.HandlerFunc { return s.handleCreateAutomation }, kbOnBoard,
			func(k kanbanFixture) string {
				return `{"trigger_column_id":"` + k.col.ID.String() + `","action":"label","action_value":"x"}`
			}, boardRoleManager},
		{"delete automation", func(s *Server) http.HandlerFunc { return s.handleDeleteAutomation }, kbOnAuto, kbBody(`{}`), boardRoleManager},
	}
}

func TestKanbanBoardRoleChecks(t *testing.T) {
	actor := person("member", false)
	for _, rt := range kanbanRoutes() {
		for _, role := range []int32{0, boardRoleViewer, boardRoleEditor, boardRoleManager} {
			k := newKanbanFixture()
			srv, f := newKanbanServer(t, k.rows(role))
			w := call(rt.h(srv), actor, rt.body(k), rt.params(k))
			code := errCode(w)
			switch {
			case role == 0:
				if w.Code != http.StatusNotFound || code != "boards.not_found" {
					t.Errorf("%s with no access: got %d %q, want 404 boards.not_found", rt.name, w.Code, code)
				}
			case role < rt.need:
				if w.Code != http.StatusForbidden || code != "boards.forbidden" {
					t.Errorf("%s as role %d: got %d %q, want 403 boards.forbidden", rt.name, role, w.Code, code)
				}
			default:
				if code == "boards.not_found" || code == "boards.forbidden" {
					t.Errorf("%s as role %d: refused with %d %q (%s)", rt.name, role, w.Code, code, w.Body)
				}
				continue
			}
			for _, name := range kanbanWrites {
				if f.called(name) != nil {
					t.Errorf("%s as role %d: refused request still ran %s", rt.name, role, name)
				}
			}
		}
	}
}

// An org admin manages every board of the tenant, even one with no grant for them.
func TestKanbanOrgAdminManagesEveryBoard(t *testing.T) {
	k := newKanbanFixture()
	rows := k.rows(0)
	rows["GetBoard"] = db.Board{ID: k.board, TenantID: testTenant}
	srv, f := newKanbanServer(t, rows)
	w := call(srv.handleDeleteAutomation, person("admin", false), `{}`, kbOnAuto(k))
	if w.Code != http.StatusOK || f.called("DeleteAutomation") == nil {
		t.Errorf("admin deleting an automation: got %d %s", w.Code, w.Body)
	}
}

// A card id from another tenant (or that does not exist) is a 404 before any role is looked at.
func TestKanbanUnknownCardIsNotFound(t *testing.T) {
	k := newKanbanFixture()
	rows := k.rows(boardRoleManager)
	delete(rows, "GetCard")
	srv, _ := newKanbanServer(t, rows)
	w := call(srv.handleListCardComments, person("member", false), `{}`, kbOnCard()(k))
	if w.Code != http.StatusNotFound || errCode(w) != "cards.not_found" {
		t.Errorf("got %d %q, want 404 cards.not_found", w.Code, errCode(w))
	}
}

func TestDeleteColumnWithCards(t *testing.T) {
	cases := []struct {
		name       string
		role       int32
		force      bool
		wantStatus int
		wantCode   string
	}{
		{"editor without force", boardRoleEditor, false, http.StatusConflict, "columns.not_empty"},
		{"manager without force", boardRoleManager, false, http.StatusConflict, "columns.not_empty"},
		{"editor with force", boardRoleEditor, true, http.StatusForbidden, "boards.forbidden"},
		{"manager with force", boardRoleManager, true, http.StatusOK, ""},
	}
	for _, c := range cases {
		k := newKanbanFixture()
		rows := k.rows(c.role)
		rows["CountColumnCards"] = int64(3)
		srv, f := newKanbanServer(t, rows)
		h := srv.handleDeleteColumn
		url := "/x"
		if c.force {
			url = "/x?force=1"
		}
		w := callURL(h, person("member", false), url, kbOnColumn(k))
		if w.Code != c.wantStatus || errCode(w) != c.wantCode {
			t.Errorf("%s: got %d %q, want %d %q", c.name, w.Code, errCode(w), c.wantStatus, c.wantCode)
		}
		if deleted := f.called("DeleteColumn") != nil; deleted != (c.wantStatus == http.StatusOK) {
			t.Errorf("%s: DeleteColumn ran = %v", c.name, deleted)
		}
	}
}
