import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { MailService } from "../jmap/mail";
import { backend } from "./backend";
import { findOwn, isOwn, ownAddresses } from "./replyAddressing";

// useComposeFrom holds the composer's From. The choices are only the person's own addresses
// (primary + aliases from /api/me/addresses); a JMAP identity left behind by a removed alias is
// not offered. The display name comes from the matching identity, else from the profile.
export function useComposeFrom(service: MailService, primary: string, initialFrom?: string) {
  const identities = useQuery({ queryKey: ["identities"], queryFn: () => service.identities(), retry: false });
  const myAddr = useQuery({ queryKey: ["my-addresses"], queryFn: () => backend.myAddresses(), retry: false });
  const profile = useQuery({ queryKey: ["my-profile"], queryFn: () => backend.myProfile(), retry: false });
  const [fromAddr, setFromAddr] = useState(initialFrom || primary);

  // Until the address list loads, the only known addresses are the primary and the opening From.
  const mine = useMemo(() => myAddr.data
    ? ownAddresses(primary, [myAddr.data.primary, ...myAddr.data.aliases])
    : ownAddresses(primary, initialFrom ? [initialFrom] : []), [primary, initialFrom, myAddr.data]);

  // A From that is no longer the person's (an alias removed after the draft was saved) reverts to the primary.
  useEffect(() => {
    if (myAddr.data && !isOwn(fromAddr, mine)) setFromAddr(primary);
  }, [myAddr.data, mine, fromAddr, primary]);

  const identityName = (email: string) =>
    (identities.data ?? []).find((i) => i.name.trim() && findOwn(i.email, [email]))?.name.trim();

  const fromOptions = useMemo(() => mine.map((email) => {
    const name = identityName(email);
    return { email, label: name ? `${name} <${email}>` : email };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [mine, identities.data]);

  const fromName = (email: string) => identityName(email) || profile.data?.name?.trim() || undefined;

  return { fromAddr, setFromAddr, fromOptions, fromName };
}
