import { Fragment } from 'react';
import { Ban, Eye, Pencil, Plus, Trash2, type LucideIcon } from 'lucide-react';
import { ACCESS_ACTIONS, ACCESS_GROUPS, PURCHASE_STEP_IDS, normalizeActions, purchaseStepPath, type AccessAction, type AccessGrants } from '../lib/accessCatalog';
import { useI18n } from '../i18n/I18nContext';

const WRITE_ACTIONS: AccessAction[] = ['create', 'update', 'delete'];

const ACTION_ICONS: { id: AccessAction | 'none'; icon: LucideIcon; label: string; color: string; soft: string }[] = [
  { id: 'none', icon: Ban, label: 'access.none', color: '#8e8e93', soft: '#f2f2f7' },
  { id: 'read', icon: Eye, label: 'access.read', color: '#007aff', soft: '#e8f3ff' },
  { id: 'create', icon: Plus, label: 'access.create', color: '#34c759', soft: '#e9f9ee' },
  { id: 'update', icon: Pencil, label: 'access.update', color: '#ff9500', soft: '#fff4e6' },
  { id: 'delete', icon: Trash2, label: 'access.delete', color: '#ff3b30', soft: '#ffeeec' },
];

const STEP_COLOR: Record<string, string> = {
  elabore: '#8e8e93',
  soumis: '#007aff',
  livre: '#ff9500',
  valide: '#00a39b',
  paye: '#34c759',
  facture: '#af52de',
  archive: '#5856d6',
};

const GROUP_COLOR: Record<string, string> = {
  home: '#007aff',
  people: '#00a39b',
  immo: '#af52de',
  finance: '#e68600',
  ops: '#28a745',
  fleet: '#5856d6',
  docs: '#0a9ed4',
};

