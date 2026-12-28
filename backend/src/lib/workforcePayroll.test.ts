import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeDailyPayroll,
  legacyPartialNeedsReview,
  parseCalendarDate,
  settleDailyPayroll,
  type PayrollCoverPayment,
  type PayrollDay,
} from './workforcePayroll.js';

function day(iso: string, totalDay: number, extra: Partial<PayrollDay> = {}): PayrollDay {
  return {
    date: parseCalendarDate(iso),
    totalDay,
    rate: 100,
    bonus: 0,
    advance: 0,
    ...extra,
  };
}

function payment(amount: number, from: string, to: string, paidAt = from): PayrollCoverPayment {
  return {
    amount,
    paidAt: parseCalendarDate(paidAt),
    dateFrom: parseCalendarDate(from),
    dateTo: parseCalendarDate(to, true),
    periodYear: 2026,
    periodMonth: 12,
  };
}

describe('journées fractionnées', () => {
  it('paie 1,50 jour à 100 MAD pour 150 et non 200', () => {
    const salary = computeDailyPayroll(100, [
      { totalDay: 1, advance: 0, bonus: 0 },
      { totalDay: 0.5, advance: 0, bonus: 0 },
    ]);
    assert.equal(salary.totalDays, 1.5);
    assert.equal(salary.brut, 150);
    assert.equal(salary.netDue, 150);
  });

  it('ajoute les heures supplémentaires après la fraction, sans arrondir le brut à la centaine', () => {
    const salary = computeDailyPayroll(100, [
      { totalDay: 1, advance: 0, bonus: 0 },
      { totalDay: 0.75, advance: 0, bonus: 38 },
    ]);
    assert.equal(salary.totalDays, 1.75);
    assert.equal(salary.brut, 175);
    assert.equal(salary.netDue, 213);
  });

  it('recalcule le net après modification d’une journée complète en demi-journée', () => {
    const before = computeDailyPayroll(100, [{ totalDay: 1, advance: 0, bonus: 0 }]);
    const after = computeDailyPayroll(100, [{ totalDay: 0.5, advance: 0, bonus: 0 }]);
    assert.equal(before.netDue, 100);
    assert.equal(after.totalDays, 0.5);
    assert.equal(after.netDue, 50);
  });

  it('ne confond pas le nombre de pointages avec les journées travaillées', () => {
    const salary = computeDailyPayroll(100, [
      { totalDay: 0.25, advance: 0, bonus: 0 },
      { totalDay: 0.25, advance: 0, bonus: 0 },
    ]);
    assert.equal(salary.pointageCount, 2);
    assert.equal(salary.totalDays, 0.5);
    assert.equal(salary.netDue, 50);
  });
});

