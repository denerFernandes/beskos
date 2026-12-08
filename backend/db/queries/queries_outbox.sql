-- Server-side send outbox (undo-send + scheduled) and email snooze: the two worker loops that act
-- on a person's mailbox later, with their retry bookkeeping (see cmd/worker/outbox.go).

-- name: CreateSnooze :one
INSERT INTO snoozed_emails (tenant_id, mail_user_id, email_id, wake_at) VALUES ($1, $2, $3, $4) RETURNING *;

-- name: DueSnoozes :many
-- Snoozes that are due (wake_at has passed), not yet processed and not held back by a retry
-- backoff, with the owner's encrypted JMAP credential so the worker can move the message back to
-- the Inbox.
SELECT s.id, s.tenant_id, s.mail_user_id, s.email_id, s.attempts, u.jmap_cred FROM snoozed_emails s
JOIN mail_users u ON u.id = s.mail_user_id
WHERE NOT s.done AND s.wake_at <= now() AND (s.next_attempt_at IS NULL OR s.next_attempt_at <= now())
ORDER BY s.wake_at LIMIT 200;

-- name: MarkSnoozeDone :exec
UPDATE snoozed_emails SET done = true WHERE id = $1;

-- name: RetrySnoozeLater :exec
-- A transient wake-up failure: counts the try and holds the row back until next_attempt_at.
UPDATE snoozed_emails SET attempts = attempts + 1, next_attempt_at = @next_attempt_at, fail_reason = @fail_reason
WHERE id = @id AND NOT done;

-- name: MarkSnoozeFailed :exec
-- The wake-up gave up for good: the row leaves the queue with the reason; the message stays in Snoozed.
UPDATE snoozed_emails SET done = true, attempts = attempts + 1, fail_reason = @fail_reason
WHERE id = @id AND NOT done;

-- name: CreateOutbox :one
INSERT INTO outbox_emails (tenant_id, user_id, email_id, identity_id, from_email, rcpts, subject, send_at)
VALUES (@tenant_id, @user_id, @email_id, @identity_id, @from_email, @rcpts, @subject, @send_at)
RETURNING *;

-- name: ListOutbox :many
-- Owner's emails still to be sent (scheduled), plus the recent ones that failed for good, for the
-- management UI: a failed send has to be visible somewhere other than a log. Ordered by send time.
SELECT id, email_id, from_email, rcpts, subject, send_at, status, attempts, fail_reason, created_at
FROM outbox_emails
WHERE user_id = @user_id AND tenant_id = @tenant_id
  AND (status = 'pending' OR (status = 'failed' AND created_at > now() - interval '14 days'))
ORDER BY send_at;

-- name: CancelOutbox :execrows
-- Cancels a pending send owned by the user (undo or "cancel scheduled"). Only affects pending ones (idempotent).
UPDATE outbox_emails SET status = 'canceled'
WHERE id = @id AND user_id = @user_id AND tenant_id = @tenant_id AND status = 'pending';

-- name: DismissFailedOutbox :execrows
-- Removes a failed send from the management list (the draft itself stays in Drafts).
UPDATE outbox_emails SET status = 'dismissed'
WHERE id = @id AND user_id = @user_id AND tenant_id = @tenant_id AND status = 'failed';

-- name: CancelOutboxForDraft :execrows
-- Opening a scheduled draft for editing cancels its send: the composer's autosave replaces the
-- draft under a new id, so the row would otherwise point at nothing.
UPDATE outbox_emails SET status = 'canceled'
WHERE email_id = @email_id AND user_id = @user_id AND tenant_id = @tenant_id AND status = 'pending';

-- name: DueOutbox :many
-- Sends that are due (send_at has passed), still pending and not held back by a retry backoff,
-- with the owner's encrypted JMAP credential for the worker to submit (EmailSubmission/set). The
-- limit protects the tick from a giant queue.
SELECT o.id, o.tenant_id, o.user_id, o.email_id, o.identity_id, o.from_email, o.rcpts, o.subject, o.attempts, u.jmap_cred
FROM outbox_emails o
JOIN mail_users u ON u.id = o.user_id
WHERE o.status = 'pending' AND o.send_at <= now() AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now())
ORDER BY o.send_at LIMIT 200;

-- name: MarkOutboxSent :exec
UPDATE outbox_emails SET status = 'sent' WHERE id = $1;

-- name: RetryOutboxLater :exec
-- A transient send failure: counts the try and holds the row back until next_attempt_at.
UPDATE outbox_emails SET attempts = attempts + 1, next_attempt_at = @next_attempt_at, fail_reason = @fail_reason
WHERE id = @id AND status = 'pending';

-- name: MarkOutboxFailed :execrows
-- The send gave up for good, with the error_code the person is shown. Only a pending row moves,
-- so a send canceled meanwhile is not reported as failed.
UPDATE outbox_emails SET status = 'failed', attempts = attempts + 1, fail_reason = @fail_reason
WHERE id = @id AND status = 'pending';

-- name: NextOutboxDue :one
-- The nearest moment a pending row becomes due — its send_at, or later when a retry backoff holds
-- it back. The worker sleeps exactly until then (no polling). NULL if there is nothing queued.
SELECT MIN(GREATEST(send_at, COALESCE(next_attempt_at, send_at)))::timestamptz AS next_at
FROM outbox_emails WHERE status = 'pending';

-- name: NotifyOutbox :exec
-- Wakes up the send worker: the API calls this when queuing an email (undo-send/scheduled).
SELECT pg_notify('outbox_new', '');
