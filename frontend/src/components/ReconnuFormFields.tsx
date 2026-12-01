import { useI18n } from '../i18n/I18nContext';
import { clampRib } from '../lib/rib';
import { RibField } from './RibField';
import { BankField } from './BankField';
import { PhoneField } from './PhoneField';
import { CinField } from './CinField';
import { Input, Textarea } from './ui';

export type ReconnuFormData = {
  firstName: string;
  lastName: string;
  identityNumber: string;
  phone1: string;
  phone2: string;
  address: string;
  bankName: string;
  rib: string;
  relation: string;
  remark: string;
  isActive: boolean;
};

export function emptyReconnuForm(): ReconnuFormData {
  return {
    firstName: '',
    lastName: '',
    identityNumber: '',
    phone1: '',
    phone2: '',
    address: '',
    bankName: '',
    rib: '',
    relation: '',
    remark: '',
    isActive: true,
  };
}

export function reconnuToForm(r: Record<string, unknown>): ReconnuFormData {
  return {
    firstName: String(r.firstName || ''),
    lastName: String(r.lastName || ''),
    identityNumber: String(r.identityNumber || ''),
    phone1: String(r.phone1 || ''),
    phone2: String(r.phone2 || ''),
    address: String(r.address || ''),
    bankName: String(r.bankName || ''),
    rib: clampRib(String(r.rib || '')),
    relation: String(r.relation || ''),
    remark: String(r.remark || ''),
    isActive: r.isActive !== false,
  };
}

export function ReconnuFormFields({
  form,
  setForm,
}: {
  form: ReconnuFormData;
  setForm: (f: ReconnuFormData) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide">{t('fields.sectionIdentity')}</p>
      <Input label={`${t('fields.firstName')} *`} required value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
      <Input label={`${t('fields.lastName')} *`} required value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
      <CinField
        label={t('fields.cin')}
        required={false}
        value={form.identityNumber}
        onChange={(identityNumber) => setForm({ ...form, identityNumber })}
      />
      <Input
        className="sm:col-span-2"
        label={t('fields.relationRole')}
        value={form.relation}
        onChange={(e) => setForm({ ...form, relation: e.target.value })}
        placeholder={t('fields.relationPlaceholder')}
      />

      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide pt-1">{t('fields.sectionContact')}</p>
      <PhoneField label={`${t('fields.phonePrimary')} *`} required value={form.phone1} onChange={(phone1) => setForm({ ...form, phone1 })} />
      <PhoneField label={t('fields.phoneSecondary')} value={form.phone2} onChange={(phone2) => setForm({ ...form, phone2 })} />
      <Input className="sm:col-span-2" label={t('fields.address')} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
      <BankField label={t('fields.bank')} value={form.bankName} onChange={(bankName) => setForm({ ...form, bankName })} />
      <RibField label={t('fields.rib')} value={form.rib} onChange={(rib) => setForm({ ...form, rib })} />

      <label className="sm:col-span-2 flex items-center gap-2 text-[12px] cursor-pointer">
        <input
          type="checkbox"
          checked={form.isActive}
          onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
          className="rounded border-gic-border"
        />
        <span>{t('fields.recognizedActive')}</span>
      </label>

      <Textarea
        className="sm:col-span-2"
        label={t('fields.remark')}
        rows={3}
        value={form.remark}
        onChange={(e) => setForm({ ...form, remark: e.target.value })}
        placeholder={t('fields.notesPlaceholder')}
      />
    </div>
  );
}
