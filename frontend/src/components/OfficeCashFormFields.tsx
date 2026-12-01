import { useI18n, tStatic } from '../i18n/I18nContext';
import type { TranslateFn } from '../i18n/types';
import { BankAccountField } from './BankAccountField';
import { DocumentFileActions } from './DocumentScanner';
import { Input, Select, Textarea } from './ui';

export const OFFICE_PURPOSE_KEYS: Record<string, string> = {
  chantier: 'fields.purposeChantier',
  travail: 'fields.purposeTravail',
  aleatoire: 'fields.purposeAleatoire',
  alimentation: 'fields.purposeAlimentation',
};

export function officePurposeLabel(purpose: string | null | undefined, t: TranslateFn = tStatic): string {
  if (!purpose) return '—';
  const key = OFFICE_PURPOSE_KEYS[purpose];
  return key ? t(key) : purpose;
}

export function officeCashModeLabel(mode: string | null | undefined, t: TranslateFn = tStatic) {
  if (mode === 'cheque') return t('fields.modeCheck');
  if (mode === 'especes') return t('fields.modeCash');
  return '—';
}

export type OfficeCashAccountOption = {
  id: string;
  name: string;
  isActive?: boolean;
  solde?: number;
};

export type OfficeCashFormData = {
  direction: 'entree' | 'sortie';
  mode: string;
  accountId: string;
  balanceAccountId: string;
  amount: string;
  designation: string;
  remark: string;
  date: string;
  proof: File | null;
};

export function emptyOfficeCashForm(): OfficeCashFormData {
  return {
    direction: 'sortie',
    mode: 'especes',
    accountId: '',
    balanceAccountId: '',
    amount: '',
    designation: '',
    remark: '',
    date: new Date().toISOString().slice(0, 10),
    proof: null,
  };
}

export function officeCashToForm(m: Record<string, unknown>): OfficeCashFormData {
  const direction = m.direction === 'entree' ? 'entree' : 'sortie';
  return {
    direction,
    mode: direction === 'sortie' ? 'especes' : String(m.mode || 'especes'),
    accountId: String(m.accountId || ''),
    balanceAccountId: String(m.balanceAccountId || ''),
    amount: m.amount != null ? String(m.amount) : '',
    designation: String(m.designation || ''),
    remark: String(m.remark || ''),
    date: m.date ? String(m.date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    proof: null,
  };
}

export function OfficeCashFormFields({
  form,
  setForm,
  accounts,
}: {
  form: OfficeCashFormData;
  setForm: (f: OfficeCashFormData) => void;
  accounts: OfficeCashAccountOption[];
}) {
  const { t } = useI18n();
  const entry = form.direction === 'entree';

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Select
        label={`${t('fields.direction')} *`}
        required
        searchable={false}
        value={form.direction}
        onChange={(e) => {
          const direction = e.target.value as 'entree' | 'sortie';
          setForm({
            ...form,
            direction,
            mode: direction === 'sortie' ? 'especes' : (form.mode === 'cheque' ? 'cheque' : 'especes'),
          });
        }}
      >
        <option value="sortie">{t('fields.cashOut')}</option>
        <option value="entree">{t('fields.cashIn')}</option>
      </Select>
      <Select
        label={`${t('fields.account')} *`}
        required
        searchable={false}
        value={form.accountId}
        onChange={(e) => setForm({ ...form, accountId: e.target.value })}
      >
        <option value="">{t('fields.selectCashAccount')}</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>{a.name}</option>
        ))}
      </Select>
      {entry ? (
        <Select
          label={`${t('fields.mode')} *`}
          required
          searchable={false}
          value={form.mode}
          onChange={(e) => setForm({ ...form, mode: e.target.value })}
        >
          <option value="especes">{t('fields.modeCash')}</option>
          <option value="cheque">{t('fields.modeCheck')}</option>
        </Select>
      ) : (
        <Input label={t('fields.mode')} value={t('fields.modeCash')} readOnly />
      )}
      <BankAccountField
        value={form.balanceAccountId}
        onChange={(balanceAccountId) => setForm({ ...form, balanceAccountId })}
      />
      <Input
        label={`${t('fields.amountMad')} *`}
        required
        type="number"
        min="0.01"
        step="0.01"
        value={form.amount}
        onChange={(e) => setForm({ ...form, amount: e.target.value })}
      />
      <Input
        label={t('fields.date')}
        type="date"
        value={form.date}
        onChange={(e) => setForm({ ...form, date: e.target.value })}
      />
      <div className="sm:col-span-2">
        <Input
          label={`${t('fields.designation')} *`}
          required
          value={form.designation}
          onChange={(e) => setForm({ ...form, designation: e.target.value })}
          placeholder={entry ? t('fields.cashEntryDesignation') : t('fields.cashExitDesignation')}
        />
      </div>
      <p className="sm:col-span-2 text-[11px] text-gic-muted">
        {entry ? t('msg.cashEntryToBalance') : t('msg.cashExitStays')}
      </p>
      <div className="sm:col-span-2">
        <Textarea
          label={t('fields.remark')}
          value={form.remark}
          onChange={(e) => setForm({ ...form, remark: e.target.value })}
        />
      </div>
      <div className="sm:col-span-2">
        <label className="block text-[11px] font-medium text-gic-muted mb-1">{t('fields.proofDocument')}</label>
        <DocumentFileActions
          accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
          inputClassName="min-w-[12rem] flex-1 text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-gic-violet/10 file:px-3 file:py-1.5 file:text-[11px] file:font-medium file:text-gic-violet"
          onChange={(e) => setForm({ ...form, proof: e.target.files?.[0] || null })}
        />
      </div>
    </div>
  );
}
