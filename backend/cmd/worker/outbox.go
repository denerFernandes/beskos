package main

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/beskosorg/beskos/backend/internal/db"
	"github.com/beskosorg/beskos/backend/internal/httpapi"
	"github.com/beskosorg/beskos/backend/internal/mailbox"
	"github.com/beskosorg/beskos/backend/internal/secretbox"
)

// outboxDeps is what the send loop needs: the database, the box that opens the owners' stored
// credentials, Stalwart, the push keys for the failure notice, and the API's own send decision
// (gate) so the account gate and the daily limit are decided in exactly one place.
type outboxDeps struct {
	q           *db.Queries
	box         *secretbox.Box
	stalwartURL string
	vapid       vapidKeys
	gate        *httpapi.Server
}

// outboxLoop sends the outbox EVENT-DRIVEN: it sleeps until the next due row (or until a NOTIFY on
// 'outbox_new', which the API fires when it enqueues), sweeps due rows, then sleeps again. No
// constant polling — email goes out almost right after the "undo" window closes. The 60s cap is a
// safety net in case a NOTIFY is missed or the LISTEN connection drops. A row that failed is held
// back by its retry backoff (next_attempt_at), so it never makes the loop spin.
func outboxLoop(pool *pgxpool.Pool, d outboxDeps) {
	ctx := context.Background()
	const safetyCap = 60 * time.Second
	streak := newFailStreak("outbox")

	// Dedicated connection for LISTEN. If it fails, we carry on with just the timer (degrades to
	// slow 60s polling instead of stopping sending).
	notify := make(chan struct{}, 1)
	if lc, err := pool.Acquire(ctx); err != nil {
		log.Printf("outbox: LISTEN unavailable (%v); falling back to the timer", err)
	} else if _, err := lc.Exec(ctx, "LISTEN outbox_new"); err != nil {
		log.Printf("outbox: LISTEN failed (%v); using timer only", err)
		lc.Release()
	} else {
		go func() {
			defer lc.Release()
			for {
				if _, err := lc.Conn().WaitForNotification(ctx); err != nil {
					log.Printf("outbox: WaitForNotification ended (%v); timer only from here on", err)
					return
				}
				select {
				case notify <- struct{}{}:
				default: // a signal is already pending
				}
			}
		}()
	}

	for {
		scanOutbox(ctx, d, streak)

		wait := safetyCap
		if next, err := d.q.NextOutboxDue(ctx); err == nil {
			// Something is queued: sleep until then (100ms floor so it does not spin idle), capped.
			dur := time.Until(next)
			if dur < 100*time.Millisecond {
				dur = 100 * time.Millisecond
			}
			if dur < wait {
				wait = dur
			}
		}
		// err != nil usually = MIN(...) NULL (empty queue): sleep the cap waiting for NOTIFY.

		t := time.NewTimer(wait)
		select {
		case <-t.C:
		case <-notify:
			t.Stop()
		}
	}
}

// scanOutbox submits the outbox emails that are due (undo-send and scheduled ones) through the
// owner's stored JMAP credential. Idempotent by status: only touches 'pending'.
func scanOutbox(ctx context.Context, d outboxDeps, streak *failStreak) {
	rows, err := d.q.DueOutbox(ctx)
	if err != nil {
		log.Printf("outbox-scan: query failed: %v", err)
		return
	}
	sent := 0
	for _, o := range rows {
		// The account gate and the plan's daily limit, re-checked at the actual send: both were
		// checked on creation, but either can change between scheduling and delivery. A refusal is
		// a decision, not a fault, so it fails the row at once and does not count toward the streak.
		if code, ok := d.gate.SendRefusal(ctx, o.TenantID, len(o.Rcpts)); !ok {
			log.Printf("outbox-scan: %s refused (%s), marking failed", o.ID, code)
			failOutbox(ctx, d, o, code)
			continue
		}
		if f, err := submitOutbox(ctx, d, o); err != nil {
			streak.failed(f.reason, err)
			if giveUp(int(o.Attempts), f) {
				log.Printf("outbox-scan: %s failed for good after %d tries (%s): %v", o.ID, o.Attempts+1, f.reason, err)
				failOutbox(ctx, d, o, f.reason)
				continue
			}
			delay := retryDelay(int(o.Attempts) + 1)
			log.Printf("outbox-scan: %s try %d failed (%s), retrying in %s: %v", o.ID, o.Attempts+1, f.reason, delay, err)
			if rerr := d.q.RetryOutboxLater(ctx, db.RetryOutboxLaterParams{
				ID: o.ID, FailReason: f.reason, NextAttemptAt: pgtype.Timestamptz{Time: time.Now().Add(delay), Valid: true},
			}); rerr != nil {
				log.Printf("outbox-scan: cannot schedule retry for %s: %v", o.ID, rerr)
			}
			continue
		}
		streak.succeeded()
		if err := d.q.MarkOutboxSent(ctx, o.ID); err != nil {
			log.Printf("outbox-scan: %s sent but not marked sent: %v", o.ID, err)
		}
		// Metering (tenant_mail_sent): counts recipients on the ACTUAL send (how SES bills).
		_ = d.q.IncrementMailSent(ctx, db.IncrementMailSentParams{TenantID: o.TenantID, N: int32(len(o.Rcpts))})
		sent++
	}
	if sent > 0 {
		log.Printf("outbox-scan: sent %d email(s)", sent)
	}
}

