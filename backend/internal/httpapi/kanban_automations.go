package httpapi

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Board automations: when a card enters a trigger column, apply the action (assign / label /
// archive). Evaluated on move and on reorder (drag), only for cards that ENTERED the column.
// Anyone who can view the board can list the rules; creating and deleting them needs a manager.

var automationActions = map[string]bool{"assign": true, "label": true, "archive": true}

// applyAutomations runs the column's rules on a card that has just entered it. actor is whoever
// moved the card; an "assign" rule notifies the new assignee on their behalf.
func (s *Server) applyAutomations(ctx context.Context, actor db.MailUser, colID, cardID uuid.UUID) {
	rules, err := s.q.AutomationsForColumn(ctx, colID)
	if err != nil {
		slog.Error("kanban automations: query failed", "column", colID, "err", err)
		return
	}
	tenantID := actor.TenantID
	for _, a := range rules {
		var aerr error
		switch a.Action {
		case "assign":
			aerr = s.automationAssign(ctx, actor, cardID, a.ActionValue)
		case "label":
			aerr = s.q.SetCardLabelOnly(ctx, db.SetCardLabelOnlyParams{ID: cardID, TenantID: tenantID, Label: a.ActionValue})
		case "archive":
			_, aerr = s.q.SetCardArchived(ctx, db.SetCardArchivedParams{ID: cardID, TenantID: tenantID, Archived: true})
		}
		if aerr != nil {
			slog.Error("kanban automation failed", "rule", a.ID, "card", cardID, "err", aerr)
		}
	}
}

// automationAssign sets the card's assignee to a colleague of the same tenant and notifies them.
// A rule naming a user who is no longer in the tenant is skipped.
func (s *Server) automationAssign(ctx context.Context, actor db.MailUser, cardID uuid.UUID, raw string) error {
	uid := s.resolveUser(ctx, actor, raw)
	if !uid.Valid {
		return nil
	}
	before, err := s.q.GetCard(ctx, db.GetCardParams{ID: cardID, TenantID: actor.TenantID})
	if err != nil {
		return err
	}
	if err := s.q.SetCardAssigneeOnly(ctx, db.SetCardAssigneeOnlyParams{ID: cardID, TenantID: actor.TenantID, AssigneeID: uid}); err != nil {
		return err
	}
	s.notifyAssigned(ctx, actor, before, before.AssigneeID, uid)
	return nil
}

func (s *Server) handleListAutomations(w http.ResponseWriter, r *http.Request) {
	boardID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "boards.invalid_id")
		return
	}
	if !s.requireBoardRole(w, r, boardID, boardRoleViewer) {
		return
	}
	rules, err := s.q.ListAutomations(r.Context(), boardID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "boards.failed")
		return
	}
	if rules == nil {
		rules = []db.BoardAutomation{}
	}
	writeJSON(w, http.StatusOK, rules)
}

func (s *Server) handleCreateAutomation(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	boardID, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "boards.invalid_id")
		return
	}
	if !s.requireBoardRole(w, r, boardID, boardRoleManager) {
		return
	}
	var req struct {
		TriggerColumnID string `json:"trigger_column_id"`
		Action          string `json:"action"`
		ActionValue     string `json:"action_value"`
	}
	if !decode(w, r, &req) {
		return
	}
	colID, err := uuid.Parse(req.TriggerColumnID)
	if err != nil || !automationActions[req.Action] {
		writeErr(w, http.StatusBadRequest, "boards.automation_invalid")
		return
	}
	// The trigger column must belong to this board/tenant.
	if col, cerr := s.q.GetColumn(r.Context(), db.GetColumnParams{ID: colID, TenantID: mu.TenantID}); cerr != nil || col.BoardID != boardID {
		writeErr(w, http.StatusBadRequest, "boards.automation_invalid")
		return
	}
	a, err := s.q.CreateAutomation(r.Context(), db.CreateAutomationParams{
		BoardID: boardID, TenantID: mu.TenantID, TriggerColumnID: colID, Action: req.Action, ActionValue: req.ActionValue,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "boards.failed")
		return
	}
	writeJSON(w, http.StatusCreated, a)
}

func (s *Server) handleDeleteAutomation(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "boards.invalid_id")
		return
	}
	a, err := s.q.GetAutomation(r.Context(), db.GetAutomationParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "boards.not_found")
		return
	}
	if !s.requireBoardRole(w, r, a.BoardID, boardRoleManager) {
		return
	}
	if err := s.q.DeleteAutomation(r.Context(), db.DeleteAutomationParams{ID: a.ID, TenantID: mu.TenantID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "boards.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}
