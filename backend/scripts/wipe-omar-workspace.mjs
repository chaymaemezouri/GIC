import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { PrismaClient } from '@prisma/client';

const dir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(dir, '../.env') });

if (process.env.WIPE_CONFIRM !== 'omar') {
  console.error('Refus : WIPE_CONFIRM=omar est obligatoire.');
  process.exit(1);
}

const prisma = new PrismaClient();
const WS = 'omar';

try {
  const demoBefore = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM "Client" WHERE workspaceId = ?', 'demo');
  const omarUser = await prisma.$queryRawUnsafe('SELECT id, email FROM "User" WHERE email = ?', 'omar@gic.ma');
  if (!omarUser.length) throw new Error('Compte omar@gic.ma introuvable, arrêt.');

  await prisma.$executeRawUnsafe('PRAGMA foreign_keys = OFF');
  const tables = await prisma.$queryRawUnsafe(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'",
  );
  const deleted = [];
  for (const table of tables) {
    const name = table.name;
    if (name === 'User') continue;
    const cols = await prisma.$queryRawUnsafe(`PRAGMA table_info("${name}")`);
    if (!cols.some((col) => col.name === 'workspaceId')) continue;
    const before = await prisma.$queryRawUnsafe(`SELECT COUNT(*) AS n FROM "${name}" WHERE workspaceId = ?`, WS);
    const count = Number(before[0].n);
    if (count > 0) {
      await prisma.$executeRawUnsafe(`DELETE FROM "${name}" WHERE workspaceId = ?`, WS);
      deleted.push(`${name}:${count}`);
    }
  }
  await prisma.$executeRawUnsafe('DELETE FROM "CompanySettings" WHERE id = ?', WS);
  await prisma.$executeRawUnsafe('PRAGMA foreign_keys = ON');

  const demoAfter = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM "Client" WHERE workspaceId = ?', 'demo');
  const omarAfter = await prisma.$queryRawUnsafe('SELECT COUNT(*) AS n FROM "Client" WHERE workspaceId = ?', WS);
  const userAfter = await prisma.$queryRawUnsafe('SELECT email FROM "User" WHERE email = ?', 'omar@gic.ma');
  if (Number(demoBefore[0].n) !== Number(demoAfter[0].n)) {
    throw new Error('Les clients de l’espace démo ont changé. Arrêt.');
  }
  if (!userAfter.length) throw new Error('Le compte Omar a disparu. Arrêt.');

  console.log(`WIPE_OMAR_OK deleted=${deleted.join(',') || 'none'}`);
  console.log(`OMAR_CLIENTS=${Number(omarAfter[0].n)} DEMO_CLIENTS=${Number(demoAfter[0].n)} USER=${userAfter[0].email}`);
} finally {
  await prisma.$disconnect();
}