// submitOutbox makes one try at sending a row. On failure it says why and whether to retry.
func submitOutbox(ctx context.Context, d outboxDeps, o db.DueOutboxRow) (failure, error) {
	basic, err := d.box.Decrypt(o.JmapCred)
	if err == nil && basic == "" {
		err = errNoCredential
	}
	if err != nil {
		// Signing in again rewrites the credential, so this is worth a few more tries.
		return failure{reason: reasonCredential, transient: true}, err
	}
	if err := mailbox.NewUserClient(d.stalwartURL, basic).SubmitEmail(ctx, o.EmailID, o.IdentityID, o.FromEmail, o.Rcpts); err != nil {
		return classifySubmitError(err), err
	}
	return failure{}, nil
}

// failOutbox ends a row as failed and tells its owner, with a link to the draft, which is still in
// Drafts. A row canceled meanwhile is left alone and nobody is told.
func failOutbox(ctx context.Context, d outboxDeps, o db.DueOutboxRow, reason string) {
	n, err := d.q.MarkOutboxFailed(ctx, db.MarkOutboxFailedParams{ID: o.ID, FailReason: reason})
	if err != nil {
		log.Printf("outbox-scan: cannot mark %s failed: %v", o.ID, err)
		return
	}
	if n == 0 {
		return
	}
	subject := o.Subject
	if subject == "" {
		subject = "—"
	}
	link := "/mail/mail/drafts/" + o.EmailID
	title := "Not sent: " + subject
	body := "The message was not sent (" + reason + "). It is still in Drafts."
	notifyOwner(ctx, d.q, d.vapid, o.TenantID, o.UserID, "outbox_failed", title, body, link,
		map[string]string{"subject": subject, "reason": reason})
}

// scanSnoozes returns to the Inbox the emails whose snooze deadline has passed, through each
// owner's stored JMAP credential. A failed wake-up is retried with backoff and, after maxAttempts,
// given up with a notice to the owner: the message stays in the Snoozed folder.
func scanSnoozes(ctx context.Context, q *db.Queries, box *secretbox.Box, stalwartURL string, v vapidKeys, streak *failStreak) {
	rows, err := q.DueSnoozes(ctx)
	if err != nil {
		log.Printf("snooze-scan: query failed: %v", err)
		return
	}
	woke := 0
	for _, s := range rows {
		f, err := wakeSnooze(ctx, box, stalwartURL, s)
		if err == nil {
			streak.succeeded()
			if merr := q.MarkSnoozeDone(ctx, s.ID); merr != nil {
				log.Printf("snooze-scan: %s woke but not marked done: %v", s.ID, merr)
			}
			woke++
			continue
		}
		streak.failed(f.reason, err)
		if giveUp(int(s.Attempts), f) {
			log.Printf("snooze-scan: %s failed for good after %d tries (%s): %v", s.ID, s.Attempts+1, f.reason, err)
			if merr := q.MarkSnoozeFailed(ctx, db.MarkSnoozeFailedParams{ID: s.ID, FailReason: f.reason}); merr != nil {
				log.Printf("snooze-scan: cannot mark %s failed: %v", s.ID, merr)
				continue
			}
			notifyOwner(ctx, q, v, s.TenantID, s.MailUserID, "snooze_failed",
				"A snoozed message was not returned to the Inbox", "It remains in the Snoozed folder.", "/mail/mail", nil)
			continue
		}
		delay := retryDelay(int(s.Attempts) + 1)
		log.Printf("snooze-scan: %s try %d failed (%s), retrying in %s: %v", s.ID, s.Attempts+1, f.reason, delay, err)
		if rerr := q.RetrySnoozeLater(ctx, db.RetrySnoozeLaterParams{
			ID: s.ID, FailReason: f.reason, NextAttemptAt: pgtype.Timestamptz{Time: time.Now().Add(delay), Valid: true},
		}); rerr != nil {
			log.Printf("snooze-scan: cannot schedule retry for %s: %v", s.ID, rerr)
		}
	}
	if woke > 0 {
		log.Printf("snooze-scan: woke %d email(s)", woke)
	}
}

// wakeSnooze makes one try at returning a snoozed message to the Inbox.
func wakeSnooze(ctx context.Context, box *secretbox.Box, stalwartURL string, s db.DueSnoozesRow) (failure, error) {
	basic, err := box.Decrypt(s.JmapCred)
	if err == nil && basic == "" {
		err = errNoCredential
	}
	if err != nil {
		return failure{reason: snoozeCredential, transient: true}, err
	}
	if err := mailbox.NewUserClient(stalwartURL, basic).MoveToInbox(ctx, s.EmailID); err != nil {
		return classifyWakeError(err), err
	}
	return failure{}, nil
}

// notifyOwner writes a bell notification and mirrors it as a Web Push. title/body are the English
// fallback; the webmail translates kind + args via server.notif.<kind>.
func notifyOwner(ctx context.Context, q *db.Queries, v vapidKeys, tenantID, userID uuid.UUID, kind, title, body, link string, args map[string]string) {
	raw := json.RawMessage("{}")
	if len(args) > 0 {
		if b, err := json.Marshal(args); err == nil {
			raw = b
		}
	}
	if _, err := q.CreateNotification(ctx, db.CreateNotificationParams{
		TenantID: tenantID, UserID: userID, Kind: kind, Title: title, Body: body, Link: link,
		MeetingID: pgtype.UUID{}, Args: raw,
	}); err != nil {
		log.Printf("%s: notify %s failed: %v", kind, userID, err)
	}
	sendPushToUser(ctx, q, v, userID, map[string]string{"kind": kind, "title": title, "body": body, "link": link})
}
