import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation } from "@tanstack/react-query";
import { playSound } from "./sounds";
import { backend } from "./backend";
import { toast } from "./toast";
import { IcUsers } from "../panel/icons";

// Host's waiting room: pending guests. Polling + admit/deny. Shown to every host (owner and
// co-hosts) whatever the access was at join time: the owner can switch to approval mid-call, and
// requests made before a switch to public still wait for a decision.
export function HostLobby({ meetingId }: { meetingId: string }) {
  const { t } = useTranslation();
  // refetchIntervalInBackground: without it TanStack Query STOPS polling once the window loses
  // focus -- which is exactly when this matters. A host working in another window only learned
  // about someone waiting at the door on coming back, and the knock arrived with all of the delay
  // at once.
  const q = useQuery({
    queryKey: ["lobby", meetingId], queryFn: () => backend.meetLobby(meetingId),
    refetchInterval: 3000, refetchIntervalInBackground: true, retry: false,
  });
  const admit = useMutation({ mutationFn: (id: string) => backend.meetAdmit(id), onSuccess: () => q.refetch(), onError: (e) => toast((e as Error).message) });
  const deny = useMutation({ mutationFn: (id: string) => backend.meetDeny(id), onSuccess: () => q.refetch(), onError: (e) => toast((e as Error).message) });
  const pending = q.data?.pending ?? [];

  // Knocks once PER PERSON. The list is re-polled every 3 seconds and returns the same
  // requests as long as no one dismisses them — playing on every poll would give an alarm of 20 knocks
  // per minute until the host reacts, which is the surest way to make them mute the sound.
  const announced = useRef<Set<string>>(new Set());
  useEffect(() => {
    const fresh = pending.filter((k) => !announced.current.has(k.id));
    if (!fresh.length) return;
    fresh.forEach((k) => announced.current.add(k.id));
    playSound("meetKnock");
  }, [pending]);

  if (!pending.length) return null;
  return (
    <div className="host-lobby">
      <div className="hl-title"><IcUsers size={14} /> {t("meet.lobbyTitle")}</div>
      {pending.map((k) => (
        <div className="hl-item" key={k.id}>
          <span className="grow">{k.name}</span>
          <button className="hl-admit" onClick={() => admit.mutate(k.id)}>{t("meet.admit")}</button>
          <button className="hl-deny" onClick={() => deny.mutate(k.id)}>{t("meet.deny")}</button>
        </div>
      ))}
    </div>
  );
}
