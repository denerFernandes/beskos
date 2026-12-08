import { describe, it, expect } from "vitest";
import { agendaItems, briefingMarkdown, dueTone, myPendingTasks } from "./todayData";
import { notifLink } from "./notifText";
import type { CalEvent } from "./calendarApi";
import type { BoardDetail, Card } from "./kanbanApi";

const ev = (id: string, starts: string, extra: Partial<CalEvent> = {}): CalEvent => ({
  id, title: id, description: "", location: "", color: "", starts_at: starts, ends_at: starts,
  source_email_id: "", tags: [], meeting_room: "", ...extra,
});

describe("agendaItems", () => {
  it("sorts by start, puts all-day first and drops declined invitations", () => {
    const out = agendaItems([
      ev("own17", "2026-12-08T17:00:00"),
      ev("inv09", "2026-12-08T09:00:00", { invited: true, my_rsvp: "accepted" }),
      ev("declined", "2026-12-08T10:00:00", { invited: true, my_rsvp: "declined" }),
      ev("allday", "2026-12-08T00:00:00", { all_day: true }),
    ]);
    expect(out.map((e) => e.id)).toEqual(["allday", "inv09", "own17"]);
  });
});

const card = (id: string, extra: Partial<Card> = {}): Card => ({
  id, column_id: "c", title: id, description: "", label: "", due: "", priority: "", source_email_id: "",
  position: 0, contact_id: null, assignee_id: null, assignee: "", assignee_name: null, number: 1, ...extra,
});

describe("myPendingTasks", () => {
  it("keeps first-column cards assigned to me (main or co-assignee), dated first", () => {
    const board: BoardDetail = {
      board: { id: "b1", name: "B" },
      columns: [
        { column: { id: "c0", name: "To do", color: "", position: 0 }, cards: [
          card("nodue", { assignee_id: "me" }),
          card("other", { assignee_id: "someone", due: "2026-12-01" }),
          card("late", { assignee_id: "me", due: "2026-12-10" }),
          card("co", { due: "2026-12-09" }),
        ] },
        { column: { id: "c1", name: "Doing", color: "", position: 1 }, cards: [card("later", { assignee_id: "me" })] },
      ],
      assignees: [{ card_id: "co", user_id: "me", name: "Me" }],
    };
    const out = myPendingTasks([board], "me");
    expect(out.map((x) => x.card.id)).toEqual(["co", "late", "nodue"]);
    expect(out[0].boardId).toBe("b1");
  });
});

describe("dueTone", () => {
  const now = new Date(2026, 11, 8, 15, 0);
  it("marks today and overdue as today, future as soon", () => {
    expect(dueTone("2026-12-08", now)).toBe("today");
    expect(dueTone("2026-12-01", now)).toBe("today");
    expect(dueTone("2026-12-09", now)).toBe("soon");
  });
});

describe("briefingMarkdown", () => {
  it("turns headings into bold lines", () => {
    expect(briefingMarkdown("## End of day\ntext")).toBe("**End of day**\ntext");
    expect(briefingMarkdown("### **Tomorrow** ###")).toBe("**Tomorrow**");
  });
});

describe("notifLink", () => {
  it("rewrites the old calendar path only", () => {
    expect(notifLink("/mail/calendar")).toBe("/mail/cal");
    expect(notifLink("/mail/calendar/abc?d=x")).toBe("/mail/cal/abc?d=x");
    expect(notifLink("/mail/calendarx")).toBe("/mail/calendarx");
    expect(notifLink("/mail/chat/1")).toBe("/mail/chat/1");
  });
});
