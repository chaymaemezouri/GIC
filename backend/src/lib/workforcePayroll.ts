import { roundMoneyAmount, roundSalaryAmount } from './salaryAmount.js';

export type PayrollDay = {
  date: Date;
  totalDay: number;
  rate: number;
  bonus: number;
  advance: number;
  chantierId?: string | null;
};

export type PayrollCoverPayment = {
  amount: number;
  paidAt: Date;
  dateFrom?: Date | null;
  dateTo?: Date | null;
  periodYear: number;
  periodMonth: number;
  chantierId?: string | null;
};

export type SettledPayroll = {
  totalDays: number;
  brut: number;
  bonuses: number;
  advances: number;
  netDue: number;
  amountPaid: number;
  remaining: number;
  status: 'paid' | 'partial' | 'pending' | 'none';
  pointageCount: number;
};

/** YYYY-MM-DD reste le jour civil local, sans décalage UTC. */
export function parseCalendarDate(value: string, endOfDay = false) {
  const raw = String(value || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (match) {
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0);
    if (endOfDay) date.setHours(23, 59, 59, 999);
    return date;
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw new Error('Date invalide');
  if (endOfDay) date.setHours(23, 59, 59, 999);
  else date.setHours(0, 0, 0, 0);
  return date;
}

export function dayKey(value: Date) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

export function monthBounds(year: number, month: number) {
  return {
    from: new Date(year, month - 1, 1, 0, 0, 0, 0),
    to: new Date(year, month, 0, 23, 59, 59, 999),
  };
}

export function salaryPayStatus(netDue: number, amountPaid: number, remaining: number): SettledPayroll['status'] {
  if (amountPaid > 0 && remaining <= 0) return 'paid';
  if (amountPaid > 0) return 'partial';
  if (netDue > 0) return 'pending';
  return 'none';
}

/** Salaire journalier × fraction réelle. Le tarif journalier reste arrondi à la centaine. */
export function dailyBrut(days: Array<{ totalDay: number; rate: number }>) {
  const brut = days.reduce((sum, day) => sum + (Number(day.totalDay) || 0) * (Number(day.rate) || 0), 0);
  return roundMoneyAmount(brut);
}

export function computeDailyPayroll(
  dailySalary: number,
  pointages: Array<{ totalDay: number; advance: number; bonus: number; dayRate?: number | null }>,
  extras: { advances?: number; bonuses?: number } = {},
) {
  const rate = roundSalaryAmount(dailySalary);
  const days = pointages.map((row) => ({
    totalDay: Number(row.totalDay) || 0,
    rate: rate > 0 ? rate : Number(row.dayRate) || 0,
  }));
  const totalDays = roundMoneyAmount(days.reduce((sum, day) => sum + day.totalDay, 0));
  const brut = dailyBrut(days);
  const bonuses = roundMoneyAmount(pointages.reduce((sum, row) => sum + (Number(row.bonus) || 0), 0) + (extras.bonuses || 0));
  const advances = roundMoneyAmount(pointages.reduce((sum, row) => sum + (Number(row.advance) || 0), 0) + (extras.advances || 0));
  const netDue = Math.max(0, roundMoneyAmount(brut + bonuses - advances));
  return { totalDays, brut, bonuses, advances, netDue, pointageCount: pointages.length };
}

function inRange(date: Date, from: Date | null, to: Date | null) {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

function paymentWindow(payment: PayrollCoverPayment) {
  if (payment.dateFrom && payment.dateTo) {
    const from = new Date(payment.dateFrom);
    from.setHours(0, 0, 0, 0);
    const to = new Date(payment.dateTo);
    to.setHours(23, 59, 59, 999);
    return { from, to };
  }
  return monthBounds(payment.periodYear, payment.periodMonth);
}

function dayGross(day: PayrollDay) {
  return roundMoneyAmount((Number(day.totalDay) || 0) * (Number(day.rate) || 0) + (Number(day.bonus) || 0));
}

/**
 * Répartit chaque paiement sur les journées qu'il couvre, dans l'ordre des dates.
 * Un ancien paiement sans intervalle couvre le mois de sa fiche.
 * Le montant déjà payé d'un intervalle est la part affectée aux journées de cet intervalle.
 */
export function settleDailyPayroll(input: {
  days: PayrollDay[];
  payments: PayrollCoverPayment[];
  extras?: Array<{ date: Date; kind: string; amount: number; chantierId?: string | null }>;
  viewFrom?: Date | null;
  viewTo?: Date | null;
  chantierId?: string;
}): SettledPayroll {
  const chantierId = String(input.chantierId || '');
  const extras = (input.extras || []).filter((row) => !chantierId || !row.chantierId || row.chantierId === chantierId);
  const days = input.days
    .filter((day) => !chantierId || !day.chantierId || day.chantierId === chantierId)
    .map((day) => ({ ...day, unpaid: 0, paid: 0 }));

  const extraByDay = new Map<string, { bonus: number; advance: number; date: Date }>();
  for (const extra of extras) {
    const key = dayKey(extra.date);
    const current = extraByDay.get(key) || { bonus: 0, advance: 0, date: extra.date };
    if (extra.kind === 'bonus') current.bonus += Number(extra.amount) || 0;
    if (extra.kind === 'advance') current.advance += Number(extra.amount) || 0;
    extraByDay.set(key, current);
  }
  const pointed = new Set(days.map((day) => dayKey(day.date)));
  for (const [key, extra] of extraByDay) {
    if (pointed.has(key)) continue;
    days.push({
      date: extra.date,
      totalDay: 0,
      rate: 0,
      bonus: 0,
      advance: 0,
      chantierId,
      unpaid: 0,
      paid: 0,
    });
  }
  days.sort((a, b) => a.date.getTime() - b.date.getTime());

  let advancePool = 0;
  for (const day of days) {
    const extra = extraByDay.get(dayKey(day.date)) || { bonus: 0, advance: 0, date: day.date };
    extraByDay.delete(dayKey(day.date));
    const gross = roundMoneyAmount(dayGross(day) + extra.bonus);
    const advance = roundMoneyAmount((Number(day.advance) || 0) + extra.advance);
    const net = roundMoneyAmount(gross - advance);
    if (net >= 0) {
      const covered = Math.min(net, advancePool);
      day.unpaid = roundMoneyAmount(net - covered);
      advancePool = roundMoneyAmount(advancePool - covered);
    } else {
      day.unpaid = 0;
      advancePool = roundMoneyAmount(advancePool + Math.abs(net));
    }
  }
  if (advancePool > 0) {
    for (const day of days) {
      if (advancePool <= 0) break;
      const covered = Math.min(day.unpaid, advancePool);
      day.unpaid = roundMoneyAmount(day.unpaid - covered);
      advancePool = roundMoneyAmount(advancePool - covered);
    }
  }

  const payments = [...input.payments]
    .filter((payment) => {
      if (!chantierId) return true;
      const site = String(payment.chantierId || '');
      return !site || site === chantierId;
    })
    .sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());

  for (const payment of payments) {
    let left = roundMoneyAmount(Number(payment.amount) || 0);
    if (left <= 0) continue;
    const window = paymentWindow(payment);
    for (const day of days) {
      if (left <= 0) break;
      if (!inRange(day.date, window.from, window.to)) continue;
      if (day.unpaid <= 0) continue;
      const take = Math.min(day.unpaid, left);
      day.unpaid = roundMoneyAmount(day.unpaid - take);
      day.paid = roundMoneyAmount(day.paid + take);
      left = roundMoneyAmount(left - take);
    }
  }

  const viewFrom = input.viewFrom || null;
  const viewTo = input.viewTo || null;
  const visible = days.filter((day) => inRange(day.date, viewFrom, viewTo));
  const visibleExtras = extras.filter((row) => inRange(row.date, viewFrom, viewTo));
  const totalDays = roundMoneyAmount(visible.reduce((sum, day) => sum + (Number(day.totalDay) || 0), 0));
  const brut = dailyBrut(visible);
  const bonuses = roundMoneyAmount(
    visible.reduce((sum, day) => sum + (Number(day.bonus) || 0), 0)
      + visibleExtras.filter((row) => row.kind === 'bonus').reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
  );
  const advances = roundMoneyAmount(
    visible.reduce((sum, day) => sum + (Number(day.advance) || 0), 0)
      + visibleExtras.filter((row) => row.kind === 'advance').reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
  );
  const netDue = Math.max(0, roundMoneyAmount(brut + bonuses - advances));
  const unpaid = roundMoneyAmount(visible.reduce((sum, day) => sum + day.unpaid, 0));
  const remaining = netDue <= 0 ? 0 : Math.max(0, Math.min(netDue, unpaid));
  const amountPaid = roundMoneyAmount(Math.max(0, netDue - remaining));
  return {
    totalDays,
    brut,
    bonuses,
    advances,
    netDue,
    amountPaid,
    remaining,
    status: salaryPayStatus(netDue, amountPaid, remaining),
    pointageCount: input.days.filter((day) => inRange(day.date, viewFrom, viewTo) && (!chantierId || !day.chantierId || day.chantierId === chantierId)).length,
  };
}

/** Ancien paiement sans intervalle : la couverture exacte n'est pas stockée. */
export function isLegacyCoverPayment(payment: Pick<PayrollCoverPayment, 'dateFrom' | 'dateTo'>) {
  return !payment.dateFrom || !payment.dateTo;
}

/**
 * Un paiement partiel sans dates ne permet pas de savoir quelles journées ont été réglées.
 * Un règlement égal au net du mois reste rattaché au mois, sans réécrire l'historique.
 */
export function legacyPartialNeedsReview(
  payments: Array<Pick<PayrollCoverPayment, 'amount' | 'dateFrom' | 'dateTo' | 'periodYear' | 'periodMonth'>>,
  monthNet: number,
  remaining: number,
  viewFrom?: Date | null,
  viewTo?: Date | null,
) {
  const legacy = payments.filter((payment) => {
    if (!isLegacyCoverPayment(payment)) return false;
    if (!payment.periodYear || !payment.periodMonth) return true;
    const window = monthBounds(payment.periodYear, payment.periodMonth);
    if (viewFrom && window.to < viewFrom) return false;
    if (viewTo && window.from > viewTo) return false;
    return true;
  });
  if (!legacy.length) return false;
  const legacyPaid = roundMoneyAmount(legacy.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0));
  if (legacyPaid <= 0) return false;
  if (remaining > 0.009) return true;
  return legacyPaid + 0.009 < monthNet;
}
