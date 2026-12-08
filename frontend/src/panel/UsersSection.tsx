import { hostedBilling } from "../edition";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, hasPerm, type Me } from "../api";
import { Modal, toast } from "./ui";
import { PasswordField } from "../webmail/PasswordField";
import { GroupPicker } from "./GroupPicker";
import { IcPlus } from "./icons";
import { AliasesCard } from "./AliasesCard";
import { UserRow, type UserEntry } from "./UserRow";
import { assignableRoles, userRowControls } from "./userAccess";

// Users = members (roles) + mailbox. Users and Members are the same thing; they differ by role.
// Each query runs only when the person holds the permission its route requires, and nothing is
// concluded from a list that was not loaded (no role label, no "no mailbox", no "add a domain").
export function UsersSection({ me }: { me: Me | undefined }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canViewMembers = hasPerm(me, "members.view");
  const canViewDomains = hasPerm(me, "domains.view");
  const members = useQuery({ queryKey: ["members"], queryFn: api.members, retry: false, enabled: canViewMembers });
  // Key "admin-mailboxes": do NOT use ["mailboxes"] — that one is for the webmail's JMAP folders.
  const mailboxes = useQuery({ queryKey: ["admin-mailboxes"], queryFn: api.mailboxes, retry: false, enabled: canViewDomains });
  const domains = useQuery({ queryKey: ["domains"], queryFn: api.domains, retry: false, enabled: canViewDomains });
  const activeDomains = (domains.data ?? []).filter((d) => d.provision_state === "active");
  // Creating a user needs members.invite on the route and a domain to pick in the form.
  const canAdd = hasPerm(me, "members.invite") && domains.isSuccess;
  const roles = assignableRoles(me?.role);

  const [adding, setAdding] = useState(false);
  const [reset, setReset] = useState<string | null>(null);
  const [groupsOf, setGroupsOf] = useState<{ id: string; label: string } | null>(null);
  const [permsOf, setPermsOf] = useState<{ id: string; label: string } | null>(null);

  // Merges members (panel accounts, with a role) + mailboxes by email: a user can have a panel
  // account, a mailbox, or both. This way ALL of them show up (bug: mailboxes without an account used to vanish).
  const users = useMemo(() => {
    const byEmail = new Map<string, UserEntry>();
    for (const m of members.data ?? []) byEmail.set(m.email, { email: m.email, role: m.role, panelId: m.id });
    for (const mb of mailboxes.data ?? []) {
      const e = byEmail.get(mb.email) ?? { email: mb.email };
      e.mailboxId = mb.id;
      e.mailbox = mb;
      byEmail.set(mb.email, e);
    }
    return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
  }, [members.data, mailboxes.data]);
  const loading = members.isLoading || mailboxes.isLoading;
  // A list that failed to load is not an empty list: say so instead of "no users".
  const failed = members.isError || mailboxes.isError;

  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: string }) => api.changeRole(id, role),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["members"] }), onError: (e) => toast((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeMember(id),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["members"] }); toast(t("members.removed")); }, onError: (e) => toast((e as Error).message),
  });

  return (
    <>
      <div className="pnl-top">
        <div><h1>{t("panel.users")}</h1><div className="desc">{t("usersSection.desc")}</div></div>
        <div className="grow" />
        {canAdd && <button className="pnl-btn primary" disabled={activeDomains.length === 0} onClick={() => setAdding(true)}><IcPlus size={16} />{t("usersSection.add")}</button>}
      </div>
      <div className="pnl-content">
        {canAdd && activeDomains.length === 0 && <p className="desc" style={{ marginBottom: 12 }}>{t("usersSection.needDomain")}</p>}
        <div className="pnl-card"><div className="pnl-card-b">
          {loading ? <div className="pnl-empty">…</div>
            : failed && users.length === 0 ? <div className="pnl-empty pnl-err">{t("usersSection.loadFailed")}</div>
            : users.length === 0 ? <div className="pnl-empty">{t("mailboxes.empty")}</div>
            : users.map((u) => (
              <UserRow key={u.email} u={u} roles={roles} mailboxesKnown={mailboxes.isSuccess}
                can={userRowControls(me, { ...u, mailboxDeleted: u.mailbox?.status === "deleted", mailboxRole: u.mailbox?.role })}
                onRole={(role) => changeRole.mutate({ id: u.panelId!, role })}
                onGroups={() => setGroupsOf({ id: u.panelId!, label: u.email })}
                onPerms={() => setPermsOf({ id: u.panelId!, label: u.email })}
                onPassword={() => setReset(u.email)}
                onRemove={() => remove.mutate(u.panelId!)} />
            ))}
          {failed && users.length > 0 && <p className="pnl-err">{t("usersSection.loadPartial")}</p>}
        </div></div>

        {canViewDomains && <AliasesCard domains={activeDomains} canManage={hasPerm(me, "mailboxes.manage")} canViewMembers={canViewMembers} me={me} />}
      </div>

      {adding && <AddUserModal domains={activeDomains} roles={roles} onClose={() => setAdding(false)}
        onDone={() => { setAdding(false); qc.invalidateQueries({ queryKey: ["members"] }); qc.invalidateQueries({ queryKey: ["admin-mailboxes"] }); toast(t("usersSection.created")); }} />}
      {reset && <ResetModal email={reset} self={reset === me?.email} onClose={() => setReset(null)} />}
      {groupsOf && <UserGroupsModal userId={groupsOf.id} label={groupsOf.label} onClose={() => setGroupsOf(null)} />}
      {permsOf && <UserPermissionsModal userId={permsOf.id} label={permsOf.label} onClose={() => setPermsOf(null)} />}
    </>
  );
}

