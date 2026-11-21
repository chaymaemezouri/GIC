import { prisma } from './prisma.js';
import { mapRows, type ColumnSpec } from './excelColumns.js';
import { nextReference } from './references.js';
import { cinOwnerLabel } from './uniqueness.js';
import { rememberCin, takeCinDuplicate, type ImportDuplicate, type SeenPerson } from './importDuplicates.js';
import { requiredCinPhoneError } from './requiredContact.js';

export type ClientImportRow = {
  firstName: string;
  lastName: string;
  email: string;
  phone1: string;
  identityNumber?: string;
};

export async function importClientRows(rows: ClientImportRow[]) {
  let created = 0;
  let skipped = 0;
  const errors: string[] = [];
  const duplicates: ImportDuplicate[] = [];
  const seen = new Map<string, SeenPerson>();

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const line = index + 2;
    const { firstName, lastName, email, phone1, identityNumber } = row;
    if (!firstName || !lastName || !email) {
      skipped++;
      errors.push(`Ligne ${line} : prénom, nom ou e-mail manquant`);
      continue;
    }
    const contactError = requiredCinPhoneError({
      cin: { value: identityNumber, required: true },
      phone1: { value: phone1, required: true },
    });
    if (contactError) {
      skipped++;
      errors.push(`${firstName} ${lastName}: ${contactError}`);
      continue;
    }
    const incomingName = `${firstName} ${lastName}`.trim();
    const replay = {
      path: '/clients',
      body: {
        firstName,
        lastName,
        email,
        phone1,
        identityNumber: identityNumber || null,
        identityType: identityNumber ? 'CIN' : null,
        isProspect: true,
      },
    };
    const duplicate = await takeCinDuplicate({ cin: identityNumber, incomingName, line, seen, replay });
    if (duplicate) {
      skipped++;
      duplicates.push(duplicate);
      continue;
    }
    try {
      const reference = await nextReference('CLI');
      const client = await prisma.client.create({
        data: {
          reference,
          firstName,
          lastName,
          email,
          phone1,
          identityNumber: identityNumber || null,
          identityType: identityNumber ? 'CIN' : null,
          isProspect: true,
        },
      });
      rememberCin(seen, identityNumber, {
        id: client.id,
        label: cinOwnerLabel('client', null),
        name: incomingName,
        ref: client.reference,
        deletePath: `/clients/${client.id}`,
      });
      created++;
    } catch (e) {
      skipped++;
      errors.push(`${incomingName}: ${e instanceof Error ? e.message : 'erreur'}`);
    }
  }

  return { created, skipped, errors, duplicates };
}

export function parseCsvClientRows(csv: string): ClientImportRow[] {
  const lines = csv.trim().split(/\r?\n/).slice(1);
  return lines
    .filter((line) => line.trim())
    .map((line) => {
      const parts = line.split(';');
      const [firstName, lastName, email, phone1, identityNumber] = parts.map((p) => p?.trim());
      return { firstName, lastName, email, phone1, identityNumber };
    });
}

const CLIENT_COLUMNS: ColumnSpec[] = [
  { key: 'firstName', aliases: ['prenom', 'firstname'], fallback: 0 },
  { key: 'lastName', aliases: ['nom', 'lastname'], avoid: ['prenom'], fallback: 1 },
  { key: 'email', aliases: ['email', 'e-mail', 'mail'], fallback: 2 },
  { key: 'phone1', aliases: ['telephone 1', 'telephone', 'tel 1', 'tel1', 'gsm', 'portable', 'mobile', 'phone', 'tel'], fallback: 3 },
  { key: 'identityNumber', aliases: ['cin', 'n piece', 'piece', 'n cin'], avoid: ['type'], fallback: 4 },
];

export function parseExcelClientRows(buffer: Buffer): ClientImportRow[] {
  return mapRows(buffer, CLIENT_COLUMNS).map((row) => ({
    firstName: row.firstName,
    lastName: row.lastName,
    email: row.email,
    phone1: row.phone1,
    identityNumber: row.identityNumber || undefined,
  }));
}
