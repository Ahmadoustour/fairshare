/**
 * FairShare - Timezone-Safe Date Utility
 * Prevents UTC midnight calendar day shift (e.g. 2026-10-19 displaying as 2026-10-18)
 * by anchoring date components to local noon.
 */

export function formatLocalDate(
  dateInput: string | Date | undefined | null,
  isArabic: boolean = false,
  options?: Intl.DateTimeFormatOptions
): string {
  if (!dateInput) return '';

  try {
    if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateInput)) {
      const datePart = dateInput.slice(0, 10);
      const [year, month, day] = datePart.split('-').map(Number);
      if (year && month && day) {
        // Construct local date at noon so no time zone offset crosses midnight
        const safeDate = new Date(year, month - 1, day, 12, 0, 0);
        return safeDate.toLocaleDateString(
          isArabic ? 'ar-SA' : 'en-US',
          options || { year: 'numeric', month: 'short', day: 'numeric' }
        );
      }
    }

    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(
      isArabic ? 'ar-SA' : 'en-US',
      options || { year: 'numeric', month: 'short', day: 'numeric' }
    );
  } catch {
    return String(dateInput);
  }
}

export function formatLocalDateTime(
  dateInput: string | Date | undefined | null,
  isArabic: boolean = false
): string {
  if (!dateInput) return '';
  try {
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString(isArabic ? 'ar-SA' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(dateInput);
  }
}

/**
 * Converts a Date or ISO string to the "YYYY-MM-DDTHH:mm" format expected by <input type="datetime-local" />
 * while preserving the user's exact local time.
 */
export function toLocalDatetimeInputString(dateInput?: string | Date | null): string {
  if (!dateInput) return '';
  try {
    const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
    if (isNaN(d.getTime())) return '';
    const localMs = d.getTime() - d.getTimezoneOffset() * 60000;
    return new Date(localMs).toISOString().slice(0, 16);
  } catch {
    return '';
  }
}

/**
 * Parses a "YYYY-MM-DDTHH:mm" value from <input type="datetime-local" /> into a standard ISO string.
 */
export function parseLocalDateTimeInput(val?: string | null): string | undefined {
  if (!val || !val.trim()) return undefined;
  try {
    const d = new Date(val);
    if (isNaN(d.getTime())) return undefined;
    return d.toISOString();
  } catch {
    return undefined;
  }
}

/**
 * Smart calendar month arithmetic handling leap years and variable month lengths
 * (e.g. 2028-01-31 + 1 month = 2028-02-29 in leap year; 2027-01-31 + 1 month = 2027-02-28).
 */
export function addMonthsSmart(dateInput: string | Date, months: number): Date {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : new Date(dateInput.getTime());
  if (isNaN(d.getTime())) return new Date();
  const origDay = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + months);
  const daysInTargetMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(origDay, daysInTargetMonth));
  return d;
}
