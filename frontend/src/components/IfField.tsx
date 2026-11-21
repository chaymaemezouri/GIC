import { useI18n } from '../i18n/I18nContext';
import { IF_MAX, clampIf } from '../lib/supplierIds';
import { Input } from './ui';

/** IF facultatif, 8 caractères maximum. */
export function IfField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div>
      <Input
        label={label}
        value={value}
        maxLength={IF_MAX}
        autoCapitalize="characters"
        placeholder={t('fields.ifPlaceholder')}
        onChange={(e) => onChange(clampIf(e.target.value))}
      />
      <p className="mt-1 text-[11px] text-gic-muted">{t('fields.ifHint')}</p>
    </div>
  );
}
