package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/edition"
	"github.com/beskosorg/beskos/backend/internal/stalwart"
)

func newRouteTestServer() *Server {
	return NewServer(nil, stalwart.New("http://stalwart.invalid", "", ""), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{Currency: "EUR", MinPaidUsers: 1}, edition.CommunityCapabilities())
}

// The meeting-sheet resolver sits next to /public/meet/{room} and /public/meet/lobby/{id}: each
// path must reach its own handler, and a room's info must not be shadowed by the new route.
func TestPublicMeetRoutesDoNotCollide(t *testing.T) {
	router, ok := newRouteTestServer().Router().(chi.Routes)
	if !ok {
		t.Fatal("the router doesn't expose the routes")
	}
	cases := map[string]string{
		"GET /api/public/meet/m/3f2504e0-4f89-11d3-9a0c-0305e82c3301":     "/api/public/meet/m/{id}",
		"GET /api/public/meet/beskos-1a2b3c4d":                            "/api/public/meet/{room}",
		"POST /api/public/meet/beskos-1a2b3c4d/join":                      "/api/public/meet/{room}/join",
		"GET /api/public/meet/lobby/3f2504e0-4f89-11d3-9a0c-0305e82c3301": "/api/public/meet/lobby/{id}",
	}
	for req, want := range cases {
		method, path, _ := strings.Cut(req, " ")
		if got := router.Find(chi.NewRouteContext(), method, path); got != want {
			t.Errorf("%s routed to %q, want %q", req, got, want)
		}
	}
}

// An id that is not a UUID answers 404 meet.not_found, like an unknown one, before touching the DB.
func TestPublicMeetByIDRejectsInvalidID(t *testing.T) {
	srv := newRouteTestServer()
	srv.meet = &meet{}
	rec := httptest.NewRecorder()
	srv.Router().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/public/meet/m/not-a-uuid", nil))
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "meet.not_found") {
		t.Errorf("got %d %s, want 404 meet.not_found", rec.Code, rec.Body.String())
	}
}

func TestMeetingInviteMsgCarriesGuestLinkAndTime(t *testing.T) {
	start := time.Date(2026, 12, 9, 14, 30, 0, 0, time.UTC)
	m := db.Meeting{Title: "Weekly sync", RoomName: "beskos-1a2b3c4d", ScheduledStart: pgtype.Timestamptz{Time: start, Valid: true}}
	actor := db.MailUser{Name: "Ana", Email: "ana@example.com", Language: "en"}

	msg := meetingInviteMsg(actor, m, "https://app.example.com/", false)
	if !strings.Contains(msg.Text, "https://app.example.com/j/beskos-1a2b3c4d") {
		t.Errorf("body lacks the absolute guest link: %q", msg.Text)
	}
	if !strings.Contains(msg.Text, "09/12/2026 14:30 UTC") {
		t.Errorf("body lacks the scheduled time: %q", msg.Text)
	}
	if noURL := meetingInviteMsg(actor, m, "", false); strings.Contains(noURL.Text, "/j/") {
		t.Errorf("without PUBLIC_URL the link must be left out, not relative: %q", noURL.Text)
	}
}

// A guest obeys the same room rules a member does: a canceled meeting and a locked room keep them
// out, the lock before the lobby too. An open room with no "host joins first" lets them in.
func TestGuestGate(t *testing.T) {
	srv := newRouteTestServer()
	srv.meet = &meet{}
	cases := []struct {
		name      string
		m         db.Meeting
		checkHost bool
		want      string
	}{
		{"open room", db.Meeting{Status: "scheduled"}, true, ""},
		{"ended room reopens", db.Meeting{Status: "ended"}, true, ""},
		{"canceled", db.Meeting{Status: "canceled"}, true, guestCanceled},
		{"canceled before the lobby", db.Meeting{Status: "canceled", Access: "approval"}, false, guestCanceled},
		{"locked", db.Meeting{Status: "live", Locked: true}, true, guestLocked},
		{"locked before the lobby", db.Meeting{Status: "live", Locked: true, Access: "approval"}, false, guestLocked},
		{"canceled wins over locked", db.Meeting{Status: "canceled", Locked: true}, true, guestCanceled},
		// Before a knock the host rule is not checked, so no LiveKit call is made.
		{"host rule skipped before the lobby", db.Meeting{Status: "scheduled", LockUntilHost: true}, false, ""},
	}
	for _, c := range cases {
		if got := srv.guestGate(context.Background(), c.m, c.checkHost); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}
