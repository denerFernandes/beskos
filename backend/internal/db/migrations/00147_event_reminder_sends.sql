-- +goose Up
-- Calendar reminders are recorded per recipient and per occurrence, so every occurrence of a
-- recurring event is reminded and invitees are reminded as well as the owner. A new table only:
-- no existing row is rewritten.

CREATE TABLE event_reminder_sends (
    event_id  UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id   UUID NOT NULL REFERENCES mail_users(id) ON DELETE CASCADE,
    occurs_at TIMESTAMPTZ NOT NULL, -- start of the reminded occurrence
    sent_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (event_id, user_id, occurs_at)
);
CREATE INDEX idx_event_reminder_sends_occurs ON event_reminder_sends(occurs_at);

-- +goose Down
DROP TABLE event_reminder_sends;
