import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { toast } from "./ui";
import { IcTrash } from "./icons";
import { outranks } from "./userAccess";
import { InlineConfirm } from "../webmail/InlineConfirm";

// Aliases: an extra address that delivers to another person's mailbox (contact@company.com → Ana's
// mailbox). NOT a member — it doesn't join chat, groups, or the people list; it's just mail. It
// counts as a mailbox for plan and billing purposes, which is why it shows up here, next to them.
// `canManage` mirrors the create/delete routes (mailboxes.manage); `canViewMembers` the owner
// picker's source (members.view). Without the member list there is nobody to deliver to.
// Deleting an alias follows the rank of the person it delivers to (handleDeleteAlias): only your own
// or those of someone ranked below you, and none when the member list is not there to tell.
export function AliasesCard({ domains, canManage, canViewMembers, me }: {
  domains: { id: string; domain: string }[]; canManage: boolean; canViewMembers: boolean;
  me: { id: string; role: string } | undefined;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["aliases"], queryFn: () => api.aliases(), retry: false });
  const members = useQuery({ queryKey: ["members"], queryFn: () => api.members(), retry: false, enabled: canViewMembers });
  const [local, setLocal] = useState("");
  const [domainId, setDomainId] = useState("");
  const [ownerId, setOwnerId] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () => api.createAlias(local.trim(), domainId || domains[0]?.id || "", ownerId),
    onSuccess: () => { setLocal(""); qc.invalidateQueries({ queryKey: ["aliases"] }); toast(t("aliases.created")); },
    onError: (e) => toast((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteAlias(id),
    onSuccess: () => { setRemoving(null); qc.invalidateQueries({ queryKey: ["aliases"] }); toast(t("aliases.removed")); },
    onError: (e) => toast((e as Error).message),
  });

  const list = q.data?.aliases ?? [];
  const people = members.data ?? [];
  const roleOf = new Map(people.map((m) => [m.id, m.role]));
  const canRemove = (ownerId: string) => canManage && !!me
    && (ownerId === me.id || (roleOf.has(ownerId) && outranks(me.role, roleOf.get(ownerId))));
  const canCreate = canManage && domains.length > 0 && people.length > 0 && local.trim() !== "" && ownerId !== "";

  return (
    <div className="pnl-card">
      <div className="pnl-card-h">
        <div><h3>{t("aliases.title")}</h3><div className="desc">{t("aliases.hint")}</div></div>
      </div>
      <div className="pnl-card-b">
        {canManage && canViewMembers && (
          <div className="alias-new">
            <input className="pnl-input" style={{ width: 160 }} placeholder={t("aliases.localPh")} value={local}
              onChange={(e) => setLocal(e.target.value.replace(/[@\s]/g, ""))} />
            <span className="alias-at">@</span>
            <select className="pnl-select" style={{ width: 200 }} value={domainId || domains[0]?.id || ""} onChange={(e) => setDomainId(e.target.value)}>
              {domains.map((d) => <option key={d.id} value={d.id}>{d.domain}</option>)}
            </select>
            <select className="pnl-select" style={{ width: 240 }} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
              <option value="">{t("aliases.pickOwner")}</option>
              {people.map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}
            </select>
            <button className="pnl-btn primary" disabled={!canCreate || create.isPending} onClick={() => create.mutate()}>
              {t("aliases.create")}
            </button>
          </div>
        )}
        {canManage && canViewMembers && members.isError && <p className="pnl-err">{t("aliases.peopleLoadFailed")}</p>}
        {q.isPending ? <div className="pnl-empty">…</div>
          : q.isError ? <div className="pnl-empty pnl-err">{t("aliases.loadFailed")}</div>
          : list.length === 0 ? <div className="pnl-empty">{t("aliases.none")}</div> : list.map((a) => (
          <div className="pnl-row" key={a.id}>
            <div className="grow">
              <div className="mono">{a.address}</div>
              <div className="sub">{t("aliases.deliversTo", { who: a.owner_email })}</div>
            </div>
            {canRemove(a.owner_id) && (removing === a.id
              ? <InlineConfirm question={t("aliases.removeConfirm", { address: a.address })} actionLabel={t("aliases.remove")}
                  busy={remove.isPending} onConfirm={() => remove.mutate(a.id)} onCancel={() => setRemoving(null)} />
              : <button className="pnl-icon-btn" title={t("aliases.remove")} onClick={() => setRemoving(a.id)}><IcTrash size={16} /></button>)}
          </div>
        ))}
      </div>
    </div>
  );
}
