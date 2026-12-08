package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Public access to meetings: external guests (without login) join via link. A public room means
// joining directly; an approval room means staying in the lobby until the owner (host) admits them.

// handlePublicMeetInfo returns the room's public data (title, access type) for the entry screen.
func (s *Server) handlePublicMeetInfo(w http.ResponseWriter, r *http.Request) {
	if s.meet == nil {
		writeErr(w, http.StatusServiceUnavailable, "meet.disabled")
		return
	}
	m, err := s.q.GetMeetingByRoom(r.Context(), chi.URLParam(r, "room"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}
	out := map[string]any{"title": m.Title, "access": m.Access, "status": m.Status}
	if ten, terr := s.q.GetTenant(r.Context(), m.TenantID); terr == nil {
		out["org"] = ten.Name
		out["brand"] = map[string]any{"color": ten.BrandColor, "logo": ten.BrandLogo, "logo_white_dark": ten.BrandLogoWhiteDark}
	}
	writeJSON(w, http.StatusOK, out)
}

// handlePublicMeetByID resolves a meeting sheet link (/mail/meet/m/<id>) opened without a session
// to its room, so the frontend can send the visitor to the guest page. It returns nothing the guest
// link does not already expose: the room name is the guest link itself. A canceled meeting still
// resolves, the same as /j/<room> does.
func (s *Server) handlePublicMeetByID(w http.ResponseWriter, r *http.Request) {
	if s.meet == nil {
		writeErr(w, http.StatusServiceUnavailable, "meet.disabled")
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}
	room, err := s.q.GetMeetingRoom(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"room": room})
}

type guestJoinReq struct {
	Name string `json:"name"`
	// Identity is the guest identity this page was given earlier, sent back when it joins again.
	Identity string `json:"identity"`
}

// knockTTL is how long a lobby request waits for a host. Past it the request leaves the host's
// list and the guest page reports it expired.
const knockTTL = 30 * time.Minute

// lobbyPollMaxWait caps how long a lobby poll holds the request while the knock is pending.
const lobbyPollMaxWait = 25 * time.Second

// handlePublicMeetJoin: a guest joins. Public room → token right away; approval → creates a
// lobby request and returns the id so the guest can keep waiting.
func (s *Server) handlePublicMeetJoin(w http.ResponseWriter, r *http.Request) {
	if s.meet == nil {
		writeErr(w, http.StatusServiceUnavailable, "meet.disabled")
		return
	}
	room := chi.URLParam(r, "room")
	m, err := s.q.GetMeetingByRoom(r.Context(), room)
	if err != nil {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}
	var req guestJoinReq
	if !decode(w, r, &req) {
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeErr(w, http.StatusBadRequest, "meet.name_required")
		return
	}
	// A guest removed by a host stays out while this page keeps its identity. A fresh page gets a
	// fresh identity: guests have no account, so nothing else ties the two visits together.
	if s.guestRemoved(r.Context(), m, req.Identity) {
		writeJSON(w, http.StatusOK, map[string]any{"mode": guestRemovedMode})
		return
	}
	identity := "guest-" + uuid.NewString()[:8]

	// A canceled meeting or a locked room takes no new guest, not even into the lobby.
	if gate := s.guestGate(r.Context(), m, false); gate != "" {
		writeJSON(w, http.StatusOK, map[string]any{"mode": gate})
		return
	}

	if m.Access == "approval" {
		k, err := s.q.CreateKnock(r.Context(), db.CreateKnockParams{
			MeetingID: m.ID, TenantID: m.TenantID, RoomName: room, Name: name, Identity: identity,
		})
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "meet.knock_failed")
			return
		}
		// Notifies the organizer (in-app + push): someone is at the door waiting for approval.
		s.notifyUser(r.Context(), m.TenantID, m.OwnerUserID, "meet_knock",
			name+" wants to join", name+" is waiting for approval to join "+m.Title,
			"/mail/meet/"+room, m.ID, map[string]string{"name": name, "title": m.Title})
		writeJSON(w, http.StatusOK, map[string]any{"mode": "lobby", "lobby_id": k.ID})
		return
	}
	// "Host joins first": the guest waits and retries, the same as a member does.
	if gate := s.guestGate(r.Context(), m, true); gate != "" {
		writeJSON(w, http.StatusOK, map[string]any{"mode": gate})
		return
	}
	// Guests count against the plan's participant limit like members do.
	if full, limit := s.roomFull(r.Context(), m); full {
		writeJSON(w, http.StatusOK, map[string]any{"mode": guestFull, "limit": limit})
		return
	}
	// Public: joins directly. A guest is never the organizer → gets the room's policy.
	tok, err := s.meet.token(identity, name, room, meetTokenTTL, meetingPolicy(m))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "meet.token_failed")
		return
	}
	writeJSON(w, http.StatusOK, guestSession(s.meet.url, tok, m, identity, name))
}

