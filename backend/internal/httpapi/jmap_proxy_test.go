package httpapi

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/beskosorg/beskos/backend/internal/billing"
	"github.com/beskosorg/beskos/backend/internal/edition"
	"github.com/beskosorg/beskos/backend/internal/stalwart"
)

// The proxy must reach Stalwart under Stalwart's own Host, keep the path and query, carry the
// client chain in X-Forwarded-For, and add no X-Forwarded-Host/Proto.
func TestJMAPProxyForwardsToStalwart(t *testing.T) {
	var got *http.Request
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Clone(r.Context())
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()

	srv := NewServer(nil, stalwart.New(upstream.URL, "", ""), nil, nil, nil,
		billing.ManualProvider{}, billing.Settings{}, edition.CommunityCapabilities())
	r := httptest.NewRequest(http.MethodGet, "https://app.example.com/jmap/session?x=1", nil)
	r.RemoteAddr = "203.0.113.7:5000"
	r.Header.Set("X-Forwarded-For", "198.51.100.1")
	w := httptest.NewRecorder()

	srv.newJMAPProxy().ServeHTTP(w, r)

	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", w.Code, http.StatusNoContent)
	}
	u, _ := url.Parse(upstream.URL)
	if got.Host != u.Host {
		t.Errorf("Host = %q, want %q", got.Host, u.Host)
	}
	if got.URL.Path != "/jmap/session" || got.URL.RawQuery != "x=1" {
		t.Errorf("URL = %s, want /jmap/session?x=1", got.URL)
	}
	if xff := got.Header.Get("X-Forwarded-For"); xff != "198.51.100.1, 203.0.113.7" {
		t.Errorf("X-Forwarded-For = %q", xff)
	}
	for _, h := range []string{"X-Forwarded-Host", "X-Forwarded-Proto"} {
		if v := got.Header.Get(h); v != "" {
			t.Errorf("%s = %q, want empty", h, v)
		}
	}
}

// The guard in front of the proxy: CSRF on state-changing requests (the session cookie is
// SameSite=None for the desktop app), no WebSocket upgrades (unmetered), no paths the mail server
// could normalise into another endpoint.
func TestJMAPRequestGuard(t *testing.T) {
	cases := []struct {
		name, method, path string
		headers            map[string]string
		want               int
	}{
		{"cross-site text/plain POST with the cookie", http.MethodPost, "/jmap/", map[string]string{"Content-Type": "text/plain"}, http.StatusForbidden},
		{"cookie POST to upload without the header", http.MethodPost, "/jmap/upload/a1/", nil, http.StatusForbidden},
		{"Basic is not the native app's session", http.MethodPost, "/jmap/", map[string]string{"Authorization": "Basic eDp5"}, http.StatusForbidden},
		{"PUT without the header", http.MethodPut, "/jmap/", nil, http.StatusForbidden},
		{"webmail POST with the header", http.MethodPost, "/jmap/", map[string]string{"X-Mailin-Client": "1"}, http.StatusTeapot},
		{"native app POST with a bearer", http.MethodPost, "/jmap/", map[string]string{"Authorization": "Bearer tok"}, http.StatusTeapot},
		{"GET download needs no header", http.MethodGet, "/jmap/download/a1/b1/x.png", nil, http.StatusTeapot},
		{"GET eventsource needs no header", http.MethodGet, "/jmap/eventsource", nil, http.StatusTeapot},
		{"HEAD needs no header", http.MethodHead, "/jmap/session", nil, http.StatusTeapot},
		{"WebSocket upgrade refused", http.MethodGet, "/jmap/ws", map[string]string{"Connection": "Upgrade", "Upgrade": "websocket"}, http.StatusForbidden},
		{"upgrade on any path refused", http.MethodGet, "/jmap/session", map[string]string{"Upgrade": "h2c"}, http.StatusForbidden},
		{"dot segment", http.MethodPost, "/auth/../jmap/", map[string]string{"X-Mailin-Client": "1"}, http.StatusBadRequest},
		{"double slash", http.MethodPost, "/jmap//upload/a1/", map[string]string{"X-Mailin-Client": "1"}, http.StatusBadRequest},
		{"encoded slash", http.MethodPost, "/jmap/upload/a1%2F..%2F/", map[string]string{"X-Mailin-Client": "1"}, http.StatusBadRequest},
		{"encoded dot", http.MethodPost, "/jmap/upload/%2e%2e/", map[string]string{"X-Mailin-Client": "1"}, http.StatusBadRequest},
		{"backslash", http.MethodPost, "/jmap/upload/a1\\..\\", map[string]string{"X-Mailin-Client": "1"}, http.StatusBadRequest},
	}
	srv := &Server{}
	h := srv.jmapRequestGuard(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))
	for _, c := range cases {
		r := httptest.NewRequest(c.method, "https://app.example.com"+c.path, nil)
		r.AddCookie(&http.Cookie{Name: "wm_session", Value: "s"})
		for k, v := range c.headers {
			r.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("%s: status = %d, want %d (%s)", c.name, w.Code, c.want, w.Body.String())
		}
	}
}
