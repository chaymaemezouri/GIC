/** Compare a search box with a label shown on the page, ignoring accents. */
export function foldSearch(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

export function matchesLabel(query: string, labels: string[]) {
  const q = foldSearch(query);
  if (q.length < 3) return false;
  return labels.some((label) => {
    const text = foldSearch(label);
    return text === q || text.startsWith(q) || q.startsWith(text);
  });
}

/** Extra phone spellings: 0612…, 612…, 212… so the visible number is found either way. */
export function phoneNeedles(query: string) {
  const digits = query.replace(/\D/g, '');
  const needles = new Set<string>();
  if (digits.length >= 6) {
    needles.add(digits);
    if (digits.startsWith('0')) needles.add(digits.slice(1));
    if (digits.startsWith('212')) needles.add(digits.slice(3));
    if (!digits.startsWith('212') && !digits.startsWith('0')) needles.add(`0${digits}`);
  }
  needles.delete(query);
  return [...needles];
}
