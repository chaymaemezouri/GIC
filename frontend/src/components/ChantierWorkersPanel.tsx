import { alertCinDuplicate, appAlert, appConfirm } from '../lib/dialog';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { PauseCircle, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import { api, formatDate } from '../lib/api';
import { CHAUFFEUR_CATEGORY, workforceDetailPathForCategory } from '../lib/workforceScope';
import { Btn, Input, MacActionBtn, MacSearch, MacSelect, Modal, Select, TableWrap, Td, Th } from './ui';
import { EntityPickerPanel, workforceToPickerItem } from './EntityPickerPanel';
import { WorkforceFormFields, emptyWorkforceForm, type WorkforceFormData } from './WorkforceFormFields';
import { uploadEntityPhoto } from './FormPhotoField';
import { phonePairText } from './PhonePair';
import { useI18n } from '../i18n/I18nContext';

export type SiteAssignment = {
  id: string;
  functionRole?: string | null;
  tranche?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  suspendedFrom?: string | null;
  suspendedUntil?: string | null;
  workforce: {
    id: string;
    firstName: string;
    lastName: string;
    category?: string | null;
    phone1?: string | null;
    phone2?: string | null;
    groupe?: string | null;
  };
};

type WorkerOption = {
  id: string;
  reference?: string | null;
  firstName: string;
  lastName: string;
  cin?: string | null;
  category?: string | null;
  phone1?: string | null;
  photo?: string | null;
  assignments?: Array<{ endDate?: string | null; chantier?: { id?: string; name?: string } | null }>;
};

function assignmentStillOpen(endDate?: string | null) {
  if (!endDate) return true;
  const end = isoDay(endDate);
  return !end || end >= todayIso();
}

function isoDay(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayIso() {
  return isoDay(new Date().toISOString());
}

export function suspensionState(assignment: { suspendedFrom?: string | null; suspendedUntil?: string | null }) {
  if (!assignment.suspendedFrom) return 'none' as const;
  const today = todayIso();
  const from = isoDay(assignment.suspendedFrom);
  const until = isoDay(assignment.suspendedUntil);
  if (until && until < today) return 'none' as const;
  if (from > today) return 'planned' as const;
  return 'active' as const;
}

type Props = {
  chantierId: string;
  assignments: SiteAssignment[];
  tranches: string[];
  /** Quand on est sur une tranche : liste déjà filtrée, et les nouveaux ouvriers y sont affectés. */
  fixedTranche?: string;
  scope?: 'workers' | 'drivers';
  onChanged: () => void;
};

export function ChantierWorkersPanel({ chantierId, assignments, tranches, fixedTranche, scope = 'workers', onChanged }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [workers, setWorkers] = useState<WorkerOption[]>([]);
  const [workersLoading, setWorkersLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [tranche, setTranche] = useState('');
  const [functionRole, setFunctionRole] = useState('');
  const [saving, setSaving] = useState(false);
  const [suspendTarget, setSuspendTarget] = useState<SiteAssignment | null>(null);
  const [suspendFrom, setSuspendFrom] = useState(todayIso());
  const [suspendUntil, setSuspendUntil] = useState('');
  const [missionFilter, setMissionFilter] = useState<'all' | 'mission' | 'free'>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<WorkforceFormData>(emptyWorkforceForm);
  const [createError, setCreateError] = useState('');
  const [createSaving, setCreateSaving] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);

  const assignedIds = useMemo(() => {
    const ids = new Set(assignments.map((a) => a.workforce.id));
    for (const w of workers) {
      if (w.assignments?.some((a) => a.chantier?.id === chantierId)) ids.add(w.id);
    }
    return ids;
  }, [assignments, workers, chantierId]);

  const busyElsewhereIds = useMemo(() => {
    const ids = new Set<string>();
    for (const w of workers) {
      const elsewhere = (w.assignments || []).some((a) => a.chantier?.id && a.chantier.id !== chantierId && assignmentStillOpen(a.endDate));
      if (elsewhere) ids.add(w.id);
    }
    return ids;
  }, [workers, chantierId]);

  const visible = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const rows = [...assignments].sort((a, b) =>
      `${a.workforce.lastName} ${a.workforce.firstName}`.localeCompare(`${b.workforce.lastName} ${b.workforce.firstName}`, 'fr'),
    );
    if (!tokens.length) return rows;
    return rows.filter((a) => {
      const blob = `${a.workforce.firstName} ${a.workforce.lastName} ${a.workforce.category || ''} ${a.workforce.groupe || ''} ${a.functionRole || ''} ${a.tranche || ''}`.toLowerCase();
      return tokens.every((tok) => blob.includes(tok));
    });
  }, [assignments, query]);

  const pickerItems = useMemo(
    () => workers.map((w) => {
      const item = workforceToPickerItem(w);
      const sites = [...new Set((w.assignments || []).map((a) => a.chantier?.name).filter(Boolean) as string[])];
      if (sites.length) item.subtitle = [item.subtitle, sites.join(', ')].filter(Boolean).join(' · ');
      return item;
    }),
    [workers],
  );

  async function openAssign() {
    setSelectedIds([]);
    setPickerQuery('');
    setTranche(fixedTranche || '');
    setFunctionRole('');
    setMissionFilter('all');
    setOpen(true);
    setWorkersLoading(true);
    try {
      const listQs = scope === 'drivers'
        ? `category=${encodeURIComponent(CHAUFFEUR_CATEGORY)}`
        : `excludeCategory=${encodeURIComponent(CHAUFFEUR_CATEGORY)}`;
      const rows = await api<WorkerOption[]>(`/chantiers/workforce/list?${listQs}`);
      setWorkers(rows);
    } catch {
      setWorkers([]);
    } finally {
      setWorkersLoading(false);
    }
  }

  function toggleWorker(id: string) {
    if (busyElsewhereIds.has(id)) return;
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  }

  function openCreateWorker() {
    setCreateForm(scope === 'drivers'
      ? { ...emptyWorkforceForm(), category: CHAUFFEUR_CATEGORY }
      : emptyWorkforceForm());
    setCreateError('');
    setCreateOpen(true);
    if (categories.length || scope === 'drivers') return;
    const qs = `excludeCategory=${encodeURIComponent(CHAUFFEUR_CATEGORY)}`;
    api<{ categories?: string[] }>(`/chantiers/workforce/stats?${qs}`)
      .then((stats) => setCategories(stats.categories || []))
      .catch(() => setCategories([]));
  }

  function workforceBody(f: WorkforceFormData) {
    return {
      firstName: f.firstName,
      lastName: f.lastName,
      cin: f.cin || null,
      birthDate: f.birthDate || null,
      address: f.address || null,
      phone1: f.phone1 || null,
      phone2: f.phone2 || null,
      email: f.email || null,
      category: scope === 'drivers' ? CHAUFFEUR_CATEGORY : (f.category || null),
      groupe: f.groupe || null,
      workPassport: f.workPassport || null,
      hireDate: f.hireDate || null,
      contractType: f.contractType || null,
      salaryPeriod: f.salaryPeriod || 'jour',
      cnssNumber: f.cnssNumber || null,
      dailySalary: f.dailySalary || 0,
      monthlySalary: f.monthlySalary || 0,
      bankName: f.bankName || null,
      rib: f.rib || null,
      declared: f.declared === 'true',
      isActive: f.isActive === 'true',
    };
  }

  async function createWorker(e: React.FormEvent) {
    e.preventDefault();
    if (createSaving) return;
    setCreateSaving(true);
    setCreateError('');
    try {
      const created = await api<WorkerOption>('/chantiers/workforce', {
        method: 'POST',
        body: JSON.stringify(workforceBody(createForm)),
      });
      const uploaded = await uploadEntityPhoto(`/chantiers/workforce/${created.id}/photo`, createForm.photoFile);
      const option: WorkerOption = {
        id: created.id,
        reference: created.reference,
        firstName: created.firstName,
        lastName: created.lastName,
        cin: created.cin,
        category: scope === 'drivers' ? CHAUFFEUR_CATEGORY : created.category,
        phone1: created.phone1,
        photo: uploaded?.photo || created.photo,
        assignments: [],
      };
      setWorkers((rows) => [option, ...rows.filter((w) => w.id !== option.id)]);
      setSelectedIds((ids) => (ids.includes(option.id) ? ids : [...ids, option.id]));
      setPickerQuery('');
      setMissionFilter('all');
      setCreateOpen(false);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t('common.error'));
      await alertCinDuplicate(err);
    } finally {
      setCreateSaving(false);
    }
  }

  async function assign(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedIds.length || saving) return;
    setSaving(true);
    const failures: string[] = [];
    for (const workforceId of selectedIds) {
      const worker = workers.find((w) => w.id === workforceId);
      const name = worker ? `${worker.firstName} ${worker.lastName}` : workforceId;
      try {
        await api(`/chantiers/${chantierId}/assign`, {
          method: 'POST',
          body: JSON.stringify({
            workforceId,
            tranche: tranche || null,
            functionRole: functionRole.trim() || null,
          }),
        });
      } catch (err) {
        failures.push(`${name} — ${err instanceof Error ? err.message : t('common.error')}`);
      }
    }
    setSaving(false);
    if (failures.length) {
      await appAlert(t('msg.someAssignmentsFailed', { failures: failures.join('\n') }));
    }
    if (failures.length < selectedIds.length) {
      setOpen(false);
      onChanged();
    }
  }

  async function changeTranche(assignment: SiteAssignment, next: string) {
    try {
      await api(`/chantiers/${chantierId}/assign/${assignment.id}`, {
        method: 'PUT',
        body: JSON.stringify({ tranche: next || null }),
      });
      onChanged();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function openSuspend(assignment: SiteAssignment) {
    const state = suspensionState(assignment);
    setSuspendTarget(assignment);
    setSuspendFrom(state === 'none' ? todayIso() : isoDay(assignment.suspendedFrom));
    setSuspendUntil(state === 'none' ? '' : isoDay(assignment.suspendedUntil));
  }

  async function saveSuspension(e: React.FormEvent) {
    e.preventDefault();
    if (!suspendTarget || !suspendFrom) return;
    try {
      await api(`/chantiers/${chantierId}/assign/${suspendTarget.id}`, {
        method: 'PUT',
        body: JSON.stringify({ suspendedFrom: suspendFrom, suspendedUntil: suspendUntil || null }),
      });
      setSuspendTarget(null);
      onChanged();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function liftSuspension() {
    if (!suspendTarget) return;
    try {
      await api(`/chantiers/${chantierId}/assign/${suspendTarget.id}`, {
        method: 'PUT',
        body: JSON.stringify({ suspendedFrom: null, suspendedUntil: null }),
      });
      setSuspendTarget(null);
      onChanged();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function suspensionTitle(assignment: SiteAssignment) {
    const state = suspensionState(assignment);
    const from = formatDate(assignment.suspendedFrom);
    const until = formatDate(assignment.suspendedUntil);
    if (state === 'planned') {
      return assignment.suspendedUntil
        ? t('siteOps.suspendedRange', { from, until })
        : t('siteOps.suspendedPlanned', { from });
    }
    return assignment.suspendedUntil
      ? t('siteOps.suspendedRange', { from, until })
      : t('siteOps.suspendedFrom', { from });
  }

  async function remove(assignment: SiteAssignment) {
    if (!await appConfirm(t('msg.confirmRemoveWorkerFromSite'))) return;
    try {
      await api(`/chantiers/${chantierId}/assign/${assignment.id}`, { method: 'DELETE' });
      onChanged();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  return (
    <div className="mt-2 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[13px] font-medium text-gic-ink tracking-tight inline-flex items-center gap-1.5">
            <Users size={15} /> {scope === 'drivers' ? t('msg.driversAssignedTitle') : t('msg.workersAssignedTitle')}
          </p>
          <p className="text-[11px] text-gic-muted mt-0.5">
            {scope === 'drivers'
              ? t('msg.driversOnSiteCount', { count: assignments.length })
              : t('msg.workersOnSiteCount', { count: assignments.length })}
          </p>
        </div>
        <Btn icon={Plus} onClick={openAssign}>{scope === 'drivers' ? t('actions.assignDrivers') : t('actions.assignWorkers')}</Btn>
      </div>

      {assignments.length > 0 && (
        <MacSearch value={query} onChange={setQuery} placeholder={t('fields.filterNameRefEmail')} />
      )}

      {visible.length === 0 ? (
        <p className="py-6 text-[12px] text-gic-muted text-center">{scope === 'drivers' ? t('msg.emptyDriversOnSite') : t('msg.emptyWorkerOnSite')}</p>
      ) : (
        <TableWrap mac>
          <thead>
            <tr>
              <Th mac>{t('columns.worker')}</Th>
              <Th mac>{t('columns.category')}</Th>
              <Th mac>{t('columns.function')}</Th>
              <Th mac>{t('columns.tranche')}</Th>
              <Th mac>{t('columns.start')}</Th>
              <Th mac>{t('siteOps.suspend')}</Th>
              <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
            </tr>
          </thead>
          <tbody>
            {visible.map((a) => (
              <tr key={a.id}>
                <Td mac>
                  <span className="inline-flex items-center gap-1.5">
                    <Link to={workforceDetailPathForCategory(a.workforce.category, a.workforce.id)} className="mac-table-ref">
                      {a.workforce.firstName} {a.workforce.lastName}
                    </Link>
                    {suspensionState(a) !== 'none' && (
                      <span title={suspensionTitle(a)} className="inline-flex">
                        <PauseCircle size={15} className="text-[#ff9500] shrink-0" aria-label={suspensionTitle(a)} />
                      </span>
                    )}
                  </span>
                  {phonePairText(a.workforce.phone1, a.workforce.phone2) && (
                    <span className="block text-[10px] text-gic-muted">{phonePairText(a.workforce.phone1, a.workforce.phone2)}</span>
                  )}
                </Td>
                <Td mac className="mac-table-muted">{a.workforce.category || '—'}</Td>
                <Td mac className="mac-table-muted">{a.functionRole || '—'}</Td>
                <Td mac>
                  {fixedTranche || tranches.length === 0 ? (
                    <span className="mac-table-muted">{a.tranche || t('msg.wholeSite')}</span>
                  ) : (
                    <MacSelect
                      className="w-full max-w-[180px]"
                      ariaLabel={t('columns.tranche')}
                      value={a.tranche || ''}
                      onChange={(next) => changeTranche(a, next)}
                      options={[
                        { value: '', label: t('msg.wholeSite') },
                        ...(a.tranche && !tranches.includes(a.tranche) ? [{ value: a.tranche, label: a.tranche }] : []),
                        ...tranches.map((name) => ({ value: name, label: name })),
                      ]}
                    />
                  )}
                </Td>
                <Td mac className="mac-table-muted">{a.startDate ? formatDate(a.startDate) : '—'}</Td>
                <Td mac className="mac-table-muted">
                  {suspensionState(a) === 'none' ? '—' : suspensionTitle(a)}
                </Td>
                <Td mac className="mac-td-actions">
                  <div className="mac-actions">
                    <MacActionBtn
                      icon={PauseCircle}
                      tone="orange"
                      title={suspensionState(a) === 'none' ? t('siteOps.suspend') : t('siteOps.editSuspension')}
                      onClick={() => openSuspend(a)}
                    />
                    <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => remove(a)} />
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      <Modal
        open={open}
        title={scope === 'drivers' ? t('actions.assignDrivers') : t('actions.assignWorkers')}
        onClose={() => setOpen(false)}
        size="lg"
        footer={
          <>
            <Btn variant="secondary" onClick={() => setOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="assign-workers-form" type="submit" disabled={saving || selectedIds.length === 0}>
              {saving ? t('auth.sending') : t('common.save')}
            </Btn>
          </>
        }
      >
        <form id="assign-workers-form" onSubmit={assign} className="grid gap-3">
          <p className="text-[12px] text-gic-muted">{scope === 'drivers' ? t('msg.assignDriversHint') : t('msg.assignWorkersHint')}</p>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-black/15 bg-black/[0.02] px-3 py-2.5">
            <p className="text-[12px] text-gic-muted min-w-0">
              {scope === 'drivers' ? t('msg.createDriverForAssign') : t('msg.createWorkerForAssign')}
            </p>
            <Btn type="button" icon={UserPlus} onClick={openCreateWorker}>
              {scope === 'drivers' ? t('actions.newDriver') : t('actions.newWorker')}
            </Btn>
          </div>
          <EntityPickerPanel
            items={pickerItems}
            excludeIds={assignedIds}
            disabledIds={busyElsewhereIds}
            multiple
            selectedIds={selectedIds}
            onToggleSelect={toggleWorker}
            query={pickerQuery}
            onQueryChange={setPickerQuery}
            loading={workersLoading}
            open={open}
            searchPlaceholder={t('fields.filterNameRefEmail')}
            emptyMessage={scope === 'drivers' ? t('msg.noFreeDriverToAssign') : t('msg.noFreeWorkerToAssign')}
            ariaLabel={t('msg.ariaSelectWorkers')}
            showMissionFilter
            missionFilter={missionFilter}
            onMissionFilterChange={setMissionFilter}
          />
          {fixedTranche ? (
            <p className="text-[12px] text-gic-ink">{t('columns.tranche')} : {fixedTranche}</p>
          ) : tranches.length > 0 && (
            <Select label={t('fields.tranche')} value={tranche} onChange={(e) => setTranche(e.target.value)}>
              <option value="">{t('msg.wholeSite')}</option>
              {tranches.map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
          )}
          <Input
            label={t('columns.function')}
            value={functionRole}
            onChange={(e) => setFunctionRole(e.target.value)}
            placeholder={t('columns.function')}
          />
        </form>
      </Modal>

      <Modal
        open={createOpen}
        size="lg"
        title={scope === 'drivers' ? t('actions.newDriver') : t('actions.newWorker')}
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <Btn variant="secondary" type="button" onClick={() => setCreateOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="create-worker-for-assign" type="submit" disabled={createSaving}>
              {createSaving ? t('auth.sending') : t('common.add')}
            </Btn>
          </>
        }
      >
        <form id="create-worker-for-assign" onSubmit={createWorker}>
          <WorkforceFormFields
            form={createForm}
            setForm={setCreateForm}
            categories={scope === 'drivers' ? [CHAUFFEUR_CATEGORY] : categories}
            hideCategory={scope === 'drivers'}
            driverModes={scope === 'drivers'}
          />
          {createError && <p className="mt-3 text-[11px] text-gic-coral">{createError}</p>}
        </form>
      </Modal>

      <Modal
        open={!!suspendTarget}
        title={suspendTarget && suspensionState(suspendTarget) !== 'none' ? t('siteOps.editSuspension') : t('siteOps.suspend')}
        onClose={() => setSuspendTarget(null)}
        footer={
          <>
            {suspendTarget && suspensionState(suspendTarget) !== 'none' && (
              <Btn variant="secondary" onClick={liftSuspension}>{t('siteOps.liftSuspension')}</Btn>
            )}
            <Btn variant="secondary" onClick={() => setSuspendTarget(null)}>{t('common.cancel')}</Btn>
            <Btn form="suspend-worker-form" type="submit" disabled={!suspendFrom}>{t('common.save')}</Btn>
          </>
        }
      >
        <form id="suspend-worker-form" onSubmit={saveSuspension} className="grid gap-3">
          {suspendTarget && (
            <p className="text-[13px] font-medium text-gic-ink">
              {suspendTarget.workforce.firstName} {suspendTarget.workforce.lastName}
            </p>
          )}
          <Input label={t('siteOps.suspendFrom')} type="date" required value={suspendFrom} onChange={(e) => setSuspendFrom(e.target.value)} />
          <Input label={t('siteOps.suspendUntil')} type="date" value={suspendUntil} onChange={(e) => setSuspendUntil(e.target.value)} />
        </form>
      </Modal>
    </div>
  );
}
