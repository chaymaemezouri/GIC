export const PHONE_LOCAL_MAX = 9;

const DIAL_CODES = [
  '+212', '+213', '+216', '+33', '+34', '+351', '+32', '+31', '+39', '+49', '+41', '+44',
  '+1', '+971', '+966', '+974', '+965', '+90', '+20', '+221', '+225', '+223',
].sort((a, b) => b.length - a.length);

const PHONE_KEYS = new Set(['phone', 'phone1', 'phone2']);

/** Chiffres du numéro local, sans l'indicatif. null = vide ou valeur non numérique (e-mail). */
export function phoneLocalLength(value: unknown): number | null {
  const trimmed = String(value ?? '').trim();
  if (!trimmed || /[A-Za-z@]/.test(trimmed)) return null;

  let compact = trimmed.replace(/[\s().-]/g, '');
  if (compact.startsWith('00')) compact = `+${compact.slice(2)}`;
  if (compact.startsWith('+')) {
    const match = DIAL_CODES.find((code) => compact.startsWith(code));
    if (match) return compact.slice(match.length).replace(/\D/g, '').length;
    const custom = trimmed.match(/^(\+\d{1,4})\s+([\d\s().-]+)$/);
    if (custom) return custom[2].replace(/\D/g, '').length;
    return compact.slice(1).replace(/\D/g, '').length;
  }

  let digits = compact.replace(/\D/g, '');
  if (digits.startsWith('212') && digits.length > PHONE_LOCAL_MAX) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return digits.length;
}

const DIAL_DIGITS = ['212', '213', '216', '351', '971', '966', '974', '965', '221', '225', '223', '33', '34', '32', '31', '39', '49', '41', '44', '90', '20', '1']
  .sort((a, b) => b.length - a.length);

/** Même clé pour 0612345678 et +212612345678. null si vide ou si ce n'est pas un numéro. */
export function phoneKey(value: unknown): string | null {
  const trimmed = String(value ?? '').trim();
  if (!trimmed || /[A-Za-z@]/.test(trimmed)) return null;
  const compact = trimmed.replace(/[\s().-]/g, '');
  let digits = compact.replace(/\D/g, '');
  if (!digits) return null;
  const international = compact.startsWith('+') || compact.startsWith('00');
  let dial = '212';
  if (international) {
    const match = DIAL_DIGITS.find((code) => digits.startsWith(code) && digits.length - code.length >= 6);
    if (!match) return digits;
    dial = match;
    digits = digits.slice(match.length);
  } else if (digits.startsWith('212') && digits.length > PHONE_LOCAL_MAX) {
    digits = digits.slice(3);
  } else if (digits.startsWith('0')) {
    digits = digits.replace(/^0+/, '');
  }
  if (!digits) return null;
  return `${dial}:${digits}`;
}

export function phoneFormatError(value: unknown): string | null {
  const length = phoneLocalLength(value);
  if (length == null || length <= PHONE_LOCAL_MAX) return null;
  return 'Le numéro de téléphone doit contenir 9 chiffres, pas plus';
}

export function phoneFieldsError(body: unknown, depth = 0): string | null {
  if (depth > 6 || body == null) return null;
  if (Array.isArray(body)) {
    for (const item of body) {
      const error = phoneFieldsError(item, depth + 1);
      if (error) return error;
    }
    return null;
  }
  if (typeof body !== 'object') return null;
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (PHONE_KEYS.has(key)) {
      const error = phoneFormatError(value);
      if (error) return error;
    } else {
      const error = phoneFieldsError(value, depth + 1);
      if (error) return error;
    }
  }
  return null;
}
