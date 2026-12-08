package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Reading a channel: the paged message list, the jump-to-message window and a thread's replies.
// Listing never moves the read marker; the client calls POST /chat/channels/{id}/read for that.

// aroundHalf is how many top-level messages the jump window takes on each side of its pivot.
const aroundHalf = 25

// handleListMessages lists a channel's top-level messages, oldest first, in one of four modes:
//
//	(none)            the newest page                   -> messages, has_more, has_newer=false
//	?before=<RFC3339> the page older than that instant  -> messages, has_more
//	?after=<msg id>   the page newer than that message  -> messages, has_newer
//	?around=<msg id>  a window centred on that message  -> messages, has_more, has_newer, focus, focus_parent_id
//
// ?limit applies to the first three (default 50, cap 100).
func (s *Server) handleListMessages(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	q := r.URL.Query()
	if around := q.Get("around"); around != "" {
		s.listAround(w, r, mu, id, around)
		return
	}
	limit := int32(50)
	if n, e := strconv.Atoi(q.Get("limit")); e == nil && n > 0 && n <= 100 {
		limit = int32(n)
	}
	if after := q.Get("after"); after != "" {
		s.listAfter(w, r, mu, id, after, limit)
		return
	}
	var raw []rawMsg
	if before := q.Get("before"); before != "" {
		ts, perr := time.Parse(time.RFC3339Nano, before)
		if perr != nil {
			writeErr(w, http.StatusBadRequest, "chat.invalid")
			return
		}
		rows, qerr := s.q.ListMessagesBeforeByChannel(r.Context(), db.ListMessagesBeforeByChannelParams{ChannelID: id, CreatedAt: ts, Limit: limit + 1})
		if qerr != nil {
			writeErr(w, http.StatusInternalServerError, "chat.failed")
			return
		}
		for _, m := range rows {
			raw = append(raw, rawFromRow(db.ListMessagesByChannelRow(m)))
		}
	} else {
		rows, qerr := s.q.ListMessagesByChannel(r.Context(), db.ListMessagesByChannelParams{ChannelID: id, Limit: limit + 1})
		if qerr != nil {
			writeErr(w, http.StatusInternalServerError, "chat.failed")
			return
		}
		for _, m := range rows {
			raw = append(raw, rawFromRow(m))
		}
	}
	hasMore := len(raw) > int(limit) // rows come newest first: the extra one is the oldest
	if hasMore {
		raw = raw[:limit]
	}
	msgs, err := s.renderMessages(r.Context(), mu.ID, id, raw, true)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	out := map[string]any{"messages": msgs, "has_more": hasMore}
	if q.Get("before") == "" {
		out["has_newer"] = false // the newest page has nothing after it
	}
	writeJSON(w, http.StatusOK, out)
}

// listAfter pages forward: the top-level messages newer than the cursor message, oldest first.
func (s *Server) listAfter(w http.ResponseWriter, r *http.Request, mu db.MailUser, channelID uuid.UUID, after string, limit int32) {
	cursor, ok := s.channelMessageOr404(w, r, mu, channelID, after)
	if !ok {
		return
	}
	rows, err := s.q.ListMessagesAfterByChannel(r.Context(), db.ListMessagesAfterByChannelParams{ChannelID: channelID, CreatedAt: cursor.CreatedAt, Limit: limit + 1})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	hasNewer := len(rows) > int(limit)
	if hasNewer {
		rows = rows[:limit]
	}
	raw := make([]rawMsg, 0, len(rows))
	for _, m := range rows {
		raw = append(raw, rawFromRow(db.ListMessagesByChannelRow(m)))
	}
	msgs, err := s.renderMessages(r.Context(), mu.ID, channelID, raw, false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": msgs, "has_newer": hasNewer})
}

// listAround returns a window of top-level messages around a target. The list holds top-level
// messages only, so when the target is a thread reply the window is centred on its parent and
// focus_parent_id names that parent, for the client to open the thread on the reply.
func (s *Server) listAround(w http.ResponseWriter, r *http.Request, mu db.MailUser, channelID uuid.UUID, around string) {
	target, ok := s.channelMessageOr404(w, r, mu, channelID, around)
	if !ok {
		return
	}
	pivot, focusParent := target, ""
	if target.ParentID.Valid {
		parent, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: uuid.UUID(target.ParentID.Bytes), TenantID: mu.TenantID})
		if err != nil || parent.ChannelID != channelID {
			writeErr(w, http.StatusNotFound, "chat.not_found")
			return
		}
		pivot, focusParent = parent, parent.ID.String()
	}
	ctx := r.Context()
	// Older side includes the pivot itself (newest first); one extra row tells whether more exist.
	older, err := s.q.ListMessagesBeforeByChannel(ctx, db.ListMessagesBeforeByChannelParams{ChannelID: channelID, CreatedAt: pivot.CreatedAt.Add(time.Microsecond), Limit: aroundHalf + 1})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	newer, err := s.q.ListMessagesAfterByChannel(ctx, db.ListMessagesAfterByChannelParams{ChannelID: channelID, CreatedAt: pivot.CreatedAt, Limit: aroundHalf + 1})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	hasMore, hasNewer := len(older) > aroundHalf, len(newer) > aroundHalf
	if hasMore {
		older = older[:aroundHalf]
	}
	if hasNewer {
		newer = newer[:aroundHalf]
	}
	raw := make([]rawMsg, 0, len(older)+len(newer))
	for i := len(older) - 1; i >= 0; i-- { // newest first -> oldest first
		raw = append(raw, rawFromRow(db.ListMessagesByChannelRow(older[i])))
	}
	for _, m := range newer {
		raw = append(raw, rawFromRow(db.ListMessagesByChannelRow(m)))
	}
	msgs, err := s.renderMessages(ctx, mu.ID, channelID, raw, false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"messages": msgs, "has_more": hasMore, "has_newer": hasNewer,
		"focus": target.ID.String(), "focus_parent_id": focusParent,
	})
}

