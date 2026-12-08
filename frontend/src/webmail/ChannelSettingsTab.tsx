import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { backend, type ChatChannel } from "./backend";
import { toast } from "./toast";
import { Switch } from "./Switch";
import { clashesWithGeneral } from "./chatUtils";

// Settings tab (managers): name, topic, visibility and who can add members, saved in a single PATCH.
export function ChannelSettingsTab({ channel }: { channel: ChatChannel }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic ?? "");
  const [listed, setListed] = useState(channel.listed !== false);
  const [restricted, setRestricted] = useState(channel.add_policy === "restricted");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    // The default channel arrives with its translated name: unchanged, it keeps the stored one
    // (an empty name keeps the current name on the backend).
    const next = name.trim() === channel.name ? "" : name.trim();
    if (next && !channel.is_general && clashesWithGeneral(next, t("chat.generalName"))) { toast(t("server.chat.name_taken")); return; }
    setSaving(true);
    try {
      await backend.chatUpdateChannel(channel.id, { name: next, topic: topic.trim(), listed, add_policy: restricted ? "restricted" : "open" });
      void qc.invalidateQueries({ queryKey: ["chat-channels"] });
      toast(t("chat.settingsSaved"));
    } catch (e) { toast((e as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <div className="chan-settings" style={{ marginTop: 0, paddingTop: 0, borderTop: 0, alignItems: "stretch" }}>
      <label>{t("chat.channelName")}<input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("chat.channelNamePh")} /></label>
      <label>{t("chat.topic")}<input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder={t("chat.topicPh")} /></label>
      {channel.kind === "public" && <div className="switch-row full"><span>{t("chat.unlisted")}</span><Switch checked={!listed} onChange={(on) => setListed(!on)} label={t("chat.unlisted")} /></div>}
      <div className="switch-row full"><span>{t("chat.restrictedAdd")}</span><Switch checked={restricted} onChange={setRestricted} label={t("chat.restrictedAdd")} /></div>
      <button className="chipbtn primary" disabled={saving} onClick={() => void save()}>{t("chat.saveSettings")}</button>
    </div>
  );
}
