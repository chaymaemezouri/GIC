import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';
import { Select } from './ui';

type Account = { id: string; name: string; type: string; isActive?: boolean };

export function BankAccountField({
  value,
  onChange,
  searchable = false,
}: {
  value: string;
  onChange: (id: string) => void;
  searchable?: boolean;
}) {
  const { t } = useI18n();
  const [accounts, setAccounts] = useState<Account[]>([]);

  useEffect(() => {
    api<Account[]>('/finance/accounts')
      .then((rows) => setAccounts(rows.filter((row) => row.type === 'banque' && row.isActive !== false)))
      .catch(() => setAccounts([]));
  }, []);

  return (
    <Select
      label={`${t('fields.bankAccount')} *`}
      searchable={searchable}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{t('fields.selectBankAccount')}</option>
      {accounts.map((account) => (
        <option key={account.id} value={account.id}>{account.name}</option>
      ))}
    </Select>
  );
}
