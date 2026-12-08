package notify

import (
	"strings"
	"testing"
)

func TestMeetingInviteCarriesTheGuestLink(t *testing.T) {
	link := "https://app.example.com/j/beskos-1a2b3c4d"
	m := MeetingInvite("en", "Ana", "Weekly sync", "02/01/2026 15:04 UTC", link, false)
	for name, part := range map[string]string{"text": m.Text, "html": m.HTML} {
		if !strings.Contains(part, link) {
			t.Errorf("%s part lacks the guest link: %q", name, part)
		}
		if !strings.Contains(part, "02/01/2026 15:04 UTC") {
			t.Errorf("%s part lacks the scheduled time", name)
		}
	}
	if !strings.HasPrefix(m.Subject, "Invitation: ") {
		t.Errorf("subject = %q", m.Subject)
	}

	upd := MeetingInvite("pt-BR", "Ana", "Weekly sync", "", link, true)
	if !strings.Contains(upd.Subject, "atualizada") || !strings.Contains(upd.Text, link) {
		t.Errorf("updated pt-BR notice = %q / %q", upd.Subject, upd.Text)
	}
}

func TestMeetingInviteWithoutLinkHasNoButton(t *testing.T) {
	m := MeetingInvite("en", "Ana", "Weekly sync", "", "", false)
	if strings.Contains(m.HTML, "<a href") || strings.Contains(m.Text, "Join the video call") {
		t.Error("an empty meetURL must not add a join button")
	}
}
