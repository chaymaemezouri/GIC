let label = '';

export function setPrintAccount(user: {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  username?: string | null;
} | null) {
  if (!user) {
    label = '';
    return;
  }
  const name = `${user.firstName || ''} ${user.lastName || ''}`.trim();
  label = name || String(user.email || user.username || '').trim();
}

export function printAccountLabel() {
  return label.trim() || '—';
}

export function printStampParts(value: Date = new Date()) {
  return {
    name: printAccountLabel(),
    date: new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(value),
    time: new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(value),
  };
}

export function printStampHtml(esc: (value: unknown) => string, value: Date = new Date()) {
  const stamp = printStampParts(value);
  return `<span>${esc(stamp.name)}</span><span>${esc(stamp.date)}</span><span>${esc(stamp.time)}</span>`;
}
