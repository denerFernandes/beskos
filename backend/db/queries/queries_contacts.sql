-- ===== Contacts: group membership and merge =====

-- name: AddContactToOwnGroup :exec
-- Adds the contact to a group only when the group belongs to the same owner and tenant; a group id
-- that is not the caller's inserts nothing.
INSERT INTO contact_group_members (contact_id, group_id)
SELECT sqlc.arg(contact_id)::uuid, g.id FROM contact_groups g
WHERE g.id = sqlc.arg(group_id)::uuid AND g.owner_user_id = sqlc.arg(owner_user_id)::uuid
  AND g.tenant_id = sqlc.arg(tenant_id)::uuid
ON CONFLICT DO NOTHING;

-- name: MergeContactInto :one
-- Merges merge_id into keep_id in a single statement, so it applies entirely or not at all: writes
-- keep's merged fields, moves cards, notes, own group memberships and company people to keep, then
-- deletes the duplicate. Both contacts must belong to the owner, in the tenant, and share a kind.
-- Returns the number of deleted duplicates (0 = nothing changed).
WITH upd AS (
    UPDATE contacts k SET
        email = sqlc.arg(email), phone = sqlc.arg(phone), company = sqlc.arg(company),
        domain = sqlc.arg(domain), notes = sqlc.arg(notes), tags = sqlc.arg(tags)::text[],
        title = sqlc.arg(title), mobile = sqlc.arg(mobile), is_whatsapp = sqlc.arg(is_whatsapp),
        company_id = sqlc.arg(company_id), extra_emails = sqlc.arg(extra_emails)::text[],
        extra_phones = sqlc.arg(extra_phones)::text[], custom_fields = sqlc.arg(custom_fields),
        avatar_file_id = sqlc.arg(avatar_file_id)
    WHERE k.id = sqlc.arg(keep_id)::uuid AND k.owner_user_id = sqlc.arg(owner_user_id)::uuid
      AND k.tenant_id = sqlc.arg(tenant_id)::uuid
      AND EXISTS (SELECT 1 FROM contacts d
                  WHERE d.id = sqlc.arg(merge_id)::uuid AND d.owner_user_id = sqlc.arg(owner_user_id)::uuid
                    AND d.tenant_id = sqlc.arg(tenant_id)::uuid AND d.kind = k.kind)
    RETURNING k.id
), mv_cards AS (
    UPDATE cards SET contact_id = sqlc.arg(keep_id)::uuid
    WHERE contact_id = sqlc.arg(merge_id)::uuid AND tenant_id = sqlc.arg(tenant_id)::uuid
      AND EXISTS (SELECT 1 FROM upd)
), mv_notes AS (
    UPDATE crm_notes SET contact_id = sqlc.arg(keep_id)::uuid
    WHERE contact_id = sqlc.arg(merge_id)::uuid AND tenant_id = sqlc.arg(tenant_id)::uuid
      AND EXISTS (SELECT 1 FROM upd)
), mv_people AS (
    UPDATE contacts p SET company_id = sqlc.arg(keep_id)::uuid
    WHERE p.company_id = sqlc.arg(merge_id)::uuid AND p.tenant_id = sqlc.arg(tenant_id)::uuid
      AND p.id <> sqlc.arg(keep_id)::uuid AND EXISTS (SELECT 1 FROM upd)
), mv_groups AS (
    INSERT INTO contact_group_members (contact_id, group_id)
    SELECT sqlc.arg(keep_id)::uuid, m.group_id FROM contact_group_members m
    JOIN contact_groups g ON g.id = m.group_id AND g.owner_user_id = sqlc.arg(owner_user_id)::uuid
    WHERE m.contact_id = sqlc.arg(merge_id)::uuid AND EXISTS (SELECT 1 FROM upd)
    ON CONFLICT DO NOTHING
), del AS (
    DELETE FROM contacts d
    WHERE d.id = sqlc.arg(merge_id)::uuid AND d.owner_user_id = sqlc.arg(owner_user_id)::uuid
      AND d.tenant_id = sqlc.arg(tenant_id)::uuid AND EXISTS (SELECT 1 FROM upd)
    RETURNING d.id
)
SELECT count(*) FROM del;

-- ===== Contacts: groups visible to the caller =====

-- name: ListVisibleContactGroups :many
-- The caller's own groups plus the groups shared with them, directly or through a team, in the
-- tenant. owner_name names the owner; shared is true for a group the caller doesn't own.
SELECT g.id, g.tenant_id, g.owner_user_id, g.name, g.color, g.created_at,
       (g.owner_user_id <> sqlc.arg(user_id)::uuid)::boolean AS shared,
       COALESCE(NULLIF(o.name, ''), o.email, '')::text AS owner_name
FROM contact_groups g
LEFT JOIN mail_users o ON o.id = g.owner_user_id
WHERE g.tenant_id = sqlc.arg(tenant_id)::uuid AND (
    g.owner_user_id = sqlc.arg(user_id)::uuid
    OR EXISTS (SELECT 1 FROM contact_group_user_shares us
               WHERE us.group_id = g.id AND us.user_id = sqlc.arg(user_id)::uuid)
    OR EXISTS (SELECT 1 FROM contact_group_shares s
               JOIN user_group_members ugm ON ugm.group_id = s.user_group_id
               WHERE s.group_id = g.id AND ugm.user_id = sqlc.arg(user_id)::uuid)
)
ORDER BY shared, g.name;

-- name: ListVisibleContactMemberships :many
-- Group memberships of the groups visible to the caller (own and shared with them), in the tenant.
SELECT m.contact_id, m.group_id FROM contact_group_members m
JOIN contact_groups g ON g.id = m.group_id
WHERE g.tenant_id = sqlc.arg(tenant_id)::uuid AND (
    g.owner_user_id = sqlc.arg(user_id)::uuid
    OR EXISTS (SELECT 1 FROM contact_group_user_shares us
               WHERE us.group_id = g.id AND us.user_id = sqlc.arg(user_id)::uuid)
    OR EXISTS (SELECT 1 FROM contact_group_shares s
               JOIN user_group_members ugm ON ugm.group_id = s.user_group_id
               WHERE s.group_id = g.id AND ugm.user_id = sqlc.arg(user_id)::uuid)
);

-- name: ListVisibleContactGroupsOf :many
-- Groups of one contact that are visible to the caller (own and shared with them).
SELECT m.group_id FROM contact_group_members m
JOIN contact_groups g ON g.id = m.group_id
WHERE m.contact_id = sqlc.arg(contact_id)::uuid AND g.tenant_id = sqlc.arg(tenant_id)::uuid AND (
    g.owner_user_id = sqlc.arg(user_id)::uuid
    OR EXISTS (SELECT 1 FROM contact_group_user_shares us
               WHERE us.group_id = g.id AND us.user_id = sqlc.arg(user_id)::uuid)
    OR EXISTS (SELECT 1 FROM contact_group_shares s
               JOIN user_group_members ugm ON ugm.group_id = s.user_group_id
               WHERE s.group_id = g.id AND ugm.user_id = sqlc.arg(user_id)::uuid)
);
