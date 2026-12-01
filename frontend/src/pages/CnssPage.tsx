import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BadgeCheck, CheckCircle, ChevronLeft, ChevronRight, Lock, Printer, Save, Trash2 } from 'lucide-react';
import { api, formatMad } from '../lib/api';
import { appAlert, appConfirm } from '../lib/dialog';
import { printRows } from '../lib/listPrint';
import { workforceDetailPathForCategory } from '../lib/workforceScope';
import {
  Btn, Card, EmptyState, KpiCard, MacActionBtn, MacSearch, MacToolbarTabs,
  PageHeader, StatusPill, TableWrap, Td, Th, MacSelect,
} from '../components/ui';
import { useI18n } from '../i18n/I18nContext';

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
type Scope = 'all' | 'main_oeuvre' | 'chauffeur' | 'staff';

type Line = {
  id: string;
  cnssAmount: number;
  igrAmount: number;
  paymentMode: string;
  validated: boolean;
  paidAt: string | null;
  remark: string;
};

type Suggestion = { cnssAmount: number; igrAmount: number; paymentMode: string };

type Person = {
  personKind: 'workforce' | 'staff';
  personId: string;
  scope: 'main_oeuvre' | 'chauffeur' | 'staff';
  firstName: string;
  lastName: string;
  phone1?: string | null;
  phone2?: string | null;
  reference: string | null;
  cnssNumber: string | null;
  jobTitle: string | null;
  monthly: boolean;
  months: number[];
  due: boolean;
  active: boolean;
  suggestion: Suggestion | null;
  line: Line | null;
};

type MonthCard = { month: number; people: number; paid: number; unpaid: number; elapsed?: boolean };

type Board = {
  year: number;
  month: number;
  people: number;
  monthlyPeople: number;
  months: MonthCard[];
  totals: { cnss: number; igr: number };
  yearTotals: { cnss: number; igr: number; total: number };
  items: Person[];
};

type Draft = { cnss: string; igr: string; remark: string; mode: string };

function personKey(person: Pick<Person, 'personKind' | 'personId'>) {
  return `${person.personKind}:${person.personId}`;
}

function draftFrom(person: Person): Draft {
  if (person.line) {
    return {
      cnss: String(person.line.cnssAmount),
      igr: String(person.line.igrAmount),
      remark: person.line.remark || '',
      mode: person.line.paymentMode || 'virement',
    };
  }
  if (person.suggestion) {
    return {
      cnss: person.suggestion.cnssAmount ? String(person.suggestion.cnssAmount) : '',
      igr: person.suggestion.igrAmount ? String(person.suggestion.igrAmount) : '',
      remark: '',
      mode: person.suggestion.paymentMode || 'virement',
    };
  }
  return { cnss: '', igr: '', remark: '', mode: 'virement' };
}

