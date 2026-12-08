-- +goose Up
-- Meet: participants removed by a host stay out until the room closes, and a tracks recording
-- records when it was stopped so the worker can tell a lost egress webhook from a slow one.
-- Both changes are a new table or a nullable column: no existing row is rewritten.

CREATE TABLE meeting_removed_participants (
    meeting_id UUID NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    identity   TEXT NOT NULL, -- LiveKit identity: a user id or guest-<rand>
    removed_by UUID REFERENCES mail_users(id) ON DELETE SET NULL,
    removed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (meeting_id, identity)
);

-- Set when the recording is stopped (by hand, by the room closing, or by the worker sweep).
ALTER TABLE recordings ADD COLUMN stopped_at TIMESTAMPTZ;

CREATE INDEX idx_recordings_tracks_open ON recordings(started_at)
    WHERE mode = 'tracks' AND status = 'recording';

-- +goose Down
DROP INDEX IF EXISTS idx_recordings_tracks_open;
ALTER TABLE recordings DROP COLUMN IF EXISTS stopped_at;
DROP TABLE IF EXISTS meeting_removed_participants;
