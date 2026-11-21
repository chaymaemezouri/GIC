import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { api } from '../lib/api';
import { useI18n } from '../i18n/I18nContext';

type Hit = { type: string; id: string; label: string; path: string };

export default function GlobalSearch() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    const id = setTimeout(() => {
      api<{ results: Hit[] }>(`/search?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.results || []))
        .catch(() => setHits([]))
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(id);
  }, [q]);

  const ready = q.trim().length >= 2;

  function typeLabel(type: string) {
    const key = `common.searchType.${type}`;
    const label = t(key);
    return label === key ? type : label;
  }

  return (
    <div className="relative w-full max-w-lg">
      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gic-muted" />
      <input
        className="w-full rounded-lg border border-black/10 bg-white pl-8 pr-3 py-1.5 text-[12px] outline-none focus:border-gic-violet"
        placeholder={t('common.searchEverywhere')}
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && ready && (
        <div className="absolute z-[120] mt-1 w-full min-w-80 rounded-xl border border-black/10 bg-white shadow-lg py-1 max-h-[70vh] overflow-auto">
          {loading && hits.length === 0 ? (
            <p className="px-3 py-2 text-[12px] text-gic-muted">{t('common.loading')}</p>
          ) : hits.length === 0 ? (
            <p className="px-3 py-2 text-[12px] text-gic-muted">{t('common.searchEmpty')}</p>
          ) : hits.map((h) => (
            <button
              key={`${h.type}-${h.id}-${h.path}`}
              type="button"
              className="block w-full text-left px-3 py-2 hover:bg-black/[0.04]"
              onMouseDown={() => { navigate(h.path); setQ(''); setOpen(false); }}
            >
              <span className="block text-[12px] font-medium truncate">{h.label}</span>
              <span className="block text-[10px] text-gic-muted">{typeLabel(h.type)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
