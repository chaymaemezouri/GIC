/** Une journée = 8 h, donc 1 h = 0,125 journée. Montant = heures × 0,125 × taux journalier. */
export function overtimePay(hours: number, dayRate: number) {
  const h = Number(hours);
  const rate = Number(dayRate);
  if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(rate) || rate <= 0) return 0;
  return Math.round(h * 0.125 * rate * 100) / 100;
}

/** Retrouve les heures à partir d'un montant déjà enregistré. */
export function overtimeHoursFromPay(amount: number, dayRate: number) {
  const rate = Number(dayRate);
  const paid = Number(amount);
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(paid) || paid <= 0) return 0;
  return Math.round((paid / (0.125 * rate)) * 1000) / 1000;
}
