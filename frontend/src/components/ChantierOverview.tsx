import { Link } from 'react-router-dom';
import {
  AlertTriangle, ChevronRight, HardHat, Layers, Plus, ShoppingCart, Truck, Users, Wallet,
} from 'lucide-react';
import { formatMad } from '../lib/api';
import { Btn } from './ui';
import { PurchaseStatusPill } from './PurchaseBadges';
import ProgressSteps from './ProgressSteps';
import { useI18n } from '../i18n/I18nContext';
import type { TranslateFn } from '../i18n/types';

export type ChantierOverview = {
  synthèse: {
    personnel: number;
    personnelDeclare: number;
    budgetAchats: number;
    depense: number;
    achatsOuverts: number;
    alertes: number;
    costMO?: number;
    depenseAchats?: number;
    depenseEngins?: number;
    subcontractPaid?: number;
    subcontractDue?: number;
    cnssNonDeclare?: number;
    budgetTotal?: number;
  };
  structure: {
    tranche: string;
    percent: number;
    groupes: { name: string; percent: number; etages: string[] }[];
  }[];
  taskBars: { taskName: string; percent: number; tone: 'done' | 'progress' | 'late' }[];
  taskSummary: { done: number; inProgress: number; late: number; total: number };
  alerts: { tone: 'coral' | 'amber' | 'violet'; title: string; detail: string }[];
  activity: { date: string; label: string; detail: string; tone?: string }[];
};

type PurchaseRow = {
  id: string;
  reference: string;
  designation: string;
  totalPrice: number;
  status: string;
  date: string;
};

type Props = {
  overview: ChantierOverview;
  chantierId: string;
  chantierName?: string;
  tranchesCount: number;
  recentPurchases: PurchaseRow[];
  onGoTranches: () => void;
  onAddTranche: () => void;
  onGoAchats: () => void;
};

function MetricChip({
  icon: Icon,
  label,
  value,
  tone = 'neutral',
}: {
  icon: typeof Users;
  label: string;
  value: string | number;
  tone?: 'neutral' | 'warn' | 'accent';
}) {
  return (
    <div className={`overview-metric overview-metric-${tone}`}>
      <Icon size={14} className="overview-metric-icon" aria-hidden />
      <div className="overview-metric-body">
        <span className="overview-metric-value">{value}</span>
        <span className="overview-metric-label">{label}</span>
      </div>
    </div>
  );
}

