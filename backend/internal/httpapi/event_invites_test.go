package httpapi

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestDiffInvitesKeepsExisting(t *testing.T) {
	a, b, c := uuid.New(), uuid.New(), uuid.New()
	add, remove := diffInvites([]uuid.UUID{a, b}, []uuid.UUID{b, c})
	if len(add) != 1 || add[0] != c {
		t.Fatalf("add = %v, want [%v]", add, c)
	}
	if len(remove) != 1 || remove[0] != a {
		t.Fatalf("remove = %v, want [%v]", remove, a)
	}
	add, remove = diffInvites([]uuid.UUID{a, b}, []uuid.UUID{a, b})
	if len(add) != 0 || len(remove) != 0 {
		t.Fatalf("unchanged list: add=%v remove=%v", add, remove)
	}
	add, remove = diffInvites([]uuid.UUID{a}, []uuid.UUID{})
	if len(add) != 0 || len(remove) != 1 {
		t.Fatalf("empty list must remove everyone: add=%v remove=%v", add, remove)
	}
}

func TestParseInviteeIDs(t *testing.T) {
	actor, a := uuid.New(), uuid.New()
	got := parseInviteeIDs([]string{a.String(), "bad", actor.String(), a.String()}, actor)
	if len(got) != 1 || got[0] != a {
		t.Fatalf("got %v, want [%v]", got, a)
	}
}

// A request without the guest and calendar fields must decode to nil so they stay unchanged.
func TestUpdateEventReqAbsentFields(t *testing.T) {
	var partial updateEventReq
	if err := json.Unmarshal([]byte(`{"title":"x","starts_at":"2026-01-01T10:00:00Z","ends_at":"2026-01-01T11:00:00Z"}`), &partial); err != nil {
		t.Fatal(err)
	}
	if partial.InviteeIDs != nil || partial.ExternalEmails != nil || partial.CalendarID != nil {
		t.Fatalf("absent fields must be nil: %+v", partial)
	}
	var full updateEventReq
	if err := json.Unmarshal([]byte(`{"invitee_ids":[],"external_emails":[],"calendar_id":""}`), &full); err != nil {
		t.Fatal(err)
	}
	if full.InviteeIDs == nil || full.ExternalEmails == nil || full.CalendarID == nil {
		t.Fatalf("present empty fields must be non-nil: %+v", full)
	}
}

func TestOwnsEvent(t *testing.T) {
	owner := uuid.New()
	ev := db.Event{OwnerUserID: pgtype.UUID{Bytes: owner, Valid: true}}
	if !ownsEvent(ev, owner) {
		t.Fatal("owner must own the event")
	}
	if ownsEvent(ev, uuid.New()) {
		t.Fatal("another user must not own the event")
	}
	ev.DeletedAt = pgtype.Timestamptz{Valid: true}
	if ownsEvent(ev, owner) {
		t.Fatal("a deleted event is not editable")
	}
}
