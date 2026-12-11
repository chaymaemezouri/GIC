import * as XLSX from 'xlsx';

export type ColumnSpec = {
  key: string;
  aliases: string[];
  avoid?: string[];
  fallback: number;
};

export function cellText(value: unknown) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function normHeader(value: unknown) {
  return cellText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const HEADER_HINTS = ['prenom', 'nom', 'email', 'mail', 'telephone', 'tel', 'cin', 'projet', 'ville', 'categorie', 'salaire', 'groupe', 'entreprise', 'societe', 'ice', 'raison', 'banque'];

function headerScore(row: unknown[]) {
  const cells = row.map((c) => normHeader(c).replace(/ /g, '')).filter((h) => h.length > 0 && h.length < 40);
  if (cells.length < 2) return 0;
  return cells.filter((h) => HEADER_HINTS.some((hint) => h === hint || h.startsWith(hint) || h.endsWith(hint))).length;
}

function columnIndex(header: string[], aliases: string[], avoid: string[], used?: Set<number>) {
  const cells = header.map(normHeader);
  const compact = cells.map((h) => h.replace(/ /g, ''));
  const avoidC = avoid.map((a) => normHeader(a).replace(/ /g, ''));
  const blocked = (i: number) => used?.has(i) || avoidC.some((a) => a && compact[i].includes(a));
  const aliasesN = aliases.map((a) => normHeader(a));
  const aliasesC = aliasesN.map((a) => a.replace(/ /g, ''));

  const find = (pred: (cell: string, compactCell: string, alias: string, aliasC: string) => boolean) => {
    for (let a = 0; a < aliasesN.length; a++) {
      const i = cells.findIndex((h, idx) => !blocked(idx) && pred(h, compact[idx], aliasesN[a], aliasesC[a]));
      if (i >= 0) return i;
    }
    return -1;
  };

  const exact = find((h, _c, alias) => h === alias);
  if (exact >= 0) return exact;
  const exactCompact = find((_h, c, _a, aliasC) => c === aliasC);
  if (exactCompact >= 0) return exactCompact;
  return find((_h, c, _a, aliasC) => aliasC.length >= 3 && (c.startsWith(aliasC) || c.endsWith(aliasC)));
}

export function mapRows(buffer: Buffer, spec: ColumnSpec[]) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  let sheet = wb.Sheets[wb.SheetNames[0]];
  let bestRows = -1;
  for (const name of wb.SheetNames) {
    const candidate = wb.Sheets[name];
    if (!candidate?.['!ref']) continue;
    const range = XLSX.utils.decode_range(candidate['!ref']);
    const count = range.e.r - range.s.r + 1;
    if (count > bestRows) {
      bestRows = count;
      sheet = candidate;
    }
  }
  if (!sheet) return [];
  const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false });
  let headerAt = -1;
  let best = 1;
  const limit = Math.min(raw.length, 12);
  for (let i = 0; i < limit; i++) {
    const score = headerScore(raw[i]);
    if (score > best) {
      best = score;
      headerAt = i;
    }
  }
  const header = headerAt >= 0 ? raw[headerAt].map((c) => cellText(c)) : null;
  const data = (headerAt >= 0 ? raw.slice(headerAt + 1) : raw).filter((row) => row.some((c) => cellText(c)));
  return data
    .map((row) => {
      const out: Record<string, string> = {};
      const used = new Set<number>();
      for (const col of spec) {
        const index = header
          ? columnIndex(header, col.aliases, col.avoid || [], used)
          : (used.has(col.fallback) ? -1 : col.fallback);
        if (index >= 0) used.add(index);
        out[col.key] = index >= 0 ? cellText(row[index]) : '';
      }
      return out;
    })
    .filter((row) => Object.values(row).some(Boolean));
}
