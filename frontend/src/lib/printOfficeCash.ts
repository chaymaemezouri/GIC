import { officeCashModeLabel } from '../components/OfficeCashFormFields';
import { formatDate, formatMad } from './api';
import { escHtml, printWithCompany } from './companyPrint';
import { printChosenColumns } from './listPrint';

type OfficeRow = {
  date?: string;
  designation?: string;
  direction?: string;
  amount?: number;
  mode?: string | null;
  remark?: string;
  proofFile?: string | null;
  account?: { name?: string } | null;
  reconnuName?: string | null;
  reconnu?: { firstName?: string; lastName?: string } | null;
};

function personLabel(m: OfficeRow) {
  if (m.account?.name) return m.account.name;
  if (m.reconnu) return `${m.reconnu.firstName || ''} ${m.reconnu.lastName || ''}`.trim() || '—';
  return m.reconnuName?.trim() || '—';
}

export async function printOfficeCashReceipt(m: OfficeRow) {
  const debit = m.direction === 'sortie' ? Number(m.amount || 0) : 0;
  const credit = m.direction === 'entree' ? Number(m.amount || 0) : 0;
  const account = personLabel(m);
  const mode = officeCashModeLabel(m.direction === 'sortie' ? 'especes' : m.mode);
  const bodyHtml = `<div class="grid">
    <p><span class="k">Date :</span> ${escHtml(formatDate(m.date as string))}</p>
    <p><span class="k">Compte :</span> ${escHtml(account)}</p>
    <p><span class="k">Désignation :</span> ${escHtml(m.designation || '—')}</p>
    <p><span class="k">Mode :</span> ${escHtml(mode)}</p>
    <p><span class="k">Débit :</span> ${escHtml(debit ? formatMad(debit) : '—')}</p>
    <p><span class="k">Crédit :</span> ${escHtml(credit ? formatMad(credit) : '—')}</p>
    ${m.remark ? `<p><span class="k">Remarque :</span> ${escHtml(m.remark)}</p>` : ''}
    <p><span class="k">Pièce justificatif :</span> ${m.proofFile ? 'Oui' : 'Non'}</p>
  </div>`;
  return printWithCompany({ title: 'Caisse bureau', bodyHtml });
}

export async function printOfficeCashList(
  items: OfficeRow[],
  totals: { sorties: number; entrees: number; solde: number }
) {
  const rows = items.map((m) => {
    const debit = m.direction === 'sortie' ? Number(m.amount || 0) : 0;
    const credit = m.direction === 'entree' ? Number(m.amount || 0) : 0;
    return [
      formatDate(m.date as string), personLabel(m), m.designation || '—', officeCashModeLabel(m.direction === 'sortie' ? 'especes' : m.mode),
      debit ? formatMad(debit) : '—', credit ? formatMad(credit) : '—', m.remark || '—',
    ];
  });
  printChosenColumns({
    title: 'Caisse bureau',
    subtitle: `Débit : ${formatMad(totals.sorties)} · Crédit : ${formatMad(totals.entrees)} · Solde : ${formatMad(totals.solde)}`,
    columns: ['Date', 'Compte', 'Désignation', 'Mode', 'Débit', 'Crédit', 'Remarque'],
    rows,
  });
}
