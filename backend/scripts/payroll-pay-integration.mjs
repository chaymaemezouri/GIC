import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testDb = path.join(root, 'prisma', 'test-payroll.db');
const realDb = path.join(root, 'prisma', 'dev.db');
const testUrl = `file:${testDb.replace(/\\/g, '/')}`;
const realUrl = `file:${realDb.replace(/\\/g, '/')}`;
const port = 4011;
const base = `http://127.0.0.1:${port}/api`;

function rmDb(file) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const target = `${file}${suffix}`;
    if (fs.existsSync(target)) fs.unlinkSync(target);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForApi(child) {
  for (let i = 0; i < 60; i += 1) {
    if (child.exitCode != null) throw new Error(`API de test arrêtée (${child.exitCode})`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'pay-test@gic.local', password: 'PayTest@2026' }),
      });
      if (res.ok || res.status === 401) return;
    } catch {
      /* pas encore prêt */
    }
    await sleep(500);
  }
  throw new Error('API de test indisponible');
}

async function api(token, pathname, options = {}) {
  const res = await fetch(`${base}${pathname}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { message: text }; }
  return { status: res.status, body };
}

function payBody(amount, extra = {}) {
  return {
    amount,
    paymentMode: 'virement',
    cashAccountId: 'banque-principale',
    paidAt: '2026-12-10',
    dateFrom: '2026-12-01',
    dateTo: '2026-12-03',
    ...extra,
  };
}

async function pay(token, workforceId, amount, extra = {}) {
  return api(token, `/chantiers/salaries/${workforceId}/pay`, {
    method: 'POST',
    body: JSON.stringify(payBody(amount, extra)),
  });
}

async function snapshot(client) {
  const rows = await client.$queryRawUnsafe(
    'SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM WorkforcePayrollPayment',
  );
  return { count: Number(rows[0].n), total: Number(rows[0].total) };
}

async function workerCash(client, workforceId) {
  const rows = await client.$queryRawUnsafe(
    `SELECT COUNT(*) AS n, COALESCE(SUM(m.debit), 0) AS debit
     FROM CashMovement m
     JOIN WorkforcePayrollRecord r ON r.id = m.sourceId
     WHERE m.sourceType = 'main_oeuvre' AND r.workforceId = ?`,
    workforceId,
  );
  return { count: Number(rows[0].n), debit: Number(rows[0].debit) };
}

async function workerPaid(client, workforceId) {
  const rows = await client.$queryRawUnsafe(
    `SELECT COUNT(*) AS n, COALESCE(SUM(p.amount), 0) AS total
     FROM WorkforcePayrollPayment p
     JOIN WorkforcePayrollRecord r ON r.id = p.recordId
     WHERE r.workforceId = ?`,
    workforceId,
  );
  return { count: Number(rows[0].n), total: Number(rows[0].total) };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function seed(client) {
  const passwordHash = await bcrypt.hash('PayTest@2026', 10);
  await client.user.create({
    data: {
      id: 'user-pay-test',
      email: 'pay-test@gic.local',
      passwordHash,
      firstName: 'Pay',
      lastName: 'Test',
      role: 'SUPER_ADMIN',
      workspaceId: 'demo',
    },
  });
  await client.cashAccount.create({
    data: { id: 'banque-principale', name: 'Banque test', type: 'banque', workspaceId: 'demo' },
  });
  await client.cashAccount.create({
    data: { id: 'caisse-principale', name: 'Caisse test', type: 'caisse', workspaceId: demoWorkspace() },
  });
  await client.chantier.create({
    data: { id: 'chant-pay-test', name: 'Chantier test paie', workspaceId: 'demo' },
  });
}

function demoWorkspace() {
  return 'demo';
}

async function addWorker(client, id, firstName) {
  await client.workforce.create({
    data: {
      id,
      firstName,
      lastName: 'Test',
      dailySalary: 100,
      salaryPeriod: 'jour',
      workspaceId: 'demo',
    },
  });
}

async function addDays(token, workforceId, dates) {
  for (const date of dates) {
    const res = await api(token, '/chantiers/pointage', {
      method: 'POST',
      body: JSON.stringify({
        date,
        workforceId,
        chantierId: 'chant-pay-test',
        dayValue: 1,
      }),
    });
    assert(res.status < 300, `Pointage ${workforceId} ${date}: ${res.status} ${res.body?.message || ''}`);
  }
}

async function main() {
  const results = [];
  const real = new PrismaClient({ datasources: { db: { url: realUrl } } });
  const realBefore = await snapshot(real);
  await real.$disconnect();

  rmDb(testDb);
  const push = spawn(process.execPath, [path.join(root, 'node_modules', 'prisma', 'build', 'index.js'), 'db', 'push', '--skip-generate'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: testUrl },
    stdio: 'inherit',
  });
  const pushCode = await new Promise((resolve) => push.on('exit', resolve));
  if (pushCode !== 0) throw new Error('prisma db push de la base de test a échoué');

  const db = new PrismaClient({ datasources: { db: { url: testUrl } } });
  await seed(db);

  const child = spawn(process.execPath, [path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'src/index.ts'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: testUrl, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let apiLog = '';
  child.stdout.on('data', (chunk) => { apiLog += chunk.toString(); });
  child.stderr.on('data', (chunk) => { apiLog += chunk.toString(); });

  try {
    await waitForApi(child);
    const login = await api(null, '/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'pay-test@gic.local', password: 'PayTest@2026' }),
    });
    assert(login.status === 200 && login.body?.token, `Login test: ${login.status} ${login.body?.message || ''}`);
    const token = login.body.token;
    const days = ['2026-12-01', '2026-12-02', '2026-12-03'];

    const workers = {
      full: 'w-full',
      many: 'w-many',
      overlap: 'w-overlap',
      bulkA: 'w-bulk-a',
      bulkB: 'w-bulk-b',
      mixed: 'w-mixed',
      partial: 'w-partial',
      repeat: 'w-repeat',
      refresh: 'w-refresh',
      after: 'w-after',
      rollback: 'w-rollback',
      history: 'w-history',
      legacy: 'w-legacy',
      over: 'w-over',
      cash: 'w-cash',
    };
    for (const [key, id] of Object.entries(workers)) {
      await addWorker(db, id, key);
    }
    for (const id of Object.values(workers)) {
      if (id === workers.after) await addDays(token, id, ['2026-12-01', '2026-12-02']);
      else await addDays(token, id, days);
    }

    const full = await Promise.all([
      pay(token, workers.full, 300, { clientRequestId: 'full-a' }),
      pay(token, workers.full, 300, { clientRequestId: 'full-b' }),
    ]);
    const fullOk = full.filter((row) => row.status === 200);
    const fullKo = full.filter((row) => row.status !== 200);
    const fullDb = await workerPaid(db, workers.full);
    assert(fullOk.length === 1, `Deux paiements simultanés: ${fullOk.length} succès`);
    assert(fullKo.length === 1, 'La seconde demande simultanée doit être rejetée');
    assert(/déjà réglées|reste dû|déjà été enregistrée|en cours/i.test(fullKo[0].body?.message || ''), `Message concurrent: ${fullKo[0].body?.message}`);
    assert(fullDb.count === 1 && fullDb.total === 300, `Base concurrente: ${fullDb.count} / ${fullDb.total}`);
    const fullCash = await workerCash(db, workers.full);
    assert(fullCash.count === 1 && fullCash.debit === 300, `Caisse concurrente: ${fullCash.count} / ${fullCash.debit}`);
    results.push({ name: 'Deux paiements simultanés sur un reste positif', ok: true, detail: `${fullKo[0].status} ${fullKo[0].body.message}; base ${fullDb.count} paiement, ${fullDb.total}; caisse ${fullCash.debit}` });

    const many = await Promise.all([1, 2, 3, 4, 5].map((n) => pay(token, workers.many, 300, { clientRequestId: `many-${n}` })));
    const manyDb = await workerPaid(db, workers.many);
    assert(many.filter((row) => row.status === 200).length === 1, 'Plusieurs paiements simultanés: un seul succès attendu');
    assert(manyDb.count === 1 && manyDb.total === 300, `Plusieurs simultanés en base: ${manyDb.count}/${manyDb.total}`);
    results.push({ name: 'Plusieurs paiements simultanés sur le même ouvrier', ok: true, detail: `1 succès, ${many.filter((row) => row.status !== 200).length} rejets, base ${manyDb.total}` });

    const overlap = await Promise.all([
      pay(token, workers.overlap, 200, { dateFrom: '2026-12-01', dateTo: '2026-12-02', clientRequestId: 'ov-a' }),
      pay(token, workers.overlap, 300, { dateFrom: '2026-12-01', dateTo: '2026-12-03', clientRequestId: 'ov-b' }),
    ]);
    const overlapDb = await workerPaid(db, workers.overlap);
    assert(overlapDb.total <= 300.001, `Chevauchement: somme ${overlapDb.total} > 300`);
    assert(overlapDb.count >= 1, 'Chevauchement: aucun paiement enregistré');
    assert(overlap.some((row) => row.status === 200), 'Chevauchement: aucune requête acceptée');
    results.push({ name: 'Paiements simultanés sur des intervalles qui se chevauchent', ok: true, detail: `statuts ${overlap.map((row) => row.status).join(',')}; base ${overlapDb.count} / ${overlapDb.total}` });

    const mixed = await Promise.all([
      pay(token, workers.mixed, 300, { clientRequestId: 'mixed-individual' }),
      pay(token, workers.mixed, 300, { clientRequestId: 'mixed-bulk' }),
      pay(token, workers.bulkA, 300, { clientRequestId: 'bulk-a' }),
      pay(token, workers.bulkB, 300, { clientRequestId: 'bulk-b' }),
    ]);
    const mixedDb = await workerPaid(db, workers.mixed);
    const bulkA = await workerPaid(db, workers.bulkA);
    const bulkB = await workerPaid(db, workers.bulkB);
    assert(mixedDb.count === 1 && mixedDb.total === 300, `Individuel+groupé même ouvrier: ${mixedDb.count}/${mixedDb.total}`);
    assert(bulkA.count === 1 && bulkB.count === 1, 'Paiements groupés d’autres ouvriers incomplets');
    assert(mixed.filter((row) => row.status === 200).length === 3, `Individuel+groupé: ${mixed.map((row) => row.status).join(',')}`);
    results.push({ name: 'Paiements individuels et groupés simultanés', ok: true, detail: `même ouvrier ${mixedDb.total}; autres ${bulkA.total}+${bulkB.total}` });

    const partial = await Promise.all([
      pay(token, workers.partial, 200, { clientRequestId: 'part-a' }),
      pay(token, workers.partial, 200, { clientRequestId: 'part-b' }),
    ]);
    const partialDb = await workerPaid(db, workers.partial);
    assert(partialDb.total <= 300.001, `Partiels: somme ${partialDb.total}`);
    assert(partial.filter((row) => row.status === 200).length === 1, 'Deux partiels de 200 sur 300: un seul doit passer');
    assert(partial.some((row) => /reste dû/i.test(row.body?.message || '')), `Partiel rejeté: ${partial.map((row) => row.body?.message).join(' | ')}`);
    results.push({ name: 'Paiements partiels dont la somme dépasse le reste dû', ok: true, detail: `base ${partialDb.count} / ${partialDb.total}` });

    const firstRepeat = await pay(token, workers.repeat, 300, { clientRequestId: 'same-request' });
    const secondRepeat = await pay(token, workers.repeat, 300, { clientRequestId: 'same-request' });
    const repeatDb = await workerPaid(db, workers.repeat);
    assert(firstRepeat.status === 200, `Premier envoi: ${firstRepeat.body?.message}`);
    assert(secondRepeat.status === 409, `Répétition: ${secondRepeat.status} ${secondRepeat.body?.message}`);
    assert(/déjà été enregistrée/i.test(secondRepeat.body?.message || ''), secondRepeat.body?.message);
    assert(repeatDb.count === 1 && repeatDb.total === 300, `Répétition en base: ${repeatDb.count}/${repeatDb.total}`);
    results.push({ name: 'Répétition accidentelle d’une même requête', ok: true, detail: secondRepeat.body.message });

    const refreshPay = await pay(token, workers.refresh, 300, { clientRequestId: 'refresh-1' });
    assert(refreshPay.status === 200, `Paiement refresh: ${refreshPay.body?.message}`);
    const listed = await api(token, '/chantiers/salaries?dateFrom=2026-12-01&dateTo=2026-12-03&limit=100');
    const refreshRow = (listed.body?.items || []).find((row) => row.id === workers.refresh);
    assert(refreshRow?.salary?.remaining === 0 && refreshRow?.salary?.status === 'paid', `Actualisation: ${JSON.stringify(refreshRow?.salary)}`);
    results.push({ name: 'Paiement enregistré puis actualisation de la page', ok: true, detail: `reste ${refreshRow.salary.remaining}, statut ${refreshRow.salary.status}` });

    const afterPay = await pay(token, workers.after, 200, { dateFrom: '2026-12-01', dateTo: '2026-12-02', clientRequestId: 'after-1' });
    assert(afterPay.status === 200, `Paiement complet initial: ${afterPay.body?.message}`);
    await addDays(token, workers.after, ['2026-12-03']);
    const afterList = await api(token, '/chantiers/salaries?dateFrom=2026-12-01&dateTo=2026-12-03&limit=100');
    const afterRow = (afterList.body?.items || []).find((row) => row.id === workers.after);
    assert(afterRow?.salary?.remaining === 100, `Nouveau pointage: reste ${afterRow?.salary?.remaining}`);
    const afterSecond = await pay(token, workers.after, 100, { clientRequestId: 'after-2' });
    assert(afterSecond.status === 200, `Paiement du nouveau jour: ${afterSecond.body?.message}`);
    const afterDb = await workerPaid(db, workers.after);
    assert(afterDb.count === 2 && afterDb.total === 300, `Après nouveau pointage: ${afterDb.count}/${afterDb.total}`);
    results.push({ name: 'Nouveau pointage après un paiement complet', ok: true, detail: `reste rouvert 100 puis soldé, base ${afterDb.total}` });

    await db.$executeRawUnsafe(`
      CREATE TRIGGER fail_payroll_payment
      BEFORE INSERT ON WorkforcePayrollPayment
      WHEN NEW.remark = 'FORCE_ROLLBACK'
      BEGIN
        SELECT RAISE(ABORT, 'forced rollback');
      END;
    `);
    const beforeRollback = await workerPaid(db, workers.rollback);
    const rollback = await pay(token, workers.rollback, 300, { remark: 'FORCE_ROLLBACK', clientRequestId: 'roll-1' });
    const afterRollback = await workerPaid(db, workers.rollback);
    const rollbackRecords = await db.$queryRawUnsafe(
      'SELECT COUNT(*) AS n, COALESCE(SUM(amountPaid), 0) AS paid FROM WorkforcePayrollRecord WHERE workforceId = ?',
      workers.rollback,
    );
    assert(rollback.status >= 400, `Rollback: statut ${rollback.status} ${rollback.body?.message || ''}`);
    assert(afterRollback.count === beforeRollback.count && afterRollback.total === beforeRollback.total, 'Rollback: un paiement a été conservé');
    assert(Number(rollbackRecords[0].n) === 0 || Number(rollbackRecords[0].paid) === 0, `Rollback fiche: ${Number(rollbackRecords[0].n)} / ${Number(rollbackRecords[0].paid)}`);
    await db.$executeRawUnsafe('DROP TRIGGER fail_payroll_payment');
    results.push({ name: 'Annulation transactionnelle en cas d’erreur', ok: true, detail: `statut ${rollback.status}, paiements ${afterRollback.count}` });

    await db.$executeRawUnsafe(`
      CREATE TRIGGER fail_payroll_cash
      BEFORE INSERT ON CashMovement
      WHEN NEW.sourceType = 'main_oeuvre'
      BEGIN
        SELECT RAISE(ABORT, 'forced cash failure');
      END;
    `);
    const cashFail = await pay(token, workers.cash, 300, { clientRequestId: 'cash-fail-1' });
    const cashFailPaid = await workerPaid(db, workers.cash);
    const cashFailMove = await workerCash(db, workers.cash);
    assert(cashFail.status >= 400, `Échec caisse: statut ${cashFail.status}`);
    assert(cashFailPaid.count === 0 && cashFailMove.count === 0, `Échec caisse: paiement ${cashFailPaid.count}, mouvement ${cashFailMove.count}`);
    await db.$executeRawUnsafe('DROP TRIGGER fail_payroll_cash');
    const cashRetry = await pay(token, workers.cash, 300, { clientRequestId: 'cash-retry-1' });
    const cashRetryPaid = await workerPaid(db, workers.cash);
    const cashRetryMove = await workerCash(db, workers.cash);
    assert(cashRetry.status === 200, `Reprise caisse: ${cashRetry.body?.message || cashRetry.status}`);
    assert(cashRetryPaid.count === 1 && cashRetryPaid.total === 300, `Reprise paiement: ${cashRetryPaid.count}/${cashRetryPaid.total}`);
    assert(cashRetryMove.count === 1 && cashRetryMove.debit === 300, `Reprise caisse: ${cashRetryMove.count}/${cashRetryMove.debit}`);
    const cashAgain = await pay(token, workers.cash, 300, { clientRequestId: 'cash-retry-1' });
    const cashAgainMove = await workerCash(db, workers.cash);
    assert(cashAgain.status === 409, `Resynchronisation répétée: ${cashAgain.status}`);
    assert(cashAgainMove.count === 1 && cashAgainMove.debit === 300, `Mouvement dupliqué après reprise: ${cashAgainMove.count}/${cashAgainMove.debit}`);
    results.push({ name: 'Échec de caisse puis reprise sans doublon', ok: true, detail: `échec ${cashFail.status}, reprise ${cashRetryMove.count} mouvement ${cashRetryMove.debit}` });

    const hist1 = await pay(token, workers.history, 100, { clientRequestId: 'hist-1' });
    const hist2 = await pay(token, workers.history, 200, { clientRequestId: 'hist-2' });
    assert(hist1.status === 200 && hist2.status === 200, `Historique: ${hist1.body?.message || ''} ${hist2.body?.message || ''}`);
    const history = await api(token, `/chantiers/salaries/${workers.history}/payments?dateFrom=2026-12-01&dateTo=2026-12-03`);
    const histDb = await workerPaid(db, workers.history);
    const histList = Array.isArray(history.body?.items) ? history.body.items : [];
    const histSum = histList.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    assert(histDb.count === 2 && histDb.total === 300, `Historique base: ${histDb.count}/${histDb.total}`);
    assert(histList.length === 2 && histSum === 300, `Historique API: ${histList.length}/${histSum}`);
    const histCash = await workerCash(db, workers.history);
    assert(histCash.count === 1 && histCash.debit === 300, `Historique caisse: ${histCash.count}/${histCash.debit}`);
    results.push({ name: 'Conservation de l’historique et cohérence des montants', ok: true, detail: `base ${histDb.count} paiements, ${histDb.total}; API ${histList.length}; caisse ${histCash.debit}` });

    const legacyRecord = await db.workforcePayrollRecord.create({
      data: {
        workforceId: workers.legacy,
        periodYear: 2026,
        periodMonth: 12,
        brut: 300,
        netDue: 300,
        amountPaid: 100,
        remaining: 200,
        status: 'partial',
        chantierId: '',
        tranche: '',
      },
    });
    await db.$executeRawUnsafe(
      `INSERT INTO WorkforcePayrollPayment (id, workspaceId, recordId, amount, paymentMode, paidAt, createdAt)
       VALUES ('legacy-partial-1', 'demo', ?, 100, 'virement', '2026-12-05T12:00:00.000Z', '2026-12-05T12:00:00.000Z')`,
      legacyRecord.id,
    );
    const review = await api(token, '/chantiers/salaries/coverage-review?dateFrom=2026-12-01&dateTo=2026-12-31');
    const flagged = (review.body?.items || []).find((row) => row.workforceId === workers.legacy);
    const legacyCover = await db.$queryRawUnsafe('SELECT dateFrom, dateTo, amount FROM WorkforcePayrollPayment WHERE id = ?', 'legacy-partial-1');
    assert(flagged, 'Paiement ancien partiel non signalé');
    assert(legacyCover[0].dateFrom == null && legacyCover[0].dateTo == null, 'Les dates historiques ont été réécrites');
    assert(Number(legacyCover[0].amount) === 100, 'Le montant historique a changé');
    results.push({ name: 'Ancien paiement partiel signalé sans réécriture', ok: true, detail: flagged.message });

    const overRecord = await db.workforcePayrollRecord.create({
      data: {
        workforceId: workers.over,
        periodYear: 2026,
        periodMonth: 11,
        brut: 200,
        netDue: 200,
        amountPaid: 300,
        remaining: 0,
        status: 'paid',
        chantierId: '',
        tranche: '',
      },
    });
    await db.$executeRawUnsafe(
      `INSERT INTO WorkforcePayrollPayment (id, workspaceId, recordId, amount, paymentMode, paidAt, createdAt)
       VALUES ('legacy-over-1', 'demo', ?, 300, 'virement', '2026-11-20T12:00:00.000Z', '2026-11-20T12:00:00.000Z')`,
      overRecord.id,
    );
    await addDays(token, workers.over, ['2026-11-01', '2026-11-02']);
    const decList = await api(token, '/chantiers/salaries?dateFrom=2026-12-01&dateTo=2026-12-03&limit=100');
    const overDec = (decList.body?.items || []).find((row) => row.id === workers.over);
    assert(overDec?.salary?.remaining === 300, `Trop-perçu reporté: reste décembre ${overDec?.salary?.remaining}`);
    const overPays = await db.$queryRawUnsafe('SELECT amount FROM WorkforcePayrollPayment WHERE id = ?', 'legacy-over-1');
    assert(Number(overPays[0].amount) === 300, 'Trop-perçu historique modifié');
    results.push({ name: 'Trop-perçu historique non déduit du mois suivant', ok: true, detail: `décembre reste ${overDec.salary.remaining}` });

    const total = await snapshot(db);
    const realAfterClient = new PrismaClient({ datasources: { db: { url: realUrl } } });
    const realAfter = await snapshot(realAfterClient);
    await realAfterClient.$disconnect();
    assert(realAfter.count === realBefore.count && realAfter.total === realBefore.total, `Base réelle modifiée: ${JSON.stringify(realBefore)} -> ${JSON.stringify(realAfter)}`);

    console.log(JSON.stringify({
      ok: true,
      results,
      testDb: total,
      realDb: { before: realBefore, after: realAfter },
    }, null, 2));
  } catch (err) {
    console.error(apiLog.slice(-4000));
    throw err;
  } finally {
    if (child.pid) {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    }
    await db.$disconnect();
    for (let i = 0; i < 20; i += 1) {
      try {
        rmDb(testDb);
        break;
      } catch {
        await sleep(250);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
