package httpapi

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"strings"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type sendMessageReq struct {
	Body        string          `json:"body"`
	ParentID    string          `json:"parent_id"`
	Mentions    []string        `json:"mentions"` // mentioned user ids
	Attachments []attachmentDTO `json:"attachments"`
}

func (s *Server) handleSendMessage(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	// An archived channel is read-only — otherwise "archiving" wouldn't mean anything.
	ch, ok := s.openChannelOr403(w, r, id)
	if !ok {
		return
	}
	var req sendMessageReq
	if !decodeLimited(w, r, &req, chatMaxRequestBytes) {
		return
	}
	body := strings.TrimSpace(req.Body)
	if body == "" && len(req.Attachments) == 0 {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	if tooLongOr413(w, body, chatMaxBodyRunes) {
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
	dto, err := s.postMessage(r.Context(), chatPost{
		Author: mu, Channel: ch, Parent: parent, Body: body, Files: files, Mentions: req.Mentions,
	})
	if err != nil {
		log.Printf("chat: send message: %v", err)
		writeErr(w, http.StatusInternalServerError, "chat.send_failed")
		return
	}
	writeJSON(w, http.StatusCreated, ownMessage(dto))
}

// ownMessage marks a message the caller just posted for its REST response: it never mentions them.
func ownMessage(dto messageDTO) messageDTO {
	no := false
	dto.MentionsMe = &no
	return dto
}

type forwardReq struct {
	ChannelID string `json:"channel_id"`
}

// handleForwardMessage forwards a message to another channel: the new message holds the original
// text and attachments, and forwarded_from names where it came from. Requires membership of the
// SOURCE (to read) and of the DESTINATION (to post); a deleted source answers 404 and an archived
// destination 403 chat.channel_archived.
func (s *Server) handleForwardMessage(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	mid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	src, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: mid, TenantID: mu.TenantID})
	if err != nil || src.DeletedAt.Valid {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if _, ok := s.memberOr403(w, r, src.ChannelID); !ok {
		return
	}
	var req forwardReq
	if !decode(w, r, &req) {
		return
	}
	target, err := uuid.Parse(req.ChannelID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	if _, ok := s.memberOr403(w, r, target); !ok {
		return
	}
	targetCh, ok := s.openChannelOr403(w, r, target)
	if !ok {
		return
	}
	origin, files, err := s.forwardOrigin(r.Context(), mu, src)
	if err != nil {
		log.Printf("chat: forward message %s: %v", src.ID, err)
		writeErr(w, http.StatusInternalServerError, "chat.send_failed")
		return
	}
	dto, err := s.postMessage(r.Context(), chatPost{
		Author: mu, Channel: targetCh, Body: src.Body, Files: files, Forwarded: origin,
	})
	if err != nil {
		log.Printf("chat: forward message %s: %v", src.ID, err)
		writeErr(w, http.StatusInternalServerError, "chat.send_failed")
		return
	}
	writeJSON(w, http.StatusCreated, ownMessage(dto))
}

// forwardOrigin describes where a forwarded message came from and copies its attachments. The
// source channel's name is left empty for a DM: the name of a private conversation does not
// travel to the destination.
func (s *Server) forwardOrigin(ctx context.Context, mu db.MailUser, src db.Message) (*forwardedFrom, []db.AddMessageAttachmentParams, error) {
	ch, err := s.q.GetChannel(ctx, db.GetChannelParams{ID: src.ChannelID, TenantID: mu.TenantID})
	if err != nil {
		return nil, nil, fmt.Errorf("source channel: %w", err)
	}
	author := src.BotName
	if author == "" {
		if u, uerr := s.q.GetUserByID(ctx, src.UserID); uerr == nil {
			author = authorName(u.Name, u.Email)
		}
	}
	origin := &forwardedFrom{AuthorName: author, ChannelID: ch.ID.String(), MessageID: src.ID.String()}
	if ch.Kind != "dm" {
		origin.ChannelName = ch.Name
	}
	atts, err := s.q.ListAttachmentsByMessages(ctx, []uuid.UUID{src.ID})
	if err != nil {
		return nil, nil, fmt.Errorf("source attachments: %w", err)
	}
	files := make([]db.AddMessageAttachmentParams, len(atts))
	for i, a := range atts {
		files[i] = db.AddMessageAttachmentParams{FileID: a.FileID, Name: a.Name, Size: a.Size}
	}
	return origin, files, nil
}

// handleSaveMessage / handleUnsaveMessage: save/unsave a message (the user's saved items).
func (s *Server) handleSaveMessage(w http.ResponseWriter, r *http.Request) {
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
	_ = s.q.SaveMessage(r.Context(), db.SaveMessageParams{UserID: mu.ID, MessageID: mid, TenantID: mu.TenantID})
	writeJSON(w, http.StatusOK, map[string]string{"status": "saved"})
}

func (s *Server) handleUnsaveMessage(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	mid, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	_ = s.q.UnsaveMessage(r.Context(), db.UnsaveMessageParams{UserID: mu.ID, MessageID: mid})
	writeJSON(w, http.StatusOK, map[string]string{"status": "unsaved"})
}

// handleListSaved lists the user's saved messages ("Saved" panel).
func (s *Server) handleListSaved(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	rows, err := s.q.ListSavedMessages(r.Context(), mu.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		out = append(out, map[string]any{
			"id": m.ID, "channel_id": m.ChannelID, "channel_name": m.ChannelName, "channel_kind": m.ChannelKind,
			"author": authorName(m.AuthorName, m.AuthorEmail), "body": m.Body,
			"created_at": iso(m.CreatedAt), "saved_at": iso(m.SavedAt),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"saved": out})
}

func (s *Server) handleEditMessage(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	var req struct {
		Body string `json:"body"`
	}
	if !decodeLimited(w, r, &req, chatMaxRequestBytes) {
		return
	}
	body := strings.TrimSpace(req.Body)
	if body == "" {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	if tooLongOr413(w, body, chatMaxBodyRunes) {
		return
	}
	// Only the author edits, only while still a member, and only while the channel is open. A
	// bot row is nobody's to edit, not even the webhook creator's whose user_id it carries.
	cur, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: id, TenantID: mu.TenantID})
	if err != nil || cur.UserID != mu.ID || cur.BotName != "" || cur.DeletedAt.Valid {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if _, ok := s.memberOr403(w, r, cur.ChannelID); !ok {
		return
	}
	if _, ok := s.openChannelOr403(w, r, cur.ChannelID); !ok {
		return
	}
	msg, err := s.q.EditMessage(r.Context(), db.EditMessageParams{ID: id, UserID: mu.ID, Body: body})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	s.publish(r.Context(), "message_edit", msg.ChannelID, s.channelRecipients(r.Context(), msg.ChannelID),
		map[string]any{"id": msg.ID.String(), "body": msg.Body, "edited_at": tsStr(msg.EditedAt)})
	writeJSON(w, http.StatusOK, map[string]any{"id": msg.ID.String(), "body": msg.Body, "edited_at": tsStr(msg.EditedAt)})
}

func (s *Server) handleDeleteMessage(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	msg, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	// The author deletes their own; a channel manager/owner moderates (deletes others', and bot
	// rows, which carry the webhook creator's user_id but are not the creator's).
	if msg.UserID == mu.ID && msg.BotName == "" {
		if err := s.q.DeleteMessage(r.Context(), db.DeleteMessageParams{ID: id, UserID: mu.ID}); err != nil {
			writeErr(w, http.StatusInternalServerError, "chat.failed")
			return
		}
	} else {
		if _, ok := s.managerOr403(w, r, msg.ChannelID); !ok {
			return
		}
		if err := s.q.DeleteMessageAny(r.Context(), db.DeleteMessageAnyParams{ID: id, TenantID: mu.TenantID}); err != nil {
			writeErr(w, http.StatusInternalServerError, "chat.failed")
			return
		}
	}
	s.publish(r.Context(), "message_delete", msg.ChannelID, s.channelRecipients(r.Context(), msg.ChannelID),
		map[string]any{"id": id.String()})
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// ---- Reactions ----

func (s *Server) handleReact(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	var req struct {
		Emoji  string `json:"emoji"`
		Remove bool   `json:"remove"`
	}
	if !decode(w, r, &req) {
		return
	}
	if req.Emoji == "" {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return
	}
	msg, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	// Only a channel member reacts: all its siblings (list/send/pin/search) check memberOr403 —
	// without this, a non-member could react to a message in a private channel and the reaction
	// would be broadcast to the members (audit M — channel authorization break).
	if _, ok := s.memberOr403(w, r, msg.ChannelID); !ok {
		return
	}
	if req.Remove {
		_ = s.q.RemoveReaction(r.Context(), db.RemoveReactionParams{MessageID: id, UserID: mu.ID, Emoji: req.Emoji})
	} else {
		_ = s.q.AddReaction(r.Context(), db.AddReactionParams{MessageID: id, UserID: mu.ID, Emoji: req.Emoji})
	}
	ev := map[string]any{
		"message_id": id.String(), "emoji": req.Emoji, "user_id": mu.ID.String(),
		"user_name": authorName(mu.Name, mu.Email), "remove": req.Remove,
	}
	// The emoji's state after the change, so a client can replace it instead of patching it.
	if rows, err := s.q.ListReactionsByMessages(r.Context(), []uuid.UUID{id}); err == nil {
		users, names := []string{}, []string{}
		for _, rr := range rows {
			if rr.Emoji == req.Emoji {
				users, names = append(users, rr.UserID.String()), append(names, rr.UserName)
			}
		}
		ev["users"], ev["user_names"] = users, names
	}
	s.publish(r.Context(), "reaction", msg.ChannelID, s.channelRecipients(r.Context(), msg.ChannelID), ev)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
