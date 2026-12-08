package httpapi

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// A channel's lifecycle (archive, restore, delete) and the per-member read marker.

// handleArchiveChannel archives/restores a channel. Archived leaves the lists and nobody can write
// to it — but the history stays and can be restored, unlike deleting.
func (s *Server) handleArchiveChannel(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: id, TenantID: mu.TenantID})
	if err != nil || ch.Kind == "dm" {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if !s.canArchiveChannel(r, id) {
		writeErr(w, http.StatusForbidden, "chat.not_owner")
		return
	}
	var req struct {
		Archived bool `json:"archived"`
	}
	if !decode(w, r, &req) {
		return
	}
	// Same reason as deleting: the default channel would come back on the next listing (ensureGeneral).
	if req.Archived && ch.IsGeneral {
		writeErr(w, http.StatusBadRequest, "chat.cannot_archive_general")
		return
	}
	// Restoring must not bring back a name another open channel took in the meantime.
	if !req.Archived && s.channelNameTakenOr409(w, r, ch.Name, id) {
		return
	}
	out, err := s.q.SetChannelArchived(r.Context(), db.SetChannelArchivedParams{ID: id, TenantID: mu.TenantID, Archived: req.Archived})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	// The members' conversation lists drop (or regain) the channel.
	s.publish(r.Context(), "channel", id, s.channelRecipients(r.Context(), id), map[string]any{"channel_id": id, "archived": out.ArchivedAt.Valid})
	writeJSON(w, http.StatusOK, map[string]any{"id": out.ID, "archived": out.ArchivedAt.Valid})
}

// handleListArchivedChannels lists the archived channels the person can restore.
func (s *Server) handleListArchivedChannels(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	isAdmin := mu.Role == "owner" || mu.Role == "admin" || mu.Role == "internal_admin"
	list, err := s.q.ListArchivedChannels(r.Context(), db.ListArchivedChannelsParams{
		TenantID: mu.TenantID, IsAdmin: isAdmin, UserID: mu.ID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	out := make([]map[string]any, 0, len(list))
	for _, c := range list {
		out = append(out, map[string]any{
			"id": c.ID, "kind": c.Kind, "name": c.Name, "topic": c.Topic,
			"is_general":  c.IsGeneral && c.Name == generalChannelName,
			"archived_at": iso(c.ArchivedAt.Time),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"channels": out})
}

func (s *Server) handleDeleteChannel(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	m, ok := s.managerOr403(w, r, id)
	if !ok {
		return
	}
	if m.Role != "owner" {
		writeErr(w, http.StatusForbidden, "chat.not_owner")
		return
	}
	// The default channel can't be deleted: it would be recreated on the next listing and the owner
	// would be left looking at a channel that "came back". We say why instead of letting it happen.
	if ch, err := s.q.GetChannel(r.Context(), db.GetChannelParams{ID: id, TenantID: mu.TenantID}); err == nil && ch.IsGeneral {
		writeErr(w, http.StatusBadRequest, "chat.cannot_delete_general")
		return
	}
	recipients := s.channelRecipients(r.Context(), id)
	if err := s.q.DeleteChannel(r.Context(), db.DeleteChannelParams{ID: id, TenantID: mu.TenantID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	s.publish(r.Context(), "channel_delete", id, recipients, map[string]any{"id": id.String()})
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// handleMarkChannelUnread marks the channel as unread STARTING FROM a message: it rewinds last_read_at
// to just before it, so the "new messages" divider shows up there the next time it's opened.
func (s *Server) handleMarkChannelUnread(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	mid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	msg, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: mid, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if _, ok := s.memberOr403(w, r, msg.ChannelID); !ok {
		return
	}
	_ = s.q.SetLastReadAt(r.Context(), db.SetLastReadAtParams{
		ChannelID: msg.ChannelID, UserID: mu.ID, LastReadAt: msg.CreatedAt.Add(-time.Microsecond),
	})
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleMarkChannelRead(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	// Affects only the caller's own membership row: a non-member changes nothing.
	if err := s.q.UpdateLastRead(r.Context(), db.UpdateLastReadParams{ChannelID: id, UserID: mu.ID}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
