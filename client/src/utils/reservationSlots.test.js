import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateGuestsAcrossTables, evaluateMultiTableMinimums, getMinimumGuestsForCapacity, getMinimumGuestsForTables, getRecommendedTables } from './reservationSlots.js';

test('client minimum-seat helper applies the 8-seat tier', () => {
  assert.equal(getMinimumGuestsForCapacity(8), 5);
  assert.equal(getMinimumGuestsForCapacity(10), 5);
  assert.equal(getMinimumGuestsForCapacity(6), 4);
  assert.equal(getMinimumGuestsForCapacity(4), 2);
  assert.equal(getMinimumGuestsForCapacity(2), 1);
});

test('four guests are recommended to 4/6-seat tables instead of 8-seat tables', () => {
  const tables = [4, 6, 8].map((capacity) => ({
    id: capacity, capacity, zone: 'Indoor', table_number: String(capacity), table_status: 'Free',
  }));
  assert.deepEqual(getRecommendedTables(tables, 4).map((table) => table.capacity), [4, 6]);
  assert.deepEqual(getRecommendedTables(tables, 5).map((table) => table.capacity), [6, 8]);
});

test('client multi-table minimum matches greedy fill then remainder behavior', () => {
  assert.equal(getMinimumGuestsForTables([{ capacity: 4 }, { capacity: 2 }]), 5);
  assert.equal(getMinimumGuestsForTables([{ capacity: 6 }, { capacity: 2 }]), 7);
  assert.equal(getMinimumGuestsForTables([{ capacity: 8 }]), 5);
});

test('client greedy allocation matches per-table minimum cases', () => {
  const cases = [
    [[{ id: 1, capacity: 4 }, { id: 2, capacity: 4 }], [4, 5, 6, 8], [false, false, true, true]],
    [[{ id: 1, capacity: 6 }, { id: 2, capacity: 4 }], [5, 6], [false, false]],
    [[{ id: 1, capacity: 8 }, { id: 2, capacity: 4 }], [6, 7], [false, false]],
  ];
  for (const [tables, guestsList, expected] of cases) {
    guestsList.forEach((guests, index) => assert.equal(evaluateMultiTableMinimums(tables, guests).valid, expected[index]));
  }
  assert.deepEqual(allocateGuestsAcrossTables([{ id: 1, capacity: 4 }, { id: 2, capacity: 4 }], 5).map((row) => row.assigned_guests), [4, 1]);
});

test('recommendation identity and no-free fallback use numeric table IDs', () => {
  const tables = [
    { id: 31, capacity: 4, zone: 'Patio', table_number: '1', table_status: 'Free' },
    { id: 19, capacity: 4, zone: 'Indoor', table_number: '1', table_status: 'Free' },
  ];
  assert.deepEqual(getRecommendedTables(tables, 4).map((table) => table.id), [19, 31]);
  assert.deepEqual(getRecommendedTables(tables.map((table) => ({ ...table, table_status: 'Booked' })), 4), []);
});
