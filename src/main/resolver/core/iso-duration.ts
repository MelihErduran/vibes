/**
 * ISO 8601 durations as `videos.list` gives them (`contentDetails.duration`): `PT3M33S`,
 * `PT1H2M3S`, `P1DT2H`. YouTube reports `P0D` for a live broadcast and leaves the field out for
 * an upcoming premiere; the caller treats a missing field as null without asking this.
 */

/**
 * Weeks, days, hours, minutes and seconds; seconds may have a fraction. Years and months are
 * not accepted: their length depends on the calendar, and YouTube never uses them.
 */
const ISO_DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/u;

const SECONDS = [7 * 86_400, 86_400, 3_600, 60, 1] as const;

/** The duration in seconds, or null for anything that is not one (including `P` and `PT`). */
export function parseIsoDuration(text: string): number | null {
  const match = ISO_DURATION.exec(text.trim());
  if (match === null) return null;
  const fields: (string | undefined)[] = match.slice(1);
  if (fields.every((field) => field === undefined)) return null;
  // `T` must be followed by a time: `P1DT` is not a duration.
  if (text.trim().endsWith('T')) return null;
  return fields.reduce(
    (total, field, i) => total + (field === undefined ? 0 : Number(field) * (SECONDS[i] ?? 0)),
    0,
  );
}
