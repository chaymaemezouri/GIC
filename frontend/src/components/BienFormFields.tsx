import { useEffect, useMemo, useState } from 'react';
import { useI18n, tStatic } from '../i18n/I18nContext';
import type { TranslateFn } from '../i18n/types';
import { api, fetchProjectList } from '../lib/api';
import { occupancyForDeal, occupancyStatusOf, propertyDealOf } from '../lib/propertyDeal';
import { Input, Select } from './ui';
import { ClientFormPicker } from './ClientFormPicker';
import { FormPhotoField, emptyPhotoFields, photoFieldsFrom } from './FormPhotoField';
import { PlaceMapFields } from './PlaceMapFields';

export type BienFormData = {
  name: string;
  condition: string;
  status: string;
  type: string;
  paymentPlan: 'avance' | 'echeancier';
  clientId: string;
  surface: string;
  rooms: string;
  price: string;
  projectId: string;
  floorId: string;
  titleNumber: string;
  coordX: string;
  coordY: string;
  description: string;
  contractualDesc: string;
  photoFile: File | null;
  photoUrl: string;
};

export function emptyBienForm(): BienFormData {
  return {
    name: '',
    condition: 'neuf',
    status: 'disponible',
    type: 'vente',
    paymentPlan: 'avance',
    clientId: '',
    surface: '',
    rooms: '',
    price: '',
    projectId: '',
    floorId: '',
    titleNumber: '',
    coordX: '',
    coordY: '',
    description: '',
    contractualDesc: '',
    ...emptyPhotoFields(),
  };
}

/** Clé i18n du message à afficher, ou vide si le formulaire peut partir. */
export function bienFormIssueKey(form: BienFormData): string {
  if (!form.name.trim()) return 'msg.propertyNameRequired';
  if (!form.projectId) return 'msg.propertyProjectRequired';
  if (!form.floorId) return 'msg.propertyFloorRequired';
  if ((form.status === 'vendu' || form.status === 'loué') && !form.clientId) return 'msg.propertyClientRequired';
  return '';
}

export function bienToForm(p: Record<string, unknown>): BienFormData {
  const status = occupancyStatusOf({ type: p.type != null ? String(p.type) : '', status: String(p.status || 'disponible') });
  return {
    name: String(p.name || ''),
    condition: p.condition === 'seconde_main' ? 'seconde_main' : 'neuf',
    status,
    type: propertyDealOf({ type: p.type != null ? String(p.type) : '', status }),
    paymentPlan: p.paymentPlan === 'echeancier' ? 'echeancier' : 'avance',
    clientId: String(p.clientId || ''),
    surface: p.surface != null ? String(p.surface) : '',
    rooms: p.rooms != null ? String(p.rooms) : '',
    price: p.price != null ? String(p.price) : '',
    projectId: String(p.projectId || ''),
    floorId: String(p.floorId || ''),
    titleNumber: String(p.titleNumber || ''),
    coordX: String(p.coordX || ''),
    coordY: String(p.coordY || ''),
    description: String(p.description || ''),
    contractualDesc: String(p.contractualDesc || ''),
    ...photoFieldsFrom(p as { photo?: string | null }),
  };
}

export type FloorOption = { id: string; label: string };

type TreeTranche = {
  id: string;
  name: string;
  blocs?: Array<{
    id: string;
    name: string;
    lots?: Array<{
      id: string;
      name: string;
      floors?: Array<{ id: string; name: string }>;
    }>;
  }>;
};

export function flattenProjectFloors(
  project: { tranches?: TreeTranche[] },
  t: TranslateFn = tStatic,
): FloorOption[] {
  const out: FloorOption[] = [];
  for (const tr of project.tranches || []) {
    for (const b of tr.blocs || []) {
      for (const l of b.lots || []) {
        for (const f of l.floors || []) {
          out.push({
            id: f.id,
            label: t('fields.floorPath', {
              tranche: tr.name,
              bloc: b.name,
              lot: l.name,
              floor: f.name,
            }),
          });
        }
      }
    }
  }
  return out;
}

