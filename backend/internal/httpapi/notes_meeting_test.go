package httpapi

import (
	"testing"

	"github.com/google/uuid"
)

func TestNoteRecipientsSkipsAuthorAndDuplicates(t *testing.T) {
	author, a, b := uuid.New(), uuid.New(), uuid.New()
	got := noteRecipients([]uuid.UUID{a, author, b, a, uuid.Nil}, author)
	if len(got) != 2 || got[0] != a.String() || got[1] != b.String() {
		t.Fatalf("recipients = %v", got)
	}
	if got := noteRecipients(nil, author); len(got) != 0 {
		t.Fatalf("empty input gave %v", got)
	}
}
