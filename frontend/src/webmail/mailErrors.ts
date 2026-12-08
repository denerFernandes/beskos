import { ApiError } from "./backend";

// apiErrorText is the text to show for a failed call: the API's own message when it came with an
// error_code (already translated by req), otherwise the given translated fallback. Raw server or
// network text never reaches the screen.
export function apiErrorText(e: unknown, fallback: string): string {
  return e instanceof ApiError && e.code ? e.message : fallback;
}
