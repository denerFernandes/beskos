import { hasPerm, type Me } from "../api";

// Mirror of roleRank in backend/internal/rbac/rbac.go. The server is the authority; this copy only
// keeps the console from offering a control the server will refuse. Unknown role = 0.
const ROLE_RANK: Record<string, number> = {
  internal_admin: 100,
  owner: 90,
  admin: 50,
  billing: 20,
  member: 10,
};

export function roleRank(role: string | undefined): number {
  return (role && ROLE_RANK[role]) || 0;
}

// outranks mirrors rbac.CanManage: the actor's rank must be strictly above the target's.
export function outranks(actor: string | undefined, target: string | undefined): boolean {
  return roleRank(actor) > roleRank(target);
}

// A row of the Users section as far as gating is concerned. `role` is undefined when the member
// list could not be read; `mailboxRole` then stands in, and with neither, nothing that depends on
// the target's rank is offered.
export interface UserRowTarget {
  email: string;
  role?: string;
  panelId?: string;
  mailboxId?: string;
  mailboxDeleted?: boolean;
  mailboxRole?: string; // the same mail_users role, as the mailbox list reports it
}

export interface UserRowControls {
  role: boolean;
  groups: boolean;
  perms: boolean;
  password: boolean;
  suspend: boolean; // suspend/reactivate
  delete: boolean; // delete, restore and export of a deleted mailbox
  remove: boolean;
}

// userRowControls mirrors the checks of each route behind a per-row control (route permission in
// server.go plus the in-handler rule) so a control shows only when the server would accept it.
export function userRowControls(me: Me | undefined, u: UserRowTarget): UserRowControls {
  const actor = me?.role;
  const self = !!me && u.email === me.email;
  // Either list carries the person's role; with neither, nothing rank-bound is offered.
  const role = u.role ?? u.mailboxRole;
  const known = role !== undefined;
  const below = known && outranks(actor, role);
  // mayGovern (role change, removal): an owner is touched only by an owner, owners govern each
  // other, anyone else needs a strictly higher rank. Your own row passes the rank check.
  const governs = known && (self || governs_(actor, role));
  const hasMailbox = !!u.mailboxId;
  return {
    role: hasPerm(me, "members.manage") && !!u.panelId && !self && governs,
    groups: hasPerm(me, "groups.manage") && !!u.panelId,
    perms: hasPerm(me, "members.manage") && !!u.panelId && below,
    password: hasPerm(me, "mailboxes.manage") && hasMailbox && !u.mailboxDeleted && (self || below),
    // ownedMailbox: strictly lower rank, and never your own mailbox (cannot_suspend_self/cannot_delete_self).
    suspend: hasPerm(me, "mailboxes.manage") && hasMailbox && !self && below,
    delete: hasPerm(me, "mailboxes.delete") && hasMailbox && !self && below,
    remove: hasPerm(me, "members.manage") && !!u.panelId && governs,
  };
}

// governs_ mirrors rbac.CanGovern plus the owner-only rule of mayGovern in rank_guard.go.
function governs_(actor: string | undefined, target: string | undefined): boolean {
  if (target === "owner") return actor === "owner";
  return outranks(actor, target);
}

// canAssign mirrors rbac.CanAssign: an owner grants any role and is the only one who grants owner;
// anyone else grants only roles strictly below their own.
export function canAssign(actor: string | undefined, role: string): boolean {
  if (actor === "owner" || role === "owner") return actor === "owner";
  return outranks(actor, role);
}

// assignableRoles lists the roles an actor may pick in the role select and the new-user form.
export function assignableRoles(actor: string | undefined): string[] {
  return ["owner", "admin", "member", "billing"].filter((r) => canAssign(actor, r));
}
