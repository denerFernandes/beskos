import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { backend, type ChatChannel } from "./backend";
import { WebhooksSection } from "./WebhooksSection";
import { ChannelMembersTab } from "./ChannelMembersTab";
import { ChannelSettingsTab } from "./ChannelSettingsTab";
import { ChannelDangerTab, dangerActions } from "./ChannelDangerTab";

type Tab = "members" | "settings" | "integrations" | "danger";

// Members and channel settings modal, split in tabs: Members / Settings / Integrations / Danger zone.
// Who can add depends on the policy (open = any member; restricted = managers only). Managers
// (owner/manager) edit settings and integrations; the danger zone depends on the role (see dangerActions).
export function ChannelPanel({ channel, me, onClose }: { channel: ChatChannel; me: string; onClose: () => void }) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>("members");
  const meQ = useQuery({ queryKey: ["me"], queryFn: () => backend.me(), retry: false, staleTime: Infinity });
  const orgAdmin = ["owner", "admin", "internal_admin"].includes(meQ.data?.role ?? "");
  const canManage = channel.my_role === "owner" || channel.my_role === "manager";
  const dm = channel.kind === "dm";
  const danger = dangerActions(channel, orgAdmin);
  const tabs: { id: Tab; label: string }[] = [{ id: "members", label: t("chat.panel.tabMembers") }];
  if (canManage && !dm) tabs.push({ id: "settings", label: t("chat.panel.tabSettings") }, { id: "integrations", label: t("chat.panel.tabIntegrations") });
  if (danger.length > 0) tabs.push({ id: "danger", label: t("chat.panel.tabDanger") });

  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 520, maxWidth: "94vw" }}>
        <header><span>{dm ? channel.name : `#${channel.name}`}</span><button className="ib" title={t("common.close")} aria-label={t("common.close")} onClick={onClose}>✕</button></header>
        {tabs.length > 1 && (
          <div className="chat-tabs" role="tablist" aria-label={t("chat.panel.tabsLabel")}>
            {tabs.map((x) => <button key={x.id} role="tab" aria-selected={tab === x.id} className={tab === x.id ? "on" : ""} onClick={() => setTab(x.id)}>{x.label}</button>)}
          </div>
        )}
        <div className="body" style={{ maxHeight: "70vh", overflowY: "auto", paddingTop: 14 }}>
          {tab === "members" && <ChannelMembersTab channel={channel} me={me} canManage={canManage} />}
          {tab === "settings" && <ChannelSettingsTab channel={channel} />}
          {tab === "integrations" && <WebhooksSection channelId={channel.id} />}
          {tab === "danger" && <ChannelDangerTab channel={channel} actions={danger} myUserId={meQ.data?.id} onClose={onClose} />}
        </div>
      </div>
    </div>
  );
}
