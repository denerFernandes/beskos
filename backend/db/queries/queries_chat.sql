-- Team chat: channels, membership, messages, reactions, attachments, channel extras,
-- scheduled messages and incoming webhooks.

-- name: CreateChannel :one
INSERT INTO channels (tenant_id, kind, name, topic, dm_key, created_by)
VALUES ($1, $2, $3, $4, $5, $6) RETURNING *;

-- name: GetChannel :one
SELECT * FROM channels WHERE id = $1 AND tenant_id = $2;

-- name: GetGeneralChannel :one
SELECT * FROM channels WHERE tenant_id = $1 AND is_general;

-- name: CreateGeneralChannel :one
-- Tenant's default channel. The partial index guarantees only one per tenant; in a race, the
-- second INSERT returns no row and the caller reads back whatever ended up there.
INSERT INTO channels (tenant_id, kind, name, topic, dm_key, created_by, is_general)
VALUES ($1, 'public', $2, '', '', $3, true)
ON CONFLICT DO NOTHING
RETURNING *;

-- name: GetDMByKey :one
SELECT * FROM channels WHERE tenant_id = $1 AND kind = 'dm' AND dm_key = $2;

-- name: ListChannelsForUser :many
SELECT c.id, c.tenant_id, c.kind, c.name, c.topic, c.dm_key, c.created_by, c.created_at,
       c.listed, c.add_policy, c.is_general, cm.role, cm.notif_pref, cm.last_read_at, cm.starred,
       -- Unread counts top-level messages only (thread replies live in the thread). A bot row
       -- carries its creator's user_id, but nobody wrote it by hand: it counts for everyone.
       (SELECT count(*) FROM messages m
          WHERE m.channel_id = c.id AND m.created_at > cm.last_read_at AND m.parent_id IS NULL
            AND (m.user_id <> $1 OR m.bot_name <> '') AND m.deleted_at IS NULL) AS unread,
       -- Unread messages, replies included, that mention the member directly or via @channel/@here.
       (SELECT count(*) FROM messages m
          WHERE m.channel_id = c.id AND m.created_at > cm.last_read_at
            AND m.user_id <> $1 AND m.deleted_at IS NULL
            AND (m.mentions_all OR EXISTS (
                SELECT 1 FROM message_mentions mm WHERE mm.message_id = m.id AND mm.user_id = $1))) AS mention_count,
       -- Newest message, top-level or reply; NULL for a channel without messages.
       (SELECT max(m.created_at) FROM messages m
          WHERE m.channel_id = c.id AND m.deleted_at IS NULL) AS last_message_at
FROM channels c
JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $1
WHERE c.tenant_id = $2 AND c.archived_at IS NULL
ORDER BY c.kind, c.name, c.id;

-- name: ListPublicChannels :many
-- Only public AND listed channels show up in discovery. Unlisted = closed (invite-only).
SELECT c.* FROM channels c
WHERE c.tenant_id = $1 AND c.kind = 'public' AND c.listed = true AND c.archived_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = $2)
ORDER BY c.name;

-- name: SetChannelArchived :one
-- Archives (true) or restores (false). Archived leaves the lists and becomes read-only; the
-- history stays intact, unlike deleting.
UPDATE channels SET archived_at = CASE WHEN sqlc.arg(archived)::boolean THEN now() ELSE NULL END
WHERE id = $1 AND tenant_id = $2 RETURNING *;

-- name: ListArchivedChannels :many
-- Only lists it for someone who CAN restore it: organization admin or channel owner. That way
-- everything shown is actionable, and for everyone else the archived channel disappears (which is the intended effect).
SELECT c.* FROM channels c
WHERE c.tenant_id = @tenant_id AND c.archived_at IS NOT NULL AND c.kind <> 'dm'
  AND (
      sqlc.arg(is_admin)::boolean
      OR EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = c.id AND cm.user_id = @user_id AND cm.role = 'owner')
  )
ORDER BY c.archived_at DESC;

-- name: UpdateChannelAccess :exec
UPDATE channels SET listed = $3, add_policy = $4 WHERE id = $1 AND tenant_id = $2;

-- name: UpdateChannelSettings :exec
-- The handler passes the current topic when the request omits it.
UPDATE channels SET name = $3, topic = $4, listed = $5, add_policy = $6 WHERE id = $1 AND tenant_id = $2;

-- name: UpdateMemberRole :exec
UPDATE channel_members SET role = $3 WHERE channel_id = $1 AND user_id = $2;

-- name: AddChannelMember :exec
INSERT INTO channel_members (channel_id, tenant_id, user_id, role)
VALUES ($1, $2, $3, $4)
ON CONFLICT (channel_id, user_id) DO NOTHING;

