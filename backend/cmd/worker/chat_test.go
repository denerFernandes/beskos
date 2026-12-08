package main

import (
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
)

func TestReminderLinkPointsAtTheMessage(t *testing.T) {
	ch, msg := uuid.New(), uuid.New()
	if got, want := reminderLink(ch, pgtype.UUID{Bytes: msg, Valid: true}), "/mail/chat/"+ch.String()+"?m="+msg.String(); got != want {
		t.Errorf("got %s, want %s", got, want)
	}
	if got, want := reminderLink(ch, pgtype.UUID{}), "/mail/chat/"+ch.String(); got != want {
		t.Errorf("got %s, want %s", got, want)
	}
}
