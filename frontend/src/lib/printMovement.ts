import { formatDate, formatMad } from './api';
import { escHtml, printWithCompany } from './companyPrint';
import { printChosenColumns } from './listPrint';

export function displayMovementRemark(raw?: string | null) {
  return String(raw || '')
    .replace(/GIC_[A-Z_]+:\S+/g, '')
    .replace(/\s*·\s*/g, ' · ')
    .replace(/^[ ·]+|[ ·]+$/g, '')
    .trim();
}

export async function printMovementReceipt(m: Record<string, unknown>) {
  const account = m.account as { name?: string } | undefined;
  const remark = displayMovementRemark(String(m.remark || ''));
  const bodyHtml = `<div class="grid">
    <p><span class="k">Date :</span> ${escHtml(formatDate(m.date as string))}</p>
    <p><span class="k">Compte :</span> ${escHtml(account?.name || '—')}</p>
    <p><span class="k">Désignation :</span> ${escHtml(m.designation || '—')}</p>
    <p><span class="k">Mode :</span> ${escHtml(m.mode || '—')}</p>
    <p><span class="k">Débit :</span> ${escHtml(Number(m.debit) ? formatMad(Number(m.debit)) : '—')}</p>
    <p><span class="k">Crédit :</span> ${escHtml(Number(m.credit) ? formatMad(Number(m.credit)) : '—')}</p>
    <p><span class="k">N° d'opération :</span> ${escHtml(m.operationNo || '—')}</p>
    ${Number(m.credit) ? `<p><span class="k">Réf. interne :</span> ${escHtml(m.internalRef || '—')}</p><p><span class="k">Payeur :</span> ${escHtml(m.payerName || '—')}</p>` : ''}
    ${Number(m.debit) ? `<p><span class="k">Bénéficiaire :</span> ${escHtml(m.reconnuName || '—')}</p>` : ''}
    <p><span class="k">Remarque :</span> ${escHtml(remark || '—')}</p>
    <p><span class="k">Notation à discuter :</span> ${escHtml(String(m.notation || '').trim() || '—')}</p>
    <p><span class="k">Pièce justificatif :</span> ${m.proofFile ? 'Oui' : 'Non'}</p>
  </div>`;
  return printWithCompany({
    title: 'Pièce de balance',
    bodyHtml,
    targets: m.id ? [{ entity: 'CashMovement', id: String(m.id) }] : undefined,
  });
}

export async function printMovementList(
  items: Array<Record<string, unknown>>,
  totals: { debit: number; credit: number; solde: number }
) {
  const rows = items.map((m) => {
    const account = m.account as { name?: string } | undefined;
    return [
      formatDate(m.date as string),
      m.designation || '—',
      account?.name || '—',
      m.mode || '—',
      displayMovementRemark(String(m.remark || '')) || '—',
      String(m.notation || '').trim() || '—',
      Number(m.debit) ? formatMad(Number(m.debit)) : '—',
      Number(m.credit) ? formatMad(Number(m.credit)) : '—',
    ];
  });
  printChosenColumns({
    title: 'Balance & finance',
    subtitle: `Débit : ${formatMad(totals.debit)} · Crédit : ${formatMad(totals.credit)} · Solde : ${formatMad(totals.solde)}`,
    columns: ['Date', 'Désignation', 'Compte', 'Mode', 'Remarque', 'Notation', 'Débit', 'Crédit'],
    rows,
  });
}
