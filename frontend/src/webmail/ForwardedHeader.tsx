import { useTranslation } from "react-i18next";
import type { ForwardedFrom } from "./backend";
import { chatMessagePath } from "./chatLink";
import { goInternal } from "./richtext";
import { IcForward } from "../panel/icons";

// "Forwarded from {author} in {channel}", linking to the original when the payload names it.
export function ForwardedHeader({ from }: { from: ForwardedFrom }) {
  const { t } = useTranslation();
  // A DM source travels without its name; the default channel is stored as "General".
  const channel = from.channel_name === "General" ? t("chat.generalName") : from.channel_name;
  const text = channel
    ? t("chat.row.forwardedFrom", { author: from.author_name, channel })
    : t("chat.row.forwardedFromDM", { author: from.author_name });
  const path = from.channel_id && from.message_id ? chatMessagePath(from.channel_id, from.message_id) : "";
  return (
    <div className="msg-fwd">
      <IcForward size={12} />
      {path ? <a href={path} onClick={(e) => goInternal(e, path)}>{text}</a> : <span>{text}</span>}
    </div>
  );
}
