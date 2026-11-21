import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { ICE_DIGITS, clampIce, iceIsComplete } from '../lib/supplierIds';
import { Input } from './ui';

/** ICE obligatoire : 15 chiffres, ou 0. */
export function IceField({
  label,
  value,
  onChange,
  required = true,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const incomplete = value.length > 0 && !iceIsComplete(value);
  const message = incomplete ? t('fields.iceIncomplete', { count: String(value.replace(/\D/g, '').length) }) : '';

  useEffect(() => {
    inputRef.current?.setCustomValidity(message);
  }, [message]);

  return (
    <div>
      <Input
        inputRef={inputRef}
        label={label}
        required={required}
        value={value}
        inputMode="numeric"
        maxLength={ICE_DIGITS}
        placeholder={t('fields.iceDigitsPlaceholder')}
        onChange={(e) => onChange(clampIce(e.target.value))}
        aria-invalid={incomplete || undefined}
      />
      <p className={`mt-1 text-[11px] ${incomplete ? 'text-gic-coral' : 'text-gic-muted'}`}>
        {incomplete ? message : t('fields.iceHint')}
      </p>
    </div>
  );
}
