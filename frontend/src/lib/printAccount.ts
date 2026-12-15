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
  const account = String(user.email || user.username || '').trim();
  label = [name, account].filter(Boolean).join(' · ');
}

export function printAccountLabel() {
  return label.trim() || '—';
}

export function printStampHtml(esc: (value: unknown) => string, when: string) {
  return `Imprimé le ${esc(when)}<br/>Compte : ${esc(printAccountLabel())}`;
}
