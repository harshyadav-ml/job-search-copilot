/**
 * apps/web/lib/csv.ts
 *
 * CSV encoding helper that neutralizes spreadsheet formula injection (SEC-08).
 */

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;

export function sanitizeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? "" : String(value);
  const safe = FORMULA_TRIGGER_RE.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}