function TranchesStructureSection({
  structure,
  taskSummary,
  onGoTranches,
  onAddTranche,
  tranchesCount,
  chantierName,
  t,
}: {
  structure: ChantierOverview['structure'];
  taskSummary: ChantierOverview['taskSummary'];
  onGoTranches: () => void;
  onAddTranche: () => void;
  tranchesCount: number;
  chantierName?: string;
  t: TranslateFn;
}) {
  return (
    <section className="overview-card overview-card-tranches">
      <div className="overview-card-head">
        <div>
          <h2 className="overview-card-title">{t('detail.siteTranchesTitle')}</h2>
          <div className="overview-summary-chips">
            <span className="overview-chip">{t('msg.trancheCount', { count: structure.length })}</span>
            <span className="overview-chip">{t('msg.lotsCount', { count: taskSummary.total })}</span>
            {taskSummary.inProgress > 0 && (
              <span className="overview-chip overview-chip-blue">
                {t('msg.inProgressCount', { count: taskSummary.inProgress })}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Btn icon={Plus} onClick={onAddTranche}>{t('actions.newTranche')}</Btn>
          <button type="button" className="overview-card-link" onClick={onGoTranches}>
            {tranchesCount > 0 ? t('common.manage') : t('actions.createTranche')}
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      <div className="tranche-tree">
        <div className="tranche-tree-root">
          <span className="tranche-tree-root-icon">
            <Layers size={14} />
          </span>
          <span className="tranche-tree-root-label">{chantierName || t('fields.chantier')}</span>
        </div>

        <ul className="tranche-tree-branches">
          {structure.map((s) => (
            <li key={s.tranche} className="tranche-tree-item">
              <div className="tranche-tree-connector" aria-hidden />
              <div className="tranche-tree-card">
                <div className="tranche-tree-card-head">
                  <h3 className="tranche-tree-card-name">{s.tranche}</h3>
                  <span className="tranche-tree-card-pct">{s.percent}%</span>
                </div>
                <ProgressSteps percent={s.percent} size="sm" showLabel={false} />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export default function ChantierOverviewPanel({
  overview,
  chantierName,
  tranchesCount,
  recentPurchases,
  onGoTranches,
  onAddTranche,
  onGoAchats,
}: Props) {
  const { t } = useI18n();
  const { taskSummary, alerts, synthèse, structure } = overview;
  const topAlert = alerts[0];
  const purchasesPreview = recentPurchases.slice(0, 3);

  const spent = Number(synthèse.depense || 0);
  const budget = Number(synthèse.budgetAchats || 0);
  const budgetLabel = budget > 0 ? formatMad(budget - spent) : '—';

  return (
    <div className="chantier-overview">
      {topAlert && (
        <div className="overview-alert">
          <AlertTriangle size={16} className="overview-alert-icon" aria-hidden />
          <div>
            <p className="overview-alert-title">{topAlert.title}</p>
            {topAlert.detail && <p className="overview-alert-detail">{topAlert.detail}</p>}
          </div>
        </div>
      )}

      <div className="overview-metrics">
        {synthèse.achatsOuverts > 0 && (
          <MetricChip
            icon={ShoppingCart}
            label={t('detail.purchasesToProcess')}
            value={synthèse.achatsOuverts}
            tone="warn"
          />
        )}
        <MetricChip icon={Users} label={t('tabs.personnel')} value={synthèse.personnel} />
        <MetricChip icon={Wallet} label={t('siteOps.moneySpent')} value={formatMad(spent)} />
        <MetricChip icon={ShoppingCart} label={t('siteOps.moneyLeft')} value={budgetLabel} tone="accent" />
        {((synthèse.subcontractPaid ?? 0) > 0 || (synthèse.subcontractDue ?? 0) > 0) && (
          <MetricChip icon={Wallet} label={t('detail.stAmountDue')} value={formatMad(synthèse.subcontractDue || 0)} tone="warn" />
        )}
        {(synthèse.depenseAchats ?? 0) > 0 && (
          <MetricChip icon={ShoppingCart} label={t('nav.purchases')} value={formatMad(synthèse.depenseAchats!)} />
        )}
        {(synthèse.depenseEngins ?? 0) > 0 && (
          <MetricChip icon={Truck} label={t('fleet.hints.overviewEnginCost')} value={formatMad(synthèse.depenseEngins!)} />
        )}
        {(synthèse.cnssNonDeclare ?? 0) > 0 && (
          <MetricChip
            icon={Users}
            label={t('detail.cnssUndeclared')}
            value={synthèse.cnssNonDeclare!}
            tone="warn"
          />
        )}
      </div>

      <div className="overview-grid">
        {structure.length > 0 ? (
          <TranchesStructureSection
            structure={structure}
            taskSummary={taskSummary}
            onGoTranches={onGoTranches}
            onAddTranche={onAddTranche}
            tranchesCount={tranchesCount}
            chantierName={chantierName}
            t={t}
          />
        ) : (
          <section className="overview-card overview-card-empty">
            <HardHat size={28} className="text-gic-muted opacity-35 mb-2" />
            <p className="text-[13px] font-medium text-gic-ink">{t('detail.noProgressTracked')}</p>
            <p className="text-[12px] text-gic-muted mt-1 mb-4">{t('detail.createTrancheHint')}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Btn icon={Plus} onClick={onAddTranche}>{t('actions.newTranche')}</Btn>
              <Btn variant="secondary" icon={Layers} onClick={onGoTranches}>
                {t('actions.openTranches')}
              </Btn>
            </div>
          </section>
        )}

        <aside className="overview-aside">
          {purchasesPreview.length > 0 && (
            <section className="overview-card">
              <div className="overview-card-head">
                <h2 className="overview-card-title">{t('detail.recentPurchases')}</h2>
                <button type="button" className="overview-card-link" onClick={onGoAchats}>
                  {t('common.seeAll')}
                  <ChevronRight size={14} />
                </button>
              </div>
              <ul className="overview-purchase-list">
                {purchasesPreview.map((p) => (
                  <li key={p.id}>
                    <Link to={`/achats/${p.id}`} className="overview-purchase-row">
                      <div className="min-w-0 flex-1">
                        <p className="overview-purchase-ref">{p.reference}</p>
                        <p className="overview-purchase-designation">{p.designation}</p>
                      </div>
                      <div className="overview-purchase-end">
                        <span className="overview-purchase-amount">{formatMad(p.totalPrice)}</span>
                        <PurchaseStatusPill status={p.status} />
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
