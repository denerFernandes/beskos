-- +goose Up
-- Chat: per-member star, persisted mentions, structured forwards, and scheduled messages that
-- carry a reply target, attachments and mentions like a live send. Every change is either a new
-- table, a nullable column, or a column with a constant default: none rewrites existing rows.

ALTER TABLE channel_members ADD COLUMN starred BOOLEAN NOT NULL DEFAULT false;

-- mentions_all: the message called @channel or @here (stored once, not fanned out per member).
-- forwarded_from: {author_name, channel_name, channel_id, message_id} of the original; NULL when
-- the message is not a forward.
ALTER TABLE messages
    ADD COLUMN mentions_all BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN forwarded_from JSONB;

-- Direct mentions: one row per mentioned channel member, written when the message is posted.
CREATE TABLE message_mentions (
    message_id UUID NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES mail_users(id) ON DELETE CASCADE,
    tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, user_id)
);
CREATE INDEX idx_message_mentions_user ON message_mentions(user_id);

ALTER TABLE scheduled_messages
    ADD COLUMN parent_id UUID REFERENCES messages(id) ON DELETE CASCADE,
    ADD COLUMN attachments JSONB NOT NULL DEFAULT '[]',
    ADD COLUMN mentions UUID[] NOT NULL DEFAULT '{}';

-- Supports the case-insensitive name check on create and rename. Not unique: existing tenants may
-- already hold duplicates, and the rule is enforced by the handlers.
CREATE INDEX idx_channels_tenant_lower_name ON channels(tenant_id, lower(name))
    WHERE kind <> 'dm' AND archived_at IS NULL;

-- +goose Down
DROP INDEX IF EXISTS idx_channels_tenant_lower_name;
ALTER TABLE scheduled_messages DROP COLUMN mentions, DROP COLUMN attachments, DROP COLUMN parent_id;
DROP TABLE IF EXISTS message_mentions;
ALTER TABLE messages DROP COLUMN forwarded_from, DROP COLUMN mentions_all;
ALTER TABLE channel_members DROP COLUMN starred;
