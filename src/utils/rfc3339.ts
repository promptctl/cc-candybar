// [LAW:parse-dont-validate][LAW:one-source-of-truth] The one RFC 3339
// timestamp parser: pure and locale-independent (Date.UTC, never the ambient
// Date.parse), so the portable renderer bundle may hold it. A timestamp that
// names no real instant — month 13, 30 February, hour 24 — is no timestamp,
// never the instant Date.UTC would roll it over to.
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/;

const isLeap = (year: number): boolean =>
  (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

function daysIn(year: number, month: number): number {
  return month === 2
    ? isLeap(year)
      ? 29
      : 28
    : [4, 6, 9, 11].includes(month)
      ? 30
      : 31;
}

// Milliseconds since the epoch, or null for text that is no RFC 3339 instant.
export function rfc3339Ms(text: string): number | null {
  const m = RFC3339.exec(text);
  if (m === null) return null;
  const [year, month, day, hour, minute, second] = m
    .slice(1, 7)
    .map(Number) as [number, number, number, number, number, number];
  const offsetHours = Number(m[10] ?? 0);
  const offsetMinutes = Number(m[11] ?? 0);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysIn(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    offsetHours > 23 ||
    offsetMinutes > 59
  )
    return null;
  const fraction = Math.floor(Number(`0.${m[7] ?? "0"}`) * 1000);
  const offsetMs =
    (m[9] === "-" ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000;
  return (
    Date.UTC(year, month - 1, day, hour, minute, second, fraction) - offsetMs
  );
}
