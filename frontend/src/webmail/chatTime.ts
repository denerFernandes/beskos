// Chat timestamps (law 4.5: Intl, in the reader's locale). Separate from util.shortTime, which the
// mail list uses and which shows only the date for other days.

// Time of a message, always with hours and minutes ("14:05" / "2:05 PM").
export function chatTimeLabel(iso: string, locale: string): string {
  return new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

// Full date and time, for the tooltip of a message timestamp.
export function chatTimeTitle(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale, { dateStyle: "full", timeStyle: "short" });
}

// Calendar day in the reader's time zone, as a comparable key.
export function localDayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// True when `iso` falls on a different local day than `prevIso` (or there is no previous message).
export function startsNewDay(iso: string, prevIso?: string): boolean {
  return !prevIso || localDayKey(iso) !== localDayKey(prevIso);
}

// Label of a day separator: "Today", "Yesterday" (translated by the caller) or the full date.
// The year is omitted for the current year.
export function chatDayLabel(iso: string, locale: string, labels: { today: string; yesterday: string }, now = new Date()): string {
  const d = new Date(iso);
  const key = localDayKey(iso);
  if (key === localDayKey(now.toISOString())) return labels.today;
  const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (key === localDayKey(y.toISOString())) return labels.yesterday;
  return d.toLocaleDateString(locale, {
    weekday: "long", day: "numeric", month: "long",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}
