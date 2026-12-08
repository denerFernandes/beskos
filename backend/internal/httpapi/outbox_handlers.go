package httpapi

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Server-side send outbox: the client creates the draft in JMAP and registers the send here
// (email_id + envelope + when). The worker submits it when it's due. Powers undo-send (short,
// cancelable window) and manageable scheduling. See mailbox.UserClient.SubmitEmail and cmd/worker
// (scanOutbox).

// maxUndoWindow bounds the undo-send delay a client may ask for.
const maxUndoWindow = 30 * time.Second

// outboxSendAt decides when a send goes out, on the SERVER's clock. The undo window arrives as a
// relative delay (undo_ms) because the worker compares against server time: a client clock ten
// minutes fast would otherwise delay every send by ten minutes, and a slow one would remove the
// undo window. A real schedule arrives as an absolute send_at; one already in the past goes now.
// undo_ms wins when both are present. ok=false when neither is usable.
func outboxSendAt(now time.Time, undoMS *int, sendAt string) (time.Time, bool) {
	if undoMS != nil {
		if *undoMS < 0 {
			return time.Time{}, false
		}
		d := time.Duration(*undoMS) * time.Millisecond
		if d > maxUndoWindow {
			d = maxUndoWindow
		}
		return now.Add(d), true
	}
	at, err := time.Parse(time.RFC3339, sendAt)
	if err != nil {
		return time.Time{}, false
	}
	if at.Before(now) {
		return now, true
	}
	return at, true
}

func (s *Server) handleCreateOutbox(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req struct {
		EmailID    string   `json:"email_id"`
		IdentityID string   `json:"identity_id"`
		From       string   `json:"from"`
		Rcpts      []string `json:"rcpts"`
		Subject    string   `json:"subject"`
		SendAt     string   `json:"send_at"` // RFC3339, for a scheduled send
		UndoMS     *int     `json:"undo_ms"` // undo window in ms, for an immediate send
	}
	if !decode(w, r, &req) {
		return
	}
	sendAt, ok := outboxSendAt(time.Now(), req.UndoMS, req.SendAt)
	if !ok || req.EmailID == "" || req.IdentityID == "" || req.From == "" || len(req.Rcpts) == 0 {
		writeErr(w, http.StatusBadRequest, "outbox.invalid")
		return
	}
	// The same decision the JMAP proxy makes (account gate, then the plan's daily limit), refused at
	// creation already: better UX than failing later in the worker, which re-checks anyway since
	// either can change between scheduling and delivery.
	if status, code, ok := s.sendRefusal(r.Context(), mu.TenantID, len(req.Rcpts)); !ok {
		writeErr(w, status, code)
		return
	}
	row, err := s.q.CreateOutbox(r.Context(), db.CreateOutboxParams{
		TenantID: mu.TenantID, UserID: mu.ID, EmailID: req.EmailID, IdentityID: req.IdentityID,
		FromEmail: req.From, Rcpts: req.Rcpts, Subject: req.Subject, SendAt: sendAt,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "outbox.failed")
		return
	}
	// Wakes the send worker (LISTEN/NOTIFY): it sleeps until the next send_at, no polling — the
	// email goes out almost right after the "undo" window closes, instead of waiting for a tick.
	_ = s.q.NotifyOutbox(r.Context())
	writeJSON(w, http.StatusCreated, map[string]string{"id": row.ID.String(), "send_at": sendAt.UTC().Format(time.RFC3339)})
}

// handleListOutbox lists the person's pending sends and the ones that failed recently, each failed
// row with its reason (an error_code, translated as server.<code>).
func (s *Server) handleListOutbox(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	rows, err := s.q.ListOutbox(r.Context(), db.ListOutboxParams{UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "outbox.failed")
		return
	}
	if rows == nil {
		rows = []db.ListOutboxRow{}
	}
	writeJSON(w, http.StatusOK, rows)
}

// handleCancelOutbox cancels a pending send, or removes a failed one from the list.
func (s *Server) handleCancelOutbox(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "outbox.invalid")
		return
	}
	n, err := s.q.CancelOutbox(r.Context(), db.CancelOutboxParams{ID: id, UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "outbox.failed")
		return
	}
	if n > 0 {
		writeJSON(w, http.StatusOK, map[string]string{"status": "canceled"})
		return
	}
	n, err = s.q.DismissFailedOutbox(r.Context(), db.DismissFailedOutboxParams{ID: id, UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "outbox.failed")
		return
	}
	if n > 0 {
		writeJSON(w, http.StatusOK, map[string]string{"status": "dismissed"})
		return
	}
	// Already sent or nonexistent: nothing to cancel (the undo window may have passed).
	writeErr(w, http.StatusConflict, "outbox.too_late")
}

// handleReleaseOutboxDraft is called when a draft is opened for editing. A scheduled message lives
// in Drafts as an ordinary draft, and the composer's autosave replaces it under a new id, so the
// pending send would later point at nothing and fail. Opening it therefore cancels the schedule;
// canceled=true tells the client to say so.
func (s *Server) handleReleaseOutboxDraft(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	var req struct {
		EmailID string `json:"email_id"`
	}
	if !decode(w, r, &req) {
		return
	}
	if req.EmailID == "" {
		writeErr(w, http.StatusBadRequest, "outbox.invalid")
		return
	}
	n, err := s.q.CancelOutboxForDraft(r.Context(), db.CancelOutboxForDraftParams{EmailID: req.EmailID, UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "outbox.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"canceled": n > 0})
}

// SendRefusal is sendRefusal for callers outside this package -- the worker re-checks every outbox
// row at delivery time with the very same decision. It returns the error_code and ok=false when
// sending n recipients for the tenant is refused.
func (s *Server) SendRefusal(ctx context.Context, tenantID uuid.UUID, n int) (code string, ok bool) {
	_, code, ok = s.sendRefusal(ctx, tenantID, n)
	return code, ok
}
