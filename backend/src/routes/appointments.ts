import crypto from 'crypto';
import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { getWorkspaceId } from '../lib/workspace.js';
import { remindAppointmentById } from '../lib/appointmentReminders.js';

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

const REMIND_CHOICES = new Set([15, 30, 60, 1440, 2880]);

type AppointmentRow = {
  id: string;
  workspaceId: string;
  title: string;
  startsAt: string | Date;
  endsAt: string | Date | null;
  status: string | null;
  clientId: string | null;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  channel: string;
  notify: number | boolean;
  remindBeforeMinutes: number;
  place: string | null;
  note: string | null;
  reminderSentAt: string | Date | null;
  reminderStatus: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
};

function present(row: AppointmentRow) {
  return {
    ...row,
    notify: row.notify === true || row.notify === 1,
    startsAt: new Date(row.startsAt).toISOString(),
    endsAt: row.endsAt ? new Date(row.endsAt).toISOString() : null,
    status: row.status || 'planifie',
    clientId: row.clientId || null,
    reminderSentAt: row.reminderSentAt ? new Date(row.reminderSentAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function parseWhen(dateRaw: unknown, timeRaw: unknown) {
  const date = String(dateRaw || '').trim();
  const time = String(timeRaw || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const clock = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match || !clock) return null;
  const when = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(clock[1]), Number(clock[2]), 0, 0);
  if (Number.isNaN(when.getTime())) return null;
  return when;
}

function readBody(body: Record<string, unknown>) {
  const title = String(body.title || '').trim();
  const startsAt = parseWhen(body.date, body.time);
  const channel = body.channel === 'whatsapp' ? 'whatsapp' : 'email';
  const notify = body.notify === true || body.notify === 'true' || body.notify === 1 || body.notify === '1';
  const remindRaw = Number(body.remindBeforeMinutes);
  const remindBeforeMinutes = REMIND_CHOICES.has(remindRaw) ? remindRaw : 60;
  const contactName = String(body.contactName || '').trim() || null;
  const phone = String(body.phone || '').trim() || null;
  const email = String(body.email || '').trim() || null;
  const place = String(body.place || '').trim() || null;
  const note = String(body.note || '').trim() || null;
  const clientId = String(body.clientId || '').trim() || null;
  const statusRaw = String(body.status || 'planifie');
  const status = statusRaw === 'effectue' || statusRaw === 'annule' ? statusRaw : 'planifie';
  const endsAt = body.endTime ? parseWhen(body.date, body.endTime) : (startsAt ? new Date(startsAt.getTime() + 60 * 60_000) : null);
  const repeatWeeks = Math.min(8, Math.max(1, Number(body.repeatWeeks) || 1));
  return { title, startsAt, endsAt, status, clientId, channel, notify, remindBeforeMinutes, contactName, phone, email, place, note, repeatWeeks };
}

function validate(input: ReturnType<typeof readBody>) {
  if (!input.title) return 'L’objet du rendez-vous est obligatoire';
  if (!input.startsAt) return 'La date et l’heure du rendez-vous sont obligatoires';
  if (input.endsAt && input.endsAt.getTime() <= input.startsAt.getTime()) return 'L’heure de fin doit être après l’heure de début';
  if (!input.notify) return '';
  if (input.channel === 'whatsapp' && !input.phone) return 'Le téléphone est obligatoire pour un rappel WhatsApp';
  if (input.channel === 'email' && !input.email) return 'L’e-mail est obligatoire pour un rappel par e-mail';
  if (input.channel === 'email' && !String(input.email).includes('@')) return 'Adresse e-mail invalide';
  return '';
}

router.get('/', async (_req, res) => {
  const workspaceId = getWorkspaceId();
  const rows = await prisma.$queryRawUnsafe<AppointmentRow[]>(
    `SELECT * FROM "Appointment" WHERE "workspaceId" = ? ORDER BY "startsAt" ASC`,
    workspaceId,
  );
  res.json(rows.map(present));
});

async function insertAppointment(input: ReturnType<typeof readBody>, workspaceId: string, dayOffset: number) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const startsAt = new Date(input.startsAt!);
  startsAt.setDate(startsAt.getDate() + dayOffset);
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  if (endsAt) endsAt.setDate(endsAt.getDate() + dayOffset);
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Appointment"
      ("id","workspaceId","title","startsAt","endsAt","status","clientId","contactName","phone","email","channel","notify","remindBeforeMinutes","place","note","createdAt","updatedAt")
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id,
    workspaceId,
    input.title,
    startsAt.toISOString(),
    endsAt ? endsAt.toISOString() : null,
    input.status,
    input.clientId,
    input.contactName,
    input.phone,
    input.email,
    input.channel,
    input.notify ? 1 : 0,
    input.remindBeforeMinutes,
    input.place,
    input.note,
    now,
    now,
  );
  return id;
}

