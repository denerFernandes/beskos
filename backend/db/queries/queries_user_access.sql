-- name: RevokeDeviceTokensForUser :exec
-- Revokes every live device token of one person, scoped to the tenant the caller already checked.
-- An administrator password reset ends every way in that predates it.
UPDATE device_tokens SET revoked_at = now()
WHERE mail_user_id = @mail_user_id AND tenant_id = @tenant_id AND revoked_at IS NULL;

-- name: ListGroupMembersInTenant :many
-- Members of one group, limited to people of the caller's tenant.
SELECT u.id, u.email, u.name, u.role
FROM user_group_members m JOIN mail_users u ON u.id = m.user_id
WHERE m.group_id = @group_id AND m.tenant_id = @tenant_id AND u.tenant_id = @tenant_id
ORDER BY u.name, u.email;

-- name: ListGroupsForUserInTenant :many
-- Groups one person belongs to, limited to groups of the caller's tenant.
SELECT g.id, g.name FROM user_group_members m JOIN user_groups g ON g.id = m.group_id
WHERE m.user_id = @user_id AND g.tenant_id = @tenant_id ORDER BY g.name;

-- name: ReplaceMemberPermissions :exec
-- Sets a member's permission exceptions to exactly the given list in one statement, so a failure
-- leaves the previous set intact. The delete and the upsert touch disjoint permissions.
WITH removed AS (
    DELETE FROM member_permissions
    WHERE tenant_id = @tenant_id AND user_id = @user_id
      AND NOT (permission = ANY(@permissions::text[]))
)
INSERT INTO member_permissions (tenant_id, user_id, permission, allow, created_by)
SELECT @tenant_id, @user_id, t.permission, (@allows::bool[])[t.ord], @created_by
FROM unnest(@permissions::text[]) WITH ORDINALITY AS t(permission, ord)
ON CONFLICT (user_id, permission) DO UPDATE SET allow = EXCLUDED.allow, created_by = EXCLUDED.created_by;