-- name: RemoveChannelMember :exec
DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2;

-- name: GetMembership :one
SELECT * FROM channel_members WHERE channel_id = $1 AND user_id = $2;

-- name: ListChannelMembers :many
SELECT cm.user_id, cm.role, cm.last_read_at, u.email, u.name, u.status_emoji, u.status_text
FROM channel_members cm JOIN mail_users u ON u.id = cm.user_id
WHERE cm.channel_id = $1 ORDER BY u.name;

-- name: GetChannelMeta :one
-- Channel metadata for deciding the message notification (a DM always notifies; a channel by name).
SELECT kind, name FROM channels WHERE id = $1;

-- name: ListChannelMemberPrefs :many
-- Channel members + notification preference, for the "new message" fan-out.
SELECT user_id, notif_pref FROM channel_members WHERE channel_id = $1;

-- name: ListMemberUserIDs :many
SELECT user_id FROM channel_members WHERE channel_id = $1;

-- name: UpdateLastRead :exec
UPDATE channel_members SET last_read_at = now() WHERE channel_id = $1 AND user_id = $2;

-- name: CreateMessage :one
INSERT INTO messages (tenant_id, channel_id, user_id, parent_id, body, mentions_all, forwarded_from)
VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *;

-- name: ListMessagesByChannel :many
SELECT m.id, m.channel_id, m.user_id, m.parent_id, m.body, m.edited_at, m.deleted_at, m.created_at,
       u.email AS author_email, u.name AS author_name,
       (SELECT count(*) FROM messages r WHERE r.parent_id = m.id AND r.deleted_at IS NULL) AS reply_count, m.bot_name,
       m.pinned_at, m.mentions_all, m.forwarded_from
FROM messages m JOIN mail_users u ON u.id = m.user_id
WHERE m.channel_id = $1 AND m.parent_id IS NULL
ORDER BY m.created_at DESC LIMIT $2;

-- name: ListMessagesBeforeByChannel :many
-- History page BEFORE a given instant (cursor on created_at) — loads older messages.
SELECT m.id, m.channel_id, m.user_id, m.parent_id, m.body, m.edited_at, m.deleted_at, m.created_at,
       u.email AS author_email, u.name AS author_name,
       (SELECT count(*) FROM messages r WHERE r.parent_id = m.id AND r.deleted_at IS NULL) AS reply_count, m.bot_name,
       m.pinned_at, m.mentions_all, m.forwarded_from
FROM messages m JOIN mail_users u ON u.id = m.user_id
WHERE m.channel_id = $1 AND m.parent_id IS NULL AND m.created_at < $2
ORDER BY m.created_at DESC LIMIT $3;