function AddUserModal({ domains, roles, onClose, onDone }: { domains: { id: string; domain: string }[]; roles: string[]; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [domainId, setDomainId] = useState(domains[0]?.id ?? "");
  const [login, setLogin] = useState(""), [name, setName] = useState(""), [pwd, setPwd] = useState(""), [role, setRole] = useState("member"), [err, setErr] = useState("");
  const [groups, setGroups] = useState<string[]>([]); // can join several groups at once
  const [pwOk, setPwOk] = useState(false); // the strength meter decides whether the password passes (Stalwart rejects weak ones)
  const m = useMutation({
    mutationFn: () => api.createUser(domainId, login, name, pwd, role, groups),
    onSuccess: onDone, onError: (e) => setErr((e as Error).message),
  });
  const dom = domains.find((d) => d.id === domainId)?.domain ?? "";
  // Billing notice: with an active Stripe subscription and a paid plan, a new user joins the
  // subscription at a PRORATED amount for the days left in the period.
  const billing = useQuery({ queryKey: ["billing"], queryFn: api.billing, retry: false, enabled: hostedBilling });
  const b = billing.data;
  const paid = !!b?.subscription?.manageable && (b?.current_plan.price_cents_per_user ?? 0) > 0;
  const unit = b ? new Intl.NumberFormat(undefined, { style: "currency", currency: b.currency }).format(b.current_plan.price_cents_per_user / 100) : "";
  return (
    <Modal title={t("usersSection.add")} onClose={onClose}
      footer={<><button className="pnl-btn ghost" onClick={onClose}>{t("common.cancel")}</button>
        <button className="pnl-btn primary" disabled={m.isPending || !login || !pwOk} onClick={() => m.mutate()}>{t("usersSection.create")}</button></>}>
      <div className="pnl-field"><label>{t("panel.domains")}</label>
        <select className="pnl-select" value={domainId} onChange={(e) => setDomainId(e.target.value)}>{domains.map((d) => <option key={d.id} value={d.id}>{d.domain}</option>)}</select></div>
      <div className="pnl-field"><label>{t("usersSection.login")}</label>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input className="pnl-input" value={login} onChange={(e) => setLogin(e.target.value)} placeholder="ana" autoFocus /><span className="mono desc">@{dom}</span></div></div>
      <div className="pnl-field"><label>{t("usersSection.name")}</label><input className="pnl-input" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="pnl-field"><label>{t("groups.title")}</label>
        <GroupPicker value={groups} onChange={setGroups} /></div>
      <div className="pnl-field"><label>{t("membersSection.role")}</label>
        <select className="pnl-select" value={role} onChange={(e) => setRole(e.target.value)}>{roles.map((r) => <option key={r} value={r}>{t(`members.roles.${r}`)}</option>)}</select></div>
      <PasswordField label={t("login.password")} value={pwd} userInputs={[login, dom]}
        onChange={setPwd} onStrength={(s) => setPwOk(s.ok)} />
      <p className="desc">{t("usersSection.firstSignInNote")}</p>
      {paid && <div className="pnl-note">{t("usersSection.billingNote", { price: unit })}</div>}
      {err && <p className="pnl-err">{err}</p>}
    </Modal>
  );
}

// `self`: the actor's own password, which is their own choice and needs no change at next sign-in.
function ResetModal({ email, self, onClose }: { email: string; self: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [pwd, setPwd] = useState(""), [err, setErr] = useState("");
  const [pwOk, setPwOk] = useState(false);
  const m = useMutation({
    mutationFn: () => api.resetUserPassword(email, pwd),
    onSuccess: () => { onClose(); toast(t("mailboxes.passwordChanged")); }, onError: (e) => setErr((e as Error).message),
  });
  return (
    <Modal title={t("mailboxes.changePassword")} onClose={onClose}
      footer={<><button className="pnl-btn ghost" onClick={onClose}>{t("common.cancel")}</button>
        <button className="pnl-btn primary" disabled={m.isPending || !pwOk} onClick={() => m.mutate()}>{t("mailboxes.changePassword")}</button></>}>
      <p className="desc" style={{ marginTop: 0 }}>{email}</p>
      <PasswordField label={t("usersSection.newPassword")} value={pwd} autoFocus userInputs={[email]}
        onChange={setPwd} onStrength={(s) => setPwOk(s.ok)} />
      {!self && <p className="desc">{t("usersSection.firstSignInNote")}</p>}
      {err && <p className="pnl-err">{err}</p>}
    </Modal>
  );
}

// The user's OWN groups: check/uncheck several. Saving syncs the corresponding chat channels.
function UserGroupsModal({ userId, label, onClose }: { userId: string; label: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const cur = useQuery({ queryKey: ["user-groups", userId], queryFn: () => api.userGroups(userId), retry: false });
  const [sel, setSel] = useState<string[] | null>(null);
  const value = sel ?? (cur.data ?? []).map((g) => g.id);
  const save = useMutation({
    mutationFn: () => api.setUserGroups(userId, value),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["groups"] });
      qc.invalidateQueries({ queryKey: ["user-groups", userId] });
      toast(t("groups.saved"));
      onClose();
    },
    onError: (e) => toast((e as Error).message),
  });
  return (
    <Modal title={t("groups.userGroupsOf", { who: label })} onClose={onClose}
      footer={<><button className="pnl-btn ghost" onClick={onClose}>{t("common.cancel")}</button>
        <button className="pnl-btn primary" disabled={save.isPending || !cur.isSuccess} onClick={() => save.mutate()}>{t("groups.save")}</button></>}>
      <p className="desc" style={{ marginTop: 0 }}>{t("groups.multiHint")}</p>
      {/* Saving replaces the person's groups: until the current ones are known, there is nothing to save. */}
      {cur.isError ? <p className="pnl-err">{t("usersSection.groupsLoadFailed")}</p>
        : cur.isPending ? <div className="pnl-empty">…</div>
        : <GroupPicker value={value} onChange={setSel} />}
    </Modal>
  );
}

