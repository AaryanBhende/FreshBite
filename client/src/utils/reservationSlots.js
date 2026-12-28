/**
 * Fixed full-shift reservation helpers.
 *
 * FreshBite table reservations use two fixed, non-overlapping daily shifts
 * instead of hourly slots + duration:
 * - lunch:  11:00 AM – 4:00 PM  (start_time '11:00:00', end_time '16:00:00')
 * - dinner:  7:00 PM – 11:00 PM (start_time '19:00:00', end_time '23:00:00')
 */

export const RESERVATION_SHIFTS = Object.freeze({
  lunch: Object.freeze({
    code: 'lunch',
    name: 'Lunch',
    label: '11:00 AM – 4:00 PM',
    start_time: '11:00:00',
    end_time: '16:00:00',
  }),
  dinner: Object.freeze({
    code: 'dinner',
    name: 'Dinner',
    label: '7:00 PM – 11:00 PM',
    start_time: '19:00:00',
    end_time: '23:00:00',
  }),
});

// Alias kept for callers that prefer the shorter name.
export const SHIFTS = RESERVATION_SHIFTS;

export const getMinimumGuestsForCapacity = (capacity) => {
  const seats = Number(capacity);
  if (seats >= 8) return 5;
  if (seats >= 6) return 4;
  if (seats >= 4) return 2;
  return 1;
};

const orderSelectedTables = (tables) => (tables || []).slice().sort((a, b) => {
  const aId = Number(a.id ?? a.table_id);
  const bId = Number(b.id ?? b.table_id);
  return Number.isFinite(aId) && Number.isFinite(bId) ? aId - bId : 0;
});

export const allocateGuestsAcrossTables = (tables, guests) => {
  let remaining = Number(guests);
  return orderSelectedTables(tables).map((table) => {
    const capacity = Number(table.capacity) || 0;
    const assignedGuests = Number.isFinite(remaining) ? Math.min(capacity, Math.max(0, remaining)) : 0;
    remaining -= assignedGuests;
    return {
      table_id: table.id ?? table.table_id ?? null,
      capacity,
      min_guests_required: getMinimumGuestsForCapacity(capacity),
      assigned_guests: assignedGuests,
    };
  });
};

export const evaluateMultiTableMinimums = (tables, guests) => {
  const orderedTables = orderSelectedTables(tables);
  let minGuestsRequired = 1;
  if (orderedTables.length) {
    minGuestsRequired = orderedTables.slice(0, -1).reduce((sum, table) => sum + Number(table.capacity || 0), 0)
      + getMinimumGuestsForCapacity(orderedTables.at(-1).capacity);
  }
  const allocations = allocateGuestsAcrossTables(orderedTables, guests);
  const guestCount = Number(guests);
  const assignedTotal = allocations.reduce((sum, table) => sum + table.assigned_guests, 0);
  const belowMinimum = allocations
    .filter((table) => table.assigned_guests < table.min_guests_required)
    .map((table) => ({ ...table, shortfall: table.min_guests_required - table.assigned_guests }));
  return {
    valid: orderedTables.length > 0 && Number.isInteger(guestCount) && guestCount >= 0
      && assignedTotal === guestCount && belowMinimum.length === 0,
    min_guests_required: minGuestsRequired,
    allocations,
    below_minimum_table_ids: belowMinimum.map((table) => table.table_id).filter((id) => id != null),
    table_minimum_shortfalls: belowMinimum,
  };
};

export const getMinimumGuestsForTables = (tables) => evaluateMultiTableMinimums(tables, 0).min_guests_required;

export const getRecommendedTables = (tables, guests) => (tables || [])
  .filter((table) => table.table_status === 'Free'
    && Number(guests) >= getMinimumGuestsForCapacity(table.capacity)
    && Number(guests) <= Number(table.capacity))
  .slice()
  .sort((a, b) => Number(a.capacity) - Number(b.capacity)
    || ['Indoor', 'Patio', 'Bar'].indexOf(a.zone) - ['Indoor', 'Patio', 'Bar'].indexOf(b.zone)
    || String(a.table_number).localeCompare(String(b.table_number), undefined, { numeric: true })
    || Number(a.id) - Number(b.id));

