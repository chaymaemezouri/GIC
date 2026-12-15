import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { api } from '../lib/api';
import { personChoice } from '../lib/filterChoice';
import { DocumentFileActions } from './DocumentScanner';
import { Input, MacSelect, Select, Textarea } from './ui';
import { fileUrl } from '../lib/documentDisplay';

export type CashAccountOption = {
  id: string;
  name: string;
  type?: string;
  rib?: string | null;
  bankName?: string | null;
  holderUser?: { id: string; firstName: string; lastName: string; email: string } | null;
};

export type CashMovementFormData = {
  direction: '' | 'debit' | 'credit';
  designation: string;
  accountId: string;
  mode: string;
  debit: string;
  credit: string;
  remark: string;
  notation: string;
  operationNo: string;
  internalRef: string;
  payerName: string;
  reconnuId: string;
  date: string;
  proofFile?: string | null;
  invoiceFile?: string | null;
  deliveryNoteFile?: string | null;
  receptionPvFile?: string | null;
  invoiceFileObj: File | null;
  deliveryNoteFileObj: File | null;
  receptionPvFileObj: File | null;
  proofFileObj: File | null;
};

export function emptyCashMovementForm(): CashMovementFormData {
  return {
    direction: '',
    designation: '',
    accountId: '',
    mode: 'especes',
    debit: '',
    credit: '',
    remark: '',
    notation: '',
    operationNo: '',
    internalRef: '',
    payerName: '',
    reconnuId: '',
    date: new Date().toISOString().slice(0, 10),
    proofFile: null,
    invoiceFile: null,
    deliveryNoteFile: null,
    receptionPvFile: null,
    invoiceFileObj: null,
    deliveryNoteFileObj: null,
    receptionPvFileObj: null,
    proofFileObj: null,
  };
}

