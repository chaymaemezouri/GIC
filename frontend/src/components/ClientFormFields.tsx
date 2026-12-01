import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { clampCin, isCinIdentityType } from '../lib/cin';
import { clampRib } from '../lib/rib';
import { BankField } from './BankField';
import { PhoneField } from './PhoneField';
import { CinField } from './CinField';
import { RibField } from './RibField';
import { FormPhotoField, emptyPhotoFields, photoFieldsFrom } from './FormPhotoField';
import { Input, Select } from './ui';

export type ClientFormData = {
  firstName: string;
  lastName: string;
  email: string;
  phone1: string;
  phone2: string;
  address: string;
  bankName: string;
  rib: string;
  identityType: string;
  identityNumber: string;
  birthDate: string;
  isProspect: boolean;
  isBuyer: boolean;
  isTenant: boolean;
  agentId: string;
  source: string;
  remark: string;
  nb: string;
  photoFile: File | null;
  photoUrl: string;
};

export const emptyClientForm = (): ClientFormData => ({
  firstName: '',
  lastName: '',
  email: '',
  phone1: '',
  phone2: '',
  address: '',
  bankName: '',
  rib: '',
  identityType: 'CIN',
  identityNumber: '',
  birthDate: '',
  isProspect: true,
  isBuyer: false,
  isTenant: false,
  agentId: '',
  source: '',
  remark: '',
  nb: '',
  ...emptyPhotoFields(),
});

export function clientToForm(c: Partial<ClientFormData> & Record<string, unknown>): ClientFormData {
  return {
    firstName: String(c.firstName || ''),
    lastName: String(c.lastName || ''),
    email: String(c.email || ''),
    phone1: String(c.phone1 || ''),
    phone2: String(c.phone2 || ''),
    address: String(c.address || ''),
    bankName: String(c.bankName || ''),
    rib: clampRib(String(c.rib || '')),
    identityType: String(c.identityType || 'CIN'),
    identityNumber: String(c.identityNumber || ''),
    birthDate: c.birthDate ? String(c.birthDate).slice(0, 10) : '',
    isProspect: Boolean(c.isProspect),
    isBuyer: Boolean(c.isBuyer),
    isTenant: Boolean(c.isTenant),
    agentId: String(c.agentId || ''),
    source: String(c.source || ''),
    remark: String(c.remark || ''),
    nb: String(c.nb || ''),
    ...photoFieldsFrom(c as { photo?: string | null }),
  };
}

type Agent = { id: string; firstName: string; lastName: string };

