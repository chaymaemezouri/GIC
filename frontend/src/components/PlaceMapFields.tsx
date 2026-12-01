import { ExternalLink, MapPin } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { googleMapsUrl, topoxUrl } from '../lib/placeMaps';
import { Input } from './ui';

function OpenMapLinks({
  maps,
  topox,
  coordX,
  coordY,
}: {
  maps: string;
  topox: string;
  coordX?: string | null;
  coordY?: string | null;
}) {
  const { t } = useI18n();
  if (!maps && !topox && !coordX && !coordY) return null;
  return (
    <div className="space-y-1">
      {(coordX || coordY) ? (
        <p className="text-[11px] text-gic-muted">{t('fields.coordinates')} : {coordX || '—'} / {coordY || '—'}</p>
      ) : null}
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {maps ? (
          <a href={maps} target="_blank" rel="noreferrer" className="text-[11px] text-[#007aff] hover:underline inline-flex items-center gap-1">
            <MapPin size={12} /> {t('fields.openInMaps')} <ExternalLink size={10} />
          </a>
        ) : null}
        {topox ? (
          <a href={topox} target="_blank" rel="noreferrer" className="text-[11px] text-[#007aff] hover:underline inline-flex items-center gap-1">
            <MapPin size={12} /> {t('fields.openInTopox')} <ExternalLink size={10} />
          </a>
        ) : null}
      </div>
    </div>
  );
}

export function PlaceMapFields({
  coordX,
  coordY,
  onChange,
  address,
  city,
  name,
}: {
  coordX: string;
  coordY: string;
  onChange: (next: { coordX: string; coordY: string }) => void;
  address?: string;
  city?: string;
  name?: string;
}) {
  const { t } = useI18n();
  const maps = googleMapsUrl({ address, city, name, coordX, coordY });
  const topox = topoxUrl(coordX, coordY);
  return (
    <div className="sm:col-span-2 space-y-2">
      <p className="text-[11px] font-semibold text-gic-violet uppercase tracking-wide">{t('fields.coordinates')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label={t('fields.coordX')} value={coordX} inputMode="decimal" placeholder="500000" onChange={(e) => onChange({ coordX: e.target.value, coordY })} />
        <Input label={t('fields.coordY')} value={coordY} inputMode="decimal" placeholder="300000" onChange={(e) => onChange({ coordX, coordY: e.target.value })} />
      </div>
      <p className="text-[10px] text-gic-muted">{t('fields.coordHint')}</p>
      <OpenMapLinks maps={maps} topox={topox} coordX={coordX} coordY={coordY} />
    </div>
  );
}

export function PlaceMapLinks({
  coordX,
  coordY,
  address,
  city,
  name,
}: {
  coordX?: string | null;
  coordY?: string | null;
  address?: string | null;
  city?: string | null;
  name?: string | null;
}) {
  const maps = googleMapsUrl({ address, city, name, coordX, coordY });
  const topox = topoxUrl(coordX, coordY);
  if (!maps && !topox && !coordX && !coordY) return null;
  return (
    <div className="mt-1">
      <OpenMapLinks maps={maps} topox={topox} coordX={coordX} coordY={coordY} />
    </div>
  );
}
