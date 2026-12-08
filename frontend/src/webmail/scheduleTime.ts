// Custom date and time for scheduling and reminders (value of an <input type="datetime-local">).

/** Local "YYYY-MM-DDTHH:mm" for a date, the format datetime-local accepts as value/min. */
export function toLocalInputValue(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The date for a datetime-local value, or null when it is empty, malformed or not after `now`. */
export function parseFutureDateTime(value: string, now: Date = new Date()): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const d = new Date(value); // no zone in the string: interpreted as local time
  return Number.isNaN(d.getTime()) || d.getTime() <= now.getTime() ? null : d;
}
