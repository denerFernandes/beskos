-- +goose Up
-- People whose access to a note the owner removed. Automatic sharing (a meeting's note is shared
-- with every participant of the meeting) skips anyone listed here, so a removed participant stays
-- removed. Sharing the note with that person again by hand deletes the row.
CREATE TABLE note_grant_revocations (
    tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    note_id    UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES mail_users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (note_id, user_id)
);

-- +goose Down
DROP TABLE note_grant_revocations;