// Ordered shift list (lunch then dinner) for selectors and maps.
export const RESERVATION_SHIFT_LIST = Object.freeze([RESERVATION_SHIFTS.lunch, RESERVATION_SHIFTS.dinner]);

const isShiftCode = (code) => code === 'lunch' || code === 'dinner';

export const getLocalReservationDate = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

/**
 * Derives a shift code from a legacy `HH:MM` / `HH:MM:SS` time string.
 * Times before 16:00 map to 'lunch'; 16:00 and later map to 'dinner'.
 * Returns '' when the value is not a valid time string.
 */
export const deriveShiftFromTime = (value) => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value ?? '').trim());
  if (!match) return '';
  const hour = Number(match[1]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return '';
  return hour < 16 ? 'lunch' : 'dinner';
};

/**
 * Normalizes any accepted input into a shift code ('lunch' | 'dinner' | '').
 * Accepts:
 * - a shift code string ('lunch' / 'dinner')
 * - a legacy time string ('12:00' / '12:00:00')
 * - a reservation-like object using `shift_code` / `shift`, falling back to
 *   the legacy `start_time` / `time_slot` interval fields.
 */
export const normalizeShiftCode = (value) => {
  if (value == null) return '';
  if (typeof value === 'string') {
    const code = value.trim().toLowerCase();
    return isShiftCode(code) ? code : deriveShiftFromTime(value);
  }
  const explicit = String(value.shift_code ?? value.shift ?? '').trim().toLowerCase();
  if (isShiftCode(explicit)) return explicit;
  return deriveShiftFromTime(value.start_time ?? value.time_slot);
};

/**
 * Resolves the full shift definition for any accepted input (see normalizeShiftCode).
 * Returns the frozen shift object or null when the input cannot be resolved.
 */
export const getShiftDefinition = (value) => {
  const code = normalizeShiftCode(value);
  return code ? RESERVATION_SHIFTS[code] : null;
};

/**
 * True when the shift's start time on the given calendar date is already past.
 * Used to disable expired shifts for "today" reservations.
 */
export const isReservationShiftInPast = (date, shift, now = new Date()) => {
  const def = getShiftDefinition(shift);
  if (!date || !def) return false;
  const [year, month, day] = String(date).split('-').map(Number);
  const [hour, minute] = def.start_time.split(':').map(Number);
  if (!year || !month || !day) return false;
  return new Date(year, month - 1, day, hour, minute) <= now;
};

// -- Display formatting helpers --

const formatMinutes = (minutes) => {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const value = hour % 12 || 12;
  const period = hour < 12 ? 'AM' : 'PM';
  return `${value}:${String(minute).padStart(2, '0')} ${period}`;
};

/**
 * Formats a start/end time pair (accepting `HH:MM` or `HH:MM:SS`) as a
 * human range such as `11:00 AM – 4:00 PM`.
 */
export const formatReservationRange = (start, end) => {
  const toMinutes = (value) => {
    const [hour = 0, minute = 0] = String(value ?? '').slice(0, 5).split(':').map(Number);
    return (Number(hour) || 0) * 60 + (Number(minute) || 0);
  };
  return `${formatMinutes(toMinutes(start))} – ${formatMinutes(toMinutes(end))}`;
};

/** Shift display name, e.g. 'Lunch'. */
export const formatShiftName = (value) => getShiftDefinition(value)?.name || '';

/** Shift time-window label, e.g. '11:00 AM – 4:00 PM'. */
export const formatShiftLabel = (value) => getShiftDefinition(value)?.label || '';

/** Combined name and window, e.g. 'Lunch · 11:00 AM – 4:00 PM'. */
export const formatShiftDescription = (value) => {
  const def = getShiftDefinition(value);
  return def ? `${def.name} · ${def.label}` : '';
};
