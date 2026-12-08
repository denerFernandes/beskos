// Size formatting for Drive: a unit ladder (kB, MB, GB, TB, PB) in the user's locale via Intl.
// Binary steps (1 kB = 1024 bytes), the convention of the storage quota. The ladder starts at
// kilobytes; a non-empty file never reads as zero.
const UNITS = ["kilobyte", "megabyte", "gigabyte", "terabyte", "petabyte"] as const;

export function formatBytes(bytes: number, locale: string): string {
  const n = Math.max(0, bytes);
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < UNITS.length - 1) { value /= 1024; i++; }
  if (n > 0 && value < 0.1) value = 0.1;
  return new Intl.NumberFormat(locale, {
    style: "unit", unit: UNITS[i], unitDisplay: "short", maximumFractionDigits: value >= 100 ? 0 : 1,
  }).format(value);
}

// A quota of 0 or less means the plan has no storage cap.
export const isUnlimitedQuota = (max: number) => max <= 0;

// Keeps a file's extension through a rename: the office editor sends the new title without it,
// and a file without its extension no longer opens in the editor.
export function keepExtension(oldName: string, newName: string): string {
  const dot = oldName.lastIndexOf(".");
  const name = newName.trim();
  if (dot <= 0 || !name) return name;
  const ext = oldName.slice(dot);
  return name.toLowerCase().endsWith(ext.toLowerCase()) ? name : name + ext;
}
