-- Drive (storage) queries kept apart from queries.sql, which is past the file-size limit.

-- name: TrashFilesInFolders :execrows
-- Sends every active file of the given folders to the trash (folder delete). The folder rows are
-- deleted afterwards, which sets folder_id to NULL: a restored file comes back in the root.
UPDATE storage_files SET deleted_at = now()
WHERE owner_user_id = @owner_user_id AND folder_id = ANY(@folder_ids::uuid[]) AND deleted_at IS NULL;
