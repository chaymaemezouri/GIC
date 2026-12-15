import { useEffect, useMemo, useState } from 'react';
import { Bell, Check, ChevronLeft, ChevronRight, Pencil, Plus, Printer, Trash2, X } from 'lucide-react';
import { api, fetchClientList, formatDate, formatDateTime } from '../lib/api';
import { appAlert, appConfirm } from '../lib/dialog';
import { personChoice } from '../lib/filterChoice';
import { localeOf, useI18n } from '../i18n/I18nContext';
import { printTable } from '../lib/printBlocks';
import { requestPrintChoice } from '../components/PrintChoiceModal';
import {
  Btn, Card, Input, MacActionBtn, MacSearch, MacSelect, Modal, PageHeader, Select, Textarea,
} from '../components/ui';

type Appointment = {
  id: string;
  title: string;
  startsAt: string;
  endsAt?: string | null;
  status?: 'planifie' | 'effectue' | 'annule' | string | null;
  clientId?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  channel: 'email' | 'whatsapp';
  notify: boolean;
  remindBeforeMinutes: number;
  place?: string | null;
  note?: string | null;
  reminderSentAt?: string | null;
  reminderStatus?: string | null;
};

type FormState = {
  title: string;
  date: string;
  time: string;
  endTime: string;
  status: 'planifie' | 'effectue' | 'annule';
  clientId: string;
  repeatWeeks: string;
  contactName: string;
  phone: string;
  email: string;
  channel: 'email' | 'whatsapp';
  notify: boolean;
  remindBeforeMinutes: string;
  place: string;
  note: string;
};

const emptyForm = (): FormState => ({
  title: '',
  date: '',
  time: '',
  endTime: '',
  status: 'planifie',
  clientId: '',
  repeatWeeks: '1',
  contactName: '',
  phone: '',
  email: '',
  channel: 'email',
  notify: false,
  remindBeforeMinutes: '60',
  place: '',
  note: '',
});

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

