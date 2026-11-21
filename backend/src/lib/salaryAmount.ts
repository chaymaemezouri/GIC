/** Salaire en dirhams entiers, arrondi à la centaine (1 600, 1 700, 2 500). */
export function roundSalaryAmount(value: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  return sign * Math.round(Math.abs(n) / 100) * 100;
}
