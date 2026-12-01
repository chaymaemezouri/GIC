import { useI18n } from '../i18n/I18nContext';
import {
  PAYMENT_MODE_OPTIONS,
  PAYER_RELATION_OPTIONS,
  composePayerName,
  isBankPaymentMode,
  parsePayerName,
  requiresOperationNo,
} from '../lib/paymentMode';
import { BankAccountField } from './BankAccountField';
import { Input, Select } from './ui';

type Values = {
  operationType: string;
  bank?: string;
  operationNo?: string;
  internalRef?: string;
  payerName?: string;
  cashAccountId?: string;
};

export function PaymentModeFields({
  values,
  onChange,
  showInternalRef = true,
}: {
  values: Values;
  onChange: (patch: Partial<Values>) => void;
  showInternalRef?: boolean;
}) {
  const { t } = useI18n();
  const parsed = parsePayerName(values.payerName);
  const relation = parsed.relation || 'client';
  const bank = isBankPaymentMode(values.operationType);
  const operationRequired = requiresOperationNo(values.operationType);

  function setRelationAndName(nextRelation: string, name: string) {
    onChange({ payerName: composePayerName(nextRelation, name) });
  }

  return (
    <>
      <BankAccountField
        value={values.cashAccountId || ''}
        onChange={(cashAccountId) => onChange({ cashAccountId })}
      />
      <Select
        label={t('fields.mode')}
        value={values.operationType}
        onChange={(e) => {
          const operationType = e.target.value;
          const patch: Partial<Values> = { operationType };
          if (!isBankPaymentMode(operationType)) patch.bank = '';
          if (!isBankPaymentMode(operationType) && !requiresOperationNo(operationType)) patch.operationNo = '';
          onChange(patch);
        }}
      >
        {PAYMENT_MODE_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>{t(opt.labelKey)}</option>
        ))}
      </Select>
      <Select
        label={t('fields.payerRelation')}
        value={relation}
        onChange={(e) => setRelationAndName(e.target.value, parsed.name)}
      >
        {PAYER_RELATION_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>{t(opt.labelKey)}</option>
        ))}
      </Select>
      {relation === 'famille' && (
        <Input
          label={t('fields.payerFamilyName')}
          value={parsed.name}
          onChange={(e) => setRelationAndName(relation, e.target.value)}
          onBlur={(e) => setRelationAndName(relation, e.target.value.trim())}
        />
      )}
      {bank && (
        <Input
          label={t('fields.bankRef')}
          value={values.bank || ''}
          onChange={(e) => onChange({ bank: e.target.value })}
        />
      )}
      {(bank || operationRequired) && (
        <Input
          label={operationRequired ? `${t('fields.operationNo')} *` : t('fields.operationNo')}
          required={operationRequired}
          value={values.operationNo || ''}
          onChange={(e) => onChange({ operationNo: e.target.value })}
          onBlur={(e) => onChange({ operationNo: e.target.value.trim().replace(/\s+/g, ' ') })}
        />
      )}
      {showInternalRef && (
        <Input
          label={t('fields.internalRef')}
          value={values.internalRef || ''}
          onChange={(e) => onChange({ internalRef: e.target.value })}
        />
      )}
    </>
  );
}
