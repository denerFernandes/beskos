import { describe, it, expect } from "vitest";
import { assignableRoles, canAssign, outranks, roleRank, userRowControls } from "./userAccess";
import type { Me } from "../api";

const ALL = ["members.view", "members.invite", "members.manage", "groups.manage", "mailboxes.manage", "mailboxes.delete", "domains.view"];
const meWith = (role: string, permissions = ALL): Me => ({
  id: "u1", email: "me@x.io", role, tenant_id: "t", language: "", permissions, mfa: { totp: false, sms: false },
});
const row = (role: string | undefined, email = "other@x.io") => ({ email, role, panelId: "p", mailboxId: "m" });

describe("roleRank", () => {
  it("mirrors rbac.roleRank and ranks unknown roles at zero", () => {
    expect(roleRank("internal_admin")).toBeGreaterThan(roleRank("owner"));
    expect(roleRank("owner")).toBeGreaterThan(roleRank("admin"));
    expect(roleRank("admin")).toBeGreaterThan(roleRank("billing"));
    expect(roleRank("billing")).toBeGreaterThan(roleRank("member"));
    expect(roleRank("nope")).toBe(0);
    expect(roleRank(undefined)).toBe(0);
  });
  it("requires a strictly higher rank, like rbac.CanManage", () => {
    expect(outranks("admin", "member")).toBe(true);
    expect(outranks("admin", "admin")).toBe(false);
    expect(outranks("admin", "owner")).toBe(false);
  });
});

describe("userRowControls", () => {
  it("offers everything on a lower-ranked row", () => {
    expect(userRowControls(meWith("admin"), row("member"))).toEqual({
      role: true, groups: true, perms: true, password: true, suspend: true, delete: true, remove: true,
    });
  });
  it("withholds rank-bound controls on an equal or higher rank", () => {
    const rankBound = (c: ReturnType<typeof userRowControls>) => [c.role, c.perms, c.password, c.suspend, c.delete, c.remove];
    expect(rankBound(userRowControls(meWith("admin"), row("owner")))).toEqual([false, false, false, false, false, false]);
    expect(rankBound(userRowControls(meWith("admin"), row("admin")))).toEqual([false, false, false, false, false, false]);
  });
  it("lets an owner change a co-owner's role and remove them, and nothing else", () => {
    const c = userRowControls(meWith("owner"), row("owner"));
    expect([c.role, c.remove, c.perms, c.password, c.suspend, c.delete]).toEqual([true, true, false, false, false, false]);
  });
  it("keeps internal_admin off an owner's role and membership (members.owner_only)", () => {
    const c = userRowControls(meWith("internal_admin"), row("owner"));
    expect([c.role, c.remove]).toEqual([false, false]);
  });
  it("offers only the password on the actor's own row", () => {
    const c = userRowControls(meWith("owner"), row("owner", "me@x.io"));
    expect(c).toMatchObject({ role: false, perms: false, password: true, suspend: false, delete: false });
  });
  it("fails closed when the target's role is unknown", () => {
    const c = userRowControls(meWith("owner"), row(undefined));
    expect([c.role, c.perms, c.password, c.suspend, c.delete, c.remove]).toEqual([false, false, false, false, false, false]);
  });
  it("ranks a row by the mailbox list's role when the member list is missing", () => {
    const c = userRowControls(meWith("admin"), { ...row(undefined), mailboxRole: "owner" });
    expect([c.suspend, c.delete, c.password]).toEqual([false, false, false]);
    const m = userRowControls(meWith("admin"), { ...row(undefined), mailboxRole: "member" });
    expect([m.suspend, m.delete, m.password]).toEqual([true, true, true]);
  });
  it("gates each control on the permission its route checks", () => {
    const c = userRowControls(meWith("admin", ["members.manage"]), row("member"));
    expect(c).toMatchObject({ role: true, perms: true, remove: true, groups: false, password: false, suspend: false, delete: false });
    const mb = userRowControls(meWith("admin", ["mailboxes.manage"]), row("member"));
    expect(mb).toMatchObject({ password: true, suspend: true, delete: false, role: false });
  });
  it("offers no password on a deleted mailbox", () => {
    expect(userRowControls(meWith("admin"), { ...row("member"), mailboxDeleted: true }).password).toBe(false);
  });
});

describe("assignableRoles", () => {
  it("lets only an owner grant owner, and nobody else grant their own rank", () => {
    expect(assignableRoles("owner")).toEqual(["owner", "admin", "member", "billing"]);
    expect(assignableRoles("admin")).toEqual(["member", "billing"]);
    expect(assignableRoles("internal_admin")).toEqual(["admin", "member", "billing"]);
    expect(assignableRoles(undefined)).toEqual([]);
  });
  it("mirrors rbac.CanAssign", () => {
    expect(canAssign("admin", "admin")).toBe(false);
    expect(canAssign("billing", "member")).toBe(true);
    expect(canAssign("internal_admin", "owner")).toBe(false);
  });
});
