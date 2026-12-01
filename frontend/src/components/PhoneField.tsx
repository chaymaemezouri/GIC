import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { MacSelect } from './ui';
import {
  DIAL_CODES,
  DEFAULT_DIAL,
  dialReady,
  isListedDial,
  joinPhone,
  normalizeDial,
  PHONE_LOCAL_MAX,
  phoneDigits,
  splitPhone,
} from '../lib/phone';

const OTHER = '__other__';

export function PhoneField({
  label,
  value,
  onChange,
  required = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  const { lang, t } = useI18n();
  const parsed = splitPhone(value);
  const [dial, setDial] = useState(parsed.dial);
  const [other, setOther] = useState(() => Boolean(value.trim()) && !parsed.raw && !isListedDial(parsed.dial));
  const [customDial, setCustomDial] = useState(() => (other ? parsed.dial : ''));
  const [draftLocal, setDraftLocal] = useState('');

  useEffect(() => {
    if (!value.trim() || parsed.raw) return;
    if (!isListedDial(parsed.dial)) {
      setOther(true);
      setCustomDial(parsed.dial);
      setDial(parsed.dial);
      setDraftLocal('');
      return;
    }
    setOther(false);
    setDial(parsed.dial);
    setDraftLocal('');
  }, [parsed.dial, parsed.raw, value]);

  const shownLocal = draftLocal || parsed.local;
  const activeDial = other ? customDial : dial;

  function publish(nextDial: string, local: string) {
    if (!dialReady(nextDial)) {
      setDraftLocal(local);
      return;
    }
    setDraftLocal('');
    onChange(joinPhone(nextDial, local));
  }

  function onDial(next: string) {
    if (next === OTHER) {
      setOther(true);
      setCustomDial('');
      const local = parsed.raw ? '' : (draftLocal || parsed.local);
      setDraftLocal(local);
      if (!parsed.raw && value.trim()) onChange('');
      return;
    }
    setOther(false);
    setCustomDial('');
    setDial(next);
    if (!parsed.raw) publish(next, draftLocal || parsed.local);
  }

  function onCustomDial(next: string) {
    const code = normalizeDial(next);
    if (isListedDial(code)) {
      setOther(false);
      setCustomDial('');
      setDial(code);
      if (!parsed.raw) publish(code, draftLocal || parsed.local);
      return;
    }
    setCustomDial(code);
    if (!parsed.raw) publish(code, draftLocal || parsed.local);
  }

  function onLocal(next: string) {
    if (parsed.raw) {
      onChange(next.trim());
      return;
    }
    publish(activeDial, phoneDigits(next).slice(0, PHONE_LOCAL_MAX));
  }

  return (
    <label className="block">
      <span className="block text-[11px] font-medium text-gic-muted mb-1">{label}</span>
      <span className="flex flex-wrap gap-1.5">
        <MacSelect
          className="w-[7.6rem] shrink-0 mac-select-field"
          ariaLabel={t('fields.dialCode')}
          value={other ? OTHER : (isListedDial(dial) ? dial : DEFAULT_DIAL)}
          onChange={onDial}
          options={[
            ...DIAL_CODES.map((item) => ({
              value: item.code,
              label: `${item[lang]} ${item.code}`,
              keywords: `${item.fr} ${item.en} ${item.ar} ${item.code}`,
            })),
            { value: OTHER, label: t('common.other') },
          ]}
        />
        {other && (
          <input
            aria-label={t('fields.dialCode')}
            required={required || Boolean(shownLocal)}
            inputMode="tel"
            placeholder={t('fields.manualDialPlaceholder')}
            value={customDial}
            onChange={(e) => onCustomDial(e.target.value)}
            className="w-[4.5rem] shrink-0 rounded-md border border-black/[0.1] bg-black/[0.02] px-2 py-1.5 text-[12px] outline-none focus:border-gic-violet focus:bg-white focus:ring-[3px] focus:ring-gic-violet/12"
          />
        )}
        <input
          required={required}
          maxLength={parsed.raw ? undefined : PHONE_LOCAL_MAX}
          inputMode={parsed.raw ? 'text' : 'tel'}
          autoComplete="tel-national"
          placeholder={t('fields.phonePlaceholder')}
          value={shownLocal}
          onChange={(e) => onLocal(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-black/[0.1] bg-black/[0.02] px-2.5 py-1.5 text-[12px] outline-none focus:border-gic-violet focus:bg-white focus:ring-[3px] focus:ring-gic-violet/12"
        />
      </span>
    </label>
  );
}
