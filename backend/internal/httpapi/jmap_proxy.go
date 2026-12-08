package httpapi

import (
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
)

// The JMAP proxy forwards /jmap/*, /auth/*, /.well-known/* to Stalwart. It BROKERS the
// credential: the browser authenticates with the SESSION (cookie/bearer/?access_token) and the
// proxy INJECTS the mailbox's Basic credential (stored encrypted in mail_users.jmap_cred) into
// the request on its way to Stalwart. This way the mailbox password never lives in the browser.
// It must ALWAYS sit in the JMAP path (web and native app) — the deploy routes /jmap to OUR API,
// never directly to Stalwart.
//
// SSE streaming (/jmap/eventsource) needs immediate flushing, so FlushInterval is -1.
func (s *Server) newJMAPProxy() http.Handler {
	target, err := url.Parse(s.sw.BaseURL())
	if err != nil {
		log.Fatalf("jmap proxy: invalid Stalwart URL %q: %v", s.sw.BaseURL(), err)
	}
	return &httputil.ReverseProxy{
		FlushInterval: -1, // real-time flush (required for the SSE eventsource)
		Rewrite: func(pr *httputil.ProxyRequest) {
			// SetURL also sends the upstream Host: Stalwart routes by Host, not by the public name.
			pr.SetURL(target)
			// Keep the client chain as before: the incoming X-Forwarded-For plus this hop, and no
			// X-Forwarded-Host/Proto, which Stalwart never received and could build URLs from.
			pr.Out.Header["X-Forwarded-For"] = pr.In.Header["X-Forwarded-For"]
			pr.SetXForwarded()
			pr.Out.Header.Del("X-Forwarded-Host")
			pr.Out.Header.Del("X-Forwarded-Proto")
		},
	}
}

// mountJMAPProxy wires the JMAP proxy (with credential brokering) into the webmail routes. Always
// mounted — brokering requires the proxy to sit in the path for both the web and the native app.
func (s *Server) mountJMAPProxy(r interface {
	Handle(pattern string, h http.Handler)
}) {
	// guard (CSRF, upgrades, paths) → broker (auth) → plan's sending quota (EmailSubmission/set)
	// → proxy to Stalwart. The guard runs first: the broker overwrites Authorization, which the
	// CSRF rule reads.
	p := s.jmapRequestGuard(s.jmapBrokerAuth(s.jmapMailQuota(s.newJMAPProxy())))
	r.Handle("/jmap/*", p)
	r.Handle("/auth/*", p)
	r.Handle("/.well-known/*", p)
}

// jmapBrokerAuth authenticates the user's session and injects the mailbox's Basic credential into
// the request before forwarding it to Stalwart. The browser sends only the session
// (cookie/bearer/?access_token); never the mailbox credential. No valid session or no stored
// credential -> 401 (forces login/re-login).
func (s *Server) jmapBrokerAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok := sessionToken(r)
		if tok == "" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		row, err := s.q.GetWebmailSession(r.Context(), tok)
		if err != nil {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		// The password is still the one an administrator chose: no mail until the person sets their
		// own. The session resource stays reachable: sign-in reads it to learn the account id, and
		// refusing it would keep the person from ever reaching the change screen.
		if row.MailUser.MustChangePassword && !(r.Method == http.MethodGet && r.URL.Path == "/jmap/session") {
			writeErr(w, http.StatusForbidden, "auth.password_change_required")
			return
		}
		cred, ok := s.decryptCred(row.MailUser.JmapCred)
		if !ok {
			// Panel-only account (no mailbox) or a session predating brokering: no credential to inject.
			http.Error(w, "no mailbox credential", http.StatusUnauthorized)
			return
		}
		// Replaces any client Authorization with the mailbox's credential (server-to-server).
		r.Header.Set("Authorization", "Basic "+cred)
		// Injects the user into the context: the sending-quota middleware (mail_quota.go) needs
		// the tenant to apply the plan's daily limit.
		next.ServeHTTP(w, r.WithContext(withMailUser(r.Context(), row.MailUser)))
	})
}

// jmapRequestGuard applies the rules that have to hold before the session is even looked at:
//
//   - CSRF. The proxy sits outside the /api group and its csrfGuard, and the session cookie is
//     SameSite=None when COOKIE_SECURE is on (the desktop app needs it), so a third-party page
//     could otherwise POST a no-preflight text/plain body here and have the mailbox credential
//     injected. Same rule as csrfGuard, narrowed to a Bearer: any method other than GET/HEAD/OPTIONS
//     needs X-Mailin-Client or an "Authorization: Bearer" session (the native app, not ambient).
//     GET stays open because <img>, <a href> downloads and the event stream cannot set headers,
//     and a GET changes nothing.
//   - No protocol upgrades. JMAP over WebSocket (/jmap/ws) would carry submissions the quota
//     middleware never sees, and no client of ours uses it.
//   - Canonical paths only. A path with dot segments, doubled or encoded slashes, or backslashes
//     could be normalised by the mail server into an endpoint other than the one the quota
//     middleware classified.
func (s *Server) jmapRequestGuard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Upgrade") != "" {
			writeErr(w, http.StatusForbidden, "jmap.upgrade_refused")
			return
		}
		if !canonicalPath(r.URL) {
			writeErr(w, http.StatusBadRequest, "request.invalid_path")
			return
		}
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
		default:
			bearer := strings.HasPrefix(r.Header.Get("Authorization"), "Bearer ")
			if !bearer && r.Header.Get("X-Mailin-Client") == "" {
				writeErr(w, http.StatusForbidden, "csrf.blocked")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// canonicalPath reports whether u's path is already in clean form: no "." or ".." segments, no
// "//", no backslash, and no percent-encoded dot, slash or backslash.
func canonicalPath(u *url.URL) bool {
	p := u.Path
	if p == "" || strings.ContainsRune(p, '\\') {
		return false
	}
	esc := strings.ToLower(u.EscapedPath())
	for _, enc := range []string{"%2e", "%2f", "%5c"} {
		if strings.Contains(esc, enc) {
			return false
		}
	}
	clean := path.Clean(p)
	if strings.HasSuffix(p, "/") && clean != "/" {
		clean += "/"
	}
	return clean == p
}
