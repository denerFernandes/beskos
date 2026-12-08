package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Scheduling a message send + "remind me" about a message. Both are swept by the worker (see
// cmd/worker): the scheduled one is sent and published to the hub; the reminder becomes a
// notification in the bell.

type scheduleReq struct {
	Body        string          `json:"body"`
	SendAt      string          `json:"send_at"`
	ParentID    string          `json:"parent_id"`
	Mentions    []string        `json:"mentions"`
	Attachments []attachmentDTO `json:"attachments"`
}

// handleScheduleMessage stores a message to be posted later. It is validated now exactly like a
// live send (membership, open channel, parent, readable files) and re-checked when it is posted.
func (s *Server) handleScheduleMessage(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	if _, ok := s.openChannelOr403(w, r, id); !ok {
		return
	}
	var req scheduleReq
	if !decodeLimited(w, r, &req, chatMaxRequestBytes) {
		return
	}
	body := strings.TrimSpace(req.Body)
	sendAt, perr := time.Parse(time.RFC3339, req.SendAt)
	if (body == "" && len(req.Attachments) == 0) || perr != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	if tooLongOr413(w, body, chatMaxBodyRunes) {
		return
	}
	if sendAt.Before(time.Now()) {
		writeErr(w, http.StatusBadRequest, "chat.schedule_past")
		return
	}
	parent, ok := s.replyParentOr400(w, r, id, req.ParentID)
	if !ok {
		return
	}
	files, ok := s.attachableFilesOr403(w, r, req.Attachments)
	if !ok {
		return
	}
	atts := make([]attachmentDTO, len(files))
	for i, f := range files {
		atts[i] = attachmentDTO{FileID: f.FileID.String(), Name: f.Name, Size: f.Size}
	}
	attJSON, err := json.Marshal(atts)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.send_failed")
		return
	}
	sm, err := s.q.CreateScheduledMessage(r.Context(), db.CreateScheduledMessageParams{
		TenantID: mu.TenantID, ChannelID: id, UserID: mu.ID, Body: body, SendAt: sendAt,
		ParentID: parent, Attachments: attJSON, Mentions: parseMentionIDs(req.Mentions),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.send_failed")
		return
	}
	writeJSON(w, http.StatusCreated, scheduledDTO(sm))
}

// scheduledDTO renders a scheduled message; the list adds the channel fields.
func scheduledDTO(sm db.ScheduledMessage) map[string]any {
	atts := sm.Attachments
	if len(atts) == 0 {
		atts = json.RawMessage("[]")
	}
	mentions := sm.Mentions
	if mentions == nil {
		mentions = []uuid.UUID{}
	}
	return map[string]any{
		"id": sm.ID, "tenant_id": sm.TenantID, "channel_id": sm.ChannelID, "user_id": sm.UserID,
		"body": sm.Body, "send_at": sm.SendAt, "created_at": sm.CreatedAt,
		"parent_id": uuidStr(sm.ParentID), "attachments": atts, "mentions": mentions,
	}
}

// parseMentionIDs keeps the well-formed ids, deduplicated and capped. Membership is checked when
// the message is posted, against the members of that moment.
func parseMentionIDs(raw []string) []uuid.UUID {
	seen := map[uuid.UUID]bool{}
	out := []uuid.UUID{}
	for _, r := range raw {
		id, err := uuid.Parse(r)
		if err != nil || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
		if len(out) == chatMaxMentions {
			break
		}
	}
	return out
}

// handleListScheduled lists the caller's pending scheduled messages. channel_display is the DM's
// display name (empty for a channel, which has channel_name).
func (s *Server) handleListScheduled(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	list, err := s.q.ListScheduledMessages(r.Context(), db.ListScheduledMessagesParams{UserID: mu.ID, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	var dms map[uuid.UUID]dmLabel
	out := make([]map[string]any, 0, len(list))
	for _, sm := range list {
		display := ""
		if sm.ChannelKind == "dm" {
			if dms == nil {
				dms = s.dmLabels(r.Context(), mu)
			}
			display = dms[sm.ChannelID].name
		}
		item := scheduledDTO(db.ScheduledMessage{
			ID: sm.ID, TenantID: sm.TenantID, ChannelID: sm.ChannelID, UserID: sm.UserID, Body: sm.Body,
			SendAt: sm.SendAt, CreatedAt: sm.CreatedAt, ParentID: sm.ParentID, Attachments: sm.Attachments, Mentions: sm.Mentions,
		})
		item["channel_name"], item["channel_kind"], item["channel_display"] = sm.ChannelName, sm.ChannelKind, display
		out = append(out, item)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleCancelScheduled(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if err := s.q.DeleteScheduledMessage(r.Context(), db.DeleteScheduledMessageParams{ID: id, UserID: mu.ID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "canceled"})
}

// handleRemindMessage creates a personal reminder about a message (the worker notifies at the time).
func (s *Server) handleRemindMessage(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	mid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	var req struct {
		RemindAt string `json:"remind_at"`
		Note     string `json:"note"`
	}
	if !decode(w, r, &req) {
		return
	}
	remindAt, perr := time.Parse(time.RFC3339, req.RemindAt)
	if perr != nil || remindAt.Before(time.Now()) {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	msg, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: mid, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if _, ok := s.memberOr403(w, r, msg.ChannelID); !ok { // only someone who can see the channel may remind about the message
		return
	}
	rm, err := s.q.CreateMessageReminder(r.Context(), db.CreateMessageReminderParams{
		TenantID: mu.TenantID, UserID: mu.ID, ChannelID: msg.ChannelID,
		MessageID: pgtype.UUID{Bytes: mid, Valid: true}, Note: strings.TrimSpace(req.Note), RemindAt: remindAt,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusCreated, rm)
}