export function ClientFormFields({
  form,
  setForm,
  agents,
  identityTypes,
  sourceOptions = [],
}: {
  form: ClientFormData;
  setForm: (f: ClientFormData) => void;
  agents: Agent[];
  identityTypes: string[];
  sourceOptions?: string[];
}) {
  const { t } = useI18n();
  const options = sourceOptions.length
    ? sourceOptions
    : ['Recommandation', 'Site web', 'Salon immobilier', 'Agent commercial', 'Réseaux sociaux'];
  const preset = options.includes(form.source);
  const [other, setOther] = useState(() => Boolean(form.source) && !options.includes(form.source));

  useEffect(() => {
    if (form.source && !options.includes(form.source)) setOther(true);
  }, [form.source, options]);

  function onSourceSelect(value: string) {
    if (value === '__other__') {
      setOther(true);
      if (!form.source || options.includes(form.source)) setForm({ ...form, source: '' });
      return;
    }
    setOther(false);
    setForm({ ...form, source: value });
  }

  const showOther = other || Boolean(form.source && !preset);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormPhotoField file={form.photoFile} photoUrl={form.photoUrl} onFile={(photoFile) => setForm({ ...form, photoFile })} />
      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide">{t('fields.sectionIdentity')}</p>
      <Input label={`${t('fields.firstName')} *`} required value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
      <Input label={`${t('fields.lastName')} *`} required value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
      <Select
        label={t('fields.identityType')}
        value={form.identityType}
        onChange={(e) => {
          const identityType = e.target.value;
          setForm({
            ...form,
            identityType,
            identityNumber: isCinIdentityType(identityType) ? clampCin(form.identityNumber) : form.identityNumber,
          });
        }}
      >
        {(identityTypes.length ? identityTypes : ['CIN', 'Passeport', 'Carte de séjour', 'Autre']).map((type) => (
          <option key={type} value={type}>{type}</option>
        ))}
      </Select>
      {isCinIdentityType(form.identityType) ? (
        <CinField
          label={`${t('fields.identityPieceNumber')} *`}
          value={form.identityNumber}
          onChange={(identityNumber) => setForm({ ...form, identityNumber })}
        />
      ) : (
        <Input label={`${t('fields.identityPieceNumber')} *`} required value={form.identityNumber} onChange={(e) => setForm({ ...form, identityNumber: e.target.value })} />
      )}
      <Input label={t('fields.birthDate')} type="date" value={form.birthDate} onChange={(e) => setForm({ ...form, birthDate: e.target.value })} />
      <Input label={t('fields.nb')} value={form.nb} onChange={(e) => setForm({ ...form, nb: e.target.value })} placeholder={t('fields.nbPlaceholder')} />

      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide mt-1">{t('fields.sectionContact')}</p>
      <Input label={`${t('fields.email')} *`} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
      <PhoneField label={`${t('fields.phone1')} *`} required value={form.phone1} onChange={(phone1) => setForm({ ...form, phone1 })} />
      <PhoneField label={t('fields.phone2')} value={form.phone2} onChange={(phone2) => setForm({ ...form, phone2 })} />
      <Input className="sm:col-span-2" label={t('fields.address')} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
      <BankField label={t('fields.bank')} value={form.bankName} onChange={(bankName) => setForm({ ...form, bankName })} />
      <RibField label={t('fields.rib')} value={form.rib} onChange={(rib) => setForm({ ...form, rib })} />

      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide mt-1">{t('fields.sectionClassification')}</p>
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={form.isProspect} onChange={(e) => setForm({ ...form, isProspect: e.target.checked })} />
        {t('fields.prospect')}
      </label>
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={form.isBuyer} onChange={(e) => setForm({ ...form, isBuyer: e.target.checked })} />
        {t('fields.buyer')}
      </label>
      <label className="flex items-center gap-2 text-[12px]">
        <input type="checkbox" checked={form.isTenant} onChange={(e) => setForm({ ...form, isTenant: e.target.checked })} />
        {t('fields.tenant')}
      </label>
      <Select searchable label={t('fields.associatedAgent')} value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })}>
        <option value="">{t('fields.noneOption')}</option>
        {agents.map((a) => (
          <option key={a.id} value={a.id}>{a.firstName} {a.lastName}</option>
        ))}
      </Select>

      <Select label={t('fields.source')} value={showOther ? '__other__' : form.source} onChange={(e) => onSourceSelect(e.target.value)}>
        <option value="">{t('fields.noneSource')}</option>
        {options.map((s) => (
          <option key={s} value={s}>{s}</option>
        ))}
        <option value="__other__">{t('common.other')}</option>
      </Select>
      {showOther && (
        <Input
          label={t('fields.sourceManual')}
          value={form.source}
          placeholder={t('fields.sourceManualPlaceholder')}
          onChange={(e) => setForm({ ...form, source: e.target.value })}
        />
      )}

      <Input className="sm:col-span-2" label={t('fields.remark')} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
    </div>
  );
}

/** Acheteur, Prospect, Locataire — une, deux ou les trois. */
export function ClientClassPills({
  isBuyer,
  isProspect,
  isTenant,
}: {
  isBuyer?: boolean;
  isProspect?: boolean;
  isTenant?: boolean;
}) {
  const { t } = useI18n();
  const items = [
    isBuyer ? { key: 'buyer', label: t('fields.buyer'), className: 'mac-chip mac-chip-green' } : null,
    isProspect ? { key: 'prospect', label: t('fields.prospect'), className: 'mac-chip mac-chip-orange' } : null,
    isTenant ? { key: 'tenant', label: t('fields.tenant'), className: 'mac-chip mac-chip-blue' } : null,
  ].filter((item): item is { key: string; label: string; className: string } => !!item);
  if (!items.length) return <span className="mac-table-muted">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((item) => (
        <span key={item.key} className={item.className}>{item.label}</span>
      ))}
    </span>
  );
}