export function BienFormFields({
  form,
  setForm,
  projects: projectsProp,
  floors: floorsProp,
  loadingFloors: loadingFloorsProp,
  lockProjectId,
  lockedProjectName,
  lockFloorId,
  lockedFloorLabel,
}: {
  form: BienFormData;
  setForm: (f: BienFormData) => void;
  projects: { id: string; name: string; locationId?: string | null }[];
  floors: FloorOption[];
  loadingFloors?: boolean;
  /** Quand défini, le projet est fixé (ex. depuis une fiche projet). */
  lockProjectId?: string;
  lockedProjectName?: string;
  lockFloorId?: string;
  lockedFloorLabel?: string;
}) {
  const { t } = useI18n();
  const cascade = !lockProjectId && !lockFloorId;
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [locationId, setLocationId] = useState('');
  const [cascadeProjects, setCascadeProjects] = useState<{ id: string; name: string }[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [tree, setTree] = useState<TreeTranche[]>([]);
  const [loadingTree, setLoadingTree] = useState(false);
  const [trancheId, setTrancheId] = useState('');
  const [blocId, setBlocId] = useState('');
  const [lotId, setLotId] = useState('');

  useEffect(() => {
    if (!cascade) return;
    api<{ id: string; name: string }[]>('/immobilier/locations')
      .then(setLocations)
      .catch(() => setLocations([]));
  }, [cascade]);

  useEffect(() => {
    if (!cascade) return;
    if (!locationId) {
      setCascadeProjects([]);
      return;
    }
    setLoadingProjects(true);
    fetchProjectList<{ id: string; name: string }>({ locationId, limit: 500 })
      .then(setCascadeProjects)
      .catch(() => setCascadeProjects([]))
      .finally(() => setLoadingProjects(false));
  }, [cascade, locationId]);

  useEffect(() => {
    if (!cascade) return;
    if (!form.projectId) {
      setTree([]);
      setTrancheId('');
      setBlocId('');
      setLotId('');
      return;
    }
    setLoadingTree(true);
    api<{ tranches?: TreeTranche[] }>(`/immobilier/projects/${form.projectId}/tree`)
      .then((p) => setTree(p.tranches || []))
      .catch(() => setTree([]))
      .finally(() => setLoadingTree(false));
  }, [cascade, form.projectId]);

  const projects = cascade
    ? (locationId ? cascadeProjects : projectsProp)
    : projectsProp;

  const tranches = tree;
  const blocs = useMemo(
    () => tranches.find((tr) => tr.id === trancheId)?.blocs || [],
    [tranches, trancheId],
  );
  const lots = useMemo(
    () => blocs.find((b) => b.id === blocId)?.lots || [],
    [blocs, blocId],
  );
  const projectFloors = useMemo(() => {
    const filtered = tranches
      .filter((tranche) => !trancheId || tranche.id === trancheId)
      .map((tranche) => ({
        ...tranche,
        blocs: (tranche.blocs || [])
          .filter((bloc) => !blocId || bloc.id === blocId)
          .map((bloc) => ({
            ...bloc,
            lots: (bloc.lots || []).filter((lot) => !lotId || lot.id === lotId),
          })),
      }));
    return flattenProjectFloors({ tranches: filtered }, t);
  }, [tranches, trancheId, blocId, lotId, t]);

  const floors = cascade && form.projectId ? projectFloors : floorsProp;
  const loadingFloors = cascade ? loadingTree : loadingFloorsProp;
  const shownStatus = occupancyStatusOf({ type: form.type, status: form.status });

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormPhotoField file={form.photoFile} photoUrl={form.photoUrl} onFile={(photoFile) => setForm({ ...form, photoFile })} />
      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide">{t('fields.sectionIdentification')}</p>
      <Input className="sm:col-span-2" label={`${t('fields.nameDesignation')} *`} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
      <Select
        label={`${t('fields.propertyCondition')} *`}
        required
        value={form.condition === 'seconde_main' ? 'seconde_main' : 'neuf'}
        onChange={(e) => setForm({ ...form, condition: e.target.value === 'seconde_main' ? 'seconde_main' : 'neuf' })}
      >
        <option value="neuf">{t('fields.conditionNew')}</option>
        <option value="seconde_main">{t('fields.conditionSecondHand')}</option>
      </Select>
      <Input label={t('fields.titleDeed')} value={form.titleNumber} onChange={(e) => setForm({ ...form, titleNumber: e.target.value })} />
      <Select
        label={t('columns.type')}
        value={form.type}
        onChange={(e) => {
          const type = e.target.value;
          if (type === 'location' && occupancyForDeal('vente', form.status) === 'vendu') return;
          setForm({
            ...form,
            type,
            status: occupancyForDeal(type, form.status),
            paymentPlan: type === 'vente' ? form.paymentPlan || 'avance' : 'avance',
          });
        }}
      >
        <option value="vente">{t('status.forSale')}</option>
        <option value="location" disabled={occupancyForDeal('vente', form.status) === 'vendu'}>{t('status.forRent')}</option>
      </Select>
      <Select
        label={t('fields.status')}
        value={shownStatus}
        onChange={(e) => setForm({ ...form, status: occupancyForDeal(form.type, e.target.value) })}
      >
        <option value="disponible">{t('status.available')}</option>
        <option value="réservé">{t('status.reserved')}</option>
        {form.type === 'location' ? (
          <option value="loué">{t('status.rented')}</option>
        ) : (
          <option value="vendu">{t('status.sold')}</option>
        )}
      </Select>
      {(shownStatus === 'vendu' || shownStatus === 'loué') && (
        <div className="sm:col-span-2">
          <ClientFormPicker
            label={form.type === 'location' ? `${t('fields.tenant')} *` : `${t('fields.buyer')} *`}
            labelClassName="block text-[11px] font-semibold uppercase tracking-wide text-gic-violet mb-1"
            required
            value={form.clientId}
            onChange={(clientId) => setForm({ ...form, clientId })}
          />
          <p className="mt-1 text-[11px] text-gic-muted">{t('fields.contractClientHint')}</p>
        </div>
      )}
      {form.type === 'vente' && (
        <div className="sm:col-span-2 grid gap-1">
          <Select
            label={`${t('fields.propertyPaymentPlan')} *`}
            required
            value={form.paymentPlan}
            onChange={(e) => setForm({ ...form, paymentPlan: e.target.value === 'echeancier' ? 'echeancier' : 'avance' })}
          >
            <option value="avance">{t('tabs.paymentByAdvance')}</option>
            <option value="echeancier">{t('tabs.paymentBySchedule')}</option>
          </Select>
          <p className="text-[11px] text-gic-muted">{t('fields.propertyPaymentPlanHint')}</p>
        </div>
      )}

      {cascade && (
        <>
          <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide pt-1">
            {t('fields.sectionHierarchy')} *
          </p>
          <p className="sm:col-span-2 -mt-2 text-[11px] text-gic-muted">{t('fields.hierarchyFilterHint')}</p>
          <Select
            label={t('fields.localization')}
            value={locationId}
            onChange={(e) => {
              setLocationId(e.target.value);
              setForm({ ...form, projectId: '', floorId: '' });
              setTrancheId('');
              setBlocId('');
              setLotId('');
            }}
          >
            <option value="">{t('fields.allNoFilter')}</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </Select>
        </>
      )}

      {lockProjectId ? (
        <div>
          <label className="block text-[11px] font-medium text-gic-muted mb-1">{t('fields.project')}</label>
          <p className="rounded-xl border border-gic-border bg-gray-50/80 px-3 py-2 text-[12px] font-medium text-gic-ink">
            {lockedProjectName || projects.find((p) => p.id === lockProjectId)?.name || t('fields.thisProject')}
          </p>
        </div>
      ) : (
        <Select
          label={`${t('fields.project')} *`}
          searchable={false}
          value={form.projectId}
          onChange={(e) => {
            setForm({ ...form, projectId: e.target.value, floorId: '' });
            setTrancheId('');
            setBlocId('');
            setLotId('');
          }}
          disabled={cascade && !!locationId && loadingProjects}
        >
          <option value="">{loadingProjects ? t('common.loading') : '—'}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </Select>
      )}

      {cascade && form.projectId && (
        <>
          <Select
            label={t('fields.tranche')}
            value={trancheId}
            onChange={(e) => {
              setTrancheId(e.target.value);
              setBlocId('');
              setLotId('');
              setForm({ ...form, floorId: '' });
            }}
            disabled={loadingTree}
          >
            <option value="">{loadingTree ? t('common.loading') : '—'}</option>
            {tranches.map((tr) => (
              <option key={tr.id} value={tr.id}>{tr.name}</option>
            ))}
          </Select>
          <Select
            label={t('fields.bloc')}
            value={blocId}
            onChange={(e) => {
              setBlocId(e.target.value);
              setLotId('');
              setForm({ ...form, floorId: '' });
            }}
          >
            <option value="">—</option>
            {blocs.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </Select>
          <Select
            label={t('fields.lot')}
            value={lotId}
            onChange={(e) => {
              setLotId(e.target.value);
              setForm({ ...form, floorId: '' });
            }}
          >
            <option value="">—</option>
            {lots.map((l) => (
              <option key={l.id} value={l.id}>{l.name}</option>
            ))}
          </Select>
        </>
      )}

      {lockFloorId ? (
        <div>
          <label className="block text-[11px] font-medium text-gic-muted mb-1">{t('fields.floorHierarchy')}</label>
          <p className="rounded-xl border border-gic-border bg-gray-50/80 px-3 py-2 text-[12px] font-medium text-gic-ink">
            {lockedFloorLabel || floors.find((f) => f.id === lockFloorId)?.label || t('fields.selectedFloor')}
          </p>
        </div>
      ) : (
        <div>
          <Select
            label={`${t('fields.floorHierarchy')} *`}
            value={form.floorId}
            onChange={(e) => setForm({ ...form, floorId: e.target.value })}
            disabled={loadingFloors}
          >
            <option value="">{loadingFloors ? t('common.loading') : '—'}</option>
            {floors.map((f) => (
              <option key={f.id} value={f.id}>{f.label}</option>
            ))}
          </Select>
          {cascade && form.projectId && !loadingFloors && floors.length === 0 && (
            <p className="mt-1 text-[11px] text-gic-coral">{t('fields.noFloorInProject')}</p>
          )}
        </div>
      )}

      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide pt-1">{t('fields.sectionCharacteristics')}</p>
      <Input label={t('fields.surfaceM2')} type="number" min="0" step="0.01" value={form.surface} onChange={(e) => setForm({ ...form, surface: e.target.value })} />
      <Input label={t('fields.rooms')} type="number" min="0" value={form.rooms} onChange={(e) => setForm({ ...form, rooms: e.target.value })} />
      <Input label={t('fields.priceMad')} type="number" min="0" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />

      <p className="sm:col-span-2 text-[11px] font-semibold text-gic-violet uppercase tracking-wide pt-1">{t('fields.sectionDescriptions')}</p>
      <Input className="sm:col-span-2" label={t('fields.description')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      <Input className="sm:col-span-2" label={t('fields.contractualDescription')} value={form.contractualDesc} onChange={(e) => setForm({ ...form, contractualDesc: e.target.value })} />
      <PlaceMapFields
        coordX={form.coordX}
        coordY={form.coordY}
        name={form.name}
        onChange={(next) => setForm({ ...form, ...next })}
      />
    </div>
  );
}
