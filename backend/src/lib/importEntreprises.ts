import { mapRows, type ColumnSpec } from './excelColumns.js';
import { createEntreprise, listEntreprises } from './entreprises.js';

export type EntrepriseImportRow = {
  companyName: string;
  phone?: string;
  email?: string;
  address?: string;
  ice?: string;
  bankName?: string;
  rib?: string;
  remark?: string;
};

export async function importEntrepriseRows(rows: EntrepriseImportRow[]) {
  let created = 0;
  let skipped = 0;
  const errors: string[] = [];
  const existing = new Set((await listEntreprises()).map((row) => row.companyName.trim().toLowerCase()));

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const line = index + 2;
    const companyName = row.companyName.trim();
    const phone = (row.phone || '').trim();
    if (!companyName) {
      skipped++;
      errors.push(`Ligne ${line} : entreprise manquante`);
      continue;
    }
    if (!phone) {
      skipped++;
      errors.push(`${companyName} : le téléphone est obligatoire`);
      continue;
    }
    const key = companyName.toLowerCase();
    if (existing.has(key)) {
      skipped++;
      errors.push(`${companyName} : entreprise déjà enregistrée`);
      continue;
    }
    try {
      await createEntreprise({
        companyName,
        phone,
        email: row.email || null,
        address: row.address || null,
        ice: row.ice || null,
        bankName: row.bankName || null,
        rib: row.rib || null,
        remark: row.remark || null,
      });
      existing.add(key);
      created++;
    } catch (err) {
      skipped++;
      errors.push(`${companyName} : ${err instanceof Error ? err.message : 'erreur'}`);
    }
  }

  return { created, skipped, errors };
}

function isHeader(value: string) {
  const key = value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return key === 'entreprise' || key === 'societe' || key === 'raison sociale';
}

export function parseCsvEntrepriseRows(csv: string): EntrepriseImportRow[] {
  const lines = csv.split(/\r?\n/).filter((line) => line.trim());
  const rows: EntrepriseImportRow[] = [];
  for (const line of lines) {
    const parts = line.split(';').map((part) => part.trim());
    if (parts.length < 2 || isHeader(parts[0])) continue;
    const [companyName, phone, email, address, ice, bankName, rib, remark] = parts;
    rows.push({ companyName, phone, email, address, ice, bankName, rib, remark });
  }
  return rows;
}

const COLUMNS: ColumnSpec[] = [
  { key: 'companyName', aliases: ['entreprise', 'societe', 'raison sociale', 'company', 'nom'], avoid: ['telephone', 'email'], fallback: 0 },
  { key: 'phone', aliases: ['telephone', 'tel', 'phone', 'gsm', 'portable'], fallback: 1 },
  { key: 'email', aliases: ['email', 'e-mail', 'mail'], fallback: 2 },
  { key: 'address', aliases: ['adresse', 'address'], fallback: 3 },
  { key: 'ice', aliases: ['ice'], fallback: 4 },
  { key: 'bankName', aliases: ['banque', 'bank'], fallback: 5 },
  { key: 'rib', aliases: ['rib', 'iban'], fallback: 6 },
  { key: 'remark', aliases: ['remarque', 'observation', 'note'], fallback: 7 },
];

export function parseExcelEntrepriseRows(buffer: Buffer): EntrepriseImportRow[] {
  return mapRows(buffer, COLUMNS).map((row) => ({
    companyName: row.companyName,
    phone: row.phone,
    email: row.email,
    address: row.address,
    ice: row.ice,
    bankName: row.bankName,
    rib: row.rib,
    remark: row.remark,
  }));
}
