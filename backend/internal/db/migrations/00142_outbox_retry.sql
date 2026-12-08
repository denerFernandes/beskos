-- +goose Up
-- Retry bookkeeping for the two worker loops that act on a person's mailbox later: the send outbox
-- and the snooze wake-up.
--
-- attempts counts the failed tries. next_attempt_at holds a row back after a transient failure, so
-- the worker waits out the backoff instead of retrying it on every pass; NULL means "due at its own
-- time" (send_at / wake_at). fail_reason is a stable code: for the outbox it is the error_code the
-- person is shown (server.<code>), set on the last failed try and kept when the row ends 'failed'.
ALTER TABLE outbox_emails
    ADD COLUMN attempts        INT NOT NULL DEFAULT 0,
    ADD COLUMN next_attempt_at TIMESTAMPTZ,
    ADD COLUMN fail_reason     TEXT NOT NULL DEFAULT '';
-- Opening a scheduled draft for editing cancels its send: looked up by the draft's JMAP id.
CREATE INDEX idx_outbox_user_email ON outbox_emails(user_id, email_id) WHERE status = 'pending';

ALTER TABLE snoozed_emails
    ADD COLUMN attempts        INT NOT NULL DEFAULT 0,
    ADD COLUMN next_attempt_at TIMESTAMPTZ,
    ADD COLUMN fail_reason     TEXT NOT NULL DEFAULT '';

-- +goose Down
DROP INDEX IF EXISTS idx_outbox_user_email;
ALTER TABLE outbox_emails
    DROP COLUMN IF EXISTS attempts,
    DROP COLUMN IF EXISTS next_attempt_at,
    DROP COLUMN IF EXISTS fail_reason;
ALTER TABLE snoozed_emails
    DROP COLUMN IF EXISTS attempts,
    DROP COLUMN IF EXISTS next_attempt_at,
    DROP COLUMN IF EXISTS fail_reason;
