/** Salaire terrain en dirhams entiers, arrondi à la centaine (1 600, 1 700, 2 500). */
export function roundSalaryAmount(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(n) / 100) * 100;
}

/** Équipe interne : le montant saisi est conservé (2, 654, 5 432,50). */
export function roundMoneyAmount(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(n) * 100) / 100;
}
