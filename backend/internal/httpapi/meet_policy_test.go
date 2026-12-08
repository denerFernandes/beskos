package httpapi

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// fakeRoomService answers LiveKit's RoomService with a fixed participant list and records every
// UpdateParticipant call.
type fakeRoomService struct {
	mu      sync.Mutex
	present []string
	updates map[string]map[string]any
}

func (f *fakeRoomService) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case strings.HasSuffix(r.URL.Path, "/ListParticipants"):
		list := make([]map[string]string, 0, len(f.present))
		for _, id := range f.present {
			list = append(list, map[string]string{"identity": id})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"participants": list})
	case strings.HasSuffix(r.URL.Path, "/UpdateParticipant"):
		var req map[string]any
		_ = json.Unmarshal(body, &req)
		f.updates[req["identity"].(string)] = req
		_, _ = w.Write([]byte("{}"))
	default:
		http.NotFound(w, r)
	}
}

// Changing the room controls must leave every host (owner and co-hosts) with full grants, and
// carry the chat flag to everyone else through the metadata.
func TestApplyPolicySkipsAllHosts(t *testing.T) {
	f := &fakeRoomService{present: []string{"owner", "cohost", "member", "guest-1a2b3c4d"}, updates: map[string]map[string]any{}}
	ts := httptest.NewServer(f)
	defer ts.Close()
	m := &meet{httpURL: ts.URL, apiKey: "k", secret: []byte("s")}

	p := roomPolicy{Mic: true, Cam: false, Share: false, Chat: false}
	if err := m.applyPolicy(context.Background(), "room", map[string]bool{"owner": true, "cohost": true}, p); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.updates["owner"]; ok {
		t.Error("the owner was downgraded")
	}
	if _, ok := f.updates["cohost"]; ok {
		t.Error("a co-host was downgraded")
	}
	for _, id := range []string{"member", "guest-1a2b3c4d"} {
		u, ok := f.updates[id]
		if !ok {
			t.Fatalf("%s did not get the policy", id)
		}
		if u["metadata"] != `{"chat":false}` {
			t.Errorf("%s metadata = %v", id, u["metadata"])
		}
		perm := u["permission"].(map[string]any)
		if perm["canPublish"] != true || perm["canPublishData"] != true {
			t.Errorf("%s permission = %v", id, perm)
		}
	}
}

func TestRoomPolicyMetadataAndPermission(t *testing.T) {
	if got := fullPolicy().metadata(); got != `{"chat":true}` {
		t.Errorf("full policy metadata = %s", got)
	}
	none := roomPolicy{}.permission()
	if none["canPublish"] != false || none["canPublishData"] != true {
		t.Errorf("empty policy permission = %v", none)
	}
}

// The token carries the policy metadata, so a guest joining a room with chat off sees it off.
func TestTokenCarriesPolicyMetadata(t *testing.T) {
	m := &meet{apiKey: "k", secret: []byte("s")}
	tok, err := m.token("guest-1", "Ana", "room", time.Minute, roomPolicy{Mic: true})
	if err != nil {
		t.Fatal(err)
	}
	claims := decodeJWTClaims(t, tok)
	if claims["metadata"] != `{"chat":false}` {
		t.Errorf("metadata claim = %v", claims["metadata"])
	}
}

func TestMayCreateRoom(t *testing.T) {
	cases := map[string]bool{
		"":                         true,
		"  ":                       true,
		"chat-" + uuid.NewString(): true,
		"beskos-1a2b3c4d":          false,
		"https://app.example.com/j/beskos-1a2b3c4d": false,
	}
	for room, want := range cases {
		if got := mayCreateRoom(room); got != want {
			t.Errorf("mayCreateRoom(%q) = %v, want %v", room, got, want)
		}
	}
}

func TestValidSchedule(t *testing.T) {
	at := func(h int) pgtype.Timestamptz {
		return pgtype.Timestamptz{Time: time.Date(2026, 1, 1, h, 0, 0, 0, time.UTC), Valid: true}
	}
	if !validSchedule(at(9), at(10)) {
		t.Error("9-10 refused")
	}
	if validSchedule(at(10), at(9)) || validSchedule(at(9), at(9)) {
		t.Error("an end at or before the start was accepted")
	}
	if !validSchedule(pgtype.Timestamptz{}, pgtype.Timestamptz{}) {
		t.Error("an instant meeting was refused")
	}
}

func TestKnockExpired(t *testing.T) {
	now := time.Now()
	if knockExpired(db.MeetingLobby{CreatedAt: now.Add(-time.Minute)}, now) {
		t.Error("a fresh knock expired")
	}
	if !knockExpired(db.MeetingLobby{CreatedAt: now.Add(-knockTTL - time.Second)}, now) {
		t.Error("an old knock did not expire")
	}
}

// Only guest identities are checked against the removed list: a member id sent by an anonymous
// page must not reveal whether that member was removed.
func TestGuestRemovedIgnoresMemberIDs(t *testing.T) {
	s := &Server{}
	if s.guestRemoved(context.Background(), db.Meeting{}, uuid.NewString()) {
		t.Error("a member id was looked up")
	}
	if s.guestRemoved(context.Background(), db.Meeting{}, "") {
		t.Error("an empty identity was looked up")
	}
}

func decodeJWTClaims(t *testing.T, tok string) map[string]any {
	t.Helper()
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Fatalf("not a JWT: %q", tok)
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims map[string]any
	if err := json.Unmarshal(raw, &claims); err != nil {
		t.Fatal(err)
	}
	return claims
}
