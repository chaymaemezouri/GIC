import { prisma } from './prisma.js';
import { mapRows, type ColumnSpec } from './excelColumns.js';
import { nextReference } from './references.js';
import { cinOwnerLabel } from './uniqueness.js';
import { rememberCin, takeCinDuplicate, type ImportDuplicate, type SeenPerson } from './importDuplicates.js';
import { isCinIdentityType, requiredCinPhoneError } from './requiredContact.js';

export type MandantImportRow = {
  firstName: string;
  lastName: string;
  email?: string;
  phone1?: string;
  identityNumber?: string;
  identityType?: string;
};

export async function importMandantRows(rows: MandantImportRow[]) {
  let created = 0;
  let skipped = 0;
  const errors: string[] = [];
  const duplicates: ImportDuplicate[] = [];
  const seen = new Map<string, SeenPerson>();

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const line = index + 2;
    const { firstName, lastName, email, phone1, identityNumber, identityType } = row;
    if (!firstName || !lastName) {
      skipped++;
      errors.push(`Ligne ${line} : prénom ou nom manquant`);
      continue;
    }
    const contactError = requiredCinPhoneError({
      cin: { value: identityNumber, required: true, format: isCinIdentityType(identityType) },
      phone1: { value: phone1, required: true },
    });
    if (contactError) {
      skipped++;
      errors.push(`${firstName} ${lastName}: ${contactError}`);
      continue;
    }
    const incomingName = `${firstName} ${lastName}`.trim();
    const replay = {
      path: '/mandants',
      body: {
        firstName,
        lastName,
        email: email || null,
        phone1: phone1 || null,
        identityNumber: identityNumber || null,
        identityType: identityType || (identityNumber ? 'CIN' : null),
      },
    };
    const duplicate = await takeCinDuplicate({ cin: identityNumber, incomingName, line, seen, replay });
    if (duplicate) {
      skipped++;
      duplicates.push(duplicate);
      continue;
    }
    try {
      const reference = await nextReference('MAN');
      const mandant = await prisma.mandant.create({
        data: {
          reference,
          firstName,
          lastName,
          email: email || null,
          phone1: phone1 || null,
          identityNumber: identityNumber || null,
          identityType: identityType || (identityNumber ? 'CIN' : null),
        },
      });
      rememberCin(seen, identityNumber, {
        id: mandant.id,
        label: cinOwnerLabel('mandant', null),
        name: incomingName,
        ref: mandant.reference,
        deletePath: `/mandants/${mandant.id}`,
      });
      created++;
    } catch (e) {
      skipped++;
      errors.push(`${incomingName}: ${e instanceof Error ? e.message : 'erreur'}`);
    }
  }

  return { created, skipped, errors, duplicates };
}

export function parseCsvMandantRows(csv: string): MandantImportRow[] {
  const lines = csv.trim().split(/\r?\n/).slice(1);
  return lines
    .filter((line) => line.trim())
    .map((line) => {
      const parts = line.split(';');
      const [firstName, lastName, email, phone1, identityNumber, identityType] = parts.map((p) => p?.trim());
      return { firstName, lastName, email, phone1, identityNumber, identityType };
    });
}

const MANDANT_COLUMNS: ColumnSpec[] = [
  { key: 'firstName', aliases: ['prenom', 'firstname'], fallback: 0 },
  { key: 'lastName', aliases: ['nom', 'lastname'], avoid: ['prenom'], fallback: 1 },
  { key: 'email', aliases: ['email', 'e-mail', 'mail'], fallback: 2 },
  { key: 'phone1', aliases: ['telephone 1', 'telephone', 'tel 1', 'tel1', 'gsm', 'portable', 'mobile', 'phone', 'tel'], fallback: 3 },
  { key: 'identityNumber', aliases: ['cin', 'n piece', 'piece', 'n cin'], avoid: ['type'], fallback: 4 },
  { key: 'identityType', aliases: ['type identite', 'type piece', 'type'], fallback: 5 },
];

export function parseExcelMandantRows(buffer: Buffer): MandantImportRow[] {
  return mapRows(buffer, MANDANT_COLUMNS).map((row) => ({
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone1: row.phone1,
    identityNumber: row.identityNumber,
    identityType: row.identityType,
  }));
}
