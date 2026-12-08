-- Drive (storage) queries kept apart from queries.sql, which is past the file-size limit.

-- name: TrashFilesInFolders :execrows
-- Sends every active file of the given folders to the trash (folder delete). The folder rows are
-- deleted afterwards, which sets folder_id to NULL: a restored file comes back in the root.
UPDATE storage_files SET deleted_at = now()
WHERE owner_user_id = @owner_user_id AND folder_id = ANY(@folder_ids::uuid[]) AND deleted_at IS NULL;

-- name: FileInUse :one
-- Reports whether another app points at the file: a chat message, a channel bookmark, a task card,
-- a wiki page, a custom emoji or the GIF library. Those rows are removed with the file, so a purge
-- of a file in use would erase it from those apps too.
SELECT (
     EXISTS (SELECT 1 FROM message_attachments WHERE message_attachments.file_id = @file_id)
  OR EXISTS (SELECT 1 FROM channel_bookmarks WHERE channel_bookmarks.file_id = @file_id)
  OR EXISTS (SELECT 1 FROM card_attachments WHERE card_attachments.file_id = @file_id)
  OR EXISTS (SELECT 1 FROM wiki_attachments WHERE wiki_attachments.file_id = @file_id)
  OR EXISTS (SELECT 1 FROM workspace_emojis WHERE workspace_emojis.file_id = @file_id)
  OR EXISTS (SELECT 1 FROM gif_library WHERE gif_library.file_id = @file_id)
)::boolean AS in_use;
