package httpapi

import (
	"strings"
	"testing"

	"github.com/beskosorg/beskos/backend/internal/db"
)

func TestEmailForIncludesLink(t *testing.T) {
	_, text := emailFor(kindTaskAssigned, db.MailUser{Email: "a@x.com"}, db.Card{Title: "T"}, "title", "body", "https://app.example/mail/kanban/b/c")
	if !strings.Contains(text, "https://app.example/mail/kanban/b/c") {
		t.Fatalf("link missing: %q", text)
	}
	_, text = emailFor(kindTaskAssigned, db.MailUser{Email: "a@x.com"}, db.Card{Title: "T"}, "title", "body", "")
	if strings.Contains(text, "http") {
		t.Fatalf("unexpected link: %q", text)
	}
}
