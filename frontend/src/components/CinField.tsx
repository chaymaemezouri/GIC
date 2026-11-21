import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { CIN_MAX, cinNeedsMore, clampCin } from '../lib/cin';
import { Input } from './ui';

/** CIN obligatoire : 1 lettre, puis lettre ou chiffre, puis chiffres, 8 maximum. */
export function CinField({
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
  const incomplete = cinNeedsMore(value);
  const message = incomplete ? t('fields.cinIncomplete') : '';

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
        maxLength={CIN_MAX}
        autoCapitalize="characters"
        placeholder={t('fields.cinPlaceholder')}
        onChange={(e) => onChange(clampCin(e.target.value))}
        aria-invalid={incomplete || undefined}
      />
      <p className={`mt-1 text-[11px] ${incomplete ? 'text-gic-coral' : 'text-gic-muted'}`}>
        {incomplete ? message : t('fields.cinHint')}
      </p>
    </div>
  );
}
