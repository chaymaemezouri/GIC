import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { prisma } from './prisma.js';
import { getWorkspaceId } from './workspace.js';
import { CHAUFFEUR_CATEGORY } from './workforceScope.js';
import { removeAutomaticMovement, syncCnssMovement } from './cashSync.js';

/** N° CNSS : vide ou 0, ou exactement 9 chiffres. */
export const CNSS_DIGITS = 9;

export function cnssDigits(value: unknown) {
  return String(value ?? '').replace(/\D/g, '');
}

export function clampCnss(value: string) {
  return cnssDigits(value).slice(0, CNSS_DIGITS);
}

/** Vide → null. « 0 » → null. Sinon exactement 9 chiffres. */
export function parseCnss(value: unknown): { cnss: string | null; error: string | null } {
  const digits = cnssDigits(value);
  if (!digits || digits === '0') return { cnss: null, error: null };
  if (digits.length !== CNSS_DIGITS) {
    return { cnss: null, error: "Le N° CNSS n'est pas complet" };
  }
  return { cnss: digits, error: null };
}

export type CnssScope = 'all' | 'main_oeuvre' | 'chauffeur' | 'staff';
export type PersonKind = 'workforce' | 'staff';

export class CnssError extends Error {
  status = 400;
}

type LineRow = {
  id: string;
  personKind: string;
  personId: string;
  year: number;
  month: number;
  cnssAmount: number;
  igrAmount: number;
  paymentMode: string | null;
  validated: number | boolean;
  paidAt: string | Date | null;
  remark: string | null;
};

type SettingRow = { personKind: string; personId: string; monthly: number | boolean; months: string | null };

const PAYMENT_MODES = new Set(['especes', 'virement', 'cheque', 'versement', 'carte']);

export type CnssPerson = {
  personKind: PersonKind;
  personId: string;
  scope: 'main_oeuvre' | 'chauffeur' | 'staff';
  firstName: string;
  lastName: string;
  phone1: string | null;
  phone2: string | null;
  reference: string | null;
  cnssNumber: string | null;
  jobTitle: string | null;
  monthly: boolean;
  months: number[];
  due: boolean;
  active: boolean;
  suggestion: { cnssAmount: number; igrAmount: number; paymentMode: string } | null;
  line: {
    id: string;
    cnssAmount: number;
    igrAmount: number;
    paymentMode: string;
    validated: boolean;
    paidAt: string | null;
    remark: string;
  } | null;
};

let ready = false;

export async function ensureCnssTables() {
  if (ready) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CnssMonth" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "workspaceId" TEXT NOT NULL DEFAULT 'demo',
      "personKind" TEXT NOT NULL,
      "personId" TEXT NOT NULL,
      "year" INTEGER NOT NULL,
      "month" INTEGER NOT NULL,
      "cnssAmount" REAL NOT NULL DEFAULT 0,
      "igrAmount" REAL NOT NULL DEFAULT 0,
      "validated" INTEGER NOT NULL DEFAULT 0,
      "paidAt" DATETIME,
      "remark" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "CnssMonth_personKind_personId_year_month_key"
    ON "CnssMonth"("personKind", "personId", "year", "month")
  `);
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "CnssMonth_workspaceId_year_idx" ON "CnssMonth"("workspaceId", "year")
  `);
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "CnssPersonSetting" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "workspaceId" TEXT NOT NULL DEFAULT 'demo',
      "personKind" TEXT NOT NULL,
      "personId" TEXT NOT NULL,
      "monthly" INTEGER NOT NULL DEFAULT 1,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "CnssPersonSetting_personKind_personId_key"
    ON "CnssPersonSetting"("personKind", "personId")
  `);
  await addColumn('CnssMonth', 'paymentMode', 'TEXT');
  await addColumn('CnssPersonSetting', 'months', 'TEXT');
  ready = true;
}

async function addColumn(table: string, column: string, type: string) {
  const rows = await prisma.$queryRawUnsafe<{ name: string }[]>(`PRAGMA table_info("${table}")`);
  if (rows.some((row) => row.name === column)) return;
  await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${type}`);
}

