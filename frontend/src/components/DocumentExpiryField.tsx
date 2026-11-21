import { useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { Input, Select } from './ui';

/** Date d'expiration, ou document qui n'expire pas. Le choix vide bloque l'enregistrement. */
export function DocumentExpiryField({
  value,
  onChange,
  savedWithoutDate = false,
}: {
  value: string;
  onChange: (value: string) => void;
  savedWithoutDate?: boolean;
}) {
  const { t } = useI18n();
  const [choice, setChoice] = useState<'' | 'date' | 'none'>(() => (value ? 'date' : savedWithoutDate ? 'none' : ''));

  function onChoice(next: string) {
    const picked = next === 'date' || next === 'none' ? next : '';
    setChoice(picked);
    if (picked !== 'date') onChange('');
  }

  return (
    <div className="grid gap-3">
      <Select label={t('fields.expirationDate')} required value={choice} onChange={(e) => onChoice(e.target.value)}>
        <option value="">{t('common.choose')}</option>
        <option value="date">{t('fields.expirationDate')}</option>
        <option value="none">{t('fields.documentDoesNotExpire')}</option>
      </Select>
      {choice === 'date' && (
        <Input
          label={`${t('fields.expirationDate')} *`}
          type="date"
          required
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}
