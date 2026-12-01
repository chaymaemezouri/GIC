import { phoneFormatError } from './phone.js';

function filled(value: unknown) {
  return String(value ?? '').trim();
}

/** Pièce d'identité traitée comme un CIN marocain (vide = CIN). */
export function isCinIdentityType(value: unknown) {
  const type = String(value ?? '').trim().toLowerCase();
  return !type || type === 'cin';
}

/**
 * CIN : 2 à 8 caractères.
 * 1re place = lettre, 2e = lettre ou chiffre, le reste = chiffres.
 */
export function cinFormatError(value: unknown): string | null {
  const cin = String(value ?? '').replace(/\s+/g, '').toUpperCase();
  if (!cin) return null;
  if (/^[A-Z](?:[A-Z]\d{0,6}|\d{1,7})$/.test(cin)) return null;
  return 'Le CIN n\'est pas valide : 1 lettre, puis une lettre ou un chiffre, puis des chiffres (8 maximum)';
}

/** CIN et téléphone 1 exigés à la création, et à la modification dès que le champ est envoyé. */
export function requiredCinPhoneError(input: {
  cin?: { value: unknown; required: boolean; format?: boolean };
  phone1?: { value: unknown; required: boolean };
}): string | null {
  const missingCin = Boolean(input.cin?.required) && !filled(input.cin?.value);
  const missingPhone = Boolean(input.phone1?.required) && !filled(input.phone1?.value);
  if (missingCin && missingPhone) return 'Le CIN et le téléphone 1 sont obligatoires';
  if (missingCin) return 'Le CIN est obligatoire';
  if (missingPhone) return 'Le téléphone 1 est obligatoire';
  if (input.cin && input.cin.format !== false && filled(input.cin.value)) {
    const formatError = cinFormatError(input.cin.value);
    if (formatError) return formatError;
  }
  if (input.phone1 && filled(input.phone1.value)) {
    const formatError = phoneFormatError(input.phone1.value);
    if (formatError) return formatError;
  }
  return null;
}
