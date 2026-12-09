// Formats summary values for the step's locale.

export type Format = 'text' | 'number' | 'currency' | 'date';

const EMPTY = '–';

export function formatValue(value: unknown, format: Format | undefined, locale: string, currency?: string): string {
  if (value === undefined || value === null || value === '') return EMPTY;
  switch (format ?? 'text') {
    case 'number':
      return typeof value === 'number' ? new Intl.NumberFormat(locale).format(value) : String(value);
    case 'currency':
      if (typeof value !== 'number' || !currency) return String(value);
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      }).format(value);
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return String(value);
      const [y, m, d] = value.split('-').map(Number) as [number, number, number];
      return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(Date.UTC(y, m - 1, d));
    }
    default:
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      return JSON.stringify(value);
  }
}
