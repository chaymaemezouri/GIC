export const ICE_DIGITS = 15;
export const IF_MAX = 8;

export function clampIce(value: string) {
  return value.replace(/\D/g, '').slice(0, ICE_DIGITS);
}

export function iceIsComplete(value: string) {
  const digits = value.replace(/\D/g, '');
  return digits === '0' || digits.length === ICE_DIGITS;
}

export function clampIf(value: string) {
  return value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, IF_MAX);
}
