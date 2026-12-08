package httpapi

import (
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Kanban columns: create, rename/recolor/WIP, delete, and the two drag-and-drop orders (cards
// inside a column, columns inside a board). Every handler checks the caller's role on the board
// that owns the column.

type columnReq struct {
	Name     string `json:"name"`
	Color    string `json:"color"`
	WipLimit int32  `json:"wip_limit"`
}

// handleCreateColumn creates a column at the end of the board (position = current column count).
func (s *Server) handleCreateColumn(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	boardID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "boards.invalid_id")
		return
	}
	if !s.requireBoardRole(w, r, boardID, boardRoleEditor) {
		return
	}
	var req columnReq
	if !decode(w, r, &req) {
		return
	}
	if req.Name == "" {
		writeErr(w, http.StatusBadRequest, "columns.invalid")
		return
	}
	if req.Color == "" {
		req.Color = "#6B6863"
	}
	existing, _ := s.q.ListColumns(r.Context(), boardID)
	col, err := s.q.CreateColumn(r.Context(), db.CreateColumnParams{
		BoardID: boardID, TenantID: mu.TenantID, Name: req.Name, Color: req.Color, Position: int32(len(existing)),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "columns.create_failed")
		return
	}
	s.publishBoard(r.Context(), mu.TenantID, boardID)
	writeJSON(w, http.StatusCreated, col)
}

// handleUpdateColumn renames / changes the color / sets the WIP limit of a column (editor).
func (s *Server) handleUpdateColumn(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	cur, ok := s.columnForRole(w, r, boardRoleEditor)
	if !ok {
		return
	}
	var req columnReq
	if !decode(w, r, &req) {
		return
	}
	if req.Name == "" {
		writeErr(w, http.StatusBadRequest, "columns.invalid")
		return
	}
	if req.Color == "" {
		req.Color = "#6B6863"
	}
	col, err := s.q.UpdateColumn(r.Context(), db.UpdateColumnParams{WipLimit: req.WipLimit,
		ID: cur.ID, TenantID: mu.TenantID, Name: req.Name, Color: req.Color,
	})
	if err != nil {
		writeErr(w, http.StatusNotFound, "columns.not_found")
		return
	}
	s.publishBoard(r.Context(), mu.TenantID, cur.BoardID)
	writeJSON(w, http.StatusOK, col)
}

// handleDeleteColumn deletes a column. Its cards (archived ones included) go with it by cascade, so
// a column that still holds cards is refused with 409 columns.not_empty unless the request carries
// ?force=1, and forcing requires the manager role. An empty column only needs an editor.
func (s *Server) handleDeleteColumn(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	col, ok := s.columnForRole(w, r, boardRoleEditor)
	if !ok {
		return
	}
	n, err := s.q.CountColumnCards(r.Context(), db.CountColumnCardsParams{ColumnID: col.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "columns.delete_failed")
		return
	}
	if n > 0 {
		if r.URL.Query().Get("force") != "1" {
			writeErr(w, http.StatusConflict, "columns.not_empty")
			return
		}
		if s.boardRole(r.Context(), mu, col.BoardID) < boardRoleManager {
			writeErr(w, http.StatusForbidden, "boards.forbidden")
			return
		}
	}
	if err := s.q.DeleteColumn(r.Context(), db.DeleteColumnParams{ID: col.ID, TenantID: mu.TenantID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "columns.delete_failed")
		return
	}
	s.publishBoard(r.Context(), mu.TenantID, col.BoardID)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

type reorderColumnReq struct {
	CardIDs []string `json:"card_ids"` // desired order of the column's cards
	MovedID string   `json:"moved_id"` // card dragged in from another column; empty for a reorder inside it
}

// handleReorderColumn persists a drag-and-drop inside or into a column. Only the cards already in
// the column are repositioned, plus moved_id, which enters it; ids of cards that are elsewhere now
// are ignored, so a client with a stale board cannot undo a colleague's move.
func (s *Server) handleReorderColumn(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	col, ok := s.columnForRole(w, r, boardRoleEditor)
	if !ok {
		return
	}
	var req reorderColumnReq
	if !decode(w, r, &req) {
		return
	}
	ids := make([]uuid.UUID, 0, len(req.CardIDs)+1)
	for _, raw := range req.CardIDs {
		if id, e := uuid.Parse(raw); e == nil {
			ids = append(ids, id)
		}
	}
	moved, entering, ok := s.reorderMovedCard(w, r, col, req.MovedID)
	if !ok {
		return
	}
	if moved != uuid.Nil && !containsUUID(ids, moved) {
		ids = append(ids, moved)
	}
	// WIP limit: only a card entering the column can push it over; reordering inside never does.
	if entering && col.WipLimit > 0 {
		if n, _ := s.q.CountCardsInColumn(r.Context(), col.ID); n >= int64(col.WipLimit) {
			writeErr(w, http.StatusConflict, "cards.wip_full")
			return
		}
	}
	if err := s.q.ReorderColumn(r.Context(), db.ReorderColumnParams{
		TenantID: mu.TenantID, ColumnID: col.ID, MovedID: moved, CardIds: ids,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "cards.reorder_failed")
		return
	}
	if entering {
		s.applyAutomations(r.Context(), mu.TenantID, col.ID, moved)
		s.logCard(r.Context(), mu.TenantID, moved, mu.ID, "moved", col.ID.String())
	}
	s.publishBoard(r.Context(), mu.TenantID, col.BoardID)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// reorderMovedCard validates the moved card of a reorder: it must be a card of the column's board.
// It returns uuid.Nil when there is none, and whether the card is entering the column.
func (s *Server) reorderMovedCard(w http.ResponseWriter, r *http.Request, col db.BoardColumn, raw string) (uuid.UUID, bool, bool) {
	if raw == "" {
		return uuid.Nil, false, true
	}
	id, err := uuid.Parse(raw)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "cards.invalid")
		return uuid.Nil, false, false
	}
	c, err := s.q.GetCard(r.Context(), db.GetCardParams{ID: id, TenantID: col.TenantID})
	if err != nil || c.BoardID != col.BoardID {
		writeErr(w, http.StatusBadRequest, "cards.invalid")
		return uuid.Nil, false, false
	}
	return id, c.ColumnID != col.ID, true
}

func containsUUID(ids []uuid.UUID, id uuid.UUID) bool {
	for _, v := range ids {
		if v == id {
			return true
		}
	}
	return false
}

type reorderColumnsReq struct {
	ColumnIDs []string `json:"column_ids"`
}

// handleReorderColumns applies the board's new horizontal column order (column drag-and-drop).
func (s *Server) handleReorderColumns(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	boardID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "boards.invalid_id")
		return
	}
	if !s.requireBoardRole(w, r, boardID, boardRoleEditor) {
		return
	}
	var req reorderColumnsReq
	if !decode(w, r, &req) {
		return
	}
	ids := make([]uuid.UUID, 0, len(req.ColumnIDs))
	for _, raw := range req.ColumnIDs {
		if id, e := uuid.Parse(raw); e == nil {
			ids = append(ids, id)
		}
	}
	if err := s.q.ReorderColumns(r.Context(), db.ReorderColumnsParams{
		TenantID: mu.TenantID, BoardID: boardID, ColumnIds: ids,
	}); err != nil {
		writeErr(w, http.StatusInternalServerError, "columns.reorder_failed")
		return
	}
	s.publishBoard(r.Context(), mu.TenantID, boardID)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
