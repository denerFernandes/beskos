package httpapi

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"sort"
	"strings"

	"github.com/beskosorg/beskos/backend/internal/chat"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/google/uuid"
)

// Slack-style chat. REST for data + WebSocket (Redis hub) for real time. Everything filters by tenant.

// ---- authorization / recipients helpers ----

// memberOr403 ensures the user is a member of the channel; returns the membership.
func (s *Server) memberOr403(w http.ResponseWriter, r *http.Request, channelID uuid.UUID) (db.ChannelMember, bool) {
	mu := mailUserFrom(r.Context())
	m, err := s.q.GetMembership(r.Context(), db.GetMembershipParams{ChannelID: channelID, UserID: mu.ID})
	if err != nil {
		writeErr(w, http.StatusForbidden, "chat.not_member")
		return db.ChannelMember{}, false
	}
	return m, true
}

func (s *Server) channelRecipients(ctx context.Context, channelID uuid.UUID) []string {
	ids, _ := s.q.ListMemberUserIDs(ctx, channelID)
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		out = append(out, id.String())
	}
	return out
}

func (s *Server) publish(ctx context.Context, evType string, channelID uuid.UUID, recipients []string, payload any) {
	if s.hub == nil {
		return
	}
	raw, _ := json.Marshal(payload)
	s.hub.Publish(ctx, chat.Event{Type: evType, ChannelID: channelID.String(), Recipients: recipients, Payload: raw})
}

// ---- Channels ----

// generalChannelName is the STORED name of the default channel. It stays in English (law §4.6):
// the frontend shows the translation as long as the name is untouched — if someone renames it,
// the chosen name wins.
const generalChannelName = "General"

// ensureGeneral ensures the tenant has the default channel and that the user is a member of it.
// Doing this at listing time (and not only at provisioning) also covers tenants and users that
// already existed; the list calls it only when the default channel is missing from the user's
// channels. It is race-safe: the partial unique index on is_general lets one INSERT through, the
// loser reads back the winner's row, and the membership insert ignores a duplicate. Reports
// whether the user is now a member (false only on a database error).
func (s *Server) ensureGeneral(ctx context.Context, tenant, user uuid.UUID) bool {
	ch, err := s.q.GetGeneralChannel(ctx, tenant)
	if err != nil {
		created, cerr := s.q.CreateGeneralChannel(ctx, db.CreateGeneralChannelParams{
			TenantID: tenant, Name: generalChannelName, CreatedBy: user,
		})
		if cerr != nil {
			// Race with another request: the partial index let only one through. Read what's there.
			if ch, err = s.q.GetGeneralChannel(ctx, tenant); err != nil {
				log.Printf("chat: ensure general channel: %v", cerr)
				return false
			}
		} else {
			ch = created
		}
	}
	if err := s.q.AddChannelMember(ctx, db.AddChannelMemberParams{
		ChannelID: ch.ID, TenantID: tenant, UserID: user, Role: "member",
	}); err != nil {
		log.Printf("chat: join general channel: %v", err)
		return false
	}
	return true
}

// dmOther returns the display name and id of the "other" party in a DM. In a group DM (3+), it
// joins the other names ("Bob, Carol") and doesn't return a presence id (there's no single other).
func (s *Server) dmOther(ctx context.Context, channelID, me uuid.UUID) (string, string) {
	members, _ := s.q.ListChannelMembers(ctx, channelID)
	names := make([]string, 0, len(members))
	otherID := ""
	for _, m := range members {
		if m.UserID == me {
			continue
		}
		n := m.Name
		if n == "" {
			n = m.Email
		}
		names = append(names, n)
		otherID = m.UserID.String()
	}
	switch len(names) {
	case 0:
		return "", "" // a self-DM, or a DM whose other members are gone: the client names it
	case 1:
		return names[0], otherID
	default:
		return strings.Join(names, ", "), ""
	}
}

// dmKeyN is the canonical key of a DM (pair or group): sorted ids joined together. The same set of
// people always resolves to the same key → reuses the channel instead of duplicating it.
func dmKeyN(ids []uuid.UUID) string {
	ss := make([]string, len(ids))
	for i, id := range ids {
		ss[i] = id.String()
	}
	sort.Strings(ss)
	return strings.Join(ss, ":")
}

// managerOr403 ensures the user is a manager of the channel (owner or manager) — the permission
// OF the channel, independent of the organization role. Returns the membership.
func (s *Server) managerOr403(w http.ResponseWriter, r *http.Request, channelID uuid.UUID) (db.ChannelMember, bool) {
	m, ok := s.memberOr403(w, r, channelID)
	if !ok {
		return db.ChannelMember{}, false
	}
	if m.Role != "owner" && m.Role != "manager" {
		writeErr(w, http.StatusForbidden, "chat.not_manager")
		return db.ChannelMember{}, false
	}
	return m, true
}

func dmKey(a, b uuid.UUID) string {
	ids := []string{a.String(), b.String()}
	sort.Strings(ids)
	return strings.Join(ids, ":")
}

// hasMentionToken reports whether the body contains @channel/@here as a token (preceded by
// start/whitespace and followed by end/whitespace/punctuation) — avoids matching "@channel.com" or
// "email@here.io".
func hasMentionToken(body, tok string) bool {
	at := "@" + tok
	low := strings.ToLower(body)
	for i := 0; ; {
		j := strings.Index(low[i:], at)
		if j < 0 {
			return false
		}
		p := i + j
		startOK := p == 0 || low[p-1] == ' ' || low[p-1] == '\n' || low[p-1] == '\t'
		end := p + len(at)
		endOK := end == len(low) || strings.ContainsRune(" \n\t.,!?;:", rune(low[end]))
		if startOK && endOK {
			return true
		}
		i = p + 1
	}
}

func trim(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// handleDeleteChannel deletes a channel — OWNER only. The cascade removes members and messages.
// canArchiveChannel: the channel OWNER or an organization admin/owner. The organization admin might
// not be a member of the (private) channel — hence the elevation check comes before the membership one.
func (s *Server) canArchiveChannel(r *http.Request, channelID uuid.UUID) bool {
	mu := mailUserFrom(r.Context())
	if mu.Role == "owner" || mu.Role == "admin" || mu.Role == "internal_admin" {
		return true
	}
	m, err := s.q.GetMembership(r.Context(), db.GetMembershipParams{ChannelID: channelID, UserID: mu.ID})
	return err == nil && m.Role == "owner"
}

// ---- Message search ----

// resolveColleague finds a tenant user by email/name (exact match, then contains). uuid.Nil if not found.
func (s *Server) resolveColleague(ctx context.Context, tenant uuid.UUID, who string) uuid.UUID {
	who = strings.ToLower(strings.TrimSpace(who))
	if who == "" {
		return uuid.Nil
	}
	users, _ := s.q.ListMailUsersByTenant(ctx, tenant)
	for _, u := range users {
		if strings.ToLower(u.Email) == who || strings.ToLower(u.Name) == who {
			return u.ID
		}
	}
	for _, u := range users {
		if strings.Contains(strings.ToLower(u.Name), who) || strings.Contains(strings.ToLower(u.Email), who) {
			return u.ID
		}
	}
	return uuid.Nil
}
