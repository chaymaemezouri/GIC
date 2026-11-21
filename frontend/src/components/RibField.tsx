import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { RIB_MAX_DIGITS, clampRib } from '../lib/rib';
import { Input } from './ui';

/** RIB vide ou 0, ou exactement 24 chiffres. Un nombre incomplet bloque l'enregistrement. */
export function RibField({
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
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const incomplete = value.length > 0 && value !== '0' && value.length < RIB_MAX_DIGITS;
  const message = incomplete ? t('fields.ribIncomplete', { count: String(value.length) }) : '';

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
        maxLength={RIB_MAX_DIGITS}
        placeholder={t('fields.ribDigitsPlaceholder')}
        onChange={(e) => onChange(clampRib(e.target.value))}
        aria-invalid={incomplete || undefined}
      />
      <p className={`mt-1 text-[11px] ${incomplete ? 'text-gic-coral' : 'text-gic-muted'}`}>
        {incomplete ? message : t('fields.ribHint')}
      </p>
    </div>
  );
}
