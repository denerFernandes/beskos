package httpapi

import (
	"context"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Message search, global and within one channel. Both read the same query syntax: free words plus
// Slack-style filters from:<name/email>, before:<YYYY-MM-DD> and after:<YYYY-MM-DD>. The last word
// matches as a prefix, so results follow the user while they type.

const (
	chatSearchLimit    = 40
	chatSearchMaxWords = 16
)

// handleChatSearch searches the caller's channels; ?channel_id=<uuid> restricts it to one.
func (s *Server) handleChatSearch(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	p := s.parseChatSearch(r.Context(), mu, r.URL.Query().Get("q"))
	if raw := r.URL.Query().Get("channel_id"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "chat.invalid_id")
			return
		}
		p.HasChannel, p.ChannelID = true, id
	}
	s.runChatSearch(w, r, mu, p)
}

// handleSearchChannelMessages searches one channel (member only), with the same filters.
func (s *Server) handleSearchChannelMessages(w http.ResponseWriter, r *http.Request) {
	mu := mailUserFrom(r.Context())
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "chat.invalid_id")
		return
	}
	if _, ok := s.memberOr403(w, r, id); !ok {
		return
	}
	p := s.parseChatSearch(r.Context(), mu, r.URL.Query().Get("q"))
	p.HasChannel, p.ChannelID = true, id
	s.runChatSearch(w, r, mu, p)
}

// parseChatSearch splits the query into filters and the full-text term (as a to_tsquery
// expression). A from: that names nobody is ignored, like an unparsable date.
func (s *Server) parseChatSearch(ctx context.Context, mu db.MailUser, q string) db.SearchMessagesParams {
	p := db.SearchMessagesParams{UserID: mu.ID, TenantID: mu.TenantID, Lim: chatSearchLimit}
	var words []string
	for _, tok := range strings.Fields(q) {
		low := strings.ToLower(tok)
		switch {
		case strings.HasPrefix(low, "from:") && len(tok) > 5:
			if uid := s.resolveColleague(ctx, mu.TenantID, tok[5:]); uid != uuid.Nil {
				p.HasFrom, p.FromUser = true, uid
			}
		case strings.HasPrefix(low, "before:") && len(tok) > 7:
			if t, err := time.Parse("2006-01-02", tok[7:]); err == nil {
				p.HasBefore, p.BeforeTs = true, t
			}
		case strings.HasPrefix(low, "after:") && len(tok) > 6:
			if t, err := time.Parse("2006-01-02", tok[6:]); err == nil {
				p.HasAfter, p.AfterTs = true, t
			}
		default:
			words = append(words, tok)
		}
	}
	p.Term = chatTSQuery(strings.Join(words, " "))
	return p
}

// chatTSQuery builds a to_tsquery expression from free text: every word must match, the last one
// as a prefix ("deploy rel" -> "deploy & rel:*"). Words keep only letters, digits and combining
// marks, so nothing the user types can reach the tsquery syntax (& | ! ( ) : * ' \ < > -). An
// input with fewer than two such characters gives "" (no full-text condition).
func chatTSQuery(text string) string {
	words := strings.FieldsFunc(text, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r) && !unicode.IsMark(r)
	})
	if len(words) > chatSearchMaxWords {
		words = words[:chatSearchMaxWords]
	}
	if utf8.RuneCountInString(strings.Join(words, "")) < 2 {
		return ""
	}
	words[len(words)-1] += ":*"
	return strings.Join(words, " & ")
}

// runChatSearch runs the search and renders the hits. A query with no term and no filter answers
// an empty list without touching the database.
func (s *Server) runChatSearch(w http.ResponseWriter, r *http.Request, mu db.MailUser, p db.SearchMessagesParams) {
	if p.Term == "" && !p.HasFrom && !p.HasBefore && !p.HasAfter {
		writeJSON(w, http.StatusOK, map[string]any{"results": []any{}})
		return
	}
	ctx := r.Context()
	rows, err := s.q.SearchMessages(ctx, p)
	if err != nil {
		log.Printf("chat: search: %v", err)
		writeErr(w, http.StatusInternalServerError, "chat.failed")
		return
	}
	ids := make([]uuid.UUID, len(rows))
	for i, m := range rows {
		ids[i] = m.ID
	}
	mentioned := map[uuid.UUID][]string{}
	if len(ids) > 0 {
		ms, merr := s.q.ListMentionsByMessages(ctx, ids)
		if merr != nil {
			writeErr(w, http.StatusInternalServerError, "chat.failed")
			return
		}
		for _, m := range ms {
			mentioned[m.MessageID] = append(mentioned[m.MessageID], m.UserID.String())
		}
	}
	var dms map[uuid.UUID]dmLabel
	out := make([]map[string]any, 0, len(rows))
	for _, m := range rows {
		name := m.ChannelName
		if m.ChannelKind == "dm" {
			if dms == nil {
				dms = s.dmLabels(ctx, mu)
			}
			name = dms[m.ChannelID].name
		}
		ment := mentioned[m.ID]
		if ment == nil {
			ment = []string{}
		}
		out = append(out, map[string]any{
			"id": m.ID, "channel_id": m.ChannelID, "channel_name": name, "channel_kind": m.ChannelKind,
			"channel_archived": m.ChannelArchived, "user_id": m.UserID, "parent_id": uuidStr(m.ParentID),
			"author": authorName(m.AuthorName, m.AuthorEmail), "body": m.Body, "created_at": iso(m.CreatedAt),
			"pinned": m.PinnedAt.Valid, "mentions": ment, "mentions_all": m.MentionsAll,
			"mentions_me":    m.UserID != mu.ID && (m.MentionsAll || containsStr(ment, mu.ID.String())),
			"forwarded_from": decodeForward(m.ForwardedFrom),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": out})
}
