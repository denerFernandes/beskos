package httpapi

// Moving cards: a card never lands in another board's column, a reorder from a stale client only
// touches the column's own cards plus the one being moved, and a partial card update keeps the
// fields the request does not carry.

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// callURL is call with a chosen request URL (query parameters).
func callURL(h http.HandlerFunc, actor db.MailUser, url string, urlParams map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodDelete, url, strings.NewReader(`{}`))
	rc := chi.NewRouteContext()
	for k, v := range urlParams {
		rc.URLParams.Add(k, v)
	}
	ctx := context.WithValue(withMailUser(r.Context(), actor), chi.RouteCtxKey, rc)
	w := httptest.NewRecorder()
	h(w, r.WithContext(ctx))
	return w
}

func TestMoveCardRefusesAnotherBoardsColumn(t *testing.T) {
	k := newKanbanFixture()
	rows := k.rows(boardRoleEditor)
	foreign := db.BoardColumn{ID: uuid.New(), BoardID: k.otherBoard, TenantID: testTenant}
	rows["GetColumn"] = foreign
	srv, f := newKanbanServer(t, rows)
	w := call(srv.handleMoveCard, person("member", false), `{"column_id":"`+foreign.ID.String()+`","position":0}`, kbOnCard()(k))
	if w.Code != http.StatusBadRequest || errCode(w) != "cards.invalid" {
		t.Errorf("got %d %q, want 400 cards.invalid", w.Code, errCode(w))
	}
	if f.called("MoveCard") != nil {
		t.Error("MoveCard ran for a column of another board")
	}
}

func TestReorderColumnMovedCard(t *testing.T) {
	cases := []struct {
		name        string
		cardBoard   func(k kanbanFixture) uuid.UUID
		cardColumn  func(k kanbanFixture) uuid.UUID
		wip         int32
		inColumn    int64
		wantStatus  int
		wantCode    string
		wantLogMove bool
	}{
		{"card from another column of the board enters and is logged",
			func(k kanbanFixture) uuid.UUID { return k.board }, func(kanbanFixture) uuid.UUID { return uuid.New() },
			0, 0, http.StatusOK, "", true},
		{"card already in the column is only reordered",
			func(k kanbanFixture) uuid.UUID { return k.board }, func(k kanbanFixture) uuid.UUID { return k.col.ID },
			0, 0, http.StatusOK, "", false},
		{"card of another board is refused",
			func(k kanbanFixture) uuid.UUID { return k.otherBoard }, func(kanbanFixture) uuid.UUID { return uuid.New() },
			0, 0, http.StatusBadRequest, "cards.invalid", false},
		{"entering a full column is refused",
			func(k kanbanFixture) uuid.UUID { return k.board }, func(kanbanFixture) uuid.UUID { return uuid.New() },
			2, 2, http.StatusConflict, "cards.wip_full", false},
		{"reordering inside a column over its limit is allowed",
			func(k kanbanFixture) uuid.UUID { return k.board }, func(k kanbanFixture) uuid.UUID { return k.col.ID },
			1, 3, http.StatusOK, "", false},
	}
	for _, c := range cases {
		k := newKanbanFixture()
		k.col.WipLimit = c.wip
		k.card.BoardID = c.cardBoard(k)
		k.card.ColumnID = c.cardColumn(k)
		rows := k.rows(boardRoleEditor)
		rows["CountCardsInColumn"] = c.inColumn
		srv, f := newKanbanServer(t, rows)
		stale := uuid.NewString() // a card the client still shows in this column
		reqBody := `{"card_ids":["` + stale + `","` + k.card.ID.String() + `"],"moved_id":"` + k.card.ID.String() + `"}`
		w := call(srv.handleReorderColumn, person("member", false), reqBody, kbOnColumn(k))
		if w.Code != c.wantStatus || errCode(w) != c.wantCode {
			t.Errorf("%s: got %d %q, want %d %q", c.name, w.Code, errCode(w), c.wantStatus, c.wantCode)
			continue
		}
		if c.wantStatus != http.StatusOK {
			if f.called("ReorderColumn") != nil {
				t.Errorf("%s: ReorderColumn ran on a refused request", c.name)
			}
			continue
		}
		re := f.called("ReorderColumn")
		if re == nil {
			t.Errorf("%s: ReorderColumn did not run", c.name)
			continue
		}
		var moved uuid.UUID
		for _, a := range re.args {
			if id, ok := a.(uuid.UUID); ok && id == k.card.ID {
				moved = id
			}
		}
		if moved != k.card.ID {
			t.Errorf("%s: moved_id not passed to ReorderColumn (args %v)", c.name, re.args)
		}
		if logged := f.called("LogCardActivity") != nil; logged != c.wantLogMove {
			t.Errorf("%s: move logged = %v, want %v", c.name, logged, c.wantLogMove)
		}
	}
}

func TestUpdateCardKeepsFieldsNotSent(t *testing.T) {
	k := newKanbanFixture()
	rows := k.rows(boardRoleEditor)
	rows["UpdateCard"] = k.card
	srv, f := newKanbanServer(t, rows)
	w := call(srv.handleUpdateCard, person("member", false), `{"due":"2026-12-31"}`, kbOnCard()(k))
	if w.Code != http.StatusOK {
		t.Fatalf("got %d %s", w.Code, w.Body)
	}
	up := f.called("UpdateCard")
	if up == nil {
		t.Fatal("UpdateCard did not run")
	}
	var keptDesc, keptTitle, newDue bool
	for _, a := range up.args {
		switch a {
		case k.card.Description:
			keptDesc = true
		case k.card.Title:
			keptTitle = true
		case "2026-12-31":
			newDue = true
		}
	}
	if !keptDesc || !keptTitle || !newDue {
		t.Errorf("update args %v: kept description=%v title=%v, new due=%v", up.args, keptDesc, keptTitle, newDue)
	}
}

func TestUpdateCardRefusesAnEmptyTitle(t *testing.T) {
	k := newKanbanFixture()
	srv, f := newKanbanServer(t, k.rows(boardRoleEditor))
	w := call(srv.handleUpdateCard, person("member", false), `{"title":"  "}`, kbOnCard()(k))
	if w.Code != http.StatusBadRequest || f.called("UpdateCard") != nil {
		t.Errorf("got %d, UpdateCard ran = %v", w.Code, f.called("UpdateCard") != nil)
	}
}
