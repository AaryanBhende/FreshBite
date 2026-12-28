const validDate = (value) => {
  if (!value) return '';
  const text = String(value).trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match && !Number.isNaN(new Date(`${match[1]}T00:00:00`).getTime())) return match[1];
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

const tableText = (row) => {
  if (!row || row.table_number == null || row.table_number === '') return '—';
  return `${String(row.table_zone || '').toLowerCase() === 'bar' ? 'Bar' : 'Table'} ${row.table_number}`;
};

export const normalizeAssignmentHistory = (rows) => (Array.isArray(rows) ? rows : []).map((row, index) => {
  const source = row && typeof row === 'object' ? row : {};
  const timestamp = source.assigned_at || source.created_at;
  const explicitDate = validDate(source.reservation_date);
  const timestampDate = validDate(timestamp);
  const explicitShift = ['lunch', 'dinner'].includes(String(source.shift_code || '').toLowerCase())
    ? String(source.shift_code).toLowerCase() : '';
  const validTimestamp = timestamp && !Number.isNaN(new Date(timestamp).getTime());
  const inferred = !explicitDate || !explicitShift;
  return {
    ...source,
    _key: `${source.source || 'assignment'}-${source.id ?? `${timestamp || 'entry'}-${index}`}`,
    date: explicitDate || timestampDate || 'Undated',
    shift: explicitShift || (validTimestamp ? (new Date(timestamp).getHours() < 16 ? 'lunch' : 'dinner') : 'unknown'),
    shiftInferred: inferred,
    tableText: tableText(source),
    waiterText: source.waiter_name || 'Unassigned',
    isReassignment: source.action === 'reassign' || source.source === 'takeover' || Boolean(source.previous_waiter_name || source.previous_waiter_id),
    isUnassign: source.action === 'unassign',
    _time: validTimestamp ? new Date(timestamp).getTime() : 0,
  };
});

const sortedEntries = (rows) => [...rows].sort((a, b) => a._time - b._time);
const group = (rows, getKey, label = (key) => key) => {
  const map = new Map();
  rows.forEach((entry) => {
    const key = getKey(entry);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entry);
  });
  return [...map.entries()].map(([key, entries]) => ({ key, label: label(key), entries: sortedEntries(entries) }));
};

export const groupAssignmentHistory = (rows, pivot = 'waiter') => {
  const normalized = normalizeAssignmentHistory(rows);
  const byDate = (items) => group(items, (e) => e.date);
  const byShift = (items) => group(items, (e) => e.shift, (key) => ({ lunch: 'Lunch', dinner: 'Dinner', unknown: 'Other / Unscheduled' }[key]));
  const byWaiter = (items) => group(items, (e) => e.waiterText);
  if (pivot === 'table') return group(normalized, (e) => e.tableText).map((table) => ({ ...table, dates: byDate(table.entries).map((date) => ({ ...date, shifts: byShift(date.entries) })) }));
  if (pivot === 'date') return byDate(normalized).map((date) => ({ ...date, shifts: byShift(date.entries).map((shift) => ({ ...shift, waiters: byWaiter(shift.entries) })) }));
  if (pivot === 'shift') return byShift(normalized).map((shift) => ({ ...shift, dates: byDate(shift.entries).map((date) => ({ ...date, waiters: byWaiter(date.entries) })) }));
  return byWaiter(normalized).map((waiter) => ({ ...waiter, dates: byDate(waiter.entries).map((date) => ({ ...date, shifts: byShift(date.entries).map((shift) => ({ ...shift, assignments: shift.entries.filter((e) => !e.isReassignment), reassignments: shift.entries.filter((e) => e.isReassignment) })) })) }));
};

const csvCell = (value) => {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export const assignmentHistoryCsv = (rows, pivot = 'waiter') => {
  const headers = ['Group / Pivot Context', 'Date', 'Shift', 'Shift Source', 'Table', 'Action', 'Previous Waiter', 'Waiter', 'Assigned By', 'Note', 'Timestamp'];
  const normalized = normalizeAssignmentHistory(rows);
  const shiftName = (shift) => ({ lunch: 'Lunch', dinner: 'Dinner', unknown: 'Other / Unscheduled' }[shift] || 'Other / Unscheduled');
  const lines = normalized.map((entry) => {
    const context = pivot === 'table' ? entry.tableText : pivot === 'date' ? entry.date : pivot === 'shift' ? shiftName(entry.shift) : entry.waiterText;
    const shiftSource = entry.shift_code ? 'Confirmed' : entry._time ? 'Estimated' : '—';
    return [context, entry.date, shiftName(entry.shift), shiftSource, entry.tableText, entry.action || 'Assignment', entry.previous_waiter_name || '—', entry.waiterText, entry.assigned_by_name || entry.acted_by_name || 'System', entry.note || '—', entry.assigned_at || entry.created_at || '—'].map(csvCell).join(',');
  });
  return [headers.map(csvCell).join(','), ...lines].join('\r\n');
};
