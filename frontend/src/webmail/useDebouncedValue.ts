import { useEffect, useState } from "react";

// useDebouncedValue returns `value` once it has stopped changing for `ms` milliseconds, so a
// query keyed on typed text runs once per pause instead of once per keystroke. An empty value
// applies at once: clearing a search shows the folder again without a delay.
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === "") { setSettled(value); return; }
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}