function amount(value: string) {
  const n = Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function personPath(person: Person) {
  if (person.personKind === 'staff') return `/equipe-interne/${person.personId}`;
  return workforceDetailPathForCategory(person.scope === 'chauffeur' ? 'Chauffeur' : person.jobTitle, person.personId);
}

export default function CnssPage() {
  const { t } = useI18n();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [scope, setScope] = useState<Scope>('all');
  const [q, setQ] = useState('');
  const [board, setBoard] = useState<Board | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load(savedKey?: string) {
    setLoading(true);
    setError('');
    try {
      const data = await api<Board>(`/finance/cnss?year=${year}&month=${month}&scope=${scope}`);
      setBoard(data);
      setDrafts((prev) => {
        const next: Record<string, Draft> = {};
        for (const person of data.items) {
          const key = personKey(person);
          const fresh = draftFrom(person);
          const kept = prev[key];
          next[key] = !kept || key === savedKey ? fresh : kept;
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, month, scope]);

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!board) return [];
    if (!needle) return board.items;
    return board.items.filter((person) => {
      const name = `${person.firstName} ${person.lastName} ${person.cnssNumber || ''} ${person.reference || ''}`.toLowerCase();
      return name.includes(needle);
    });
  }, [board, q]);

  const unpaidMonths = board?.months.filter((card) => card.elapsed !== false && card.people > 0 && card.unpaid > 0).length || 0;

  function patchDraft(person: Person, patch: Partial<Draft>) {
    const key = personKey(person);
    setDrafts((prev) => ({ ...prev, [key]: { ...(prev[key] || draftFrom(person)), ...patch } }));
  }

  function dirty(person: Person) {
    const draft = drafts[personKey(person)] || draftFrom(person);
    const saved = draftFrom(person);
    return draft.cnss !== saved.cnss || draft.igr !== saved.igr || draft.remark !== saved.remark || draft.mode !== saved.mode;
  }

  function lineBody(person: Person, validated: boolean) {
    const draft = drafts[personKey(person)] || draftFrom(person);
    return {
      personKind: person.personKind,
      personId: person.personId,
      year,
      month,
      cnssAmount: amount(draft.cnss),
      igrAmount: amount(draft.igr),
      paymentMode: draft.mode || 'virement',
      remark: draft.remark,
      validated,
    };
  }

  async function savePerson(person: Person, validated: boolean) {
    const draft = drafts[personKey(person)] || draftFrom(person);
    const cnssAmount = amount(draft.cnss);
    const igrAmount = amount(draft.igr);
    if (validated && cnssAmount <= 0 && igrAmount <= 0) {
      await appAlert(t('cnss.noAmount'));
      return;
    }
    setBusy(true);
    try {
      await api('/finance/cnss/lines', {
        method: 'POST',
        body: JSON.stringify(lineBody(person, validated)),
      });
      await load(personKey(person));
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  async function reopen(person: Person) {
    setBusy(true);
    try {
      await api('/finance/cnss/lines/reopen', {
        method: 'POST',
        body: JSON.stringify({ personKind: person.personKind, personId: person.personId, year, month }),
      });
      await load(personKey(person));
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  async function removeLine(person: Person) {
    const name = `${person.firstName} ${person.lastName}`;
    if (!(await appConfirm(t('cnss.removeConfirm', { name })))) return;
    setBusy(true);
    try {
      await api('/finance/cnss/lines', {
        method: 'DELETE',
        body: JSON.stringify({ personKind: person.personKind, personId: person.personId, year, month }),
      });
      await load(personKey(person));
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  async function validateMonth() {
    const targets = items.filter((person) => {
      if (person.line?.validated) return false;
      const draft = drafts[personKey(person)] || draftFrom(person);
      return amount(draft.cnss) > 0 || amount(draft.igr) > 0;
    });
    const skipped = items.filter((person) => person.due && !person.line?.validated && !targets.includes(person)).length;
    if (targets.length === 0) {
      await appAlert(t('cnss.nothingToValidate'));
      return;
    }
    setBusy(true);
    try {
      for (const person of targets) {
        await api('/finance/cnss/lines', {
          method: 'POST',
          body: JSON.stringify(lineBody(person, true)),
        });
      }
      await load();
      if (skipped > 0) await appAlert(t('cnss.monthSkipped', { count: skipped }));
    } catch (err) {
      await load();
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  function scopeLabel(person: Person) {
    if (person.scope === 'staff') return t('nav.internalTeam');
    if (person.scope === 'chauffeur') return t('nav.drivers');
    return t('nav.workforce');
  }

  function printList() {
    const monthLabel = t(`months.${MONTH_KEYS[month - 1]}`);
    printRows({
      title: `${t('nav.cnss')} — ${monthLabel} ${year}`,
      rows: items,
      extraHtml: (rows) => {
        const cnss = rows.reduce((sum, person) => sum + Number(person.line?.cnssAmount || 0), 0);
        const igr = rows.reduce((sum, person) => sum + Number(person.line?.igrAmount || 0), 0);
        return `<p class="print-count"><strong>Total CNSS :</strong> ${formatMad(cnss)} &nbsp; <strong>Total IGR :</strong> ${formatMad(igr)} &nbsp; <strong>Total :</strong> ${formatMad(cnss + igr)}</p>`;
      },
      columns: [
        { label: t('columns.name'), value: (person) => `${person.firstName} ${person.lastName}` },
        { label: t('fields.phone1'), value: (person) => person.phone1 || '', optional: true },
        { label: t('fields.phone2'), value: (person) => person.phone2 || '', optional: true },
        { label: t('columns.type'), value: (person) => scopeLabel(person) },
        { label: t('fields.cnssNumber'), value: (person) => person.cnssNumber || '' },
        { label: t('fields.paymentMode'), value: (person) => person.line?.paymentMode || '' },
        {
          label: 'CNSS',
          align: 'right',
          value: (person) => formatMad(person.line?.cnssAmount || 0),
          total: (rows) => formatMad(rows.reduce((sum, person) => sum + Number(person.line?.cnssAmount || 0), 0)),
        },
        {
          label: 'IGR',
          align: 'right',
          value: (person) => formatMad(person.line?.igrAmount || 0),
          total: (rows) => formatMad(rows.reduce((sum, person) => sum + Number(person.line?.igrAmount || 0), 0)),
        },
        { label: t('columns.status'), value: (person) => (person.line?.validated ? t('pointageMgmt.validated') : person.line ? t('pointageMgmt.draft') : '') },
      ],
    });
  }

  const cellClass = (locked: boolean, width = 'w-24') => `${width} rounded-lg border px-2 py-1 text-[11px] ${
    locked ? 'border-gic-border/60 bg-[#f5f5f7] text-gic-muted cursor-not-allowed' : 'border-gic-border bg-white'
  }`;

  return (
    <div>
      <PageHeader
        mac
        title={t('nav.cnss')}
        subtitle={t('cnss.subtitle')}
        actions={(
          <div className="mac-action-group">
            <Btn icon={CheckCircle} onClick={validateMonth} disabled={busy || items.length === 0}>{t('cnss.validateMonth')}</Btn>
            <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={printList} />
          </div>
        )}
      />

      {error && <p className="mb-3 text-[12px] text-red-600">{error}</p>}

      <div className="mac-kpi-grid mac-kpi-grid-5 mb-4">
        <KpiCard title={t('cnss.declared')} value={board?.people ?? 0} icon={BadgeCheck} tone="violet" />
        <KpiCard title={t('cnss.dueThisMonth')} value={board?.monthlyPeople ?? 0} icon={BadgeCheck} tone="emerald" />
        <KpiCard title={t('cnss.validatedCnss')} value={formatMad(board?.totals.cnss || 0)} icon={BadgeCheck} tone="coral" compact />
        <KpiCard title={t('cnss.validatedIgr')} value={formatMad(board?.totals.igr || 0)} icon={BadgeCheck} tone="amber" compact />
        <KpiCard title={`${t('cnss.yearTotal')} ${year}`} value={formatMad(board?.yearTotals.total || 0)} icon={BadgeCheck} tone="violet" compact />
      </div>

      <Card className="mb-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <button type="button" className="mac-action-btn mac-action-btn-gray" onClick={() => setYear((value) => value - 1)} aria-label={t('common.back')}>
            <ChevronLeft size={16} />
          </button>
          <div className="text-center">
            <p className="text-sm font-semibold">{year}</p>
            <p className="text-[11px] text-gic-muted">{t('cnss.unpaidMonths')} : {unpaidMonths}</p>
          </div>
          <button type="button" className="mac-action-btn mac-action-btn-gray" onClick={() => setYear((value) => value + 1)} aria-label={t('common.next')}>
            <ChevronRight size={16} />
          </button>
        </div>
        <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2">
          {(board?.months || MONTH_KEYS.map((_, index) => ({ month: index + 1, people: 0, paid: 0, unpaid: 0, elapsed: false }))).map((card) => {
            const selected = card.month === month;
            const elapsed = card.elapsed !== false;
            const full = elapsed && card.people > 0 && card.unpaid === 0;
            const partial = elapsed && card.paid > 0 && card.unpaid > 0;
            const late = elapsed && card.unpaid > 0;
            const tone = full
              ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
              : partial
                ? 'border-amber-300 bg-amber-50 text-amber-900'
                : late
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : 'border-gic-border bg-white text-gic-text';
            return (
              <button
                key={card.month}
                type="button"
                onClick={() => setMonth(card.month)}
                className={`rounded-xl border px-2 py-2 text-left ${tone} ${selected ? 'ring-2 ring-gic-violet' : ''}`}
              >
                <span className="block text-[12px] font-semibold">{t(`months.${MONTH_KEYS[card.month - 1]}`)}</span>
                <span className="block text-[10px] mt-0.5">
                  {t('cnss.paidCount', { paid: card.paid, total: card.people })}
                </span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-2">
          <MacToolbarTabs
            scopeLabel={t('columns.type')}
            scopeTabs={[
              { id: 'all', label: t('common.all') },
              { id: 'main_oeuvre', label: t('nav.workforce') },
              { id: 'chauffeur', label: t('nav.drivers') },
              { id: 'staff', label: t('nav.internalTeam') },
            ]}
            scope={scope}
            onScopeChange={(id) => setScope(id as Scope)}
          />
          <MacSearch value={q} onChange={setQ} placeholder={t('cnss.search')} className="ml-auto min-w-[220px]" />
        </div>
      </Card>

      <Card>
        {loading && !board ? (
          <p className="text-[12px] text-gic-muted py-6 text-center">{t('common.loading')}</p>
        ) : items.length === 0 ? (
          <EmptyState title={board && board.people === 0 ? t('cnss.empty') : t('cnss.noMatch')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <Th mac>{t('columns.name')}</Th>
                <Th mac>{t('columns.type')}</Th>
                <Th mac>{t('fields.cnssNumber')}</Th>
                <Th mac>{t('fields.paymentMode')}</Th>
                <Th mac>CNSS</Th>
                <Th mac>IGR</Th>
                <Th mac>{t('cnss.remark')}</Th>
                <Th mac>{t('columns.status')}</Th>
                <Th mac>{t('common.actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((person) => {
                const key = personKey(person);
                const draft = drafts[key] || draftFrom(person);
                const locked = !!person.line?.validated;
                const fromPrevious = !person.line && !!person.suggestion && (!!person.suggestion.cnssAmount || !!person.suggestion.igrAmount);
                return (
                  <tr key={key}>
                    <Td mac>
                      <Link to={personPath(person)} className="font-medium hover:underline">
                        {person.firstName} {person.lastName}
                      </Link>
                      {!person.active && <span className="mt-0.5 block text-[10px] text-gic-muted">{t('status.inactive')}</span>}
                    </Td>
                    <Td mac>{scopeLabel(person)}</Td>
                    <Td mac>{person.cnssNumber || '—'}</Td>
                    <Td mac>
                      <MacSelect
                        className="w-[140px]"
                        disabled={locked}
                        value={draft.mode}
                        onChange={(mode) => patchDraft(person, { mode })}
                        options={[
                          { value: 'virement', label: t('fields.modeTransfer') },
                          { value: 'versement', label: t('fields.modeVersement') },
                          { value: 'cheque', label: t('fields.modeCheck') },
                          { value: 'especes', label: t('fields.modeCash') },
                        ]}
                      />
                    </Td>
                    <Td mac>
                      <input
                        className={cellClass(locked)}
                        type="number"
                        min={0}
                        step="0.01"
                        readOnly={locked}
                        title={fromPrevious ? t('cnss.fromPrevious') : undefined}
                        value={draft.cnss}
                        onChange={(event) => patchDraft(person, { cnss: event.target.value })}
                      />
                      {fromPrevious && <span className="mt-0.5 block text-[10px] text-gic-muted">{t('cnss.fromPrevious')}</span>}
                    </Td>
                    <Td mac>
                      <input
                        className={cellClass(locked)}
                        type="number"
                        min={0}
                        step="0.01"
                        readOnly={locked}
                        value={draft.igr}
                        onChange={(event) => patchDraft(person, { igr: event.target.value })}
                      />
                    </Td>
                    <Td mac>
                      <input
                        className={`${cellClass(locked)} w-36`}
                        readOnly={locked}
                        value={draft.remark}
                        onChange={(event) => patchDraft(person, { remark: event.target.value })}
                      />
                    </Td>
                    <Td mac>
                      {locked ? (
                        <StatusPill status="validé" quiet />
                      ) : person.line ? (
                        <StatusPill status="brouillon" quiet />
                      ) : (
                        <span className="text-[11px] text-gic-muted">—</span>
                      )}
                    </Td>
                    <Td mac className="mac-td-actions">
                      <div className="mac-actions">
                        {!locked && dirty(person) && (
                          <MacActionBtn icon={Save} tone="blue" title={t('common.save')} disabled={busy} onClick={() => savePerson(person, false)} />
                        )}
                        {!locked && (
                          <MacActionBtn icon={CheckCircle} tone="green" title={t('actions.validate')} disabled={busy} onClick={() => savePerson(person, true)} />
                        )}
                        {locked && (
                          <MacActionBtn icon={Lock} tone="orange" title={t('actions.editInList')} disabled={busy} onClick={() => reopen(person)} />
                        )}
                        {person.line && !locked && (
                          <MacActionBtn icon={Trash2} tone="red" title={t('common.remove')} disabled={busy} onClick={() => removeLine(person)} />
                        )}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
