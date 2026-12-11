import { prisma } from './prisma.js';
import { sendEmail } from './email.js';
import { sendWhatsApp } from './messaging.js';

type AppointmentRow = {
  id: string;
  title: string;
  startsAt: string | Date;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  channel: string;
  notify: number | boolean;
  remindBeforeMinutes: number;
  place: string | null;
  note: string | null;
  status?: string | null;
  endsAt?: string | Date | null;
  reminderSentAt: string | Date | null;
};

function asDate(value: string | Date | null | undefined) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(value);
  if (match && !value.endsWith('Z')) {
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), 0, 0);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatWhen(date: Date) {
  return date.toLocaleString('fr-MA', { dateStyle: 'full', timeStyle: 'short' });
}

function reminderText(row: AppointmentRow, when: Date) {
  const who = row.contactName?.trim();
  const lines = [
    who ? `Bonjour ${who},` : 'Bonjour,',
    '',
    `Rappel : vous avez un rendez-vous « ${row.title} ».`,
    `Quand : ${formatWhen(when)}.`,
  ];
  const ends = asDate(row.endsAt);
  if (ends) lines.push(`Fin : ${formatWhen(ends)}.`);
  if (row.place?.trim()) lines.push(`Lieu : ${row.place.trim()}.`);
  if (row.note?.trim()) lines.push(row.note.trim());
  lines.push('', 'GIC — Gestion Immobilière & Chantier');
  return lines.join('\n');
}

export function reminderIsDue(row: AppointmentRow, now = new Date()) {
  if (!row.notify) return false;
  if (row.status === 'annule') return false;
  if (row.reminderSentAt) return false;
  const startsAt = asDate(row.startsAt);
  if (!startsAt) return false;
  const lead = Math.max(0, Number(row.remindBeforeMinutes) || 0);
  const remindAt = new Date(startsAt.getTime() - lead * 60_000);
  const latest = new Date(startsAt.getTime() + 30 * 60_000);
  return now >= remindAt && now <= latest;
}

export async function sendAppointmentReminder(row: AppointmentRow) {
  const startsAt = asDate(row.startsAt);
  if (!startsAt) return 'echec';
  const text = reminderText(row, startsAt);
  const channel = row.channel === 'whatsapp' ? 'whatsapp' : 'email';
  try {
    if (channel === 'whatsapp') {
      const phone = String(row.phone || '').trim();
      if (!phone) return 'echec';
      const result = await sendWhatsApp(phone, text);
      if (result && 'sent' in result && result.sent === false) return 'echec';
      const configured = !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_WHATSAPP_FROM);
      if (!configured || (result && 'simulated' in result && result.simulated)) return 'simule';
      return 'envoye';
    }
    const email = String(row.email || '').trim();
    if (!email) return 'echec';
    const result = await sendEmail(email, `Rappel de rendez-vous — ${row.title}`, text);
    if (!process.env.SMTP_HOST || result.simulated) return 'simule';
    return 'envoye';
  } catch (err) {
    console.error('Rappel rendez-vous', row.id, err);
    return 'echec';
  }
}

async function markReminder(id: string, status: string) {
  const now = new Date().toISOString();
  await prisma.$executeRawUnsafe(
    `UPDATE "Appointment" SET "reminderSentAt" = ?, "reminderStatus" = ?, "updatedAt" = ? WHERE "id" = ? AND "reminderSentAt" IS NULL`,
    now,
    status,
    now,
    id,
  );
}

export async function remindAppointmentById(id: string) {
  const rows = await prisma.$queryRawUnsafe<AppointmentRow[]>(
    `SELECT * FROM "Appointment" WHERE "id" = ?`,
    id,
  );
  const row = rows[0];
  if (!row || !reminderIsDue(row)) return;
  const status = await sendAppointmentReminder(row);
  await markReminder(id, status);
}

export async function runAppointmentReminders() {
  const rows = await prisma.$queryRawUnsafe<AppointmentRow[]>(
    `SELECT * FROM "Appointment" WHERE "notify" = 1 AND "reminderSentAt" IS NULL`,
  );
  for (const row of rows) {
    if (!reminderIsDue(row)) continue;
    const status = await sendAppointmentReminder(row);
    await markReminder(row.id, status);
  }
}