-- name: SaveMessage :exec
INSERT INTO saved_messages (user_id, message_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING;

-- name: UnsaveMessage :exec
DELETE FROM saved_messages WHERE user_id = $1 AND message_id = $2;

-- name: ListSavedIDsInChannel :many
-- IDs of the messages the user saved WITHIN a channel (marks the state in the message list).
SELECT sm.message_id FROM saved_messages sm JOIN messages m ON m.id = sm.message_id
WHERE sm.user_id = $1 AND m.channel_id = $2;

-- name: ListSavedMessages :many
-- User's saved messages (the "Saved" panel), with author and channel, most recent first.
SELECT m.id, m.channel_id, m.body, m.created_at, c.kind AS channel_kind, c.name AS channel_name,
       u.email AS author_email, u.name AS author_name, sm.created_at AS saved_at
FROM saved_messages sm
JOIN messages m ON m.id = sm.message_id
JOIN channels c ON c.id = m.channel_id
JOIN mail_users u ON u.id = m.user_id
WHERE sm.user_id = $1 AND m.deleted_at IS NULL
ORDER BY sm.created_at DESC LIMIT 50;

-- name: ListMessagesAfterByChannel :many
-- Messages AFTER a given instant (the new side of the "jump to message" window), in order.
SELECT m.id, m.channel_id, m.user_id, m.parent_id, m.body, m.edited_at, m.deleted_at, m.created_at,
       u.email AS author_email, u.name AS author_name,
       (SELECT count(*) FROM messages r WHERE r.parent_id = m.id AND r.deleted_at IS NULL) AS reply_count, m.bot_name,
       m.pinned_at, m.mentions_all, m.forwarded_from
FROM messages m JOIN mail_users u ON u.id = m.user_id
WHERE m.channel_id = $1 AND m.parent_id IS NULL AND m.created_at > $2
ORDER BY m.created_at ASC LIMIT $3;

-- name: ListThreadReplies :many
SELECT m.id, m.channel_id, m.user_id, m.parent_id, m.body, m.edited_at, m.deleted_at, m.created_at,
       u.email AS author_email, u.name AS author_name, m.bot_name,
       m.pinned_at, m.mentions_all, m.forwarded_from
FROM messages m JOIN mail_users u ON u.id = m.user_id
WHERE m.parent_id = $1
ORDER BY m.created_at ASC;

-- name: GetMessage :one
SELECT * FROM messages WHERE id = $1 AND tenant_id = $2;

-- name: EditMessage :one
-- Bot rows carry their webhook creator's user_id, but are not the creator's to edit.
UPDATE messages SET body = $3, edited_at = now()
WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND bot_name = '' RETURNING *;

-- name: DeleteMessage :exec
UPDATE messages SET deleted_at = now(), body = '' WHERE id = $1 AND user_id = $2;

-- name: DeleteMessageAny :exec
-- Soft-deletes by id, without requiring authorship — for moderation by a manager/channel owner.
UPDATE messages SET deleted_at = now(), body = '' WHERE id = $1 AND tenant_id = $2;

-- name: DeleteChannel :exec
-- Deletes the channel (cascade removes members/messages). Owner only, checked in the handler.
DELETE FROM channels WHERE id = $1 AND tenant_id = $2;

-- name: SetLastReadAt :exec
-- Sets the read marker to a specific instant (used by "mark as unread").
UPDATE channel_members SET last_read_at = $3 WHERE channel_id = $1 AND user_id = $2;

-- name: AddReaction :exec
INSERT INTO message_reactions (message_id, user_id, emoji)
VALUES ($1, $2, $3) ON CONFLICT (message_id, user_id, emoji) DO NOTHING;

-- name: RemoveReaction :exec
DELETE FROM message_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3;

-- name: ListReactionsByMessages :many
-- Reactions of one page of messages (not the whole channel), with each reactor's display name.
SELECT r.message_id, r.emoji, r.user_id, COALESCE(NULLIF(u.name, ''), u.email)::text AS user_name
FROM message_reactions r JOIN mail_users u ON u.id = r.user_id
WHERE r.message_id = ANY(sqlc.arg(message_ids)::uuid[])
ORDER BY r.created_at, r.message_id;

-- name: AddMessageAttachment :exec
INSERT INTO message_attachments (message_id, file_id, name, size)
VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING;

-- name: ListAttachmentsByMessages :many
-- Attachments of one page of messages. A deleted message's attachments do not come back (the
-- message becomes just the "deleted" marker).
SELECT a.message_id, a.file_id, a.name, a.size
FROM message_attachments a JOIN messages m ON m.id = a.message_id
WHERE a.message_id = ANY(sqlc.arg(message_ids)::uuid[]) AND m.deleted_at IS NULL;

-- name: GetChatAttachment :one
-- The requester must be a member of a channel where the file is attached, and the file must
-- belong to the requester's tenant.
SELECT sf.blob_key, a.name
FROM message_attachments a
JOIN messages m ON m.id = a.message_id
JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = sqlc.arg(user_id)
JOIN storage_files sf ON sf.id = a.file_id AND sf.tenant_id = m.tenant_id
WHERE a.file_id = sqlc.arg(file_id) AND m.tenant_id = sqlc.arg(tenant_id) AND m.deleted_at IS NULL
LIMIT 1;

-- name: SearchMessages :many
-- Message search (FTS via body_tsv) with optional Slack-style filters: from:<author>,
-- before:/after:<date>, and one channel. The flags turn each filter on; an empty term means
-- filters only. term is a to_tsquery expression built by chatTSQuery from sanitised words only.
SELECT m.id, m.channel_id, c.kind AS channel_kind, c.name AS channel_name,
       (c.archived_at IS NOT NULL)::boolean AS channel_archived,
       m.user_id, m.parent_id, m.body, m.created_at, u.name AS author_name, u.email AS author_email,
       m.pinned_at, m.mentions_all, m.forwarded_from
FROM messages m
JOIN channel_members cm ON cm.channel_id = m.channel_id AND cm.user_id = sqlc.arg(user_id)
JOIN channels c ON c.id = m.channel_id
JOIN mail_users u ON u.id = m.user_id
WHERE m.tenant_id = sqlc.arg(tenant_id) AND m.deleted_at IS NULL
  AND (sqlc.arg(term)::text = '' OR m.body_tsv @@ to_tsquery('simple', sqlc.arg(term)))
  AND (NOT sqlc.arg(has_channel)::boolean OR m.channel_id = sqlc.arg(channel_id))
  AND (NOT sqlc.arg(has_from)::boolean OR m.user_id = sqlc.arg(from_user))
  AND (NOT sqlc.arg(has_before)::boolean OR m.created_at < sqlc.arg(before_ts))
  AND (NOT sqlc.arg(has_after)::boolean OR m.created_at > sqlc.arg(after_ts))
