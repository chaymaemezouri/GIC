/** ICE fournisseur : obligatoire, « 0 » ou exactement 15 chiffres. */
export const ICE_DIGITS = 15;

export function iceDigits(value: unknown) {
  return String(value ?? '').replace(/\D/g, '');
}

export function parseIce(value: unknown, required = false): { ice: string | null; error: string | null } {
  const digits = iceDigits(value);
  if (!digits) {
    return required ? { ice: null, error: "L'ICE est obligatoire" } : { ice: null, error: null };
  }
  if (digits === '0') return { ice: '0', error: null };
  if (digits.length !== ICE_DIGITS) return { ice: null, error: "L'ICE doit contenir 15 chiffres, ou 0" };
  return { ice: digits, error: null };
}

/** IF fournisseur : facultatif, 8 caractères maximum. */
export const IF_MAX = 8;

export function parseIf(value: unknown): string | null {
  const raw = String(value ?? '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, IF_MAX);
  return raw || null;
}