router.post('/', async (req, res) => {
  const input = readBody(req.body || {});
  const error = validate(input);
  if (error) return res.status(400).json({ message: error });
  const workspaceId = getWorkspaceId();
  const copies = input.status === 'annule' ? 1 : input.repeatWeeks;
  let firstId = '';
  for (let i = 0; i < copies; i += 1) {
    const id = await insertAppointment(input, workspaceId, i * 7);
    if (!firstId) firstId = id;
    await remindAppointmentById(id).catch((err) => console.error('Rappel rendez-vous', err));
  }
  await audit(req, 'création', 'Appointment', firstId, copies > 1 ? `${input.title} × ${copies}` : input.title);
  const rows = await prisma.$queryRawUnsafe<AppointmentRow[]>(`SELECT * FROM "Appointment" WHERE "id" = ?`, firstId);
  res.status(201).json(present(rows[0]));
});

router.put('/:id', async (req, res) => {
  const id = String(req.params.id);
  const workspaceId = getWorkspaceId();
  const existing = await prisma.$queryRawUnsafe<AppointmentRow[]>(
    `SELECT * FROM "Appointment" WHERE "id" = ? AND "workspaceId" = ?`,
    id,
    workspaceId,
  );
  if (!existing[0]) return res.status(404).json({ message: 'Rendez-vous introuvable' });
  const input = readBody(req.body || {});
  const error = validate(input);
  if (error) return res.status(400).json({ message: error });
  const now = new Date().toISOString();
  const previous = existing[0];
  const scheduleChanged = new Date(previous.startsAt).getTime() !== input.startsAt!.getTime()
    || (previous.channel || 'email') !== input.channel
    || (previous.notify === true || previous.notify === 1) !== input.notify
    || String(previous.phone || '') !== String(input.phone || '')
    || String(previous.email || '') !== String(input.email || '');
  await prisma.$executeRawUnsafe(
    `UPDATE "Appointment" SET
      "title" = ?, "startsAt" = ?, "endsAt" = ?, "status" = ?, "clientId" = ?,
      "contactName" = ?, "phone" = ?, "email" = ?,
      "channel" = ?, "notify" = ?, "remindBeforeMinutes" = ?, "place" = ?, "note" = ?,
      "reminderSentAt" = ?, "reminderStatus" = ?, "updatedAt" = ?
     WHERE "id" = ? AND "workspaceId" = ?`,
    input.title,
    input.startsAt!.toISOString(),
    input.endsAt ? input.endsAt.toISOString() : null,
    input.status,
    input.clientId,
    input.contactName,
    input.phone,
    input.email,
    input.channel,
    input.notify ? 1 : 0,
    input.remindBeforeMinutes,
    input.place,
    input.note,
    scheduleChanged || !previous.reminderSentAt ? null : new Date(previous.reminderSentAt).toISOString(),
    scheduleChanged ? null : previous.reminderStatus,
    now,
    id,
    workspaceId,
  );
  await audit(req, 'modification', 'Appointment', id, input.title);
  await remindAppointmentById(id).catch((err) => console.error('Rappel rendez-vous', err));
  const rows = await prisma.$queryRawUnsafe<AppointmentRow[]>(`SELECT * FROM "Appointment" WHERE "id" = ?`, id);
  res.json(present(rows[0]));
});

router.delete('/:id', async (req, res) => {
  const id = String(req.params.id);
  const workspaceId = getWorkspaceId();
  const existing = await prisma.$queryRawUnsafe<AppointmentRow[]>(
    `SELECT * FROM "Appointment" WHERE "id" = ? AND "workspaceId" = ?`,
    id,
    workspaceId,
  );
  if (!existing[0]) return res.status(404).json({ message: 'Rendez-vous introuvable' });
  await prisma.$executeRawUnsafe(`DELETE FROM "Appointment" WHERE "id" = ? AND "workspaceId" = ?`, id, workspaceId);
  await audit(req, 'suppression', 'Appointment', id, existing[0].title);
  res.json({ ok: true });
});

export default router;
