import test from 'node:test';
import assert from 'node:assert/strict';
import { SHIFT_OVERLAP_SQL, resolveShiftInput } from './reservationShifts.js';

test('shift resolution preserves lunch/dinner definitions and legacy time input', () => {
  assert.equal(resolveShiftInput({ shift: 'lunch' }).shift.code, 'lunch');
  assert.equal(resolveShiftInput({ shift: 'dinner' }).shift.code, 'dinner');
  assert.equal(resolveShiftInput({ time_slot: '12:00' }).shift.code, 'lunch');
  assert.equal(resolveShiftInput({ time_slot: '19:00' }).shift.code, 'dinner');
  assert.ok(resolveShiftInput({ shift: 'brunch' }).error);
});

test('shift overlap predicate checks explicit shift codes and legacy interval overlap', () => {
  assert.match(SHIFT_OVERLAP_SQL, /r\.shift_code = \?/);
  assert.match(SHIFT_OVERLAP_SQL, /r\.shift_code IS NULL/);
  assert.match(SHIFT_OVERLAP_SQL, /COALESCE\(r\.start_time, TIME\(r\.time_slot\)\) < TIME\(\?\)/);
  assert.match(SHIFT_OVERLAP_SQL, /COALESCE\(r\.end_time, ADDTIME\(TIME\(r\.time_slot\), '01:00:00'\)\) > TIME\(\?\)/);
});
