package httpapi

import (
	"context"
	"log"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// The sidebar: the caller's channels with their per-member state (unread, mentions, star,
// notification preference), the channels open to discovery, and the per-channel file list.

// handleListChannels returns the caller's open channels in a deterministic order (kind, name, id);
// the client sorts by recency using last_message_at. unread and mention_count are returned for
// muted channels too: the client decides what to badge.
func (s *Server) handleListChannels(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	ctx := r.Context()
	mine, err := s.listMyChannels(ctx, mu)
	if err != nil {
		log.Printf("chat: list channels: %v", err)
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	dms := s.dmLabels(ctx, mu)
	selfKey := dmKey(mu.ID, mu.ID)
	out := make([]map[string]any, 0, len(mine))
	for _, c := range mine {
		name, otherID, isSelf := c.Name, "", false
		if c.Kind == "dm" {
			name, otherID = dms[c.ID].name, dms[c.ID].otherID
			isSelf = c.DmKey == selfKey
			if isSelf {
				name = ""
			}
		}
		out = append(out, map[string]any{
			"id": c.ID, "kind": c.Kind, "name": name, "topic": c.Topic, "other_id": otherID, "is_self": isSelf,
			// We only mark it as "the default channel" while the name is still the original one:
			// once renamed, the user chose a name and that's what the UI should show (no translation).
			"is_general": c.IsGeneral && c.Name == generalChannelName,
			"unread":     c.Unread, "mention_count": c.MentionCount, "last_read_at": iso(c.LastReadAt),
			"last_message_at": optionalTime(c.LastMessageAt), "starred": c.Starred,
			"listed": c.Listed, "add_policy": c.AddPolicy, "my_role": c.Role, "notif_pref": c.NotifPref,
		})
	}
	pub, _ := s.q.ListPublicChannels(ctx, db.ListPublicChannelsParams{TenantID: mu.TenantID, UserID: mu.ID})
	discover := make([]map[string]any, 0, len(pub))
	for _, c := range pub {
		discover = append(discover, map[string]any{"id": c.ID, "kind": c.Kind, "name": c.Name, "topic": c.Topic})
	}
	writeJSON(w, http.StatusOK, map[string]any{"channels": out, "discover": discover})
}

// listMyChannels lists the caller's channels. The default channel is ensured only when it is
// missing from the list, so the normal case costs no extra query.
func (s *Server) listMyChannels(ctx context.Context, mu db.MailUser) ([]db.ListChannelsForUserRow, error) {
	p := db.ListChannelsForUserParams{UserID: mu.ID, TenantID: mu.TenantID}
	mine, err := s.q.ListChannelsForUser(ctx, p)
	if err != nil {
		return nil, err
	}
	for _, c := range mine {
		if c.IsGeneral {
			return mine, nil
		}
	}
	if !s.ensureGeneral(ctx, mu.TenantID, mu.ID) {
		return mine, nil
	}
	return s.q.ListChannelsForUser(ctx, p)
}

// optionalTime renders a nullable timestamp column scanned as interface{}: RFC3339Nano or nil.
func optionalTime(v any) any {
	if t, ok := v.(time.Time); ok {
		return iso(t)
	}
	return nil
}

type dmLabel struct{ name, otherID string }

// dmLabels resolves the display name of every DM of the caller in one query: the other member,
// or the other members joined for a group DM (which has no single presence id).
func (s *Server) dmLabels(ctx context.Context, mu db.MailUser) map[uuid.UUID]dmLabel {
	rows, err := s.q.ListDMPeers(ctx, db.ListDMPeersParams{TenantID: mu.TenantID, UserID: mu.ID})
	if err != nil {
		log.Printf("chat: list dm peers: %v", err)
		return nil
	}
	names := map[uuid.UUID][]string{}
	other := map[uuid.UUID]string{}
	for _, p := range rows {
		names[p.ChannelID] = append(names[p.ChannelID], authorName(p.Name, p.Email))
		other[p.ChannelID] = p.UserID.String()
	}
	out := make(map[uuid.UUID]dmLabel, len(names))
	for id, n := range names {
		l := dmLabel{name: strings.Join(n, ", ")}
		if len(n) == 1 {
			l.otherID = other[id]
		}
		out[id] = l
	}
	return out
}

// handleStarChannel stars or unstars a channel for the caller (member only).
func (s *Server) handleStarChannel(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	var req struct {
		Starred bool `json:"starred"`
	}
	if !decode(w, r, &req) {
		return
	}
	if _, err := s.q.SetChannelStarred(r.Context(), db.SetChannelStarredParams{ChannelID: id, UserID: mu.ID, Starred: req.Starred}); err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// handleListChannelAttachments lists the files shared in a channel (member only), newest first.
func (s *Server) handleListChannelAttachments(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	rows, err := s.q.ListChannelAttachments(r.Context(), db.ListChannelAttachmentsParams{ChannelID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	out := make([]map[string]any, 0, len(rows))
	for _, a := range rows {
		out = append(out, map[string]any{
			"file_id": a.FileID, "name": a.Name, "size": a.Size, "content_type": contentTypeOf(a.Name),
			"message_id": a.MessageID, "author_name": a.AuthorName, "created_at": iso(a.CreatedAt),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"attachments": out})
}

// contentTypeOf guesses a file's type from its name (files store no type of their own).
func contentTypeOf(name string) string {
	if ct := mime.TypeByExtension("." + extOf(name)); ct != "" {
		return ct
	}
	return "application/octet-stream"
}

// channelNameTakenOr409 answers 409 chat.name_taken when another open, non-DM channel of the
// tenant already has this name, compared case-insensitively. except is the channel being renamed
// (uuid.Nil on create). A failed check answers 500.
func (s *Server) channelNameTakenOr409(w http.ResponseWriter, r *http.Request, name string, except uuid.UUID) bool {
	mu := mailUserFrom(r.Context())
	taken, err := s.q.ChannelNameTaken(r.Context(), db.ChannelNameTakenParams{TenantID: mu.TenantID, Name: name, ExceptID: except})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return true
	}
	if taken {
		writeErr(w, http.StatusConflict, "chat.name_taken")
		return true
	}
	return false
}
