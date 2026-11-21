import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { CNSS_DIGITS, clampCnss, cnssIsComplete } from '../lib/cnss';
import { Input } from './ui';

/** N° CNSS : vide, 0, ou exactement 9 chiffres. */
export function CnssField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const incomplete = !cnssIsComplete(value);
  const message = incomplete ? t('fields.cnssIncomplete', { count: String(value.replace(/\D/g, '').length) }) : '';

  useEffect(() => {
    inputRef.current?.setCustomValidity(message);
  }, [message]);

  return (
    <div>
      <Input
        inputRef={inputRef}
        label={label}
        value={value}
        inputMode="numeric"
        maxLength={CNSS_DIGITS}
        placeholder={t('fields.cnssDigitsPlaceholder')}
        onChange={(e) => onChange(clampCnss(e.target.value))}
        aria-invalid={incomplete || undefined}
      />
      <p className={`mt-1 text-[11px] ${incomplete ? 'text-gic-coral' : 'text-gic-muted'}`}>
        {incomplete ? message : t('fields.cnssHint')}
      </p>
    </div>
  );
}
