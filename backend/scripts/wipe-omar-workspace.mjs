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

async function raw(sql, ...args) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await prisma.$executeRawUnsafe(sql, ...args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/locked|busy/i.test(message) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  return 0;
}

async function query(sql, ...args) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      return await prisma.$queryRawUnsafe(sql, ...args);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/locked|busy/i.test(message) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  return [];
}

try {
  const demoBefore = await query('SELECT COUNT(*) AS n FROM "Client" WHERE workspaceId = ?', 'demo');
  const omarUser = await query('SELECT id, email FROM "User" WHERE email = ?', 'omar@gic.ma');
  if (!omarUser.length) throw new Error('Compte omar@gic.ma introuvable.');

  await raw('PRAGMA foreign_keys = OFF');
  await raw('PRAGMA busy_timeout = 60000');
  const tables = await query(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'",
  );
  const deleted = [];
  const errors = [];
  for (const table of tables) {
    const name = String(table.name || '');
    if (!name || name === 'User') continue;
    try {
      const cols = await query(`PRAGMA table_info("${name.replace(/"/g, '')}")`);
      if (!cols.some((col) => col.name === 'workspaceId')) continue;
      const before = await query(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '')}" WHERE workspaceId = ?`, WS);
      const count = Number(before[0]?.n || 0);
      if (count > 0) {
        await raw(`DELETE FROM "${name.replace(/"/g, '')}" WHERE workspaceId = ?`, WS);
        deleted.push(`${name}:${count}`);
      }
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  try {
    await raw('DELETE FROM "CompanySettings" WHERE id = ?', WS);
  } catch (error) {
    errors.push(`CompanySettings: ${error instanceof Error ? error.message : String(error)}`);
  }
  await raw('PRAGMA foreign_keys = OFF');

  const demoAfter = await query('SELECT COUNT(*) AS n FROM "Client" WHERE workspaceId = ?', 'demo');
  const omarAfter = await query('SELECT COUNT(*) AS n FROM "Client" WHERE workspaceId = ?', WS);
  const userAfter = await query('SELECT email FROM "User" WHERE email = ?', 'omar@gic.ma');
  if (Number(demoBefore[0].n) !== Number(demoAfter[0].n)) {
    throw new Error('Les clients de lespace demo ont change.');
  }
  if (!userAfter.length) throw new Error('Le compte Omar a disparu.');
  if (errors.length) console.error(errors.join('\n'));
  const still = [];
  for (const table of tables) {
    const name = String(table.name || '').replace(/"/g, '');
    if (!name || name === 'User') continue;
    try {
      const cols = await query(`PRAGMA table_info("${name}")`);
      if (!cols.some((col) => col.name === 'workspaceId')) continue;
      const left = await query(`SELECT COUNT(*) AS n FROM "${name}" WHERE workspaceId = ?`, WS);
      const count = Number(left[0]?.n || 0);
      if (count > 0) {
        await raw(`DELETE FROM "${name}" WHERE workspaceId = ?`, WS);
        const again = await query(`SELECT COUNT(*) AS n FROM "${name}" WHERE workspaceId = ?`, WS);
        const rest = Number(again[0]?.n || 0);
        if (rest > 0) still.push(`${name}:${rest}`);
      }
    } catch (error) {
      still.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await raw('PRAGMA foreign_keys = ON');
  if (still.length) {
    console.error(`REMAINING ${still.join(',')}`);
    process.exitCode = 1;
  }

  console.log(`WIPE_OMAR_OK deleted=${deleted.join(',') || 'none'}`);
  console.log(`OMAR_CLIENTS=${Number(omarAfter[0].n)} DEMO_CLIENTS=${Number(demoAfter[0].n)} USER=${userAfter[0].email}`);
} finally {
  await prisma.$disconnect();
}
