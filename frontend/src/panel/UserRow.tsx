import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Mailbox } from "../api";
import { IcKey, IcTrash, IcColumns, IcShield } from "./icons";
import { MailboxActions, MailboxStatusPill } from "./MailboxLifecycle";
import type { UserRowControls } from "./userAccess";
import { Modal } from "./ui";

// A user of the Users section: panel account (with a role), mailbox, or both. `role` is undefined
// when the member list was not readable; `mailboxesKnown` is false when the mailbox list was not.
export interface UserEntry { email: string; role?: string; panelId?: string; mailboxId?: string; mailbox?: Mailbox }

export function UserRow({ u, can, roles, mailboxesKnown, onRole, onGroups, onPerms, onPassword, onRemove }: {
  u: UserEntry; can: UserRowControls; roles: string[]; mailboxesKnown: boolean;
  onRole: (role: string) => void; onGroups: () => void; onPerms: () => void; onPassword: () => void; onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [removing, setRemoving] = useState(false);
  return (
    <div className="pnl-row">
      <div className="pnl-avatar" style={{ width: 32, height: 32, fontSize: 12 }}>{u.email.slice(0, 2).toUpperCase()}</div>
      <div className="grow">
        <div className="mono" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {u.email}{u.mailbox && <MailboxStatusPill mb={u.mailbox} />}
        </div>
        {mailboxesKnown && !u.mailboxId && <div className="sub">{t("usersSection.noMailbox")}</div>}
      </div>
      {can.role
        ? <select className="pnl-select" style={{ width: 150 }} value={u.role} onChange={(e) => onRole(e.target.value)}>
            {roles.map((r) => <option key={r} value={r}>{t(`members.roles.${r}`)}</option>)}
          </select>
        : u.role && <span className="pnl-pill muted">{t(`members.roles.${u.role}`, { defaultValue: u.role })}</span>}
      {can.groups && <button className="pnl-icon-btn" title={t("groups.userGroups")} onClick={onGroups}><IcColumns size={16} /></button>}
      {can.perms && <button className="pnl-icon-btn" title={t("perms.title")} onClick={onPerms}><IcShield size={16} /></button>}
      {can.password && <button className="pnl-icon-btn" title={t("mailboxes.changePassword")} onClick={onPassword}><IcKey size={16} /></button>}
      {u.mailbox && <MailboxActions mb={u.mailbox} canSuspend={can.suspend} canDelete={can.delete} />}
      {can.remove && <button className="pnl-icon-btn" title={t("members.remove")} onClick={() => setRemoving(true)}><IcTrash size={16} /></button>}
      {removing && (
        <Modal title={t("members.remove")} onClose={() => setRemoving(false)}
          footer={<>
            <button className="pnl-btn ghost" onClick={() => setRemoving(false)}>{t("common.cancel")}</button>
            <button className="pnl-btn danger" onClick={() => { setRemoving(false); onRemove(); }}>{t("members.remove")}</button>
          </>}>
          <p className="desc">{t("members.removeConfirm", { email: u.email })}</p>
        </Modal>
      )}
    </div>
  );
}
