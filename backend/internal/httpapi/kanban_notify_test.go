package httpapi

// Kanban card placement and assignment notices: a new card lands below the column's last card, and
// a change of assignee notifies the new assignee once.

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestCreateCardGoesBelowTheLastCard(t *testing.T) {
	k := newKanbanFixture()
	rows := k.rows(boardRoleEditor)
	rows["GetBoard"] = db.Board{ID: k.board, TenantID: testTenant}
	rows["NextCardPosition"] = int32(7)
	rows["NextCardNumber"] = db.NextCardNumberRow{CardSeq: 3, Prefix: "TSK"}
	rows["CreateCard"] = k.card
	srv, f := newKanbanServer(t, rows)
	body := `{"column_id":"` + k.col.ID.String() + `","title":"New"}`
	w := call(srv.handleCreateCard, person("member", false), body, kbOnBoard(k))
	if w.Code != http.StatusCreated {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	c := f.called("CreateCard")
	if c == nil {
		t.Fatal("CreateCard did not run")
	}
	found := false
	for _, a := range c.args {
		if a == int32(7) {
			found = true
		}
	}
	if !found {
		t.Errorf("CreateCard args %v do not carry the next position 7", c.args)
	}
}

func TestCreateCardRefusesAnotherBoardsColumn(t *testing.T) {
	k := newKanbanFixture()
	rows := k.rows(boardRoleEditor)
	rows["GetBoard"] = db.Board{ID: k.board, TenantID: testTenant}
	rows["GetColumn"] = db.BoardColumn{ID: k.col.ID, BoardID: k.otherBoard, TenantID: testTenant}
	srv, f := newKanbanServer(t, rows)
	w := call(srv.handleCreateCard, person("member", false), `{"column_id":"`+k.col.ID.String()+`","title":"New"}`, kbOnBoard(k))
	if w.Code != http.StatusBadRequest || f.called("CreateCard") != nil {
		t.Errorf("got %d, CreateCard ran = %v; want 400 and no insert", w.Code, f.called("CreateCard") != nil)
	}
}

func TestUpdateCardNotifiesTheNewAssignee(t *testing.T) {
	assignee := uuid.New()
	cases := []struct {
		name   string
		before pgtype.UUID
		want   bool
	}{
		{"unassigned card gets an assignee", pgtype.UUID{}, true},
		{"same assignee saved again", pgtype.UUID{Bytes: assignee, Valid: true}, false},
	}
	for _, c := range cases {
		k := newKanbanFixture()
		k.card.AssigneeID = c.before
		after := k.card
		after.AssigneeID = pgtype.UUID{Bytes: assignee, Valid: true}
		rows := k.rows(boardRoleEditor)
		rows["UpdateCard"] = after
		rows["GetMailUserInTenant"] = db.MailUser{ID: assignee, TenantID: testTenant}
		srv, f := newKanbanServer(t, rows)
		w := call(srv.handleUpdateCard, person("member", false), `{"assignee_id":"`+assignee.String()+`"}`, kbOnCard()(k))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: got %d %s", c.name, w.Code, w.Body)
		}
		n := f.called("CreateNotification")
		if got := n != nil; got != c.want {
			t.Errorf("%s: notified = %v, want %v", c.name, got, c.want)
		}
		if n != nil {
			kindOK := false
			for _, a := range n.args {
				if a == string(kindTaskAssigned) {
					kindOK = true
				}
			}
			if !kindOK {
				t.Errorf("%s: notification args %v, want kind %s", c.name, n.args, kindTaskAssigned)
			}
		}
	}
}
