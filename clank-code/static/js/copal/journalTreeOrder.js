// Stable document IDs order siblings without renaming documents. Keep order by
// owner/corpus so switching binders or Orb presentations shares the same order.
export function orderJournalRows(rows, ids = []) {
  const positions = new Map(ids.map((id, index) => [id, index]));
  return [...rows].sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity)
    || a.name.localeCompare(b.name));
}

export function insertJournalRow(ids, source, target, after = false) {
  const next = [...new Set(ids)].filter(id => id !== source);
  const index = next.indexOf(target);
  if (index < 0 || source === target) return null;
  next.splice(index + Number(after), 0, source);
  return next;
}
