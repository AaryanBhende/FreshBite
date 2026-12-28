/**
 * Fixed full-shift reservation definitions and helpers.
 * FreshBite supports two non-overlapping daily shifts:
 * - lunch:  11:00:00 – 16:00:00 (11:00 AM – 4:00 PM)
 * - dinner: 19:00:00 – 23:00:00 (7:00 PM – 11:00 PM)
 */

export const SHIFTS = Object.freeze({
  lunch: Object.freeze({
    code: 'lunch',
    label: 'Lunch (11:00 AM – 4:00 PM)',
    start_time: '11:00:00',
    end_time: '16:00:00',
    time_slot: '11:00',
  }),
  dinner: Object.freeze({
    code: 'dinner',
    label: 'Dinner (7:00 PM – 11:00 PM)',
    start_time: '19:00:00',
    end_time: '23:00:00',
    time_slot: '19:00',
  }),
});

export const SHIFT_LIST = Object.freeze([SHIFTS.lunch, SHIFTS.dinner]);

const normalizeShiftCode = (shift) => (typeof shift === 'string' ? shift.trim().toLowerCase() : '');

/**
 * Returns true if the given value is a valid shift code ('lunch' or 'dinner').
 */
export const isValidShift = (shift) => {
  const code = normalizeShiftCode(shift);
  return code === 'lunch' || code === 'dinner';
};

/**
 * Returns the shift definition object for 'lunch' or 'dinner', or null if invalid.
 */
export const getShiftDefinition = (shift) => {
  const code = normalizeShiftCode(shift);
  return isValidShift(code) ? SHIFTS[code] : null;
};

/**
 * Derives a shift code ('lunch' or 'dinner') from a legacy HH:MM or HH:MM:SS time string.
 * Times before 16:00 map to 'lunch'; 16:00 and later map to 'dinner'.
 */
export const deriveShiftFromTimeSlot = (timeSlot) => {
  if (typeof timeSlot !== 'string' && typeof timeSlot !== 'number') return null;
  const raw = String(timeSlot).trim();
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!match) return null;

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] !== undefined ? Number(match[3]) : 0;

  if (
    !Number.isInteger(hour) || hour < 0 || hour > 23 ||
    !Number.isInteger(minute) || minute < 0 || minute > 59 ||
    !Number.isInteger(second) || second < 0 || second > 59
  ) {
    return null;
  }

  return hour < 16 ? 'lunch' : 'dinner';
};

/**
 * Resolves a shift definition from explicit `shift` or temporary legacy `time_slot`.
 * Returns `{ shift }` on success or `{ error }` on invalid/missing input.
 */
export const resolveShiftInput = ({ shift, time_slot: timeSlot } = {}) => {
  const hasShift = shift !== undefined && shift !== null && String(shift).trim() !== '';
  if (hasShift) {
    const def = getShiftDefinition(shift);
    if (!def) {
      return { error: "Invalid shift. Must be 'lunch' or 'dinner'." };
    }
    return { shift: def };
  }

  const hasTimeSlot = timeSlot !== undefined && timeSlot !== null && String(timeSlot).trim() !== '';
  if (hasTimeSlot) {
    const derived = deriveShiftFromTimeSlot(timeSlot);
    if (!derived) {
      return { error: "Invalid time_slot. Provide shift 'lunch' or 'dinner'." };
    }
    return { shift: SHIFTS[derived] };
  }

  return { error: "shift ('lunch' or 'dinner') is required." };
};

/**
 * Derives the shift definition for a stored reservation row (using shift_code or legacy times).
 */
export const deriveShiftFromReservation = (row) => {
  const fromCode = getShiftDefinition(row?.shift_code);
  if (fromCode) return fromCode;
  const fromTime = deriveShiftFromTimeSlot(row?.start_time || row?.time_slot);
  return fromTime ? SHIFTS[fromTime] : null;
};

/**
 * Shared SQL predicate matching a reservation row `r` that occupies `shiftDef`.
 * Checks `r.shift_code = ?` when populated, or falls back to interval overlap for un-backfilled rows.
 */
export const SHIFT_OVERLAP_SQL =
  "(r.shift_code = ? OR (r.shift_code IS NULL AND COALESCE(r.start_time, TIME(r.time_slot)) < TIME(?) AND COALESCE(r.end_time, ADDTIME(TIME(r.time_slot), '01:00:00')) > TIME(?)))";
