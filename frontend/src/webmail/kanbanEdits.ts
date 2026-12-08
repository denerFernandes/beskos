// Pure helpers of the Kanban board and the task modal, kept apart so they can be tested.
import type { Card, CardPatch } from "./kanbanApi";

export type CardForm = Required<Pick<CardPatch, "title" | "description" | "label" | "due" | "start_date" | "priority" | "assignee_id" | "contact_id" | "color">>;

// changedCardFields keeps the form fields whose value differs from the card as it was when editing
// began. Sending only those leaves a colleague's concurrent edit of another field in place.
export function changedCardFields(fields: CardForm, base: Card): CardPatch {
  const before: CardForm = {
    title: base.title, description: base.description, label: base.label, due: base.due,
    start_date: base.start_date ?? "", priority: base.priority || "normal", assignee_id: base.assignee_id ?? "",
    contact_id: base.contact_id ?? "", color: base.color ?? "",
  };
  const out: CardPatch = {};
  for (const k of Object.keys(fields) as (keyof CardForm)[]) {
    if (fields[k] !== before[k]) out[k] = fields[k];
  }
  return out;
}

// dropOrder builds the target column's order after a drop: the dragged card is inserted before
// beforeId (or at the end). movedId is set only when the card comes from another column.
export function dropOrder(columnCardIds: string[], dragged: string, beforeId: string | null): { ids: string[]; movedId?: string } {
  const ids = columnCardIds.filter((id) => id !== dragged);
  const at = beforeId ? ids.indexOf(beforeId) : -1;
  if (at >= 0) ids.splice(at, 0, dragged); else ids.push(dragged);
  return { ids, movedId: columnCardIds.includes(dragged) ? undefined : dragged };
}

// cardPersonKey identifies a card's primary assignee: the user id, or "legacy:<text>" for an assignee
// who was never a user (migration 00026), or "" when unassigned. Two people with the same name stay
// apart because the key is the id, not the name.
export function cardPersonKey(c: Pick<Card, "assignee_id" | "assignee">): string {
  if (c.assignee_id) return c.assignee_id;
  return c.assignee ? "legacy:" + c.assignee : "";
}
