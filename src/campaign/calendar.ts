// The calendar of a campaign: its first day is a date in its file, and the war clock counts hours from 06:00Z on that day.
// Plain arithmetic (proleptic Gregorian), so any year works and nothing depends on the computer's own clock or time zone.

export interface CampaignDate {
  year: number;
  /** 1 to 12. */
  month: number;
  day: number;
}

/** The Zulu hour at which every campaign starts. */
export const CAMPAIGN_START_ZULU = 6;

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
export const daysInMonth = (year: number, month: number): number => (month === 2 ? (leap(year) ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31);

/** "1986-03-14", or null when there is no such day. */
export function parseCampaignDate(text: string): CampaignDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const date = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
  return date.year >= 1 && date.month >= 1 && date.month <= 12 && date.day >= 1 && date.day <= daysInMonth(date.year, date.month) ? date : null;
}

export function addDays(date: CampaignDate, days: number): CampaignDate {
  let { year, month, day } = date;
  day += days;
  while (day > daysInMonth(year, month)) {
    day -= daysInMonth(year, month);
    if (++month > 12) { month = 1; year++; }
  }
  return { year, month, day };
}

/** "14 MAR 1986" */
export const dateLabel = (d: CampaignDate): string => `${d.day} ${MONTHS[d.month - 1]} ${d.year}`;

/** The date of a moment on the war clock. */
export const dateAfter = (start: CampaignDate, elapsedHours: number): CampaignDate => addDays(start, Math.floor((CAMPAIGN_START_ZULU + Math.max(0, elapsedHours)) / 24));