// A member's permissions: the role gives a starting set and here it's adjusted person by person.
// Three states per capability — inherited from the role, granted by hand, revoked by hand —
// because without distinguishing them there's no telling why someone has (or lacks) something.
// Only what the person editing also has is shown as editable: the backend refuses the rest, and
// the UI doesn't promise what it can't deliver.
function UserPermissionsModal({ userId, label, onClose }: { userId: string; label: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["member-perms", userId], queryFn: () => api.memberPermissions(userId), retry: false });
  const [draft, setDraft] = useState<Record<string, boolean> | null>(null);

  const d = q.data;
  const effective = useMemo(() => new Set(d?.effective ?? []), [d]);
  const state = draft ?? Object.fromEntries((d?.all ?? []).map((p) => [p, effective.has(p)]));

  const save = useMutation({
    mutationFn: () => {
      const fromRole = new Set(d!.from_role);
      const allow: string[] = [], deny: string[] = [];
      for (const p of d!.all) {
        const on = !!state[p];
        if (on && !fromRole.has(p)) allow.push(p);   // granted beyond the role
        if (!on && fromRole.has(p)) deny.push(p);    // revoked from the role
      }
      return api.setMemberPermissions(userId, allow, deny);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["member-perms", userId] }); toast(t("perms.saved")); onClose(); },
    onError: (e) => toast((e as Error).message),
  });

  return (
    <Modal title={t("perms.of", { who: label })} onClose={onClose}
      footer={<><button className="pnl-btn ghost" onClick={onClose}>{t("common.cancel")}</button>
        <button className="pnl-btn primary" disabled={!d || save.isPending} onClick={() => save.mutate()}>{t("groups.save")}</button></>}>
      {q.isError ? <p className="pnl-err">{t("perms.loadFailed")}</p> : !d ? <div className="pnl-empty">…</div> : (
        <>
          <p className="desc" style={{ marginTop: 0 }}>
            {t("perms.hint", { role: t(`members.roles.${d.role}`, { defaultValue: d.role }) })}
          </p>
          <div className="perm-list">
            {d.all.map((p) => {
              const fromRole = d.from_role.includes(p);
              const on = !!state[p];
              const editable = d.editable.includes(p);
              return (
                <label key={p} className={"perm-row" + (editable ? "" : " off")}>
                  <input type="checkbox" checked={on} disabled={!editable}
                    onChange={(e) => setDraft({ ...state, [p]: e.target.checked })} />
                  <span className="perm-tx">
                    <span className="perm-nm">{t(`perms.p.${p}`, { defaultValue: p })}</span>
                    <span className="perm-sub">
                      {fromRole && on && t("perms.fromRole")}
                      {!fromRole && on && t("perms.granted")}
                      {fromRole && !on && t("perms.revoked")}
                      {!fromRole && !on && t("perms.notInRole")}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
}