// guestRemoved reports whether a guest identity sent back by the guest page was removed from m.
// Only guest identities are looked up: a member's id here would answer for someone else.
func (s *Server) guestRemoved(ctx context.Context, m db.Meeting, identity string) bool {
	return strings.HasPrefix(identity, "guest-") && s.removedFromMeeting(ctx, m, identity)
}

// handlePublicLobbyPoll: the guest checks whether they've been admitted yet. If so, returns the token.
func (s *Server) handlePublicLobbyPoll(w http.ResponseWriter, r *http.Request) {
	if s.meet == nil {
		writeErr(w, http.StatusServiceUnavailable, "meet.disabled")
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "meet.invalid_id")
		return
	}
	k, err := s.waitKnock(r, id)
	if err != nil {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}
	if k.Status == "pending" && knockExpired(k, time.Now()) {
		writeJSON(w, http.StatusOK, map[string]any{"status": knockExpiredStatus})
		return
	}
	if k.Status != "admitted" {
		writeJSON(w, http.StatusOK, map[string]any{"status": k.Status})
		return
	}
	m, err := s.q.GetMeetingByRoom(r.Context(), k.RoomName)
	if err != nil {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}
	// Admission doesn't outrank the room: a meeting canceled, a room locked, or a host not yet
	// present after the knock still keeps the guest out. The status tells the page which.
	if gate := s.guestGate(r.Context(), m, true); gate != "" {
		writeJSON(w, http.StatusOK, map[string]any{"status": gate})
		return
	}
	if full, limit := s.roomFull(r.Context(), m); full {
		writeJSON(w, http.StatusOK, map[string]any{"status": guestFull, "limit": limit})
		return
	}
	// Admitted by the host: also joins with the room's policy (never organizer grants).
	tok, err := s.meet.token(k.Identity, k.Name, k.RoomName, meetTokenTTL, meetingPolicy(m))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "meet.token_failed")
		return
	}
	out := guestSession(s.meet.url, tok, m, k.Identity, k.Name)
	out["status"] = "admitted"
	writeJSON(w, http.StatusOK, out)
}

// knockExpiredStatus is the poll status of a pending request older than knockTTL.
const knockExpiredStatus = "expired"

func knockExpired(k db.MeetingLobby, now time.Time) bool { return now.Sub(k.CreatedAt) > knockTTL }

// waitKnock reads the knock and, with ?wait=<seconds>, holds the request while it is still pending
// (up to lobbyPollMaxWait). Guests behind one address share the public rate limit, so a waiting
// guest asks a few times a minute instead of every few seconds.
func (s *Server) waitKnock(r *http.Request, id uuid.UUID) (db.MeetingLobby, error) {
	wait, _ := strconv.Atoi(r.URL.Query().Get("wait"))
	deadline := time.Now().Add(min(time.Duration(max(wait, 0))*time.Second, lobbyPollMaxWait))
	for {
		k, err := s.q.GetKnock(r.Context(), id)
		if err != nil || k.Status != "pending" || knockExpired(k, time.Now()) || !time.Now().Before(deadline) {
			return k, err
		}
		select {
		case <-r.Context().Done():
			return k, nil
		case <-time.After(2 * time.Second):
		}
	}
}

