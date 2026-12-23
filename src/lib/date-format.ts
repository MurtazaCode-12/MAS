/**
 * Strict DD/MM/YY display & YYYY-MM-DD local ISO storage helpers.
 */

export function toLocalISODate(date?: Date | string): string {
  if (typeof date === 'string') {
    const trimmed = date.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const parsedFromIsoPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})T/);
    if (parsedFromIsoPrefix) {
      const d = new Date(trimmed);
      if (!Number.isNaN(d.getTime())) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      }
      return parsedFromIsoPrefix[1];
    }
    const parsedFromDDMMYY = parseDDMMYYToISO(trimmed);
    if (parsedFromDDMMYY) return parsedFromDDMMYY;
  }

  const d = date instanceof Date ? date : date ? new Date(date) : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDateDDMMYY(input: Date | string | null | undefined): string {
  if (input === null || input === undefined) return '';
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return '';
    const dd = String(input.getDate()).padStart(2, '0');
    const mm = String(input.getMonth() + 1).padStart(2, '0');
    const yy = String(input.getFullYear()).slice(-2);
    return `${dd}/${mm}/${yy}`;
  }
  const raw = String(input).trim();
  if (!raw) return '';

  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1].slice(-2)}`;
  }

  const ddmmyyMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (ddmmyyMatch) {
    const dd = ddmmyyMatch[1].padStart(2, '0');
    const mm = ddmmyyMatch[2].padStart(2, '0');
    const yy = ddmmyyMatch[3].slice(-2).padStart(2, '0');
    return `${dd}/${mm}/${yy}`;
  }

  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}/${mm}/${yy}`;
}

export function parseDDMMYYToISO(text: string): string | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [yStr, mStr, dStr] = raw.split('-');
    const y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    const check = new Date(y, m - 1, d);
    if (check.getFullYear() === y && check.getMonth() === m - 1 && check.getDate() === d) {
      return raw;
    }
    return null;
  }

  const m = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2}|\d{4})$/);
  if (!m) return null;

  const day = Number(m[1]);
  const month = Number(m[2]);
  const yearPart = m[3];
  const year = yearPart.length === 2 ? 2000 + Number(yearPart) : Number(yearPart);

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
    return null;
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
