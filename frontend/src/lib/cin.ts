export const CIN_MAX = 8;

/** Vrai pour une pièce CIN (ou un type non renseigné). */
export function isCinIdentityType(value: unknown) {
  const type = String(value ?? '').trim().toLowerCase();
  return !type || type === 'cin';
}

/** Garde uniquement une saisie de CIN valide, au fur et à mesure. */
export function clampCin(value: string) {
  const raw = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  let out = '';
  for (const ch of raw) {
    if (out.length >= CIN_MAX) break;
    if (out.length === 0) {
      if (/[A-Z]/.test(ch)) out += ch;
    } else if (out.length === 1) {
      if (/[A-Z0-9]/.test(ch)) out += ch;
    } else if (/[0-9]/.test(ch)) {
      out += ch;
    }
  }
  return out;
}

/** Vide = incomplet si obligatoire. Une seule lettre = incomplet. Sinon le masque est respecté. */
export function cinNeedsMore(value: string) {
  return value.length > 0 && value.length < 2;
}