// Reasons a guest is kept out of a room, as returned to the guest page.
const (
	guestCanceled    = "canceled"     // the organizer canceled the meeting
	guestLocked      = "locked"       // the room takes no new participants until unlocked
	guestWaitingHost = "waiting_host" // "host joins first" and no host is in the room yet
	guestFull        = "full"         // the room reached the plan's participant limit
	guestRemovedMode = "removed"      // a host removed this guest from the meeting
)

// guestGate says why a guest may not enter m right now, or "" when they may. checkHost adds the
// "host joins first" rule (via lockedOut, the check members go through); it is left out before a
// lobby knock, since the host admits from outside the room and the poll applies it afterwards.
func (s *Server) guestGate(ctx context.Context, m db.Meeting, checkHost bool) string {
	switch {
	case m.Status == "canceled":
		return guestCanceled
	case m.Locked:
		return guestLocked
	case checkHost && s.lockedOut(ctx, m, false):
		return guestWaitingHost
	}
	return ""
}

func guestSession(url, tok string, m db.Meeting, identity, name string) map[string]any {
	return map[string]any{
		"mode": "joined", "url": url, "token": tok, "room": m.RoomName, "identity": identity, "name": name,
		"controls": controlsDTO(m),
	}
}

// --- host: manages the lobby (owner and co-hosts) ---

func (s *Server) hostedMeeting(w http.ResponseWriter, r *http.Request, meetingID uuid.UUID) (db.Meeting, bool) {
	mu := mailUserFrom(r.Context())
	m, ok := s.meetingAsHost(r.Context(), meetingID, mu)
	if !ok {
		writeErr(w, http.StatusForbidden, "meet.not_host")
		return db.Meeting{}, false
	}
	return m, true
}

// handleListLobby: pending guest requests (the host approves).
func (s *Server) handleListLobby(w http.ResponseWriter, r *http.Request) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "meet.invalid_id")
		return
	}
	if _, ok := s.hostedMeeting(w, r, id); !ok {
		return
	}
	knocks, err := s.q.ListPendingKnocks(r.Context(), db.ListPendingKnocksParams{
		MeetingID: id, Since: time.Now().Add(-knockTTL),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "meet.lobby_failed")
		return
	}
	out := make([]map[string]any, 0, len(knocks))
	for _, k := range knocks {
		out = append(out, map[string]any{"id": k.ID, "name": k.Name, "at": k.CreatedAt.UTC().Format(time.RFC3339)})
	}
	writeJSON(w, http.StatusOK, map[string]any{"pending": out})
}

// handleLobbyDecision: the host admits or denies a guest.
func (s *Server) handleLobbyDecision(w http.ResponseWriter, r *http.Request, status string) {
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "meet.invalid_id")
		return
	}
	mu := mailUserFrom(r.Context())
	k, err := s.q.GetKnockInTenant(r.Context(), db.GetKnockInTenantParams{ID: id, TenantID: mu.TenantID})
	if err != nil {
		writeErr(w, http.StatusNotFound, "meet.not_found")
		return
	}
	if _, ok := s.hostedMeeting(w, r, k.MeetingID); !ok {
		return
	}
	if _, err := s.q.SetKnockStatus(r.Context(), db.SetKnockStatusParams{ID: id, Status: status}); err != nil {
		writeErr(w, http.StatusInternalServerError, "meet.lobby_failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": status})
}

func (s *Server) handleAdmit(w http.ResponseWriter, r *http.Request) {
	s.handleLobbyDecision(w, r, "admitted")
}
func (s *Server) handleDeny(w http.ResponseWriter, r *http.Request) {
	s.handleLobbyDecision(w, r, "denied")
}
