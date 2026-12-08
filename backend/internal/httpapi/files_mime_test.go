package httpapi

import "testing"

func TestContentTypeFor(t *testing.T) {
	cases := map[string]string{
		"clip.MP4":   "video/mp4",
		"song.mp3":   "audio/mpeg",
		"notes.txt":  "text/plain; charset=utf-8",
		"scan.pdf":   "application/pdf",
		"noext":      "",
		"page.html":  "text/html; charset=utf-8",
		"vector.svg": "image/svg+xml",
	}
	for name, want := range cases {
		if got := contentTypeFor(name); got != want {
			t.Errorf("contentTypeFor(%q) = %q, want %q", name, got, want)
		}
	}
	for _, name := range []string{"clip.mp4", "song.mp3", "notes.txt", "photo.jpg"} {
		if !safeInlineType(contentTypeFor(name)) {
			t.Errorf("%s should be previewable inline", name)
		}
	}
	for _, name := range []string{"page.html", "vector.svg", "noext"} {
		if safeInlineType(contentTypeFor(name)) {
			t.Errorf("%s must not be served inline", name)
		}
	}
}
