import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'prisma', 'dev.db');
const copy = path.join(root, 'prisma', 'test-migrate-copy.db');
const sourceUrl = `file:${source.replace(/\\/g, '/')}`;
const copyUrl = `file:${copy.replace(/\\/g, '/')}`;

function rmDb(file) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const target = `${file}${suffix}`;
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }
}

function n(value) {
  return Number(value);
}

async function counts(url) {
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const payments = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM WorkforcePayrollPayment');
  const cash = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n, COALESCE(SUM(debit), 0) AS debit FROM CashMovement');
  const chantiers = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM Chantier');
  const appointments = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM Appointment');
  await prisma.$disconnect();
  return {
    payments: { count: n(payments[0].n), total: n(payments[0].total) },
    cash: { count: n(cash[0].n), debit: n(cash[0].debit) },
    chantiers: n(chantiers[0].n),
    appointments: n(appointments[0].n),
  };
}

rmDb(copy);
const sourcePrisma = new PrismaClient({ datasources: { db: { url: sourceUrl } } });
await sourcePrisma.$executeRawUnsafe(`VACUUM INTO '${copy.replace(/\\/g, '/')}'`);
await sourcePrisma.$disconnect();

const before = await counts(copyUrl);
const child = spawn(process.execPath, [path.join(root, 'scripts', 'apply-additive-schema.mjs')], {
  cwd: root,
  env: { ...process.env, DATABASE_URL: copyUrl },
  stdio: 'inherit',
});
const code = await new Promise((resolve) => child.on('exit', resolve));
if (code !== 0) {
  rmDb(copy);
  process.exit(code || 1);
}
const after = await counts(copyUrl);
if (JSON.stringify(before) !== JSON.stringify(after)) {
  console.error(JSON.stringify({ before, after }, null, 2));
  rmDb(copy);
  throw new Error('La copie migrée ne conserve pas les totaux');
}

const prisma = new PrismaClient({ datasources: { db: { url: copyUrl } } });
const chantierSql = await prisma.$queryRawUnsafe(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'Chantier'`);
const appointmentSql = await prisma.$queryRawUnsafe(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'Appointment'`);
await prisma.$disconnect();

console.log(JSON.stringify({
  ok: true,
  before,
  after,
  chantierUnchanged: String(chantierSql[0].sql).includes('managerStaffId'),
  appointmentUnchanged: String(appointmentSql[0].sql).includes('endsAt'),
}, null, 2));
rmDb(copy);
