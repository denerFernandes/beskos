-- name: RevokeDeviceTokensForUser :exec
-- Revokes every live device token of one person, scoped to the tenant the caller already checked.
-- An administrator password reset ends every way in that predates it.
UPDATE device_tokens SET revoked_at = now()
WHERE mail_user_id = @mail_user_id AND tenant_id = @tenant_id AND revoked_at IS NULL;
