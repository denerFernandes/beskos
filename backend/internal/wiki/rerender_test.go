package wiki

import (
	"strings"
	"testing"
)

func TestFreshHTMLReplacesStaleRender(t *testing.T) {
	doc := []byte(`[{"type":"video","props":{"url":"https://example.com/a.mp4","name":"a.mp4"},"content":null,"children":[]}]`)
	stale := "<p></p>"
	got := freshHTML(doc, stale)
	if got == stale || !strings.Contains(got, "<video") {
		t.Fatalf("expected a fresh video render, got %q", got)
	}
	if again := freshHTML(doc, got); again != got {
		t.Fatalf("render is not idempotent: %q vs %q", again, got)
	}
}

func TestFreshHTMLKeepsStoredWhenDocumentDoesNotRender(t *testing.T) {
	if got := freshHTML([]byte(`not json`), "<p>kept</p>"); got != "<p>kept</p>" {
		t.Fatalf("stored render should be kept, got %q", got)
	}
	if got := freshHTML([]byte(`[]`), ""); got != "" {
		t.Fatalf("empty document should stay empty, got %q", got)
	}
}
