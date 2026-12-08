// Reply and forward subject prefixes. Mail clients localize the prefix (Outlook in German writes
// "AW:", in Portuguese "RES:"), so an already-prefixed subject is recognized in any of the common
// forms and is not prefixed again. An optional counter ("Re[2]:") is accepted too.
const REPLY_RE = /^\s*(re|aw|res|sv|r)\s*(\[\d+\])?\s*:/i;
const FORWARD_RE = /^\s*(fwd?|wg|enc|tr|rv)\s*(\[\d+\])?\s*:/i;

export function replySubject(subject: string | null | undefined): string {
  const s = subject ?? "";
  return REPLY_RE.test(s) ? s : `Re: ${s}`;
}

export function forwardSubject(subject: string | null | undefined): string {
  const s = subject ?? "";
  return FORWARD_RE.test(s) ? s : `Fwd: ${s}`;
}
