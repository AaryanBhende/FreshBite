import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateGuestsAcrossTables, evaluateMultiTableMinimums, getMinimumGuestsForCapacity, getMinimumGuestsForTables, getRecommendedTables, isValidGuestCount } from './reservationRules.js';

test('minimum guest rules cover capacities one through eight and above', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 10].map(getMinimumGuestsForCapacity), [1, 1, 1, 2, 2, 4, 4, 5, 5]);
});

test('recommendations require Free status and rank tight fit then zone/table order', () => {
  const tables = [
    { id: 6, capacity: 6, zone: 'Indoor', table_number: '1', table_status: 'Free' },
    { id: 4, capacity: 4, zone: 'Bar', table_number: '2', table_status: 'Free' },
    { id: 3, capacity: 4, zone: 'Indoor', table_number: '8', table_status: 'Free' },
    { id: 2, capacity: 4, zone: 'Indoor', table_number: '2', table_status: 'Free' },
    { id: 1, capacity: 4, zone: 'Patio', table_number: '1', table_status: 'Booked' },
  ];
  assert.deepEqual(getRecommendedTables(tables, 3).map((table) => table.id), [2, 3, 4]);
  assert.deepEqual(getRecommendedTables(tables, 1).map((table) => table.id), []);
});

test('fallback recommendations include only larger fitting Free tables', () => {
  const tables = [
    { id: 1, capacity: 2, zone: 'Indoor', table_number: '1', table_status: 'Free' },
    { id: 2, capacity: 4, zone: 'Indoor', table_number: '2', table_status: 'Free' },
    { id: 3, capacity: 6, zone: 'Indoor', table_number: '3', table_status: 'Free' },
  ];
  assert.deepEqual(getRecommendedTables(tables, 5).map((table) => table.id), [3]);
});

test('recommendations enforce the minimum for every guest count from one through six', () => {
  const tables = [1, 2, 3, 4, 5, 6, 8, 10].map((capacity) => ({
    id: capacity, capacity, zone: 'Indoor', table_number: String(capacity), table_status: 'Free',
  }));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((guests) => getRecommendedTables(tables, guests).map((table) => table.capacity)), [
    [1, 2, 3], [2, 3, 4, 5], [3, 4, 5], [4, 5, 6], [5, 6, 8, 10], [6, 8, 10],
  ]);
});

test('four guests cannot use an eight-seat table; five guests can', () => {
  const tables = [
    { id: 8, capacity: 8, zone: 'Indoor', table_number: '8', table_status: 'Free' },
    { id: 6, capacity: 6, zone: 'Indoor', table_number: '6', table_status: 'Free' },
    { id: 4, capacity: 4, zone: 'Indoor', table_number: '4', table_status: 'Free' },
  ];
  assert.equal(getMinimumGuestsForCapacity(8), 5);
  assert.deepEqual(getRecommendedTables(tables, 4).map((table) => table.id), [4, 6]);
  assert.deepEqual(getRecommendedTables(tables, 5).map((table) => table.id), [6, 8]);
});

test('minimum boundaries accept exactly the tier minimum through table capacity', () => {
  for (const [capacity, minimum] of [[1, 1], [2, 1], [4, 2], [6, 4], [8, 5]]) {
    const table = { id: capacity, capacity, zone: 'Indoor', table_number: String(capacity), table_status: 'Free' };
    for (let guests = 0; guests <= capacity + 1; guests += 1) {
      assert.equal(getRecommendedTables([table], guests).length === 1, guests >= minimum && guests <= capacity,
        `capacity ${capacity}, guests ${guests}`);
    }
  }
});

test('greedy minimum includes full earlier tables plus the final table minimum', () => {
  const fourAndTwo = [{ capacity: 4 }, { capacity: 2 }];
  const sixAndTwo = [{ capacity: 6 }, { capacity: 2 }];
  assert.equal(getMinimumGuestsForTables(fourAndTwo), 5);
  assert.equal(getMinimumGuestsForTables(sixAndTwo), 7);
  assert.equal(getMinimumGuestsForTables([{ capacity: 6 }]), 4);
  assert.equal(getMinimumGuestsForTables([{ capacity: 8 }]), 5);
  assert.equal(getMinimumGuestsForTables([]), 1);
});

test('greedy allocation enforces per-table minima for the requested multi-table cases', () => {
  const cases = [
    [[{ id: 1, capacity: 4 }, { id: 2, capacity: 4 }], [4, 5, 6, 8], [false, false, true, true]],
    [[{ id: 1, capacity: 6 }, { id: 2, capacity: 4 }], [5, 6], [false, false]],
    [[{ id: 1, capacity: 8 }, { id: 2, capacity: 4 }], [6, 7], [false, false]],
  ];
  for (const [tables, guestsList, expected] of cases) {
    guestsList.forEach((guests, index) => {
      assert.equal(evaluateMultiTableMinimums(tables, guests).valid, expected[index], `${tables.map((t) => t.capacity)} seats, ${guests} guests`);
    });
  }
  assert.deepEqual(allocateGuestsAcrossTables([{ id: 1, capacity: 4 }, { id: 2, capacity: 4 }], 5).map((row) => row.assigned_guests), [4, 1]);
  assert.deepEqual(evaluateMultiTableMinimums([{ id: 1, capacity: 4 }, { id: 2, capacity: 4 }], 5).table_minimum_shortfalls, [
    { table_id: 2, capacity: 4, min_guests_required: 2, assigned_guests: 1, shortfall: 1 },
  ]);
});

test('allocation order is numeric table ID and each failing table ID is reported', () => {
  const result = evaluateMultiTableMinimums([{ id: 20, capacity: 4 }, { id: 10, capacity: 4 }], 5);
  assert.deepEqual(result.allocations.map((row) => [row.table_id, row.assigned_guests]), [[10, 4], [20, 1]]);
  assert.deepEqual(result.below_minimum_table_ids, [20]);
  assert.equal(result.min_guests_required, 6);
});

test('zero enters minimum-seat evaluation while empty, negative, fractional, and invalid values fail validation', () => {
  assert.equal(isValidGuestCount(0), true);
  assert.equal(isValidGuestCount('0'), true);
  for (const guests of ['', ' ', -1, '-2', 1.5, '1.5', 'invalid', NaN, Infinity, false, true, null, {}, []]) {
    assert.equal(isValidGuestCount(guests), false, String(guests));
  }
});

test('recommendations use numeric IDs when table numbers repeat across zones and return empty when none qualify', () => {
  const tables = [
    { id: 31, capacity: 4, zone: 'Patio', table_number: '1', table_status: 'Free' },
    { id: 19, capacity: 4, zone: 'Indoor', table_number: '1', table_status: 'Free' },
    { id: 7, capacity: 4, zone: 'Bar', table_number: '1', table_status: 'Booked' },
    { id: 22, capacity: 8, zone: 'Indoor', table_number: '2', table_status: 'Free' },
  ];
  assert.deepEqual(getRecommendedTables(tables, 4).map((table) => table.id), [19, 31]);
  assert.deepEqual(getRecommendedTables(tables.map((table) => ({ ...table, table_status: 'Booked' })), 4), []);
  assert.deepEqual(getRecommendedTables(tables, 0), []);
});