export function EmployeeAccessFields({
  mode,
  grants,
  onMode,
  onGrants,
  locked = false,
}: {
  mode: 'full' | 'custom';
  grants: AccessGrants;
  onMode: (mode: 'full' | 'custom') => void;
  onGrants: (grants: AccessGrants) => void;
  locked?: boolean;
}) {
  const { t } = useI18n();
  const opened = ACCESS_GROUPS.reduce((count, group) => count + group.items.filter((item) => normalizeActions(grants[item.path]).length > 0).length, 0);

  function setPaths(paths: string[], actions: AccessAction[] | null) {
    const next = { ...grants };
    for (const path of paths) {
      if (!actions?.length) delete next[path];
      else next[path] = actions;
    }
    if (paths.includes('/achats')) {
      for (const step of PURCHASE_STEP_IDS) {
        const key = purchaseStepPath(step);
        if (actions?.includes('update')) next[key] = ['update'];
        else delete next[key];
      }
    }
    onGrants(next);
  }

  function toggleStep(step: string) {
    const key = purchaseStepPath(step);
    const next = { ...grants };
    if ((next[key] || []).length) delete next[key];
    else {
      next[key] = ['update'];
      const current = new Set(normalizeActions(next['/achats']));
      current.add('read');
      next['/achats'] = ACCESS_ACTIONS.filter((id) => current.has(id));
    }
    onGrants(next);
  }

  function toggle(path: string, action: AccessAction | 'none') {
    const next = { ...grants };
    if (action === 'none') {
      delete next[path];
      onGrants(next);
      return;
    }
    const list = new Set(normalizeActions(next[path]));
    if (action === 'read') {
      if (list.size === 0) list.add('read');
      else if (list.size === 1) list.clear();
    } else if (list.has(action)) list.delete(action);
    else {
      list.add('read');
      list.add(action);
    }
    if (list.size === 0) delete next[path];
    else next[path] = ACCESS_ACTIONS.filter((id) => list.has(id));
    onGrants(next);
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          disabled={locked}
          className="rounded-lg border-2 px-4 py-3 text-left disabled:opacity-50"
          style={mode === 'full' ? { borderColor: '#007aff', background: '#e8f3ff' } : { borderColor: 'rgba(0,0,0,0.08)', background: '#fff' }}
          onClick={() => onMode('full')}
        >
          <span className="block text-[14px] font-semibold" style={{ color: mode === 'full' ? '#007aff' : undefined }}>{t('access.full')}</span>
          <span className="mt-1 block text-[12px] text-gic-muted">{t('access.fullHint')}</span>
        </button>
        <button
          type="button"
          disabled={locked}
          className="rounded-lg border-2 px-4 py-3 text-left disabled:opacity-50"
          style={mode === 'custom' ? { borderColor: '#af52de', background: '#f7effc' } : { borderColor: 'rgba(0,0,0,0.08)', background: '#fff' }}
          onClick={() => onMode('custom')}
        >
          <span className="block text-[14px] font-semibold" style={{ color: mode === 'custom' ? '#af52de' : undefined }}>{t('access.custom')}</span>
          <span className="mt-1 block text-[12px] text-gic-muted">{t('access.customHint')}</span>
        </button>
      </div>

      {mode === 'custom' && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-black/5 bg-white px-3 py-2">
            {ACTION_ICONS.map((item) => {
              const Icon = item.icon;
              return (
                <span key={item.id} className="inline-flex items-center gap-1.5 text-[12px] font-medium" style={{ color: item.color }}>
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-md" style={{ background: item.soft }}>
                    <Icon size={14} aria-hidden />
                  </span>
                  {t(item.label)}
                </span>
              );
            })}
            <span className="ml-auto text-[12px] text-gic-muted">{t('access.opened', { count: opened })}</span>
          </div>
          <div className="space-y-4">
            {ACCESS_GROUPS.map((group) => {
              const paths = group.items.map((item) => item.path);
              const tone = GROUP_COLOR[group.id] || '#007aff';
              return (
                <section key={group.id} className="overflow-hidden rounded-lg border border-black/10 bg-white" style={{ borderTop: `3px solid ${tone}` }}>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/5 px-3 py-2" style={{ background: `${tone}14` }}>
                    <p className="text-[12px] font-semibold uppercase tracking-wide" style={{ color: tone }}>{t(`access.group.${group.id}`)}</p>
                    <div className="flex gap-3">
                      <button type="button" disabled={locked} className="text-[12px] font-medium disabled:opacity-40" style={{ color: '#007aff' }} onClick={() => setPaths(paths, ['read'])}>{t('access.allRead')}</button>
                      <button type="button" disabled={locked} className="text-[12px] font-medium disabled:opacity-40" style={{ color: '#34c759' }} onClick={() => setPaths(paths, ['read', ...WRITE_ACTIONS])}>{t('access.allWrite')}</button>
                      <button type="button" disabled={locked} className="text-[12px] text-gic-muted disabled:opacity-40" onClick={() => setPaths(paths, null)}>{t('access.clear')}</button>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px] text-[13px]">
                      <thead>
                        <tr className="border-b border-black/5">
                          <th className="px-3 py-2 text-left text-[11px] font-semibold text-gic-muted">{t('access.section')}</th>
                          {ACTION_ICONS.map((item) => {
                            const Icon = item.icon;
                            return (
                              <th key={item.id} className="w-14 px-1 py-2 text-center" title={t(item.label)}>
                                <Icon size={15} className="mx-auto" style={{ color: item.color }} aria-label={t(item.label)} />
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((item) => {
                          const actions = new Set(normalizeActions(grants[item.path]));
                          return (
                            <Fragment key={item.path}>
                            <tr className="border-b border-black/5 last:border-b-0">
                              <td className="px-3 py-2">{t(item.label)}</td>
                              {ACTION_ICONS.map((action) => (
                                <td key={action.id} className="px-1 py-1.5 text-center">
                                  <ActionIcon
                                    icon={action.icon}
                                    label={t(action.label)}
                                    color={action.color}
                                    soft={action.soft}
                                    active={action.id === 'none' ? actions.size === 0 : actions.has(action.id)}
                                    disabled={locked}
                                    onClick={() => toggle(item.path, action.id)}
                                  />
                                </td>
                              ))}
                            </tr>
                            {item.path === '/achats' ? (
                              <tr className="border-b border-black/5 bg-[#faf7fd]">
                                <td colSpan={6} className="px-3 py-3">
                                  <p className="text-[12px] font-semibold text-[#af52de]">{t('access.purchaseSteps')}</p>
                                  <p className="mt-0.5 mb-2 text-[11px] text-gic-muted">{t('access.purchaseStepsHint')}</p>
                                  <div className="flex flex-wrap gap-1.5">
                                    {PURCHASE_STEP_IDS.map((step) => {
                                      const on = (grants[purchaseStepPath(step)] || []).length > 0;
                                      const color = STEP_COLOR[step];
                                      return (
                                        <button
                                          key={step}
                                          type="button"
                                          disabled={locked}
                                          aria-pressed={on}
                                          onClick={() => toggleStep(step)}
                                          className="rounded-md border px-2.5 py-1 text-[12px] font-medium disabled:opacity-40"
                                          style={on
                                            ? { background: color, borderColor: color, color: '#fff' }
                                            : { background: '#fff', borderColor: `${color}66`, color }}
                                        >
                                          {t(`purchase.status.${step}`)}
                                        </button>
                                      );
                                    })}
                                  </div>
                                </td>
                              </tr>
                            ) : null}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function ActionIcon({
  icon: Icon,
  label,
  color,
  soft,
  active,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  color: string;
  soft: string;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md border disabled:opacity-40"
      style={active
        ? { background: color, borderColor: color, color: '#fff' }
        : { background: soft, borderColor: `${color}55`, color }}
    >
      <Icon size={15} />
    </button>
  );
}
