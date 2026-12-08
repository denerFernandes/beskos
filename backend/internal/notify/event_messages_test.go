package notify

import (
	"strings"
	"testing"
)

func TestEventReminderSaysHowLongUntilStart(t *testing.T) {
	title, body := EventReminder("en", "Standup", 10)
	if title != "Reminder: Standup" || body != "Starts in 10 minutes." {
		t.Errorf("en: %q / %q", title, body)
	}
	if _, body := EventReminder("en", "Trip", 1440); body != "Starts in 24 hours." {
		t.Errorf("a day ahead: %q", body)
	}
	if title, _ := EventReminder("pt-BR", "Standup", 10); !strings.HasPrefix(title, "Lembrete") { // lang:ok
		t.Errorf("pt: %q", title)
	}
}

func TestEventChangeMessages(t *testing.T) {
	m := EventRescheduled("en", "Ana", "Review", "10/03/2026 17:00 UTC", "", "")
	if !strings.Contains(m.Subject, "Review") || !strings.Contains(m.Text, "10/03/2026 17:00 UTC") {
		t.Errorf("rescheduled: %q\n%s", m.Subject, m.Text)
	}
	c := EventCancelled("en", "Ana", "Review", "10/03/2026 17:00 UTC")
	if !strings.Contains(c.Subject, "canceled") {
		t.Errorf("cancelled: %q", c.Subject)
	}
}
