import { prisma } from './prisma.js';
import { mapRows, type ColumnSpec } from './excelColumns.js';
import { nextReference } from './references.js';
import { cinOwnerLabel } from './uniqueness.js';
import { rememberCin, takeCinDuplicate, type ImportDuplicate, type SeenPerson } from './importDuplicates.js';
import { requiredCinPhoneError } from './requiredContact.js';
import { roundSalaryAmount } from './salaryAmount.js';
import { parseCnss } from './cnss.js';

export type WorkforceImportRow = {
  firstName: string;
  lastName: string;
  cin?: string;
  phone1?: string;
  category?: string;
  groupe?: string;
  dailySalary?: number;
  declared?: boolean;
  contractType?: string;
  cnssNumber?: string;
};

export async function importWorkforceRows(rows: WorkforceImportRow[]) {
  let created = 0;
  let skipped = 0;
  const errors: string[] = [];
  const duplicates: ImportDuplicate[] = [];
  const seen = new Map<string, SeenPerson>();

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const line = index + 2;
    const { firstName, lastName, cin, phone1, category, groupe, dailySalary, declared, contractType, cnssNumber } = row;
    if (!firstName || !lastName) {
      skipped++;
      errors.push(`Ligne ${line} : prénom ou nom manquant`);
      continue;
    }
    const contactError = requiredCinPhoneError({
      cin: { value: cin, required: true },
      phone1: { value: phone1, required: true },
    });
    if (contactError) {
      skipped++;
      errors.push(`${firstName} ${lastName}: ${contactError}`);
      continue;
    }
    const parsedCnss = parseCnss(cnssNumber);
    if (parsedCnss.error) {
      skipped++;
      errors.push(`Ligne ${line} : ${parsedCnss.error}`);
      continue;
    }
    const incomingName = `${firstName} ${lastName}`.trim();
    const replay = {
      path: '/chantiers/workforce',
      body: {
        firstName,
        lastName,
        cin: cin || null,
        phone1: phone1 || null,
        category: category || null,
        groupe: groupe || null,
        dailySalary: dailySalary ?? 0,
        declared: declared ?? false,
        contractType: contractType || 'Journalier',
        cnssNumber: parsedCnss.cnss,
        isActive: true,
      },
    };
    const duplicate = await takeCinDuplicate({ cin, incomingName, line, seen, replay });
    if (duplicate) {
      skipped++;
      duplicates.push(duplicate);
      continue;
    }
    try {
      const reference = await nextReference('MO');
      const worker = await prisma.workforce.create({
        data: {
          reference,
          firstName,
          lastName,
          cin: cin || null,
          phone1: phone1 || null,
          category: category || null,
          groupe: groupe || null,
          dailySalary: dailySalary ?? 0,
          declared: declared ?? false,
          contractType: contractType || 'Journalier',
          cnssNumber: parsedCnss.cnss,
          isActive: true,
        },
      });
      rememberCin(seen, cin, {
        id: worker.id,
        label: cinOwnerLabel('workforce', category || null),
        name: incomingName,
        ref: worker.reference,
        deletePath: `/chantiers/workforce/${worker.id}`,
      });
      created++;
    } catch (e) {
      skipped++;
      errors.push(`${incomingName}: ${e instanceof Error ? e.message : 'erreur'}`);
    }
  }

  return { created, skipped, errors, duplicates };
}

function parseDeclared(v: string | undefined): boolean {
  const s = String(v || '').trim().toLowerCase();
  return s === 'oui' || s === 'true' || s === '1' || s === 'yes';
}

export function parseCsvWorkforceRows(csv: string): WorkforceImportRow[] {
  const lines = csv.trim().split(/\r?\n/);
  const rows: WorkforceImportRow[] = [];
  for (const line of lines) {
    const parts = line.split(';').map((p) => p.trim());
    if (parts.length < 2) continue;
    const [firstName, lastName, cin, phone1, category, groupe, dailySalary, declared, contractType, cnssNumber] = parts;
    if (firstName.toLowerCase() === 'prénom' || firstName.toLowerCase() === 'prenom') continue;
    rows.push({
      firstName,
      lastName,
      cin,
      phone1,
      category,
      groupe,
      dailySalary: dailySalary ? Number(dailySalary) : 0,
      declared: parseDeclared(declared),
      contractType,
      cnssNumber,
    });
  }
  return rows;
}

const WORKFORCE_COLUMNS: ColumnSpec[] = [
  { key: 'firstName', aliases: ['prenom', 'firstname'], fallback: 0 },
  { key: 'lastName', aliases: ['nom', 'lastname'], avoid: ['prenom'], fallback: 1 },
  { key: 'cin', aliases: ['cin', 'n piece', 'piece', 'n cin'], avoid: ['type'], fallback: 2 },
  { key: 'phone1', aliases: ['telephone 1', 'telephone', 'tel 1', 'tel1', 'gsm', 'portable', 'mobile', 'phone', 'tel'], fallback: 3 },
  { key: 'category', aliases: ['categorie', 'category'], fallback: 4 },
  { key: 'groupe', aliases: ['groupe', 'group'], fallback: 5 },
  { key: 'dailySalary', aliases: ['salaire j', 'salaire', 'daily'], fallback: 6 },
  { key: 'declared', aliases: ['declare', 'declared'], fallback: 7 },
  { key: 'contractType', aliases: ['contrat', 'contract'], fallback: 8 },
  { key: 'cnssNumber', aliases: ['n cnss', 'numero cnss', 'num cnss', 'cnss'], avoid: ['declare'], fallback: 9 },
];

export function parseExcelWorkforceRows(buffer: Buffer): WorkforceImportRow[] {
  return mapRows(buffer, WORKFORCE_COLUMNS).map((row) => ({
    firstName: row.firstName,
    lastName: row.lastName,
    cin: row.cin || undefined,
    phone1: row.phone1 || undefined,
    category: row.category || undefined,
    groupe: row.groupe || undefined,
    dailySalary: roundSalaryAmount(Number(String(row.dailySalary).replace(',', '.')) || 0),
    declared: parseDeclared(row.declared),
    contractType: row.contractType || undefined,
    cnssNumber: row.cnssNumber || undefined,
  }));
}
