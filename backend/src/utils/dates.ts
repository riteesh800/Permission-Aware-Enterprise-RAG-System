export function parseDbDate(val: unknown): Date | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed) return null;

  // Normalize SQLite UTC format "YYYY-MM-DD HH:MM:SS(.ffffff)" into ISO UTC
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed) && !/[Zz]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const iso = trimmed.replace(" ", "T") + "Z";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(trimmed) && !/[Zz]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const d = new Date(trimmed + "Z");
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Format a Date in SQLite's lexicographically sortable UTC string:
 * "YYYY-MM-DD HH:MM:SS.SSS" (consistent with SQLite CURRENT_TIMESTAMP).
 */
export function toSqliteUtc(date: Date = new Date()): string {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  return iso.replace("T", " ").replace("Z", "");
}

export function formatIsoUtc(val: unknown): string | null {
  const d = parseDbDate(val);
  if (!d) return null;
  return d.toISOString();
}

export function toBool(val: unknown): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  if (typeof val === "string") return val === "1" || val.toLowerCase() === "true";
  return false;
}
