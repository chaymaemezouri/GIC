import { api } from './api';
import { escHtml } from './companyPrint';
import { requestPrintChoice } from '../components/PrintChoiceModal';
import { tStatic } from '../i18n/I18nContext';
import type { PrintSection } from './printBlocks';

export type PrintColumn<T> = {
  label: string;
  value: (row: T) => unknown;
  align?: 'right' | 'center';
  /** Valeur affichée en pied de colonne (ex. somme formatée). */
  total?: (rows: T[]) => string;
  /** Case proposée dans l’impression, décochée par défaut (ex. téléphones). */
  optional?: boolean;
};

export type PrintFilter = [label: string, value: unknown];

const MAX_PAGES = 500;

/**
 * Charge toutes les lignes d'une liste paginée avec les mêmes filtres que l'écran
 * (les paramètres `page` / `limit` fournis sont remplacés).
 */
export async function fetchAllRows<T>(path: string, params?: URLSearchParams | string, pageSize = 100): Promise<T[]> {
  const base = new URLSearchParams(params ?? '');
  base.delete('page');
  base.delete('limit');
  const rows: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    base.set('page', String(page));
    base.set('limit', String(pageSize));
    const sep = path.includes('?') ? '&' : '?';
    const res = await api<{ items?: T[]; pages?: number } | T[]>(`${path}${sep}${base}`);
    if (Array.isArray(res)) return res;
    const items = res.items || [];
    rows.push(...items);
    if (items.length === 0 || page >= (res.pages || 1)) break;
  }
  return rows;
}

function cell(value: unknown) {
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? tStatic('common.yes') : tStatic('common.no');
  return String(value);
}

function alignClass(align?: 'right' | 'center') {
  return align === 'right' ? ' class="r"' : align === 'center' ? ' class="c"' : '';
}

export function buildRowsTableHtml<T>(columns: PrintColumn<T>[], rows: T[]) {
  const visible = columns.filter((c) => !c.optional);
  const hasTotals = visible.some((c) => c.total);
  const head = visible.map((c) => `<th${alignClass(c.align)}>${escHtml(c.label)}</th>`).join('');
  const body = rows
    .map((row) => `<tr>${visible.map((c) => `<td${alignClass(c.align)}>${escHtml(cell(c.value(row)))}</td>`).join('')}</tr>`)
    .join('');
  const foot = hasTotals
    ? `<tfoot><tr>${visible.map((c, i) => `<td${alignClass(c.align)}>${escHtml(c.total ? c.total(rows) : i === 0 ? tStatic('listPrint.total') : '')}</td>`).join('')}</tr></tfoot>`
    : '';
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table>`;
}

export function buildFiltersHtml(filters: PrintFilter[] = []) {
  const active = filters.filter(([, v]) => v != null && v !== '' && v !== false);
  if (active.length === 0) return '';
  return `<div class="print-filters"><span class="k">${escHtml(tStatic('listPrint.filters'))}</span>${active
    .map(([label, v]) => `<span><span class="k">${escHtml(label)} :</span> ${escHtml(String(v))}</span>`)
    .join('')}</div>`;
}

/**
 * Imprime une liste : la sélection si des lignes sont cochées, sinon toutes les lignes
 * correspondant aux filtres actifs (pas seulement la page affichée).
 */
export async function printRows<T>({
  title,
  subtitle,
  filters,
  columns,
  rows,
  selectedCount = 0,
  landscape,
  extraHtml,
  projectId,
  targets,
}: {
  title: string;
  subtitle?: string;
  filters?: PrintFilter[];
  columns: PrintColumn<T>[];
  rows: T[] | (() => Promise<T[]>);
  selectedCount?: number;
  landscape?: boolean;
  projectId?: string;
  targets?: import('./printLog').PrintTarget[];
  /** HTML ajouté avant le tableau (synthèse, totaux…), calculé sur les lignes imprimées. */
  extraHtml?: (rows: T[]) => string;
}) {
  const data = typeof rows === 'function' ? await rows() : rows;
  const filtersHtml = selectedCount > 0 ? '' : buildFiltersHtml(filters);
  const extra = extraHtml ? extraHtml(data) : '';
  const count = selectedCount > 0
    ? tStatic('listPrint.selectedCount', { count: data.length })
    : tStatic('listPrint.rowCount', { count: data.length });
  const sections: PrintSection[] = [];
  if (filtersHtml) sections.push({ id: 'filters', label: tStatic('listPrint.filters'), html: filtersHtml });
  if (extra) sections.push({ id: 'extra', label: tStatic('msg.printSummary'), html: extra });
  columns.forEach((column, index) => {
    sections.push({ id: `col-${index}`, label: column.label, html: '', defaultOff: column.optional });
  });
  requestPrintChoice({
    title,
    subtitle,
    projectId,
    targets,
    landscape: landscape ?? columns.length > 7,
    sections,
    compose: (chosen) => {
      const ids = new Set(chosen.map((section) => section.id));
      const cols = columns.filter((_, index) => ids.has(`col-${index}`));
      const parts: string[] = [];
      if (ids.has('filters') && filtersHtml) parts.push(filtersHtml);
      if (ids.has('extra') && extra) parts.push(extra);
      parts.push(`<p class="print-count">${escHtml(count)}</p>`);
      parts.push(cols.length === 0 || data.length === 0
        ? `<p class="muted">${escHtml(tStatic('listPrint.empty'))}</p>`
        : buildRowsTableHtml(cols, data));
      return parts.join('');
    },
  });
}

/** Tableau déjà chargé : une case par colonne, une seule page imprimée. */
export function printChosenColumns(opts: {
  title: string;
  subtitle?: string;
  columns: string[];
  rows: unknown[][];
  projectId?: string;
  targets?: import('./printLog').PrintTarget[];
}) {
  requestPrintChoice({
    title: opts.title,
    subtitle: opts.subtitle,
    projectId: opts.projectId,
    targets: opts.targets,
    landscape: opts.columns.length > 7,
    sections: opts.columns.map((label, index) => ({ id: `col-${index}`, label, html: '' })),
    compose: (chosen) => {
      const ids = new Set(chosen.map((section) => section.id));
      const cols = opts.columns.map((label, index) => ({ label, index })).filter((col) => ids.has(`col-${col.index}`));
      if (!cols.length) return `<p class="muted">${escHtml(tStatic('listPrint.empty'))}</p>`;
      return `<table><thead><tr>${cols.map((col) => `<th>${escHtml(col.label)}</th>`).join('')}</tr></thead><tbody>${
        opts.rows.map((row) => `<tr>${cols.map((col) => `<td>${escHtml(row[col.index] ?? '—')}</td>`).join('')}</tr>`).join('')
        || `<tr><td colspan="${cols.length}">${escHtml(tStatic('listPrint.empty'))}</td></tr>`
      }</tbody></table>`;
    },
  });
}
