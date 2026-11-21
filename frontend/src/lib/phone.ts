export const DEFAULT_DIAL = '+212';
export const PHONE_LOCAL_MAX = 12;

export const DIAL_CODES = [
  { code: '+212', fr: 'Maroc', en: 'Morocco', ar: 'المغرب' },
  { code: '+213', fr: 'Algérie', en: 'Algeria', ar: 'الجزائر' },
  { code: '+216', fr: 'Tunisie', en: 'Tunisia', ar: 'تونس' },
  { code: '+33', fr: 'France', en: 'France', ar: 'فرنسا' },
  { code: '+34', fr: 'Espagne', en: 'Spain', ar: 'إسبانيا' },
  { code: '+351', fr: 'Portugal', en: 'Portugal', ar: 'البرتغال' },
  { code: '+32', fr: 'Belgique', en: 'Belgium', ar: 'بلجيكا' },
  { code: '+31', fr: 'Pays-Bas', en: 'Netherlands', ar: 'هولندا' },
  { code: '+39', fr: 'Italie', en: 'Italy', ar: 'إيطاليا' },
  { code: '+49', fr: 'Allemagne', en: 'Germany', ar: 'ألمانيا' },
  { code: '+41', fr: 'Suisse', en: 'Switzerland', ar: 'سويسرا' },
  { code: '+44', fr: 'Royaume-Uni', en: 'United Kingdom', ar: 'المملكة المتحدة' },
  { code: '+1', fr: 'États-Unis / Canada', en: 'USA / Canada', ar: 'أمريكا / كندا' },
  { code: '+971', fr: 'Émirats', en: 'UAE', ar: 'الإمارات' },
  { code: '+966', fr: 'Arabie saoudite', en: 'Saudi Arabia', ar: 'السعودية' },
  { code: '+974', fr: 'Qatar', en: 'Qatar', ar: 'قطر' },
  { code: '+965', fr: 'Koweït', en: 'Kuwait', ar: 'الكويت' },
  { code: '+90', fr: 'Turquie', en: 'Turkey', ar: 'تركيا' },
  { code: '+20', fr: 'Égypte', en: 'Egypt', ar: 'مصر' },
  { code: '+221', fr: 'Sénégal', en: 'Senegal', ar: 'السنغال' },
  { code: '+225', fr: "Côte d'Ivoire", en: "Côte d'Ivoire", ar: 'ساحل العاج' },
  { code: '+223', fr: 'Mali', en: 'Mali', ar: 'مالي' },
] as const;

const CODES_BY_LENGTH = [...DIAL_CODES].sort((a, b) => b.code.length - a.code.length);

export function isListedDial(code: string) {
  return (DIAL_CODES as readonly { code: string }[]).some((item) => item.code === code);
}

/** Indicatif saisi à la main : « + », « 81 » ou « 0081 » deviennent « +81 ». */
export function normalizeDial(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed === '+') return '+';
  let digits = phoneDigits(trimmed);
  if (trimmed.startsWith('00')) digits = digits.slice(2);
  digits = digits.slice(0, 4);
  if (!digits) return '';
  return `+${digits}`;
}

export function dialReady(dial: string) {
  return /^\+\d{1,4}$/.test(dial);
}

export function phoneDigits(value: string) {
  return value.replace(/\D/g, '');
}

export function isRawPhone(value: string) {
  return /[A-Za-z@]/.test(value);
}

export function splitPhone(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return { dial: DEFAULT_DIAL, local: '', raw: false };
  if (isRawPhone(trimmed)) return { dial: DEFAULT_DIAL, local: trimmed, raw: true };

  let compact = trimmed.replace(/[\s().-]/g, '');
  if (compact.startsWith('00')) compact = `+${compact.slice(2)}`;
  if (compact.startsWith('+')) {
    const match = CODES_BY_LENGTH.find((item) => compact.startsWith(item.code));
    if (match) {
      return {
        dial: match.code,
        local: phoneDigits(compact.slice(match.code.length)).slice(0, PHONE_LOCAL_MAX),
        raw: false,
      };
    }
    const custom = trimmed.match(/^(\+\d{1,4})\s+([\d\s().-]+)$/);
    if (custom) {
      return {
        dial: custom[1],
        local: phoneDigits(custom[2]).slice(0, PHONE_LOCAL_MAX),
        raw: false,
      };
    }
    return { dial: DEFAULT_DIAL, local: trimmed, raw: true };
  }

  let digits = phoneDigits(compact);
  if (digits.startsWith('212') && digits.length > 9) digits = digits.slice(3);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return { dial: DEFAULT_DIAL, local: digits.slice(0, PHONE_LOCAL_MAX), raw: false };
}

export function clampPhoneLocal(value: string) {
  if (isRawPhone(value)) return value;
  let digits = phoneDigits(value);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return digits.slice(0, PHONE_LOCAL_MAX);
}

export function joinPhone(dial: string, local: string) {
  if (isRawPhone(local)) return local.trim();
  const digits = clampPhoneLocal(local);
  if (!digits || !dialReady(dial)) return '';
  if (isListedDial(dial)) return `${dial}${digits}`;
  return `${dial} ${digits}`;
}
