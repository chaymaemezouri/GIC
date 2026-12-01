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

export function printStampHtml(esc: (value: unknown) => string, when: string) {
  const account = label.trim();
  const line = `Imprimé le ${esc(when)}`;
  return account ? `${line}<br/>Compte : ${esc(account)}` : line;
}