ORDER BY m.created_at DESC LIMIT sqlc.arg(lim);

-- name: UpdateChannelCanvas :exec
UPDATE channels SET canvas = $3, canvas_updated_at = now() WHERE id = $1 AND tenant_id = $2;

-- name: SetMessagePinned :exec
UPDATE messages SET pinned_at = CASE WHEN $2::boolean THEN now() ELSE NULL END WHERE id = $1;

-- name: ListPinnedByChannel :many
SELECT m.id, m.body, m.created_at, m.pinned_at, u.email AS author_email, u.name AS author_name
FROM messages m JOIN mail_users u ON u.id = m.user_id
WHERE m.channel_id = $1 AND m.pinned_at IS NOT NULL AND m.deleted_at IS NULL
ORDER BY m.pinned_at DESC;

-- name: ListChannelBookmarks :many
SELECT * FROM channel_bookmarks WHERE channel_id = $1 ORDER BY created_at DESC;

-- name: CreateChannelBookmark :one
INSERT INTO channel_bookmarks (channel_id, tenant_id, kind, title, url, file_id, file_name, file_size, added_by)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *;

-- name: GetChannelBookmark :one
SELECT b.*, sf.blob_key FROM channel_bookmarks b
LEFT JOIN storage_files sf ON sf.id = b.file_id AND sf.tenant_id = b.tenant_id
WHERE b.id = $1 AND b.channel_id = $2 AND b.tenant_id = $3;

-- name: DeleteChannelBookmark :exec
DELETE FROM channel_bookmarks WHERE id = $1 AND channel_id = $2;

-- name: SetChannelNotifPref :exec
UPDATE channel_members SET notif_pref = $3 WHERE channel_id = $1 AND user_id = $2;

-- ===== Scheduled messages + message reminders =====
-- name: CreateScheduledMessage :one
INSERT INTO scheduled_messages (tenant_id, channel_id, user_id, body, send_at, parent_id, attachments, mentions)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *;

-- name: ListScheduledMessages :many
SELECT sm.*, c.name AS channel_name, c.kind AS channel_kind
FROM scheduled_messages sm JOIN channels c ON c.id = sm.channel_id
WHERE sm.user_id = $1 AND sm.tenant_id = $2 ORDER BY sm.send_at;

-- name: DeleteScheduledMessage :exec
DELETE FROM scheduled_messages WHERE id = $1 AND user_id = $2;

-- name: DueScheduledMessages :many
-- Whether the author may still post (member, channel open) is re-checked by the send path.
SELECT * FROM scheduled_messages WHERE send_at <= now() ORDER BY send_at LIMIT 100;

-- name: PurgeScheduledMessage :execrows
-- Also the claim before posting: 0 rows means another worker took it.
DELETE FROM scheduled_messages WHERE id = $1;

-- name: CreateMessageReminder :one
INSERT INTO message_reminders (tenant_id, user_id, channel_id, message_id, note, remind_at)
VALUES ($1, $2, $3, $4, $5, $6) RETURNING *;

-- name: DueMessageReminders :many
SELECT mr.*, c.name AS channel_name FROM message_reminders mr JOIN channels c ON c.id = mr.channel_id
WHERE mr.remind_at <= now() ORDER BY mr.remind_at LIMIT 100;

-- name: PurgeMessageReminder :exec
DELETE FROM message_reminders WHERE id = $1;

-- ===== Incoming webhooks (bots) =====
-- name: CreateBotMessage :one
INSERT INTO messages (tenant_id, channel_id, user_id, body, bot_name)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: CreateWebhook :one
INSERT INTO chat_webhooks (tenant_id, channel_id, token, name, created_by)
VALUES ($1, $2, $3, $4, $5) RETURNING *;

-- name: ListWebhooks :many
SELECT * FROM chat_webhooks WHERE channel_id = $1 ORDER BY created_at;

-- name: GetWebhook :one
SELECT * FROM chat_webhooks WHERE id = $1 AND tenant_id = $2;

-- name: DeleteWebhook :exec
DELETE FROM chat_webhooks WHERE id = $1 AND tenant_id = $2;

-- name: GetWebhookByToken :one
SELECT * FROM chat_webhooks WHERE token = $1;