// channelMessageOr404 loads a message by its id string and checks it belongs to the channel.
func (s *Server) channelMessageOr404(w http.ResponseWriter, r *http.Request, mu db.MailUser, channelID uuid.UUID, raw string) (db.Message, bool) {
	mid, err := uuid.Parse(raw)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid")
		return db.Message{}, false
	}
	m, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: mid, TenantID: mu.TenantID})
	if err != nil || m.ChannelID != channelID {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return db.Message{}, false
	}
	return m, true
}

// handleThreadReplies returns the replies of a thread, oldest first.
func (s *Server) handleThreadReplies(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	parent, err := s.q.GetMessage(r.Context(), db.GetMessageParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "chat.not_found")
		return
	}
	if _, ok := s.memberOr403(w, r, parent.ChannelID); !ok {
		return
	}
	replies, err := s.q.ListThreadReplies(r.Context(), pgtype.UUID{Bytes: id, Valid: true})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	raw := make([]rawMsg, len(replies))
	for i, m := range replies {
		raw[i] = rawMsg{
			ID: m.ID, ChannelID: m.ChannelID, UserID: m.UserID, ParentID: m.ParentID, Body: m.Body,
			EditedAt: m.EditedAt, DeletedAt: m.DeletedAt, CreatedAt: m.CreatedAt,
			AuthorEmail: m.AuthorEmail, AuthorName: m.AuthorName, BotName: m.BotName,
			PinnedAt: m.PinnedAt, MentionsAll: m.MentionsAll, ForwardedFrom: m.ForwardedFrom,
		}
	}
	msgs, err := s.renderMessages(r.Context(), mu.ID, parent.ChannelID, raw, false)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"replies": msgs})
}

// renderMessages turns one page of rows into DTOs with their reactions, attachments, mentions
// and the user's saved marks. reverse=true when rows come newest first.
func (s *Server) renderMessages(ctx context.Context, me, channelID uuid.UUID, raw []rawMsg, reverse bool) ([]messageDTO, error) {
	ids := make([]uuid.UUID, len(raw))
	for i, m := range raw {
		ids[i] = m.ID
	}
	ex, err := s.loadExtras(ctx, ids)
	if err != nil {
		return nil, err
	}
	return s.markSaved(ctx, me, channelID, buildMessages(raw, ex, me, reverse)), nil
}

// rawFromRow converts a list row; the before/after row types convert to this one (same fields).
func rawFromRow(m db.ListMessagesByChannelRow) rawMsg {
	return rawMsg{
		ID: m.ID, ChannelID: m.ChannelID, UserID: m.UserID, ParentID: m.ParentID, Body: m.Body,
		EditedAt: m.EditedAt, DeletedAt: m.DeletedAt, CreatedAt: m.CreatedAt,
		AuthorEmail: m.AuthorEmail, AuthorName: m.AuthorName, ReplyCount: m.ReplyCount, BotName: m.BotName,
		PinnedAt: m.PinnedAt, MentionsAll: m.MentionsAll, ForwardedFrom: m.ForwardedFrom,
	}
}
