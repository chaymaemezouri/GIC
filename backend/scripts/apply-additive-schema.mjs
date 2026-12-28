import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
require('dotenv').config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '.env') });

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveSqliteUrl(raw) {
  const value = String(raw || '').trim() || 'file:./dev.db';
  if (!value.startsWith('file:')) return value;
  let filePath = value.slice('file:'.length);
  if (filePath.startsWith('///')) filePath = filePath.slice(2);
  if (!path.isAbsolute(filePath)) {
    const candidates = [
      path.resolve(root, 'prisma', filePath),
      path.resolve(root, filePath),
      path.resolve(process.cwd(), filePath),
    ];
    filePath = candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
  }
  if (!fs.existsSync(filePath)) {
    throw new Error(`Base SQLite introuvable: ${filePath}`);
  }
  return `file:${filePath.replace(/\\/g, '/')}`;
}

const url = resolveSqliteUrl(process.env.DATABASE_URL);

const ADDITIVE_SQL = [
  'ALTER TABLE "WorkforcePayrollPayment" ADD COLUMN dateFrom DATETIME',
  'ALTER TABLE "WorkforcePayrollPayment" ADD COLUMN dateTo DATETIME',
  'ALTER TABLE "WorkforcePayrollPayment" ADD COLUMN clientRequestId TEXT',
  'CREATE UNIQUE INDEX IF NOT EXISTS "WorkforcePayrollPayment_workspaceId_clientRequestId_key" ON "WorkforcePayrollPayment"("workspaceId", "clientRequestId")',
  `CREATE TABLE IF NOT EXISTS "WorkforcePayrollPayLock" (
    "workforceId" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL DEFAULT 'demo',
    "touchedAt" DATETIME NOT NULL
  )`,
];

function n(value) {
  return Number(value);
}

async function snapshot(prisma) {
  const payments = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM WorkforcePayrollPayment');
  const records = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n, COALESCE(SUM(amountPaid), 0) AS total FROM WorkforcePayrollRecord');
  const cash = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n, COALESCE(SUM(debit), 0) AS debit, COALESCE(SUM(credit), 0) AS credit FROM CashMovement');
  const chantiers = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM Chantier');
  const appointments = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM Appointment');
  const engins = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM Engin');
  return {
    payments: { count: n(payments[0].n), total: n(payments[0].total) },
    records: { count: n(records[0].n), total: n(records[0].total) },
    cash: { count: n(cash[0].n), debit: n(cash[0].debit), credit: n(cash[0].credit) },
    chantiers: n(chantiers[0].n),
    appointments: n(appointments[0].n),
    engins: n(engins[0].n),
  };
}

async function main() {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const before = await snapshot(prisma);
  for (const sql of ADDITIVE_SQL) {
    try {
      await prisma.$executeRawUnsafe(sql);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (!/duplicate column name|already exists/i.test(text)) throw err;
    }
  }

  const dupes = await prisma.$queryRawUnsafe(`
    SELECT COUNT(*) AS n FROM (
      SELECT 1 FROM "CashMovement"
      WHERE "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL
      GROUP BY "workspaceId", "sourceType", "sourceId"
      HAVING COUNT(*) > 1
    )
  `);
  if (n(dupes[0].n) === 0) {
    await prisma.$executeRawUnsafe(
      'CREATE UNIQUE INDEX IF NOT EXISTS "CashMovement_workspace_source_key" ON "CashMovement"("workspaceId", "sourceType", "sourceId") WHERE "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL',
    );
  } else {
    console.error(`Index caisse non créé : ${n(dupes[0].n)} doublon(s) de mouvement à valider manuellement`);
  }

  const after = await snapshot(prisma);
  const same = JSON.stringify(before) === JSON.stringify(after);
  if (!same) {
    console.error(JSON.stringify({ before, after }, null, 2));
    throw new Error('La migration additive a modifié des totaux financiers');
  }

  const cols = await prisma.$queryRawUnsafe('PRAGMA table_info("WorkforcePayrollPayment")');
  const names = cols.map((col) => col.name);
  for (const required of ['dateFrom', 'dateTo', 'clientRequestId']) {
    if (!names.includes(required)) throw new Error(`Colonne manquante: ${required}`);
  }
  const lock = await prisma.$queryRawUnsafe(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'WorkforcePayrollPayLock'`);
  if (!lock.length) throw new Error('Table WorkforcePayrollPayLock absente');

  console.log(JSON.stringify({ ok: true, url, before, after, cashIndex: n(dupes[0].n) === 0 }, null, 2));
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
