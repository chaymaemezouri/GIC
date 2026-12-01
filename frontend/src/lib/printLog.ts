import { api } from './api';

export type PrintTarget = { entity: string; id: string };

export function recordPrint(title: string, targets: PrintTarget[]) {
  const seen = new Set<string>();
  const clean = targets.flatMap((target) => {
    const entity = String(target.entity || '').trim();
    const id = String(target.id || '').trim();
    const key = `${entity}:${id}`;
    if (!entity || !id || seen.has(key)) return [];
    seen.add(key);
    return [{ entity, id }];
  });
  if (!clean.length) return;
  void api('/prints', {
    method: 'POST',
    body: JSON.stringify({ title: title.slice(0, 180), targets: clean }),
  }).then(() => {
    window.dispatchEvent(new CustomEvent('gic-print-recorded', { detail: { targets: clean } }));
  }).catch(() => undefined);
}
