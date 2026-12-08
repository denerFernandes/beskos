-- name: SetChannelStarred :execrows
-- Stars or unstars a channel for one member (a personal flag, like notif_pref).
UPDATE channel_members SET starred = $3 WHERE channel_id = $1 AND user_id = $2;

-- name: ListDMPeers :many
-- The other members of every DM the user belongs to, in one query, for the DM display names.
SELECT cm.channel_id, u.id AS user_id, u.name, u.email
FROM channel_members mine
JOIN channels c ON c.id = mine.channel_id AND c.kind = 'dm' AND c.tenant_id = @tenant_id
JOIN channel_members cm ON cm.channel_id = mine.channel_id AND cm.user_id <> mine.user_id
JOIN mail_users u ON u.id = cm.user_id
WHERE mine.user_id = @user_id
ORDER BY cm.channel_id, u.name;

-- name: AddMessageMentions :exec
INSERT INTO message_mentions (message_id, user_id, tenant_id)
SELECT sqlc.arg(message_id)::uuid, unnest(sqlc.arg(user_ids)::uuid[]), sqlc.arg(tenant_id)::uuid
ON CONFLICT DO NOTHING;

-- name: ListMentionsByMessages :many
SELECT message_id, user_id FROM message_mentions
WHERE message_id = ANY(sqlc.arg(message_ids)::uuid[]);

-- name: ChannelNameTaken :one
-- Channel names are unique per tenant, case-insensitively, among open non-DM channels.
SELECT EXISTS (
    SELECT 1 FROM channels
    WHERE tenant_id = @tenant_id AND kind <> 'dm' AND archived_at IS NULL
      AND lower(name) = lower(sqlc.arg(name)::text) AND id <> @except_id
)::boolean AS taken;

-- name: ListChannelAttachments :many
-- Files shared in a channel, newest first, leaving out the ones on deleted messages.
SELECT a.file_id, a.name, a.size, a.message_id, a.created_at,
       COALESCE(NULLIF(u.name, ''), u.email)::text AS author_name
FROM message_attachments a
JOIN messages m ON m.id = a.message_id
JOIN mail_users u ON u.id = m.user_id
WHERE m.channel_id = @channel_id AND m.tenant_id = @tenant_id AND m.deleted_at IS NULL
ORDER BY a.created_at DESC
LIMIT 200;
