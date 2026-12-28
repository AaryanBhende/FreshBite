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

// The greedy allocation fills lower-ID tables first, leaving at least the final
// table's minimum for the remainder. This is stricter than the sum of seat tiers.
export const getMinimumGuestsForTables = (tables) => evaluateMultiTableMinimums(tables, 0).min_guests_required;

// Zero is a valid integer input for minimum-seat evaluation (and will fail the
// selected table's minimum); negative, fractional, or non-numeric values are invalid.
export const isValidGuestCount = (guests) => {
  if (typeof guests !== 'number' && typeof guests !== 'string') return false;
  if (typeof guests === 'string' && guests.trim() === '') return false;
  const count = Number(guests);
  return Number.isInteger(count) && count >= 0;
};

const zoneOrder = { Indoor: 0, Patio: 1, Bar: 2 };

export const getRecommendedTables = (tables, guests) => (tables || [])
  .filter((table) => table.table_status === 'Free'
    && Number(guests) >= getMinimumGuestsForCapacity(table.capacity)
    && Number(guests) <= Number(table.capacity))
  .slice()
  .sort((a, b) => Number(a.capacity) - Number(b.capacity)
    || (zoneOrder[a.zone] ?? 99) - (zoneOrder[b.zone] ?? 99)
    || String(a.table_number).localeCompare(String(b.table_number), undefined, { numeric: true })
    || Number(a.id) - Number(b.id));
