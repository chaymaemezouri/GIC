import {
  escHtml,
  type CompanyPrintSettings,
} from './companyPrint';
import { requestPrintChoice } from '../components/PrintChoiceModal';
import type { PrintSection } from './printBlocks';

export type BankTransferPerson = {
  id: string;
  source: 'ouvrier' | 'equipe';
  firstName: string;
  lastName: string;
  cin?: string | null;
  bankName?: string | null;
  rib?: string | null;
  category?: string | null;
  /** Net restant à virer pour la période. */
  amount?: number | null;
};

export type { CompanyPrintSettings } from './companyPrint';

function nl2br(s: string) {
  return escHtml(s).replace(/\n/g, '<br/>');
}

/** Impression pro — lettre banque + liste Nom / CIN / Banque / RIB */
export function printBankTransferList(
  people: BankTransferPerson[],
  settings: CompanyPrintSettings,
  opts?: { periodLabel?: string; bankFilter?: string },
) {
  const title = settings.bankLetterTitle || 'Demande de virement de salaires';
  const intro =
    settings.bankLetterIntro ||
    'Madame, Monsieur,\n\nNous vous prions de bien vouloir procéder au virement des salaires au profit des bénéficiaires dont la liste figure ci-après.';
  const footer = settings.bankLetterFooter || '';
  const columns = ['#', 'Nom & prénom', 'CIN', 'Banque', 'RIB', 'Montant à payer', 'Type'];
  const money = (value: number) => new Intl.NumberFormat('fr-MA', {
    style: 'currency',
    currency: 'MAD',
    maximumFractionDigits: 0,
  }).format(value);
  const cells = people.map((p, i) => [
    String(i + 1),
    `${p.lastName || ''} ${p.firstName || ''}`.trim(),
    p.cin || '—',
    p.bankName || '—',
    p.rib || '—',
    money(Number(p.amount) || 0),
    `${p.source === 'equipe' ? 'Équipe' : 'Ouvrier'}${p.category ? ` · ${p.category}` : ''}`,
  ]);
  const total = people.reduce((sum, person) => sum + (Number(person.amount) || 0), 0);
  const sections: PrintSection[] = [
    { id: 'intro', label: 'Lettre', html: `<div class="intro">${nl2br(intro)}</div>` },
    ...columns.map((label, index) => ({ id: `col-${index}`, label, html: '' })),
    { id: 'sign', label: 'Signature', html: '' },
  ];
  requestPrintChoice({
    title,
    subtitle: opts?.periodLabel,
    sections,
    compose: (chosen) => {
      const ids = new Set(chosen.map((section) => section.id));
      const cols = columns.map((label, index) => ({ label, index })).filter((col) => ids.has(`col-${col.index}`));
      const table = cols.length
        ? `<table><thead><tr>${cols.map((col) => `<th>${escHtml(col.label)}</th>`).join('')}</tr></thead><tbody>${
          cells.map((row) => `<tr>${cols.map((col) => `<td>${escHtml(row[col.index])}</td>`).join('')}</tr>`).join('')
          || '<tr><td class="muted">Aucun bénéficiaire sélectionné</td></tr>'
        }</tbody></table><p class="muted">${people.length} bénéficiaire${people.length > 1 ? 's' : ''} — total à virer <strong>${escHtml(money(total))}</strong> — document destiné à l’établissement bancaire</p>`
        : '';
      const sign = ids.has('sign')
        ? `<div class="sign"><div class="sign-box">Cachet &amp; signature du promoteur<div class="sign-line">${escHtml(settings.companyName || 'GIC — Expertise & Consulting')}</div></div></div>`
        : '';
      return `${opts?.bankFilter ? `<p class="muted">Banque filtrée : <strong>${escHtml(opts.bankFilter)}</strong></p>` : ''}${ids.has('intro') ? `<div class="intro">${nl2br(intro)}</div>` : ''}${table}${footer && ids.has('intro') ? `<div class="muted">${nl2br(footer)}</div>` : ''}${sign}`;
    },
  });
}
