import { escHtml } from './companyPrint';
import { tStatic } from '../i18n/I18nContext';

export type PrintSection = {
  id: string;
  label: string;
  hint?: string;
  html: string;
  /** Présent dans le choix, non coché tant que l’utilisateur ne le demande pas. */
  defaultOff?: boolean;
};

export function printFieldGrid(rows: Array<[string, unknown]>): string {
  return `<div class="grid">${rows
    .map(([label, value]) => {
      const text = value == null || String(value).trim() === '' ? '—' : String(value);
      return `<p><span class="k">${escHtml(label)} :</span> ${escHtml(text)}</p>`;
    })
    .join('')}</div>`;
}

export function printTable(headers: string[], rows: unknown[][], emptyLabel = '—'): string {
  if (!rows.length) return `<p class="muted">${escHtml(emptyLabel)}</p>`;
  return `<table><thead><tr>${headers.map((header) => `<th>${escHtml(header)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => {
      const text = cell == null || String(cell).trim() === '' ? '—' : String(cell);
      return `<td>${escHtml(text)}</td>`;
    }).join('')}</tr>`)
    .join('')}</tbody></table>`;
}

/** Découpe un HTML déjà titré par des h2 en cases à cocher. */
export function sectionsFromHeadings(html: string): PrintSection[] {
  const parts = html.split(/<h2[^>]*>/i);
  const headings = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/gi)];
  const preamble = (parts[0] || '').replace(/<h2[\s\S]*$/i, '').trim();
  const sections: PrintSection[] = [];
  if (preamble) {
    sections.push({ id: 'intro', label: tStatic('msg.printSummary'), html: preamble });
  }
  if (!headings.length) {
    return sections.length ? sections : [{ id: 'document', label: tStatic('tabs.informations'), html }];
  }
  headings.forEach((heading, index) => {
    const label = heading[1].replace(/<[^>]+>/g, '').replace(/^\d+\.\s*/, '').trim();
    const htmlPart = (parts[index + 1] || '').replace(/^[\s\S]*?<\/h2>/i, '');
    sections.push({ id: `part-${index}`, label: label || `${index + 1}`, html: htmlPart });
  });
  return sections;
}

/** Chaque section cochée devient une feuille (saut de page). */
export function joinPrintSections(sections: PrintSection[]): string {
  return sections
    .map((section, index) => `<section class="${index ? 'sheet-page' : ''}"><h2>${escHtml(section.label)}</h2>${section.html}</section>`)
    .join('');
}
