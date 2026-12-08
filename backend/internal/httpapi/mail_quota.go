package httpapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/beskosorg/beskos/backend/internal/db"
)

// Daily send limit per plan, plus metering (tenant_mail_sent). Counts RECIPIENTS (the way SES
// bills). Three send paths go through here: outbox (creation + worker), the assistant
// (SendEmail), and direct JMAP EmailSubmission/set (intercepted in the proxy).

// mailSendAllowed reports whether the tenant can still send to n recipients today. Limit 0 = no
// cap. A read error does NOT block (fail-open: a commercial quota, not a security barrier — the
// same rationale as the AI quota).
func (s *Server) mailSendAllowed(ctx context.Context, tenantID uuid.UUID, n int) bool {
	limit := s.tenantPlanByID(ctx, tenantID).MaxDailySend
	if limit <= 0 {
		return true
	}
	sent, err := s.q.MailSentToday(ctx, tenantID)
	if err != nil {
		log.Printf("mail quota: count: %v", err)
		return true
	}
	return int(sent)+n <= limit
}

// recordMailSent adds n recipients to today's counter (best-effort).
func (s *Server) recordMailSent(ctx context.Context, tenantID uuid.UUID, n int) {
	if n <= 0 {
		return
	}
	if err := s.q.IncrementMailSent(ctx, db.IncrementMailSentParams{TenantID: tenantID, N: int32(n)}); err != nil {
		log.Printf("mail quota: increment: %v", err)
	}
}

// jmapMailQuota meters JMAP API POSTs: a request with EmailSubmission/set above the daily limit
// gets a 429 before reaching the mail server; below it, it counts and proceeds. The count is
// optimistic (recorded on entry; a submission the server rejects still counts) -- an accepted and
// documented approximation.
//
// Every POST to /jmap/ other than a blob upload is treated as a JMAP API call, whatever path or
// Content-Type it claims: it must declare application/json (415 otherwise) and decode without
// ambiguity (400 otherwise), so a body the quota cannot read never reaches the server.
func (s *Server) jmapMailQuota(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || !strings.HasPrefix(r.URL.Path, "/jmap/") || isJMAPUpload(r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		if mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || mt != "application/json" {
			writeErr(w, http.StatusUnsupportedMediaType, "request.invalid_json")
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, maxJMAPRequest+1))
		if err != nil || len(body) > maxJMAPRequest {
			writeErr(w, http.StatusBadRequest, "request.invalid_json")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
		n, err := jmapSubmissionRcpts(body)
		switch {
		case errors.Is(err, errEnvelopeRequired):
			writeErr(w, http.StatusBadRequest, "mail.envelope_required")
			return
		case err != nil:
			writeErr(w, http.StatusBadRequest, "request.invalid_json")
			return
		}
		if n > 0 && !s.allowJMAPSend(w, r, n) {
			return
		}
		next.ServeHTTP(w, r)
	})
}

// maxJMAPRequest caps the body the quota reads. Above it the request is refused rather than
// forwarded with an unread tail.
const maxJMAPRequest = 16 << 20

// sendRefusal is the one check every send path must make before submitting n recipients for a
// tenant: the account gate first, then the plan's daily quota. It returns the HTTP status and
// error_code to answer with, or ok=true when sending may proceed. It records nothing: the caller
// calls recordMailSent once the send is accepted.
//
// The account gate goes BEFORE the daily quota: an organisation whose trial ran out is not over
// its limit, and telling them so would send them looking for the wrong thing.
func (s *Server) sendRefusal(ctx context.Context, tenantID uuid.UUID, n int) (status int, code string, ok bool) {
	if s.accountState(ctx, tenantID).Blocked() {
		return http.StatusPaymentRequired, "account.sending_blocked", false
	}
	if !s.mailSendAllowed(ctx, tenantID, n) {
		return http.StatusTooManyRequests, "mail.daily_limit_reached", false
	}
	return 0, "", true
}

// allowJMAPSend applies sendRefusal to a proxied submission of n recipients and records them,
// writing the error response and returning false when sending is refused.
func (s *Server) allowJMAPSend(w http.ResponseWriter, r *http.Request, n int) bool {
	mu := mailUserFrom(r.Context())
	if status, code, ok := s.sendRefusal(r.Context(), mu.TenantID, n); !ok {
		writeErr(w, status, code)
		return false
	}
	s.recordMailSent(r.Context(), mu.TenantID, n)
	return true
}

// isJMAPUpload reports whether path is the blob upload endpoint, /jmap/upload/{accountId}/. The
// account id is matched to a plain token so no other path can pass itself off as an upload.
func isJMAPUpload(path string) bool {
	id, ok := strings.CutPrefix(path, "/jmap/upload/")
	if !ok {
		return false
	}
	id = strings.TrimSuffix(id, "/")
	if id == "" {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}