function flag(value: unknown) {
  return value === true || value === 1 || value === 1n || value === '1';
}

function money(value: unknown) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new CnssError('Le montant doit être un nombre positif ou nul.');
  return Math.round(n * 100) / 100;
}

function period(year: unknown, month: unknown) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new CnssError('Année invalide.');
  if (!Number.isInteger(m) || m < 1 || m > 12) throw new CnssError('Mois invalide.');
  return { year: y, month: m };
}

function kindOf(raw: unknown): PersonKind {
  if (raw === 'workforce' || raw === 'staff') return raw;
  throw new CnssError('Personne invalide.');
}

function lineOf(row: LineRow | undefined) {
  if (!row) return null;
  return {
    id: row.id,
    cnssAmount: Number(row.cnssAmount) || 0,
    igrAmount: Number(row.igrAmount) || 0,
    paymentMode: normalizeMode(row.paymentMode),
    validated: flag(row.validated),
    paidAt: row.paidAt ? new Date(row.paidAt).toISOString() : null,
    remark: row.remark || '',
  };
}

function normalizeMode(value: unknown) {
  const mode = String(value || '').trim().toLowerCase();
  return PAYMENT_MODES.has(mode) ? mode : 'virement';
}

function parseMonths(value: string | null | undefined) {
  if (!value) return [];
  const months = value.split(',').map((part) => Number(part)).filter((month) => Number.isInteger(month) && month >= 1 && month <= 12);
  return [...new Set(months)].sort((a, b) => a - b);
}

function isDue(monthly: boolean, months: number[], month: number) {
  return monthly || months.includes(month);
}

function periodKey(year: number, month: number) {
  return year * 12 + month;
}

function monthElapsed(year: number, month: number) {
  const now = new Date();
  return periodKey(year, month) <= periodKey(now.getFullYear(), now.getMonth() + 1);
}

async function declaredPerson(kind: PersonKind, personId: string) {
  if (kind === 'staff') {
    const staff = await prisma.internalStaff.findFirst({
      where: { id: personId, declared: true },
      select: { id: true },
    });
    if (!staff) throw new CnssError('Cette personne n’est pas déclarée CNSS.');
    return;
  }
  const worker = await prisma.workforce.findFirst({
    where: { id: personId, declared: true },
    select: { id: true },
  });
  if (!worker) throw new CnssError('Cette personne n’est pas déclarée CNSS.');
}

