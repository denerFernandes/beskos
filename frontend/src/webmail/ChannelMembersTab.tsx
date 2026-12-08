import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { backend, colleaguesApi, type ChatChannel } from "./backend";
import { toast } from "./toast";
import { Avatar } from "./Avatar";
import { InlineConfirm } from "./InlineConfirm";
import { QueryError } from "./QueryError";
import { IcChevron } from "../panel/icons";

const PAGE_SIZE = 20;

// Members tab: add (by policy), search, promote/demote and remove (with inline confirmation).
export function ChannelMembersTab({ channel, me, canManage }: { channel: ChatChannel; me: string; canManage: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [pick, setPick] = useState("");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const [removing, setRemoving] = useState<string | null>(null);
  // Members with search + pagination on the SERVER (handles large channels).
  const membersQ = useQuery({ queryKey: ["chat-members", channel.id, filter, page], queryFn: () => backend.chatMembersSearch(channel.id, filter, page), retry: false });
  const colleagues = useQuery({ queryKey: ["colleagues"], queryFn: () => colleaguesApi.list(), retry: false });
  const canAdd = canManage || channel.add_policy !== "restricted";
  const members = membersQ.data?.members ?? [];
  const total = membersQ.data?.total ?? 0;
  const q = pick.trim().toLowerCase();
  // Adding is idempotent on the server (ON CONFLICT), so there is no need to exclude existing members.
  const candidates = q ? (colleagues.data ?? []).filter((c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)).slice(0, 6) : [];
  const refresh = () => { void membersQ.refetch(); void qc.invalidateQueries({ queryKey: ["chat-channels"] }); };

  const add = async (email: string) => { try { await backend.chatAddMember(channel.id, email); setPick(""); refresh(); } catch (e) { toast((e as Error).message); } };
  const remove = async (userId: string) => { try { await backend.chatRemoveMember(channel.id, userId); setRemoving(null); refresh(); } catch (e) { toast((e as Error).message); } };
  const setRole = async (userId: string, role: "manager" | "member") => { try { await backend.chatSetMemberRole(channel.id, userId, role); refresh(); } catch (e) { toast((e as Error).message); } };

  return (
    <>
      {canAdd && (
        <div className="rcpt-in" style={{ position: "relative", marginBottom: 12 }}>
          <input autoFocus value={pick} onChange={(e) => setPick(e.target.value)} placeholder={t("chat.addMemberPh")} />
          {colleagues.isError && <p className="wh-hint" role="alert">{t("chat.panel.peopleLoadError")}</p>}
          {candidates.length > 0 && (
            <div className="rcpt-sugg">
              {candidates.map((c) => (
                <button key={c.id} type="button" onMouseDown={(e) => { e.preventDefault(); void add(c.email); }}>
                  <Avatar name={c.name} email={c.email} size={28} />
                  <span className="nm">{c.name || c.email}{c.email === me ? t("chat.youSuffix") : ""}</span><span className="em">{c.email}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="chan-members-head">
        <span>{t("chat.membersCount", { n: total })}</span>
        <input className="chan-filter" value={filter} onChange={(e) => { setPage(1); setFilter(e.target.value); }} placeholder={t("chat.searchMembers")} />
      </div>
      <div className="chan-members">
        {membersQ.isError && <QueryError message={t("chat.panel.membersLoadError")} onRetry={() => void membersQ.refetch()} />}
        {membersQ.isLoading && <div className="empty" style={{ padding: 18 }}>…</div>}
        {membersQ.isSuccess && members.length === 0 && <div className="empty" style={{ padding: 18 }}>{t("chat.noMembersFound")}</div>}
        {members.map((m) => (
          <div key={m.user_id} className="chan-member" style={removing === m.user_id ? { flexWrap: "wrap" } : undefined}>
            <Avatar name={m.name} email={m.email} userId={m.user_id} size={28} />
            <div className="who"><b>{m.name || m.email}</b><small>{m.email}</small></div>
            {m.role !== "member" && <span className="role-badge">{t(m.role === "owner" ? "chat.roleOwner" : "chat.roleManager")}</span>}
            {canManage && m.role !== "owner" && m.email !== me && removing !== m.user_id && (
              <div className="member-actions">
                <button className="chipbtn" onClick={() => void setRole(m.user_id, m.role === "manager" ? "member" : "manager")}>
                  {t(m.role === "manager" ? "chat.demote" : "chat.promote")}
                </button>
                <button className="chipbtn danger" onClick={() => setRemoving(m.user_id)}>{t("chat.removeMember")}</button>
              </div>
            )}
            {removing === m.user_id && (
              <InlineConfirm question={t("chat.panel.removeConfirm", { name: m.name || m.email })} actionLabel={t("chat.removeMember")} onConfirm={() => void remove(m.user_id)} onCancel={() => setRemoving(null)} />
            )}
          </div>
        ))}
      </div>
      {total > PAGE_SIZE && (
        <div className="ann-pager">
          <button className="ib" title={t("common.prevPage")} aria-label={t("common.prevPage")} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}><IcChevron size={16} className="left" /></button>
          <span>{t("announce.pageOf", { page, pages: Math.ceil(total / PAGE_SIZE) })}</span>
          <button className="ib" title={t("common.nextPage")} aria-label={t("common.nextPage")} disabled={page * PAGE_SIZE >= total} onClick={() => setPage((p) => p + 1)}><IcChevron size={16} className="right" /></button>
        </div>
      )}
    </>
  );
}
