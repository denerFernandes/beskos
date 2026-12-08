import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { backend, type ChatMember } from "./backend";
import { Avatar } from "./Avatar";
import { IcX, IcMail } from "../panel/icons";

// Member profile card (on clicking the name/avatar): details + buttons.
export function MemberProfile({ member, me, onClose, onOpenDM }: { member: ChatMember; me: string; onClose: () => void; onOpenDM: (email: string) => void }) {
  const { t } = useTranslation();
  const isMe = member.email === me;
  const statusQ = useQuery({ queryKey: ["user-status", member.email], queryFn: () => backend.userStatus(member.email), retry: false, enabled: !member.status_emoji && !member.status_text });
  const stEmoji = member.status_emoji || statusQ.data?.emoji || "";
  const stText = member.status_text || statusQ.data?.text || "";
  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 340 }}>
        <div className="member-profile">
          <button className="ib prof-x" title={t("common.close")} onClick={onClose}><IcX size={15} /></button>
          <Avatar name={member.name} email={member.email} userId={member.user_id} size={48} className="prof-av" />
          <div className="prof-name">{member.name || member.email}</div>
          {(stEmoji || stText) && <div className="prof-status">{stEmoji} {stText}</div>}
          <div className="prof-email">{member.email}</div>
          {member.role && member.role !== "member" && <span className="role-badge" style={{ marginTop: 6 }}>{t(member.role === "owner" ? "chat.roleOwner" : "chat.roleManager")}</span>}
          {!isMe && (
            <div className="prof-actions">
              <button className="add" onClick={() => onOpenDM(member.email)}><IcMail size={15} /> {t("chat.message")}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