function dayKey(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function splitWhen(iso: string) {
  const date = new Date(iso);
  return {
    date: dayKey(date),
    time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}`,
  };
}

function monthGrid(year: number, month: number) {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  const cells: Date[] = [];
  for (let i = 0; i < 42; i += 1) {
    const day = new Date(start);
    day.setDate(start.getDate() + i);
    cells.push(day);
  }
  if (cells[35].getMonth() !== month) cells.splice(35);
  return cells;
}

function mondayOf(key: string) {
  const date = new Date(`${key}T12:00:00`);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return date;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function pillClass(row: Appointment) {
  return `rdv-pill${row.status === 'effectue' ? ' is-done' : ''}${row.status === 'annule' ? ' is-cancel' : ''}${row.notify && row.status !== 'annule' ? ' is-notify' : ''}${row.channel === 'whatsapp' ? ' is-whatsapp' : ''}`;
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] uppercase text-gic-muted">{label}</p>
      <p className="mt-0.5 text-[13px] font-medium">{value}</p>
    </div>
  );
}

function clockLabel(row: Appointment) {
  const start = splitWhen(row.startsAt).time;
  const end = row.endsAt ? splitWhen(row.endsAt).time : '';
  return end ? `${start}–${end}` : start;
}

export default function RendezVousPage() {
  const { t, lang } = useI18n();
  const today = new Date();
  const todayKey = dayKey(today);
  const [cursor, setCursor] = useState({ y: today.getFullYear(), m: today.getMonth() });
  const [selectedKey, setSelectedKey] = useState(todayKey);
  const [view, setView] = useState<'month' | 'week' | 'day'>('month');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [clients, setClients] = useState<Array<{ id: string; reference?: string | null; firstName?: string | null; lastName?: string | null; phone1?: string | null; phone2?: string | null; email?: string | null; identityNumber?: string | null }>>([]);
  const [rows, setRows] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  function load() {
    setLoading(true);
    api<Appointment[]>('/documents/appointments')
      .then((list) => setRows(Array.isArray(list) ? list : []))
      .catch(() => setRows([]))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);
  useEffect(() => {
    fetchClientList<typeof clients[number]>({ sort: 'name' }).then(setClients).catch(() => setClients([]));
  }, []);

  function openCreate(date = selectedKey) {
    setEditId(null);
    setForm({ ...emptyForm(), date });
    setError('');
    setOpen(true);
  }

  function openView(row: Appointment) {
    setSelectedKey(dayKey(new Date(row.startsAt)));
    setViewId(row.id);
  }

  function openEdit(row: Appointment) {
    const when = splitWhen(row.startsAt);
    setEditId(row.id);
    setForm({
      title: row.title,
      date: when.date,
      time: when.time,
      endTime: row.endsAt ? splitWhen(row.endsAt).time : '',
      status: row.status === 'effectue' || row.status === 'annule' ? row.status : 'planifie',
      clientId: row.clientId || '',
      repeatWeeks: '1',
      contactName: row.contactName || '',
      phone: row.phone || '',
      email: row.email || '',
      channel: row.channel === 'whatsapp' ? 'whatsapp' : 'email',
      notify: !!row.notify,
      remindBeforeMinutes: String(row.remindBeforeMinutes || 60),
      place: row.place || '',
      note: row.note || '',
    });
    setError('');
    setOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const body = {
      ...form,
      notify: form.notify,
      remindBeforeMinutes: Number(form.remindBeforeMinutes),
      repeatWeeks: editId ? 1 : Number(form.repeatWeeks),
    };
    try {
      if (editId) {
        await api(`/documents/appointments/${editId}`, { method: 'PUT', body: JSON.stringify(body) });
      } else {
        await api('/documents/appointments', { method: 'POST', body: JSON.stringify(body) });
      }
      setOpen(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSaving(false);
    }
  }

  async function remove(row: Appointment) {
    if (!await appConfirm(t('appointments.deleteConfirm', { name: row.title }))) return;
    try {
      await api(`/documents/appointments/${row.id}`, { method: 'DELETE' });
      if (viewId === row.id) setViewId(null);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function setStatus(row: Appointment, status: 'effectue' | 'annule' | 'planifie') {
    const when = splitWhen(row.startsAt);
    try {
      await api(`/documents/appointments/${row.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: row.title,
          date: when.date,
          time: when.time,
          endTime: row.endsAt ? splitWhen(row.endsAt).time : '',
          status,
          clientId: row.clientId || '',
          contactName: row.contactName || '',
          phone: row.phone || '',
          email: row.email || '',
          place: row.place || '',
          note: row.note || '',
          channel: row.channel,
          notify: row.notify,
          remindBeforeMinutes: row.remindBeforeMinutes || 60,
        }),
      });
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function reminderLabel(row: Appointment) {
    if (!row.notify) return '—';
    if (row.reminderStatus === 'envoye') return t('appointments.sent');
    if (row.reminderStatus === 'simule') return t('appointments.simulated');
    if (row.reminderStatus === 'echec') return t('appointments.failed');
    return t('appointments.pending');
  }

  const locale = localeOf(lang);
  const monthTitle = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(new Date(cursor.y, cursor.m, 1));
  const weekdays = useMemo(() => {
    const monday = new Date(2026, 0, 5);
    return Array.from({ length: 7 }, (_, i) => {
      const day = new Date(monday);
      day.setDate(monday.getDate() + i);
      return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(day).replace('.', '');
    });
  }, [locale]);
  const clientName = (id?: string | null) => {
    const client = clients.find((item) => item.id === id);
    return client ? `${client.firstName || ''} ${client.lastName || ''}`.trim() : '';
  };
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (statusFilter && (row.status || 'planifie') !== statusFilter) return false;
      if (!needle) return true;
      const blob = [row.title, row.contactName, row.place, row.phone, row.email, clientName(row.clientId)].join(' ').toLowerCase();
      return blob.includes(needle);
    });
  }, [rows, query, statusFilter, clients]);
  const cells = view === 'week'
    ? Array.from({ length: 7 }, (_, i) => addDays(mondayOf(selectedKey), i))
    : view === 'day'
      ? [new Date(`${selectedKey}T12:00:00`)]
      : monthGrid(cursor.y, cursor.m);
  const byDay = useMemo(() => {
    const map = new Map<string, Appointment[]>();
    for (const row of filtered) {
      const key = dayKey(new Date(row.startsAt));
      const list = map.get(key) || [];
      list.push(row);
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => +new Date(a.startsAt) - +new Date(b.startsAt));
    }
    return map;
  }, [filtered]);
  const selectedDate = new Date(`${selectedKey}T12:00:00`);
  const selectedLabel = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(selectedDate);
  const selectedRows = byDay.get(selectedKey) || [];
  const viewed = rows.find((row) => row.id === viewId) || null;

  function remindDelay(minutes: number) {
    if (minutes === 15) return t('appointments.before15');
    if (minutes === 30) return t('appointments.before30');
    if (minutes === 60) return t('appointments.before60');
    if (minutes === 1440) return t('appointments.beforeDay');
    if (minutes === 2880) return t('appointments.beforeTwoDays');
    return `${minutes} min`;
  }

  function shift(delta: number) {
    if (view === 'month') {
      setCursor((current) => {
        const next = new Date(current.y, current.m + delta, 1);
        return { y: next.getFullYear(), m: next.getMonth() };
      });
      return;
    }
    const next = addDays(new Date(`${selectedKey}T12:00:00`), delta * (view === 'week' ? 7 : 1));
    setSelectedKey(dayKey(next));
    setCursor({ y: next.getFullYear(), m: next.getMonth() });
  }

  const rangeTitle = view === 'day'
    ? selectedLabel
    : view === 'week'
      ? `${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(cells[0])} – ${new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(cells[6])}`
      : monthTitle;

  const kpis = useMemo(() => {
    const start = mondayOf(todayKey);
    const end = addDays(start, 7).getTime();
    let todayCount = 0;
    let weekCount = 0;
    let toNotify = 0;
    for (const row of rows) {
      if (row.status === 'annule') continue;
      const when = new Date(row.startsAt).getTime();
      if (dayKey(new Date(row.startsAt)) === todayKey) todayCount += 1;
      if (when >= start.getTime() && when < end) weekCount += 1;
      if (row.notify && !row.reminderSentAt && when >= Date.now()) toNotify += 1;
    }
    return { todayCount, weekCount, toNotify };
  }, [rows, todayKey]);

  function printAgenda() {
    const keys = new Set(cells.map((day) => dayKey(day)));
    const printed = filtered.filter((row) => keys.has(dayKey(new Date(row.startsAt))));
    requestPrintChoice({
      title: t('appointments.title'),
      subtitle: rangeTitle,
      sections: [{
        id: 'agenda',
        label: t('appointments.title'),
        html: printTable(
          [t('appointments.when'), t('appointments.subject'), t('appointments.contact'), t('appointments.place'), t('appointments.status'), t('appointments.channel')],
          printed.map((row) => [
            formatDateTime(row.startsAt),
            row.title,
            row.contactName || clientName(row.clientId),
            row.place,
            t(`appointments.status_${row.status || 'planifie'}`),
            row.channel === 'whatsapp' ? 'WhatsApp' : t('appointments.email'),
          ]),
          t('appointments.empty'),
        ),
      }],
    });
  }

  const overlapTitles = useMemo(() => {
    if (!form.date || !form.time) return [];
    const start = new Date(`${form.date}T${form.time}:00`).getTime();
    if (Number.isNaN(start)) return [];
    const end = form.endTime ? new Date(`${form.date}T${form.endTime}:00`).getTime() : start + 60 * 60_000;
    return rows.filter((row) => {
      if (row.id === editId || row.status === 'annule') return false;
      if (dayKey(new Date(row.startsAt)) !== form.date) return false;
      const otherStart = new Date(row.startsAt).getTime();
      const otherEnd = row.endsAt ? new Date(row.endsAt).getTime() : otherStart + 60 * 60_000;
      return start < otherEnd && end > otherStart;
    }).map((row) => row.title);
  }, [form.date, form.time, form.endTime, rows, editId]);

  return (
    <div className="space-y-0">
      <PageHeader
        mac
        title={t('appointments.title')}
        actions={(
          <>
            <Btn variant="secondary" icon={Printer} onClick={printAgenda}>{t('common.print')}</Btn>
            <Btn icon={Plus} onClick={() => openCreate(selectedKey)}>{t('appointments.add')}</Btn>
          </>
        )}
      />
      <div className="rdv-stats">
        <div className="rdv-stat">
          <strong>{kpis.todayCount}</strong>
          <span>{t('appointments.kpiToday')}</span>
        </div>
        <div className="rdv-stat is-week">
          <strong>{kpis.weekCount}</strong>
          <span>{t('appointments.kpiWeek')}</span>
        </div>
        <div className="rdv-stat is-notify">
          <strong>{kpis.toNotify}</strong>
          <span>{t('appointments.kpiNotify')}</span>
        </div>
      </div>
      <div className="rdv-layout">
        <Card padding={false}>
          <div className="rdv-cal-toolbar">
            <div className="rdv-cal-nav">
              <button type="button" className="rdv-cal-arrow" aria-label={t('common.prevMonth')} onClick={() => shift(-1)}>
                <ChevronLeft size={16} />
              </button>
              <h2 className="rdv-cal-title">{rangeTitle}</h2>
              <button type="button" className="rdv-cal-arrow" aria-label={t('common.nextMonth')} onClick={() => shift(1)}>
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="rdv-cal-tools">
              <div className="rdv-view" role="group" aria-label={t('appointments.view')}>
                {(['month', 'week', 'day'] as const).map((id) => (
                  <button key={id} type="button" className={view === id ? 'is-on' : ''} onClick={() => setView(id)}>{t(`appointments.view_${id}`)}</button>
                ))}
              </div>
              <button
                type="button"
                className="rdv-cal-today"
                onClick={() => {
                  setCursor({ y: today.getFullYear(), m: today.getMonth() });
                  setSelectedKey(todayKey);
                }}
              >
                {t('appointments.today')}
              </button>
            </div>
          </div>
          <div className="rdv-filters">
            <MacSearch value={query} onChange={setQuery} placeholder={t('appointments.search')} />
            <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label={t('appointments.status')}>
              <option value="">{t('appointments.allStatuses')}</option>
              <option value="planifie">{t('appointments.status_planifie')}</option>
              <option value="effectue">{t('appointments.status_effectue')}</option>
              <option value="annule">{t('appointments.status_annule')}</option>
            </Select>
          </div>
          {loading ? (
            <p className="p-6 text-center text-[12px] text-gic-muted">{t('common.loading')}</p>
          ) : (
            <div className={`rdv-cal${view === 'week' ? ' is-week' : ''}${view === 'day' ? ' is-day' : ''}`} role="grid" aria-label={rangeTitle}>
              <div className="rdv-cal-week" role="row">
                {weekdays.map((label) => (
                  <div key={label} className="rdv-cal-weekday" role="columnheader">{label}</div>
                ))}
              </div>
              <div className="rdv-cal-days">
                {cells.map((day) => {
                  const key = dayKey(day);
                  const items = byDay.get(key) || [];
                  const outside = view === 'month' && day.getMonth() !== cursor.m;
                  const shown = items.slice(0, view === 'month' ? 3 : 8);
                  return (
                    <div
                      key={key}
                      role="gridcell"
                      className={`rdv-day${outside ? ' is-outside' : ''}${key === todayKey ? ' is-today' : ''}${key === selectedKey ? ' is-selected' : ''}`}
                      onClick={() => setSelectedKey(key)}
                    >
                      <div className="rdv-day-head">
                        <span className="rdv-day-num">{day.getDate()}</span>
                        <button
                          type="button"
                          className="rdv-day-add"
                          aria-label={t('appointments.add')}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedKey(key);
                            openCreate(key);
                          }}
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                      <div className="rdv-day-items">
                        {shown.map((row) => (
                          <button
                            key={row.id}
                            type="button"
                            className={pillClass(row)}
                            title={row.title}
                            onClick={(e) => {
                              e.stopPropagation();
                              openView(row);
                            }}
                          >
                            <span>{clockLabel(row)}</span>
                            {row.title}
                          </button>
                        ))}
                        {items.length > shown.length && (
                          <span className="rdv-more">{t('appointments.more', { count: items.length - shown.length })}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>
        <Card>
          <div className="rdv-agenda-head">
            <div>
              <p className="rdv-agenda-kicker">{t('appointments.title')}</p>
              <h3 className="rdv-agenda-title">{selectedLabel}</h3>
            </div>
            <Btn size="sm" icon={Plus} onClick={() => openCreate(selectedKey)}>{t('common.add')}</Btn>
          </div>
          {selectedRows.length === 0 ? (
            <p className="rdv-agenda-empty">{t('appointments.dayEmpty')}</p>
          ) : (
            <div className="rdv-agenda-list">
              {selectedRows.map((row) => (
                <article key={row.id} className="rdv-agenda-item">
                  <div className="rdv-agenda-time">{clockLabel(row)}</div>
                  <button type="button" className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left" onClick={() => openView(row)}>
                    <p className="rdv-agenda-name">{row.title}</p>
                    <p className="rdv-agenda-meta">
                      {[clientName(row.clientId) || row.contactName, row.place, t(`appointments.status_${row.status || 'planifie'}`)].filter(Boolean).join(' · ')}
                    </p>
                    <p className="rdv-agenda-meta">
                      {row.notify ? <Bell size={11} className="inline mr-1" /> : null}
                      {reminderLabel(row)}
                      {row.reminderSentAt ? ` · ${formatDateTime(row.reminderSentAt)}` : ''}
                    </p>
                  </button>
                  <div className="mac-actions">
                    {row.status !== 'effectue' && <MacActionBtn icon={Check} tone="green" title={t('appointments.markDone')} onClick={() => { void setStatus(row, 'effectue'); }} />}
                    {row.status !== 'annule' && <MacActionBtn icon={X} tone="gray" title={t('appointments.markCancelled')} onClick={() => { void setStatus(row, 'annule'); }} />}
                    <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => openEdit(row)} />
                    <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => { void remove(row); }} />
                  </div>
                </article>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Modal
        open={!!viewed}
        size="lg"
        title={viewed?.title || t('tabs.generalView')}
        onClose={() => setViewId(null)}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setViewId(null)}>{t('common.close')}</Btn>
            {viewed && (
              <Btn onClick={() => { const row = viewed; setViewId(null); openEdit(row); }}>{t('common.edit')}</Btn>
            )}
          </>
        )}
      >
        {viewed && (
          <div className="space-y-4">
            <section>
              <p className="mb-2 text-[10px] uppercase tracking-wide text-gic-muted">{t('tabs.generalView')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Info label={t('appointments.subject')} value={viewed.title} />
                <Info label={t('appointments.status')} value={t(`appointments.status_${viewed.status || 'planifie'}`)} />
                <Info label={t('columns.date')} value={formatDate(viewed.startsAt)} />
                <Info label={t('appointments.time')} value={clockLabel(viewed)} />
                <Info label={t('appointments.place')} value={viewed.place || '—'} />
                <Info label={t('appointments.client')} value={clientName(viewed.clientId) || '—'} />
              </div>
            </section>
            <section>
              <p className="mb-2 text-[10px] uppercase tracking-wide text-gic-muted">{t('tabs.infos')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Info label={t('appointments.contact')} value={viewed.contactName || '—'} />
                <Info label={t('fields.phone')} value={viewed.phone || '—'} />
                <Info label={t('fields.email')} value={viewed.email || '—'} />
                <Info label={t('appointments.channel')} value={viewed.notify ? (viewed.channel === 'whatsapp' ? 'WhatsApp' : t('appointments.email')) : '—'} />
                <Info label={t('appointments.reminder')} value={viewed.notify ? `${reminderLabel(viewed)} · ${remindDelay(viewed.remindBeforeMinutes || 60)}` : '—'} />
                <Info label={t('appointments.sent')} value={viewed.reminderSentAt ? formatDateTime(viewed.reminderSentAt) : '—'} />
                <div className="sm:col-span-2">
                  <Info label={t('fields.remark')} value={viewed.note || '—'} />
                </div>
              </div>
            </section>
          </div>
        )}
      </Modal>

      <Modal
        open={open}
        title={editId ? t('appointments.edit') : t('appointments.add')}
        onClose={() => setOpen(false)}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="appointment-form" type="submit" disabled={saving}>{t('common.save')}</Btn>
          </>
        )}
      >
        <form id="appointment-form" className="grid gap-3 sm:grid-cols-2" onSubmit={save}>
          <div className="sm:col-span-2">
            <Input label={`${t('appointments.subject')} *`} required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </div>
          <Input label={`${t('columns.date')} *`} type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <Input label={`${t('appointments.time')} *`} type="time" required value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
          <Input label={t('appointments.endTime')} type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
          <Select label={t('appointments.status')} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value === 'effectue' || e.target.value === 'annule' ? e.target.value : 'planifie' })}>
            <option value="planifie">{t('appointments.status_planifie')}</option>
            <option value="effectue">{t('appointments.status_effectue')}</option>
            <option value="annule">{t('appointments.status_annule')}</option>
          </Select>
          <div className="sm:col-span-2">
            <MacSelect
              searchable
              label={t('appointments.client')}
              value={form.clientId}
              onChange={(clientId) => {
                const client = clients.find((item) => item.id === clientId);
                setForm({
                  ...form,
                  clientId,
                  contactName: client ? `${client.firstName || ''} ${client.lastName || ''}`.trim() : form.contactName,
                  phone: client?.phone1 || form.phone,
                  email: client?.email || form.email,
                });
              }}
              options={[{ value: '', label: '—' }, ...clients.map(personChoice)]}
            />
          </div>
          {overlapTitles.length > 0 && (
            <p className="sm:col-span-2 text-[11px] text-gic-amber">{t('appointments.overlap', { names: overlapTitles.join(', ') })}</p>
          )}
          <Input label={t('appointments.contact')} value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
          <Input label={t('appointments.place')} value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value })} />
          <Input label={t('fields.phone')} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <Input label={t('fields.email')} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <label className="sm:col-span-2 flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={form.notify} onChange={(e) => setForm({ ...form, notify: e.target.checked })} />
            {t('appointments.toNotify')}
          </label>
          {!editId && (
            <Select label={t('appointments.repeat')} value={form.repeatWeeks} onChange={(e) => setForm({ ...form, repeatWeeks: e.target.value })}>
              <option value="1">{t('appointments.repeat1')}</option>
              <option value="2">{t('appointments.repeat2')}</option>
              <option value="4">{t('appointments.repeat4')}</option>
              <option value="8">{t('appointments.repeat8')}</option>
            </Select>
          )}
          {form.notify && (
            <>
              <Select label={t('appointments.channel')} value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value === 'whatsapp' ? 'whatsapp' : 'email' })}>
                <option value="email">{t('appointments.email')}</option>
                <option value="whatsapp">WhatsApp</option>
              </Select>
              <Select label={t('appointments.before')} value={form.remindBeforeMinutes} onChange={(e) => setForm({ ...form, remindBeforeMinutes: e.target.value })}>
                <option value="15">{t('appointments.before15')}</option>
                <option value="30">{t('appointments.before30')}</option>
                <option value="60">{t('appointments.before60')}</option>
                <option value="1440">{t('appointments.beforeDay')}</option>
                <option value="2880">{t('appointments.beforeTwoDays')}</option>
              </Select>
              <p className="sm:col-span-2 text-[11px] text-gic-muted">{t('appointments.notifyHint')}</p>
            </>
          )}
          <div className="sm:col-span-2">
            <Textarea label={t('fields.remark')} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </div>
          {error && <p className="sm:col-span-2 text-[11px] text-gic-coral">{error}</p>}
        </form>
      </Modal>
    </div>
  );
}
