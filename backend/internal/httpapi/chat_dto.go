package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Message DTOs: pgtype rows flattened into the JSON the chat client reads. Every message, from
// any listing or from a websocket "message" event, has the same shape.

type reactionDTO struct {
	Emoji     string   `json:"emoji"`
	Count     int      `json:"count"`
	Mine      bool     `json:"mine"`
	Users     []string `json:"users"`
	UserNames []string `json:"user_names"` // parallel to Users
}

type attachmentDTO struct {
	FileID string `json:"file_id"`
	Name   string `json:"name"`
	Size   int64  `json:"size"`
}

// forwardedFrom is where a forwarded message came from. Stored as messages.forwarded_from.
type forwardedFrom struct {
	AuthorName  string `json:"author_name"`
	ChannelName string `json:"channel_name"` // empty when the source is a DM
	ChannelID   string `json:"channel_id"`
	MessageID   string `json:"message_id"`
}

type messageDTO struct {
	ID            string          `json:"id"`
	ChannelID     string          `json:"channel_id"`
	UserID        string          `json:"user_id"`
	Parent        string          `json:"parent_id"`
	Body          string          `json:"body"`
	Author        string          `json:"author"`
	AuthorEmail   string          `json:"author_email"`
	Deleted       bool            `json:"deleted"`
	EditedAt      string          `json:"edited_at"`
	CreatedAt     string          `json:"created_at"`
	BotName       string          `json:"bot_name"`
	ReplyCount    int64           `json:"reply_count"`
	Reactions     []reactionDTO   `json:"reactions"`
	Attachments   []attachmentDTO `json:"attachments"`
	Saved         bool            `json:"saved"`
	Pinned        bool            `json:"pinned"`
	Mentions      []string        `json:"mentions"`     // user ids mentioned directly
	MentionsAll   bool            `json:"mentions_all"` // @channel or @here
	ForwardedFrom *forwardedFrom  `json:"forwarded_from"`
	// MentionsMe is set for REST readers only: a websocket event goes to many recipients, who
	// derive it from Mentions and MentionsAll.
	MentionsMe *bool `json:"mentions_me,omitempty"`
}

// rawMsg is the common intermediate representation between the channel list and the thread reply list.
type rawMsg struct {
	ID, ChannelID, UserID   uuid.UUID
	ParentID                pgtype.UUID
	Body                    string
	EditedAt, DeletedAt     pgtype.Timestamptz
	CreatedAt               time.Time
	AuthorEmail, AuthorName string
	ReplyCount              int64
	BotName                 string
	PinnedAt                pgtype.Timestamptz
	MentionsAll             bool
	ForwardedFrom           json.RawMessage
}

// msgExtras are the per-message rows loaded for one page: reactions, attachments and mentions.
type msgExtras struct {
	reactions []db.ListReactionsByMessagesRow
	atts      []db.ListAttachmentsByMessagesRow
	mentions  []db.ListMentionsByMessagesRow
}

// RFC3339Nano (not RFC3339): preserves sub-second precision. This is the timestamp the pagination
// uses as a cursor (?before=) — at second resolution, messages from the same second tie and the
// previous page comes back empty.
func iso(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }

// pgUUID wraps a uuid for pgx's nullable fields.
func pgUUID(u uuid.UUID) pgtype.UUID { return pgtype.UUID{Bytes: u, Valid: true} }

func uuidStr(u pgtype.UUID) string {
	if !u.Valid {
		return ""
	}
	return uuid.UUID(u.Bytes).String()
}

func tsStr(t pgtype.Timestamptz) string {
	if !t.Valid {
		return ""
	}
	return iso(t.Time)
}

// decodeForward reads a stored forwarded_from value; nil when absent or unreadable.
func decodeForward(raw json.RawMessage) *forwardedFrom {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var f forwardedFrom
	if json.Unmarshal(raw, &f) != nil {
		return nil
	}
	return &f
}

// groupReactions groups reaction rows by message and emoji, in first-reaction order.
func groupReactions(rows []db.ListReactionsByMessagesRow, me uuid.UUID) map[string][]reactionDTO {
	type key struct{ msg, emoji string }
	grouped := map[key]*reactionDTO{}
	order := map[string][]string{}
	for _, r := range rows {
		mid := r.MessageID.String()
		k := key{mid, r.Emoji}
		rd := grouped[k]
		if rd == nil {
			rd = &reactionDTO{Emoji: r.Emoji}
			grouped[k] = rd
			order[mid] = append(order[mid], r.Emoji)
		}
		rd.Count++
		rd.Users = append(rd.Users, r.UserID.String())
		rd.UserNames = append(rd.UserNames, r.UserName)
		if r.UserID == me {
			rd.Mine = true
		}
	}
	out := make(map[string][]reactionDTO, len(order))
	for mid, emojis := range order {
		for _, e := range emojis {
			out[mid] = append(out[mid], *grouped[key{mid, e}])
		}
	}
	return out
}

