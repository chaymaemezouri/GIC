import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { MAROC_BANKS } from '../lib/marocBanks';
import { Input, Select } from './ui';

const OTHER = '__other__';

function isListedBank(value: string) {
  return (MAROC_BANKS as readonly string[]).includes(value);
}

/** Liste des banques marocaines, plus « Autre » pour saisir un nom libre. */
export function BankField({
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
  const [other, setOther] = useState(() => Boolean(value) && !isListedBank(value));

  useEffect(() => {
    if (value && !isListedBank(value)) setOther(true);
    else if (isListedBank(value)) setOther(false);
  }, [value]);

  function onSelect(next: string) {
    if (next === OTHER) {
      setOther(true);
      if (!value || isListedBank(value)) onChange('');
      return;
    }
    setOther(false);
    onChange(next);
  }

  const showOther = other || Boolean(value && !isListedBank(value));

  return (
    <>
      <Select
        label={label}
        required={required && !showOther}
        value={showOther ? OTHER : value}
        onChange={(e) => onSelect(e.target.value)}
      >
        <option value="">{t('fields.chooseBank')}</option>
        {MAROC_BANKS.map((bank) => (
          <option key={bank} value={bank}>{bank}</option>
        ))}
        <option value={OTHER}>{t('common.other')}</option>
      </Select>
      {showOther && (
        <Input
          label={`${t('fields.manualBankName')}${required ? ' *' : ''}`}
          required={required}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={t('fields.manualBankNamePlaceholder')}
        />
      )}
    </>
  );
}
