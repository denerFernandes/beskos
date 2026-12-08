// Pure helpers behind the Today screen: which events, which tasks, and in what order.
import type { CalEvent } from "./calendarApi";
import type { BoardDetail, Card } from "./kanbanApi";

// Most boards a person sees are scanned for their tasks; past this the list stops growing.
export const MAX_TASK_BOARDS = 20;

/** Today's agenda: declined invitations dropped, all-day events first, then by start time. */
export function agendaItems(events: CalEvent[]): CalEvent[] {
  return events
    .filter((e) => e.my_rsvp !== "declined")
    .slice()
    .sort((a, b) => {
      if (!!a.all_day !== !!b.all_day) return a.all_day ? -1 : 1;
      return new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime();
    });
}

export interface TodayTask { card: Card; boardId: string }

/**
 * The person's pending tasks: cards in the first column of each board that are assigned to them
 * (main assignee or co-assignee). Dated tasks come first, earliest due date first.
 */
export function myPendingTasks(boards: BoardDetail[], meId: string): TodayTask[] {
  const out: TodayTask[] = [];
  for (const b of boards) {
    const first = b.columns[0];
    if (!first) continue;
    const coAssigned = new Set((b.assignees ?? []).filter((a) => a.user_id === meId).map((a) => a.card_id));
    for (const card of first.cards) {
      if (card.assignee_id === meId || coAssigned.has(card.id)) out.push({ card, boardId: b.board.id });
    }
  }
  return out.sort((a, b) => {
    const da = a.card.due || "", db = b.card.due || "";
    if (!da !== !db) return da ? -1 : 1;
    return da.localeCompare(db);
  });
}

// A due value is a calendar date ("YYYY-MM-DD", possibly with a time part); read it as local midnight.
function dueDate(due: string): Date | null {
  const d = new Date(due.slice(0, 10) + "T00:00");
  return isNaN(d.getTime()) ? null : d;
}

/** "today" when the task is due today or overdue, "soon" otherwise. */
export function dueTone(due: string, now: Date): "today" | "soon" {
  const d = dueDate(due);
  if (!d) return "soon";
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  return d.getTime() <= start.getTime() ? "today" : "soon";
}

/** The due date in the user's locale (law 4.5); the raw value when it cannot be parsed. */
export function fmtDue(due: string, locale: string): string {
  const d = dueDate(due);
  return d ? d.toLocaleDateString(locale, { day: "2-digit", month: "short" }) : due;
}

/** Markdown headings ("## Title") become bold lines; the shared renderer has no headings. */
export function briefingMarkdown(text: string): string {
  return text.replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, (_, title: string) => `**${title.replace(/\*/g, "")}**`);
}
