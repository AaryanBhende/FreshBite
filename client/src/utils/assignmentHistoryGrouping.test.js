import test from 'node:test';
import assert from 'node:assert/strict';
import { assignmentHistoryCsv, groupAssignmentHistory, normalizeAssignmentHistory } from './assignmentHistoryGrouping.js';

test('infers lunch before 16:00 and dinner from 16:00', () => {
  const entries = normalizeAssignmentHistory([
    { assigned_at: '2026-04-01T15:59:00', table_number: 2 },
    { assigned_at: '2026-04-01T16:00:00', table_number: 3 },
  ]);
  assert.equal(entries[0].shift, 'lunch');
  assert.equal(entries[1].shift, 'dinner');
  assert.equal(entries[0].shiftInferred, true);
});

test('explicit reservation date and shift override timestamp inference', () => {
  const [entry] = normalizeAssignmentHistory([{ assigned_at: '2026-04-01T20:00:00', reservation_date: '2026-03-31', shift_code: 'lunch' }]);
  assert.equal(entry.date, '2026-03-31');
  assert.equal(entry.shift, 'lunch');
  assert.equal(entry.shiftInferred, false);
});

test('classifies action, takeover and previous waiter reassignment; handles malformed fields', () => {
  const entries = normalizeAssignmentHistory([
    { action: 'reassign', previous_waiter_name: 'A', waiter_name: 'B' },
    { source: 'takeover', assigned_at: 'bad', note: 'safe, "quoted"\nnote' },
    { action: 'unassign' },
    null,
  ]);
  assert.ok(entries[0].isReassignment);
  assert.ok(entries[1].isReassignment);
  assert.equal(entries[1].shift, 'unknown');
  assert.equal(entries[2].isUnassign, true);
  assert.equal(entries[3].waiterText, 'Unassigned');
  assert.equal(entries[3].tableText, '—');
});

test('builds all four pivot modes', () => {
  const rows = [{ waiter_name: 'Sam', table_zone: 'Bar', table_number: 4, reservation_date: '2026-04-01', shift_code: 'dinner', action: 'assign' }];
  for (const pivot of ['waiter', 'table', 'date', 'shift']) assert.equal(groupAssignmentHistory(rows, pivot).length, 1);
  assert.equal(groupAssignmentHistory(rows, 'table')[0].label, 'Bar 4');
});

test('CSV escapes quotes/newlines and guards formula values', () => {
  const csv = assignmentHistoryCsv([{ waiter_name: '=SUM(A1)', note: 'hello, "world"\nnext' }]);
  assert.match(csv, /'=SUM\(A1\)/);
  assert.match(csv, /"hello, ""world""\nnext"/);
});
