import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { backend, type ChatChannel } from "./backend";
import { toast } from "./toast";
import { InlineConfirm } from "./InlineConfirm";
import { IcTrash, IcArchive, IcX } from "../panel/icons";

type Action = "archive" | "leave" | "delete";

// Who sees what in the danger zone. Archiving belongs to the channel OWNER or an organization admin
// (who may not even be a manager of the channel); leaving to any member but the owner; deleting to the owner.
export function dangerActions(channel: ChatChannel, orgAdmin: boolean): Action[] {
  if (channel.kind === "dm") return [];
  const owner = channel.my_role === "owner";
  const out: Action[] = [];
  if (!channel.is_general && (owner || orgAdmin)) out.push("archive");
  if (!owner && !channel.is_general) out.push("leave");
  if (owner) out.push("delete");
  return out;
}

export function ChannelDangerTab({ channel, actions, myUserId, onClose }: { channel: ChatChannel; actions: Action[]; myUserId?: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [confirming, setConfirming] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const channelsChanged = () => { void qc.invalidateQueries({ queryKey: ["chat-channels"] }); void qc.invalidateQueries({ queryKey: ["chat-archived"] }); };
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await fn(); channelsChanged(); if (done) toast(done); onClose(); nav("/mail/chat"); }
    catch (e) { toast((e as Error).message); setBusy(false); }
  };
  const ops: Record<Action, { icon: React.ReactNode; title: string; hint: string; confirm: string; doLabel: string; fn: () => Promise<unknown>; done?: string }> = {
    archive: { icon: <IcArchive size={14} />, title: t("chat.archiveChannel"), hint: t("chat.archiveHint"), confirm: t("chat.archiveConfirm", { name: channel.name }), doLabel: t("chat.archiveDo"), fn: () => backend.chatArchiveChannel(channel.id, true), done: t("chat.archivedDone") },
    leave: { icon: <IcX size={14} />, title: t("chat.panel.leaveChannel"), hint: t("chat.panel.leaveHint"), confirm: t("chat.panel.leaveConfirm", { name: channel.name }), doLabel: t("chat.panel.leaveDo"), fn: () => backend.chatRemoveMember(channel.id, myUserId ?? ""), done: t("chat.panel.leftDone") },
    delete: { icon: <IcTrash size={14} />, title: t("chat.deleteChannel"), hint: t("chat.panel.deleteHint"), confirm: t("chat.deleteChannelConfirm", { name: channel.name }), doLabel: t("chat.panel.deleteDo"), fn: () => backend.chatDeleteChannel(channel.id) },
  };
  return (
    <>
      {actions.map((a) => {
        const op = ops[a];
        return (
          <div key={a} className="chan-settings" style={{ marginTop: 0 }}>
            <h4>{op.title}</h4>
            <p className="wh-hint">{op.hint}</p>
            {confirming === a
              ? <InlineConfirm question={op.confirm} actionLabel={op.doLabel} busy={busy || (a === "leave" && !myUserId)} onConfirm={() => void run(op.fn, op.done)} onCancel={() => setConfirming(null)} />
              : <button className={a === "archive" ? "chipbtn" : "chipbtn danger"} onClick={() => setConfirming(a)}>{op.icon} {op.title}</button>}
          </div>
        );
      })}
    </>
  );
}