describe('paiements et intervalle de dates', () => {
  const days = [
    day('2026-12-01', 1),
    day('2026-12-02', 0.5),
    day('2026-12-10', 1),
  ];

  it('reste Payé si l’intervalle élargi ne contient aucune nouvelle journée', () => {
    const settled = settleDailyPayroll({
      days: days.slice(0, 2),
      payments: [payment(150, '2026-12-01', '2026-12-02')],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-29', true),
    });
    assert.equal(settled.netDue, 150);
    assert.equal(settled.amountPaid, 150);
    assert.equal(settled.remaining, 0);
    assert.equal(settled.status, 'paid');
  });

  it('ne propose que le reste quand l’intervalle ajoute des journées impayées', () => {
    const settled = settleDailyPayroll({
      days,
      payments: [payment(150, '2026-12-01', '2026-12-02')],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-29', true),
    });
    assert.equal(settled.totalDays, 2.5);
    assert.equal(settled.netDue, 250);
    assert.equal(settled.amountPaid, 150);
    assert.equal(settled.remaining, 100);
    assert.equal(settled.status, 'partial');
  });

  it('ne rattache pas un paiement à un intervalle qui ne couvre pas ses journées', () => {
    const settled = settleDailyPayroll({
      days,
      payments: [payment(150, '2026-12-01', '2026-12-02')],
      viewFrom: parseCalendarDate('2026-12-10'),
      viewTo: parseCalendarDate('2026-12-29', true),
    });
    assert.equal(settled.netDue, 100);
    assert.equal(settled.amountPaid, 0);
    assert.equal(settled.remaining, 100);
    assert.equal(settled.status, 'pending');
  });

  it('reconnaît un ancien paiement mensuel sans dépendre des dates exactes de l’écran', () => {
    const settled = settleDailyPayroll({
      days: days.slice(0, 2),
      payments: [{
        amount: 150,
        paidAt: parseCalendarDate('2026-12-20'),
        periodYear: 2026,
        periodMonth: 12,
      }],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-15', true),
    });
    assert.equal(settled.status, 'paid');
    assert.equal(settled.remaining, 0);
  });

  it('après un paiement, un nouveau pointage rouvre seulement le reste', () => {
    const settled = settleDailyPayroll({
      days,
      payments: [payment(250, '2026-12-01', '2026-12-10')],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-29', true),
    });
    const after = settleDailyPayroll({
      days: [...days, day('2026-12-12', 0.75)],
      payments: [payment(250, '2026-12-01', '2026-12-10')],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-29', true),
    });
    assert.equal(settled.status, 'paid');
    assert.equal(after.remaining, 75);
    assert.equal(after.status, 'partial');
  });

  it('un paiement partiel laisse le statut Partiel, puis Payé une fois le reste réglé', () => {
    const partial = settleDailyPayroll({
      days: days.slice(0, 2),
      payments: [payment(50, '2026-12-01', '2026-12-02')],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-02', true),
    });
    const paid = settleDailyPayroll({
      days: days.slice(0, 2),
      payments: [payment(50, '2026-12-01', '2026-12-02'), payment(100, '2026-12-01', '2026-12-02', '2026-12-03')],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-02', true),
    });
    assert.equal(partial.status, 'partial');
    assert.equal(partial.remaining, 100);
    assert.equal(paid.status, 'paid');
    assert.equal(paid.remaining, 0);
  });

  it('compte une avance hors pointage dans le net de l’intervalle', () => {
    const settled = settleDailyPayroll({
      days: [day('2026-12-01', 1.5)],
      payments: [],
      extras: [{ date: parseCalendarDate('2026-12-01'), kind: 'advance', amount: 40 }],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-29', true),
    });
    assert.equal(settled.brut, 150);
    assert.equal(settled.advances, 40);
    assert.equal(settled.netDue, 110);
    assert.equal(settled.remaining, 110);
    assert.equal(settled.status, 'pending');
  });

  it('deux intervalles qui se chevauchent ne font pas payer deux fois les mêmes journées', () => {
    const first = settleDailyPayroll({
      days,
      payments: [payment(150, '2026-12-01', '2026-12-02')],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-10', true),
    });
    assert.equal(first.remaining, 100);
    const second = settleDailyPayroll({
      days,
      payments: [
        payment(150, '2026-12-01', '2026-12-02'),
        payment(first.remaining, '2026-12-01', '2026-12-10', '2026-12-11'),
      ],
      viewFrom: parseCalendarDate('2026-12-01'),
      viewTo: parseCalendarDate('2026-12-10', true),
    });
    assert.equal(second.remaining, 0);
    assert.equal(second.status, 'paid');
  });

  it('signale un paiement ancien partiel sans inventer sa couverture', () => {
    assert.equal(legacyPartialNeedsReview([
      { amount: 1600, dateFrom: null, dateTo: null, periodYear: 2026, periodMonth: 11 },
    ], 3300, 1700, parseCalendarDate('2026-11-01'), parseCalendarDate('2026-11-30', true)), true);
    assert.equal(legacyPartialNeedsReview([
      { amount: 3300, dateFrom: null, dateTo: null, periodYear: 2026, periodMonth: 11 },
    ], 3300, 0, parseCalendarDate('2026-11-01'), parseCalendarDate('2026-11-30', true)), false);
    assert.equal(legacyPartialNeedsReview([
      { amount: 1600, dateFrom: parseCalendarDate('2026-11-01'), dateTo: parseCalendarDate('2026-11-10', true), periodYear: 2026, periodMonth: 11 },
    ], 3300, 1700, parseCalendarDate('2026-11-01'), parseCalendarDate('2026-11-30', true)), false);
    assert.equal(legacyPartialNeedsReview([
      { amount: 1600, dateFrom: null, dateTo: null, periodYear: 2026, periodMonth: 11 },
    ], 800, 800, parseCalendarDate('2026-12-01'), parseCalendarDate('2026-12-31', true)), false);
  });
});