export async function cnssBoard(raw: { year: unknown; month: unknown; scope: string }) {
  await ensureCnssTables();
  const { year, month } = period(raw.year, raw.month);
  const scope: CnssScope = raw.scope === 'main_oeuvre' || raw.scope === 'chauffeur' || raw.scope === 'staff'
    ? raw.scope
    : 'all';
  const ws = getWorkspaceId();

  const [workers, staff, lines, settings] = await Promise.all([
    prisma.workforce.findMany({
      where: { declared: true },
      select: {
        id: true, firstName: true, lastName: true, reference: true,
        cnssNumber: true, category: true, isActive: true, phone1: true, phone2: true,
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
    prisma.internalStaff.findMany({
      where: { declared: true },
      select: {
        id: true, firstName: true, lastName: true, reference: true,
        cnssNumber: true, isActive: true, jobTitle: true, phone1: true, phone2: true,
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
    prisma.$queryRawUnsafe<LineRow[]>(
      `SELECT id, personKind, personId, year, month, cnssAmount, igrAmount, paymentMode, validated, paidAt, remark
       FROM CnssMonth WHERE workspaceId = ? AND year IN (?, ?)`,
      ws,
      year,
      year - 1,
    ),
    prisma.$queryRawUnsafe<SettingRow[]>(
      `SELECT personKind, personId, monthly, months FROM CnssPersonSetting WHERE workspaceId = ?`,
      ws,
    ),
  ]);

  const settingByKey = new Map(settings.map((row) => [`${row.personKind}:${row.personId}`, row]));
  const lineByKey = new Map(lines.filter((row) => row.year === year).map((row) => [`${row.personKind}:${row.personId}:${row.month}`, row]));
  const linedPeople = new Set(lines.filter((row) => row.year === year).map((row) => `${row.personKind}:${row.personId}`));
  const currentPeriod = periodKey(year, month);

  function scheduleOf(key: string) {
    const setting = settingByKey.get(key);
    const monthly = setting ? flag(setting.monthly) : true;
    return { monthly, months: monthly ? [] : parseMonths(setting?.months) };
  }

  function suggestionOf(key: string) {
    const earlier = lines
      .filter((row) => `${row.personKind}:${row.personId}` === key && periodKey(row.year, row.month) < currentPeriod)
      .sort((a, b) => periodKey(b.year, b.month) - periodKey(a.year, a.month));
    const row = earlier[0];
    if (!row) return null;
    return {
      cnssAmount: Number(row.cnssAmount) || 0,
      igrAmount: Number(row.igrAmount) || 0,
      paymentMode: normalizeMode(row.paymentMode),
    };
  }

  const people: CnssPerson[] = [];
  for (const worker of workers) {
    const personScope = worker.category === CHAUFFEUR_CATEGORY ? 'chauffeur' : 'main_oeuvre';
    const key = `workforce:${worker.id}`;
    if (!worker.isActive && !linedPeople.has(key)) continue;
    if (scope !== 'all' && scope !== personScope) continue;
    const schedule = scheduleOf(key);
    const line = lineOf(lineByKey.get(`${key}:${month}`));
    people.push({
      personKind: 'workforce',
      personId: worker.id,
      scope: personScope,
      firstName: worker.firstName,
      lastName: worker.lastName,
      phone1: worker.phone1,
      phone2: worker.phone2,
      reference: worker.reference,
      cnssNumber: worker.cnssNumber,
      jobTitle: worker.category,
      monthly: schedule.monthly,
      months: schedule.months,
      due: isDue(schedule.monthly, schedule.months, month),
      active: worker.isActive,
      suggestion: line ? null : suggestionOf(key),
      line,
    });
  }
  for (const member of staff) {
    const key = `staff:${member.id}`;
    if (!member.isActive && !linedPeople.has(key)) continue;
    if (scope !== 'all' && scope !== 'staff') continue;
    const schedule = scheduleOf(key);
    const line = lineOf(lineByKey.get(`${key}:${month}`));
    people.push({
      personKind: 'staff',
      personId: member.id,
      scope: 'staff',
      firstName: member.firstName,
      lastName: member.lastName,
      phone1: member.phone1,
      phone2: member.phone2,
      reference: member.reference,
      cnssNumber: member.cnssNumber,
      jobTitle: member.jobTitle,
      monthly: schedule.monthly,
      months: schedule.months,
      due: isDue(schedule.monthly, schedule.months, month),
      active: member.isActive,
      suggestion: line ? null : suggestionOf(key),
      line,
    });
  }
  people.sort((a, b) => `${a.lastName} ${a.firstName}`.localeCompare(`${b.lastName} ${b.firstName}`, 'fr'));

  const months = Array.from({ length: 12 }, (_, index) => {
    const m = index + 1;
    const duePeople = people.filter((person) => {
      const schedule = scheduleOf(`${person.personKind}:${person.personId}`);
      return isDue(schedule.monthly, schedule.months, m);
    });
    let paid = 0;
    for (const person of duePeople) {
      const row = lineByKey.get(`${person.personKind}:${person.personId}:${m}`);
      if (row && flag(row.validated)) paid += 1;
    }
    return {
      month: m,
      people: duePeople.length,
      paid,
      unpaid: duePeople.length - paid,
      elapsed: monthElapsed(year, m),
    };
  });

  const visibleIds = new Set(people.map((person) => `${person.personKind}:${person.personId}`));
  let totalCnss = 0;
  let totalIgr = 0;
  let yearCnss = 0;
  let yearIgr = 0;
  for (const row of lines) {
    if (row.year !== year) continue;
    if (!visibleIds.has(`${row.personKind}:${row.personId}`)) continue;
    if (!flag(row.validated)) continue;
    const cnssAmount = Number(row.cnssAmount) || 0;
    const igrAmount = Number(row.igrAmount) || 0;
    yearCnss += cnssAmount;
    yearIgr += igrAmount;
    if (row.month === month) {
      totalCnss += cnssAmount;
      totalIgr += igrAmount;
    }
  }

  return {
    year,
    month,
    scope,
    people: people.length,
    monthlyPeople: people.filter((person) => person.due).length,
    months,
    totals: {
      cnss: Math.round(totalCnss * 100) / 100,
      igr: Math.round(totalIgr * 100) / 100,
    },
    yearTotals: {
      cnss: Math.round(yearCnss * 100) / 100,
      igr: Math.round(yearIgr * 100) / 100,
      total: Math.round((yearCnss + yearIgr) * 100) / 100,
    },
    items: people,
  };
}

export async function setCnssMonthly(raw: { personKind: unknown; personId: unknown; monthly: unknown; months?: unknown }) {
  await ensureCnssTables();
  const personKind = kindOf(raw.personKind);
  const personId = String(raw.personId || '');
  if (!personId) throw new CnssError('Personne invalide.');
  await declaredPerson(personKind, personId);
  const monthly = raw.monthly === true || raw.monthly === 1 || raw.monthly === '1' || raw.monthly === 'true';
  const months = monthly ? [] : parseMonths(Array.isArray(raw.months) ? raw.months.join(',') : String(raw.months || ''));
  const ws = getWorkspaceId();
  await prisma.$executeRawUnsafe(
    `INSERT INTO CnssPersonSetting (id, workspaceId, personKind, personId, monthly, months, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT(personKind, personId) DO UPDATE SET
       monthly = excluded.monthly,
       months = excluded.months,
       workspaceId = excluded.workspaceId,
       updatedAt = CURRENT_TIMESTAMP`,
    randomUUID(),
    ws,
    personKind,
    personId,
    monthly ? 1 : 0,
    months.join(','),
  );
  return { personKind, personId, monthly, months };
}

async function personLabel(kind: PersonKind, personId: string) {
  if (kind === 'staff') {
    const staff = await prisma.internalStaff.findFirst({
      where: { id: personId },
      select: { firstName: true, lastName: true },
    });
    return staff ? `${staff.firstName} ${staff.lastName}` : 'Collaborateur';
  }
  const worker = await prisma.workforce.findFirst({
    where: { id: personId },
    select: { firstName: true, lastName: true },
  });
  return worker ? `${worker.firstName} ${worker.lastName}` : 'Ouvrier';
}

export async function saveCnssLine(raw: {
  personKind: unknown;
  personId: unknown;
  year: unknown;
  month: unknown;
  cnssAmount: unknown;
  igrAmount: unknown;
  paymentMode?: unknown;
  remark?: unknown;
  validated?: unknown;
}, req?: Request) {
  await ensureCnssTables();
  const personKind = kindOf(raw.personKind);
  const personId = String(raw.personId || '');
  if (!personId) throw new CnssError('Personne invalide.');
  const { year, month } = period(raw.year, raw.month);
  const cnssAmount = money(raw.cnssAmount);
  const igrAmount = money(raw.igrAmount);
  const paymentMode = normalizeMode(raw.paymentMode);
  const remark = String(raw.remark ?? '').trim().slice(0, 500);
  const wantValidated = raw.validated === true || raw.validated === 'true' || raw.validated === 1;
  await declaredPerson(personKind, personId);
  if (wantValidated && cnssAmount <= 0 && igrAmount <= 0) {
    throw new CnssError('Saisissez le montant CNSS ou IGR avant de valider.');
  }

  const ws = getWorkspaceId();
  const existing = await prisma.$queryRawUnsafe<LineRow[]>(
    `SELECT id, personKind, personId, year, month, cnssAmount, igrAmount, paymentMode, validated, paidAt, remark
     FROM CnssMonth WHERE workspaceId = ? AND personKind = ? AND personId = ? AND year = ? AND month = ?`,
    ws, personKind, personId, year, month,
  );
  const current = existing[0];
  if (current && flag(current.validated)) {
    const sameAmounts = Number(current.cnssAmount) === cnssAmount
      && Number(current.igrAmount) === igrAmount
      && normalizeMode(current.paymentMode) === paymentMode
      && (current.remark || '') === remark;
    if (wantValidated && sameAmounts) return lineOf(current);
    throw new CnssError('Déverrouillez la ligne avant de la modifier.');
  }

  const now = new Date().toISOString();
  if (!current) {
    const id = randomUUID();
    await prisma.$executeRawUnsafe(
      `INSERT INTO CnssMonth
        (id, workspaceId, personKind, personId, year, month, cnssAmount, igrAmount, paymentMode, validated, paidAt, remark, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ws, personKind, personId, year, month, cnssAmount, igrAmount, paymentMode,
      wantValidated ? 1 : 0, wantValidated ? now : null, remark || null, now, now,
    );
  } else {
    await prisma.$executeRawUnsafe(
      `UPDATE CnssMonth
       SET cnssAmount = ?, igrAmount = ?, paymentMode = ?, validated = ?, paidAt = ?, remark = ?, updatedAt = ?
       WHERE id = ? AND workspaceId = ?`,
      cnssAmount, igrAmount, paymentMode, wantValidated ? 1 : 0, wantValidated ? now : null, remark || null, now,
      current.id, ws,
    );
  }
  const saved = await prisma.$queryRawUnsafe<LineRow[]>(
    `SELECT id, personKind, personId, year, month, cnssAmount, igrAmount, paymentMode, validated, paidAt, remark
     FROM CnssMonth WHERE workspaceId = ? AND personKind = ? AND personId = ? AND year = ? AND month = ?`,
    ws, personKind, personId, year, month,
  );
  const line = lineOf(saved[0]);
  if (line) {
    await syncCnssMovement({
      id: line.id,
      workspaceId: ws,
      year,
      month,
      cnssAmount,
      igrAmount,
      paymentMode,
      paidAt: line.paidAt ? new Date(line.paidAt) : null,
      name: await personLabel(personKind, personId),
      validated: line.validated,
    }, req);
  }
  return line;
}

export async function reopenCnssLine(raw: { personKind: unknown; personId: unknown; year: unknown; month: unknown }) {
  await ensureCnssTables();
  const personKind = kindOf(raw.personKind);
  const personId = String(raw.personId || '');
  const { year, month } = period(raw.year, raw.month);
  const ws = getWorkspaceId();
  const existing = await prisma.$queryRawUnsafe<LineRow[]>(
    `SELECT id FROM CnssMonth WHERE workspaceId = ? AND personKind = ? AND personId = ? AND year = ? AND month = ?`,
    ws, personKind, personId, year, month,
  );
  if (!existing[0]) throw new CnssError('Aucune ligne pour ce mois.');
  await prisma.$executeRawUnsafe(
    `UPDATE CnssMonth SET validated = 0, paidAt = NULL, updatedAt = ? WHERE id = ? AND workspaceId = ?`,
    new Date().toISOString(), existing[0].id, ws,
  );
  await removeAutomaticMovement('cnss', existing[0].id);
  return { ok: true };
}

export async function deleteCnssLine(raw: { personKind: unknown; personId: unknown; year: unknown; month: unknown }) {
  await ensureCnssTables();
  const personKind = kindOf(raw.personKind);
  const personId = String(raw.personId || '');
  const { year, month } = period(raw.year, raw.month);
  const ws = getWorkspaceId();
  const existing = await prisma.$queryRawUnsafe<LineRow[]>(
    `SELECT id, validated FROM CnssMonth WHERE workspaceId = ? AND personKind = ? AND personId = ? AND year = ? AND month = ?`,
    ws, personKind, personId, year, month,
  );
  if (!existing[0]) return { ok: true };
  if (flag(existing[0].validated)) throw new CnssError('Déverrouillez la ligne avant de la retirer.');
  await removeAutomaticMovement('cnss', existing[0].id);
  await prisma.$executeRawUnsafe(`DELETE FROM CnssMonth WHERE id = ? AND workspaceId = ?`, existing[0].id, ws);
  return { ok: true };
}
