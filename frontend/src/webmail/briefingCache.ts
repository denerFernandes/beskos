// The Today briefing is cached in localStorage per user, local day, period and language.
const PREFIX = "mailin.briefing.";

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// The e-mail address carries both the user and the tenant domain.
export function briefingKey(email: string, d: Date, period: string, lang: string): string {
  return `${PREFIX}${email.toLowerCase()}.${localDate(d)}.${period}.${lang}`;
}

// Removes every cached briefing whose key does not start with `keep` (other users, past days).
// Without `keep`, removes all of them.
export function pruneBriefings(keep?: string): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX) && !(keep && k.startsWith(keep))) localStorage.removeItem(k);
    }
  } catch { /* private mode */ }
}

export function briefingDayPrefix(email: string, d: Date): string {
  return `${PREFIX}${email.toLowerCase()}.${localDate(d)}.`;
}
