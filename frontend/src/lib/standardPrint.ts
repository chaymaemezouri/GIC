import { escHtml } from './companyPrint';
import { requestPrintChoice } from '../components/PrintChoiceModal';
import type { PrintTarget } from './printLog';
import type { PrintSection } from './printBlocks';

export function standardTableHtml(intro: string, headers: string[], rows: string[][]) {
  const head = headers.map((h) => `<th>${escHtml(h)}</th>`).join('');
  const body = rows.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')
    || '<tr><td colspan="6">—</td></tr>';
  return `<p style="margin:0 0 12px">${escHtml(intro)}</p><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>${signatureSlotsHtml()}`;
}

export function signatureSlotsHtml() {
  return `<div class="sign-slots"><div class="sign-slot">Établi par<div class="sign-line"></div></div><div class="sign-slot">Cachet et signature<div class="sign-line"></div></div><div class="sign-slot">Reçu par<div class="sign-line"></div></div></div>`;
}

export function printStandardTable(title: string, intro: string, headers: string[], rows: string[][], targets?: PrintTarget[]) {
  const sections: PrintSection[] = [
    { id: 'intro', label: intro.trim().slice(0, 80) || title, html: `<p>${escHtml(intro)}</p>` },
    ...headers.map((header, index) => ({ id: `col-${index}`, label: header, html: '' })),
    { id: 'sign', label: 'Signatures', html: signatureSlotsHtml() },
  ];
  requestPrintChoice({
    title,
    targets,
    sections,
    compose: (chosen) => {
      const ids = new Set(chosen.map((section) => section.id));
      const cols = headers.map((header, index) => ({ header, index })).filter((col) => ids.has(`col-${col.index}`));
      const table = cols.length
        ? `<table><thead><tr>${cols.map((col) => `<th>${escHtml(col.header)}</th>`).join('')}</tr></thead><tbody>${
          rows.map((row) => `<tr>${cols.map((col) => `<td>${escHtml(row[col.index] ?? '')}</td>`).join('')}</tr>`).join('')
          || '<tr><td>—</td></tr>'
        }</tbody></table>`
        : '';
      return `${ids.has('intro') ? `<p>${escHtml(intro)}</p>` : ''}${table}${ids.has('sign') ? signatureSlotsHtml() : ''}`;
    },
  });
}
