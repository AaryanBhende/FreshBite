export function validCalendarDay(value) {
  if (!value) return null;
  const text = String(value);
  const dateOnly = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    const check = new Date(Number(year), Number(month) - 1, Number(day));
    if (check.getFullYear() === Number(year) && check.getMonth() === Number(month) - 1 && check.getDate() === Number(day)) {
      return `${year}-${month}-${day}`;
    }
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function daySequenceLabels(records, { keyOf, dayOf, sortOf, tieOf }) {
  const labels = new Map();
  if (!Array.isArray(records) || records.length === 0) return labels;
  const dated = records.map((record) => ({
    key: keyOf(record),
    day: validCalendarDay(dayOf(record)),
    sort: sortOf(record),
    tie: String(tieOf(record) ?? ''),
  }));
  dated.sort((a, b) => {
    if (a.day && b.day && a.day !== b.day) return a.day.localeCompare(b.day);
    if (a.day && !b.day) return -1;
    if (!a.day && b.day) return 1;
    return a.sort - b.sort || a.tie.localeCompare(b.tie);
  });
  const counters = new Map();
  for (const item of dated) {
    if (!item.key) continue;
    if (!item.day) {
      labels.set(item.key, 'Date unavailable');
      continue;
    }
    const sequence = (counters.get(item.day) || 0) + 1;
    counters.set(item.day, sequence);
    labels.set(item.key, String(sequence).padStart(3, '0'));
  }
  return labels;
}

export function timestampFor(value) {
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? Number.MAX_SAFE_INTEGER : timestamp;
}