export function movementToForm(m: Record<string, unknown>): CashMovementFormData {
  const debit = Number(m.debit) > 0 ? String(m.debit) : '';
  const credit = Number(m.credit) > 0 ? String(m.credit) : '';
  return {
    direction: debit ? 'debit' : credit ? 'credit' : '',
    designation: String(m.designation || ''),
    accountId: String(m.accountId || ''),
    mode: String(m.mode || 'especes'),
    debit,
    credit,
    remark: String(m.remark || ''),
    notation: String(m.notation || ''),
    operationNo: String(m.operationNo || ''),
    internalRef: String(m.internalRef || ''),
    payerName: String(m.payerName || ''),
    reconnuId: String(m.reconnuId || ''),
    date: m.date ? String(m.date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    proofFile: (m.proofFile as string) || null,
    invoiceFile: (m.invoiceFile as string) || null,
    deliveryNoteFile: (m.deliveryNoteFile as string) || null,
    receptionPvFile: (m.receptionPvFile as string) || null,
    invoiceFileObj: null,
    deliveryNoteFileObj: null,
    receptionPvFileObj: null,
    proofFileObj: null,
  };
}

export function accountLabel(a: CashAccountOption) {
  const holder = a.holderUser
    ? `${a.holderUser.firstName} ${a.holderUser.lastName}`
    : null;
  const parts = [a.name];
  if (holder) parts.push(holder);
  if (a.rib) parts.push(`RIB ${a.rib}`);
  return parts.join(' — ');
}

function FileField({
  label,
  existing,
  onChange,
  currentFileLabel,
  viewDownloadLabel,
}: {
  label: string;
  existing?: string | null;
  onChange: (f: File | null) => void;
  currentFileLabel: string;
  viewDownloadLabel: string;
}) {
  return (
    <div>
      <label className="block text-[11px] font-medium text-gic-muted mb-1">{label}</label>
      <DocumentFileActions
        accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
        inputClassName="min-w-[12rem] flex-1 text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-gic-violet/10 file:px-3 file:py-1.5 file:text-[11px] file:font-medium file:text-gic-violet"
        onChange={(e) => onChange(e.target.files?.[0] || null)}
      />
      {existing && (
        <p className="mt-1 text-[11px] text-gic-muted">
          {currentFileLabel}{' '}
          <a href={fileUrl(existing)} target="_blank" rel="noreferrer" className="text-[#007aff] hover:opacity-70">
            {viewDownloadLabel}
          </a>
        </p>
      )}
    </div>
  );
}

export function CashMovementFormFields({
  form,
  setForm,
  accounts,
}: {
  form: CashMovementFormData;
  setForm: (f: CashMovementFormData) => void;
  accounts: CashAccountOption[];
}) {
  const { t } = useI18n();
  const [reconnus, setReconnus] = useState<{ id: string; reference?: string | null; firstName?: string | null; lastName?: string | null; phone1?: string | null; phone2?: string | null }[]>([]);

  useEffect(() => {
    if (form.direction !== 'debit') return;
    let cancelled = false;
    api<{ items: typeof reconnus; pages: number }>(`/reconnus?limit=100&active=true&sort=lastName&order=asc`)
      .then(async (first) => {
        let items = first.items || [];
        for (let page = 2; page <= (first.pages || 1); page += 1) {
          const next = await api<{ items: typeof reconnus }>(`/reconnus?limit=100&active=true&sort=lastName&order=asc&page=${page}`);
          items = items.concat(next.items || []);
        }
        if (!cancelled) setReconnus(items);
      })
      .catch(() => {
        if (!cancelled) setReconnus([]);
      });
    return () => { cancelled = true; };
  }, [form.direction]);

  function chooseDirection(direction: 'debit' | 'credit') {
    setForm({
      ...form,
      direction,
      debit: direction === 'debit' ? form.debit : '',
      credit: direction === 'credit' ? form.credit : '',
      internalRef: direction === 'credit' ? form.internalRef : '',
      payerName: direction === 'credit' ? form.payerName : '',
      reconnuId: direction === 'debit' ? form.reconnuId : '',
    });
  }

  const kindButton = (id: 'debit' | 'credit', label: string) => (
    <button
      type="button"
      className={`flex-1 rounded-lg border px-3 py-2 text-[13px] font-medium ${form.direction === id ? 'border-[#007aff] bg-[#007aff]/10 text-[#007aff]' : 'border-black/10 bg-white text-gic-ink'}`}
      onClick={() => chooseDirection(id)}
    >
      {label}
    </button>
  );

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <p className="mb-1 text-[11px] font-medium text-gic-muted">{t('fields.movementKind')}</p>
        <div className="flex gap-2">
          {kindButton('debit', t('fields.debitExit'))}
          {kindButton('credit', t('fields.creditEntry'))}
        </div>
      </div>
      {form.direction && (
        <>
      <Input className="sm:col-span-2" label={`${t('fields.designation')} *`} required value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} />
      <Select label={`${t('fields.bankAccount')} *`} required value={form.accountId} onChange={(e) => setForm({ ...form, accountId: e.target.value })}>
        <option value="">{t('fields.selectBankAccount')}</option>
        {accounts.filter((a) => a.type === 'banque').map((a) => (
          <option key={a.id} value={a.id}>{accountLabel(a)}</option>
        ))}
      </Select>
      <Select label={t('fields.paymentMode')} value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
        <option value="especes">{t('fields.modeCash')}</option>
        <option value="virement">{t('fields.modeTransfer')}</option>
        <option value="cheque">{t('fields.modeCheck')}</option>
        <option value="carte">{t('fields.modeCard')}</option>
        <option value="versement">{t('fields.modeVersement')}</option>
      </Select>
      <Input label={t('fields.date')} type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
      <Input
        label={form.direction === 'debit' ? t('fields.debitMad') : t('fields.creditMad')}
        type="number"
        min="0"
        step="0.01"
        required
        value={form.direction === 'debit' ? form.debit : form.credit}
        onChange={(e) => setForm(form.direction === 'debit'
          ? { ...form, debit: e.target.value, credit: '' }
          : { ...form, credit: e.target.value, debit: '' })}
      />
      <Input label={t('fields.operationNo')} value={form.operationNo} onChange={(e) => setForm({ ...form, operationNo: e.target.value })} />
      {form.direction === 'credit' && (
        <>
          <Input label={t('fields.internalRef')} value={form.internalRef} onChange={(e) => setForm({ ...form, internalRef: e.target.value })} />
          <Input className="sm:col-span-2" label={t('fields.payerName')} value={form.payerName} onChange={(e) => setForm({ ...form, payerName: e.target.value })} />
        </>
      )}
      {form.direction === 'debit' && (
        <div className="sm:col-span-2">
          <MacSelect
            searchable
            label={t('fields.beneficiary')}
            value={form.reconnuId}
            onChange={(reconnuId) => setForm({ ...form, reconnuId })}
            options={[{ value: '', label: '—' }, ...reconnus.map(personChoice)]}
          />
        </div>
      )}
      <Input className="sm:col-span-2" label={t('fields.remark')} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
      <div className="sm:col-span-2">
        <Textarea
          label={t('fields.notationToDiscuss')}
          placeholder={t('fields.notationPlaceholder')}
          value={form.notation}
          onChange={(e) => setForm({ ...form, notation: e.target.value })}
        />
      </div>
      <div className="sm:col-span-2 grid gap-3 sm:grid-cols-2">
        <FileField label={t('fields.invoice')} existing={form.invoiceFile} onChange={(f) => setForm({ ...form, invoiceFileObj: f })} currentFileLabel={t('fields.currentFile')} viewDownloadLabel={t('fields.viewDownload')} />
        <FileField label={t('fields.deliveryNote')} existing={form.deliveryNoteFile} onChange={(f) => setForm({ ...form, deliveryNoteFileObj: f })} currentFileLabel={t('fields.currentFile')} viewDownloadLabel={t('fields.viewDownload')} />
        <FileField label={t('fields.receptionPv')} existing={form.receptionPvFile} onChange={(f) => setForm({ ...form, receptionPvFileObj: f })} currentFileLabel={t('fields.currentFile')} viewDownloadLabel={t('fields.viewDownload')} />
        <FileField label={t('fields.otherProof')} existing={form.proofFile} onChange={(f) => setForm({ ...form, proofFileObj: f })} currentFileLabel={t('fields.currentFile')} viewDownloadLabel={t('fields.viewDownload')} />
      </div>
        </>
      )}
    </div>
  );
}
