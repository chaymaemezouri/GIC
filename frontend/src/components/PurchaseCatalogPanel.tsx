import { useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { appAlert, appConfirm } from '../lib/dialog';
import { useI18n } from '../i18n/I18nContext';
import { Btn, Card, EmptyState, Input, MacActionBtn, MacSearch, MacSelect, Modal, Select, TableWrap, Td, Th } from './ui';

type Designation = { id: string; label: string; familyId: string };
type Family = { id: string; name: string; designations: Designation[] };

type Draft = {
  kind: 'family' | 'product';
  id?: string;
  name: string;
  familyId: string;
};

export default function PurchaseCatalogPanel({
  createKind,
  onConsumed,
  onChange,
}: {
  createKind: 'family' | 'product' | null;
  onConsumed: () => void;
  onChange: () => void;
}) {
  const { t } = useI18n();
  const [families, setFamilies] = useState<Family[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [familyFilter, setFamilyFilter] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  function load() {
    setLoading(true);
    api<Family[]>('/achats/families')
      .then((rows) => setFamilies(rows.map((row) => ({
        ...row,
        designations: (row.designations || []).map((item) => ({ ...item, familyId: item.familyId || row.id })),
      }))))
      .catch(() => setFamilies([]))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  useEffect(() => {
    if (!createKind) return;
    setDraft({
      kind: createKind,
      name: '',
      familyId: familyFilter || families[0]?.id || '',
    });
    setError('');
    onConsumed();
  }, [createKind]); // eslint-disable-line react-hooks/exhaustive-deps

  const products = useMemo(() => families.flatMap((family) => (
    (family.designations || []).map((item) => ({ ...item, familyId: family.id, familyName: family.name }))
  )), [families]);

  const needle = q.trim().toLocaleLowerCase('fr');
  const shownFamilies = families.filter((family) => !needle || family.name.toLocaleLowerCase('fr').includes(needle) || (family.designations || []).some((item) => item.label.toLocaleLowerCase('fr').includes(needle)));
  const shownProducts = products.filter((item) => {
    if (familyFilter && item.familyId !== familyFilter) return false;
    if (!needle) return true;
    return item.label.toLocaleLowerCase('fr').includes(needle) || item.familyName.toLocaleLowerCase('fr').includes(needle);
  });

  function openFamily(family?: Family) {
    setError('');
    setDraft({ kind: 'family', id: family?.id, name: family?.name || '', familyId: '' });
  }

  function openProduct(product?: { id: string; label: string; familyId: string }) {
    setError('');
    setDraft({
      kind: 'product',
      id: product?.id,
      name: product?.label || '',
      familyId: product?.familyId || familyFilter || families[0]?.id || '',
    });
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) {
      setError(t('purchase.list.nameRequired'));
      return;
    }
    if (draft.kind === 'product' && !draft.familyId) {
      setError(t('purchase.list.chooseFamily'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (draft.kind === 'family') {
        if (draft.id) await api(`/achats/families/${draft.id}`, { method: 'PUT', body: JSON.stringify({ name }) });
        else await api('/achats/families', { method: 'POST', body: JSON.stringify({ name }) });
      } else if (draft.id) {
        await api(`/achats/designations/${draft.id}`, { method: 'PUT', body: JSON.stringify({ label: name, familyId: draft.familyId }) });
      } else {
        await api(`/achats/families/${draft.familyId}/designations`, { method: 'POST', body: JSON.stringify({ label: name }) });
      }
      setDraft(null);
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSaving(false);
    }
  }

  async function removeFamily(family: Family) {
    if (!await appConfirm(t('msg.deleteFamilyConfirm', { name: family.name }))) return;
    try {
      await api(`/achats/families/${family.id}`, { method: 'DELETE' });
      if (familyFilter === family.id) setFamilyFilter('');
      load();
      onChange();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function removeProduct(id: string, label: string) {
    if (!await appConfirm(t('msg.deleteDesignationConfirm', { label }))) return;
    try {
      await api(`/achats/designations/${id}`, { method: 'DELETE' });
      load();
      onChange();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  const title = !draft
    ? ''
    : draft.kind === 'family'
      ? (draft.id ? t('purchase.list.editFamily') : t('actions.newFamily'))
      : (draft.id ? t('purchase.list.editProduct') : t('purchase.list.newProduct'));

  return (
    <>
      <div className="mac-filters-panel mac-filters-panel-open">
        <div className="mac-filters-row">
          <div className="mac-filters-toolbar flex-wrap">
            <MacSearch value={q} onChange={setQ} placeholder={t('purchase.list.catalogSearch')} />
            <MacSelect
              searchable
              value={familyFilter}
              onChange={setFamilyFilter}
              options={[{ value: '', label: t('purchase.list.allFamilies') }, ...families.map((family) => ({ value: family.id, label: family.name }))]}
              className="w-48 shrink-0"
            />
            <Btn variant="secondary" icon={Plus} onClick={() => openFamily()}>{t('actions.newFamily')}</Btn>
            <Btn icon={Plus} onClick={() => openProduct()}>{t('purchase.list.newProduct')}</Btn>
          </div>
        </div>
      </div>

      <Card padding={false} className="mb-4">
        {loading ? <p className="p-6 text-[12px] text-gic-muted text-center">{t('common.loading')}</p> : shownFamilies.length === 0 ? (
          <EmptyState title={t('msg.emptyFamiliesHint')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <Th mac className="mac-th-lead">{t('fields.family')}</Th>
                <Th mac className="mac-th-num">{t('purchase.list.productCount')}</Th>
                <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
              </tr>
            </thead>
            <tbody>
              {shownFamilies.map((family) => (
                <tr key={family.id} className={`cursor-pointer${familyFilter === family.id ? ' bg-[#f3f7fd]' : ''}`} onClick={() => setFamilyFilter(family.id)}>
                  <Td mac className="mac-td-lead">
                    <span className="mac-table-ref font-medium">{family.name}</span>
                  </Td>
                  <Td mac className="mac-td-num">{family.designations?.length || 0}</Td>
                  <Td mac className="mac-td-actions" onClick={(e) => e.stopPropagation()}>
                    <div className="mac-actions">
                      <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => openFamily(family)} />
                      <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => removeFamily(family)} />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <Card padding={false}>
        {shownProducts.length === 0 ? (
          <EmptyState title={t('purchase.list.emptyProducts')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <Th mac className="mac-th-lead">{t('create.product')}</Th>
                <Th mac>{t('fields.family')}</Th>
                <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
              </tr>
            </thead>
            <tbody>
              {shownProducts.map((product) => (
                <tr key={product.id}>
                  <Td mac className="mac-td-lead">
                    <span className="mac-table-ref font-medium">{product.label}</span>
                  </Td>
                  <Td mac className="mac-table-muted">{product.familyName}</Td>
                  <Td mac className="mac-td-actions">
                    <div className="mac-actions">
                      <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => openProduct(product)} />
                      <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => removeProduct(product.id, product.label)} />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <Modal
        open={!!draft}
        title={title}
        onClose={() => setDraft(null)}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setDraft(null)}>{t('common.cancel')}</Btn>
            <Btn form="catalog-form" type="submit" disabled={saving}>{draft?.id ? t('common.save') : t('common.add')}</Btn>
          </>
        )}
      >
        {draft && (
          <form id="catalog-form" onSubmit={save} className="space-y-3">
            {draft.kind === 'product' && (
              <Select label={t('fields.family')} value={draft.familyId} onChange={(e) => setDraft({ ...draft, familyId: e.target.value })}>
                <option value="">{t('fields.family')}</option>
                {families.map((family) => <option key={family.id} value={family.id}>{family.name}</option>)}
              </Select>
            )}
            <Input
              label={draft.kind === 'family' ? t('fields.family') : t('create.product')}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              autoFocus
            />
            {error && <p className="text-[11px] text-gic-coral">{error}</p>}
          </form>
        )}
      </Modal>
    </>
  );
}
