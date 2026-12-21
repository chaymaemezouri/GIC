import { api } from './api';

export type PrintTarget = { entity: string; id: string };

export type PrintSnapshot = {
  html?: string;
  sourcePath?: string;
};

const HTML_LIMIT = 8_000_000;

export function recordPrint(title: string, targets: PrintTarget[], snapshot?: PrintSnapshot) {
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
  const html = snapshot?.html && snapshot.html.length <= HTML_LIMIT ? snapshot.html : undefined;
  const sourcePath = snapshot?.sourcePath ? String(snapshot.sourcePath).slice(0, 400) : undefined;
  void api('/prints', {
    method: 'POST',
    body: JSON.stringify({ title: title.slice(0, 180), targets: clean, html, sourcePath }),
  }).then(() => {
    window.dispatchEvent(new CustomEvent('gic-print-recorded', { detail: { targets: clean } }));
  }).catch(() => undefined);
}
