export const CNSS_DIGITS = 9;

/** Chiffres seulement, 9 au maximum. */
export function clampCnss(value: string) {
  return value.replace(/\D/g, '').slice(0, CNSS_DIGITS);
}

/** Vide, « 0 », ou exactement 9 chiffres. */
export function cnssIsComplete(value: string) {
  const digits = value.replace(/\D/g, '');
  return digits.length === 0 || digits === '0' || (digits.length === CNSS_DIGITS && digits === value);
}