// buildMessages transforms rows + their extras into DTOs in chronological order. reverse=true
// when rows come in desc order (channel list); false when they already come asc (thread).
func buildMessages(rows []rawMsg, ex msgExtras, me uuid.UUID, reverse bool) []messageDTO {
	reactions := groupReactions(ex.reactions, me)
	attByMsg := map[string][]attachmentDTO{}
	for _, a := range ex.atts {
		mid := a.MessageID.String()
		attByMsg[mid] = append(attByMsg[mid], attachmentDTO{FileID: a.FileID.String(), Name: a.Name, Size: a.Size})
	}
	mentioned := map[string][]string{}
	for _, m := range ex.mentions {
		mid := m.MessageID.String()
		mentioned[mid] = append(mentioned[mid], m.UserID.String())
	}
	toDTO := func(m rawMsg) messageDTO {
		mid := m.ID.String()
		ids := mentioned[mid]
		if ids == nil {
			ids = []string{}
		}
		mine := m.UserID != me && (m.MentionsAll || containsStr(ids, me.String()))
		// Empty lists, never null: the client reads them without a guard.
		reacts, atts := reactions[mid], attByMsg[mid]
		if reacts == nil {
			reacts = []reactionDTO{}
		}
		if atts == nil {
			atts = []attachmentDTO{}
		}
		return messageDTO{
			ID: mid, ChannelID: m.ChannelID.String(), UserID: m.UserID.String(),
			Parent: uuidStr(m.ParentID), Body: m.Body, Author: authorName(m.AuthorName, m.AuthorEmail), AuthorEmail: m.AuthorEmail,
			Deleted: m.DeletedAt.Valid, EditedAt: tsStr(m.EditedAt), CreatedAt: iso(m.CreatedAt),
			ReplyCount: m.ReplyCount, Reactions: reacts, Attachments: atts, BotName: m.BotName,
			Pinned: m.PinnedAt.Valid, Mentions: ids, MentionsAll: m.MentionsAll, MentionsMe: &mine,
			ForwardedFrom: decodeForward(m.ForwardedFrom),
		}
	}
	out := make([]messageDTO, 0, len(rows))
	if reverse {
		for i := len(rows) - 1; i >= 0; i-- {
			out = append(out, toDTO(rows[i]))
		}
	} else {
		for i := range rows {
			out = append(out, toDTO(rows[i]))
		}
	}
	return out
}

func containsStr(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}

// loadExtras loads the reactions, attachments and mentions of exactly the given messages.
func (s *Server) loadExtras(ctx context.Context, ids []uuid.UUID) (msgExtras, error) {
	if len(ids) == 0 {
		return msgExtras{}, nil
	}
	reactions, err := s.q.ListReactionsByMessages(ctx, ids)
	if err != nil {
		return msgExtras{}, fmt.Errorf("list reactions: %w", err)
	}
	atts, err := s.q.ListAttachmentsByMessages(ctx, ids)
	if err != nil {
		return msgExtras{}, fmt.Errorf("list attachments: %w", err)
	}
	mentions, err := s.q.ListMentionsByMessages(ctx, ids)
	if err != nil {
		return msgExtras{}, fmt.Errorf("list mentions: %w", err)
	}
	return msgExtras{reactions: reactions, atts: atts, mentions: mentions}, nil
}

// markSaved sets the Saved field on messages based on what the user saved in that channel.
func (s *Server) markSaved(ctx context.Context, userID, channelID uuid.UUID, msgs []messageDTO) []messageDTO {
	ids, _ := s.q.ListSavedIDsInChannel(ctx, db.ListSavedIDsInChannelParams{UserID: userID, ChannelID: channelID})
	if len(ids) == 0 {
		return msgs
	}
	set := make(map[string]bool, len(ids))
	for _, id := range ids {
		set[id.String()] = true
	}
	for i := range msgs {
		if set[msgs[i].ID] {
			msgs[i].Saved = true
		}
	}
	return msgs
}
