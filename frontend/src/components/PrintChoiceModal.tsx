import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { printWithCompany } from '../lib/companyPrint';
import type { PrintTarget } from '../lib/printLog';
import { joinPrintSections, type PrintSection } from '../lib/printBlocks';
import { Btn, Modal } from './ui';

export type PrintChoiceRequest = {
  title: string;
  subtitle?: string;
  landscape?: boolean;
  metaRight?: string;
  /** Projet auquel rattacher l’impression dans son historique. */
  projectId?: string;
  /** Fiches dont l’historique doit recevoir cette impression. */
  targets?: PrintTarget[];
  sections: PrintSection[];
  /** Remplace le découpage en feuilles. Sert aux listes (une seule table, colonnes cochées). */
  compose?: (chosen: PrintSection[]) => string;
};

const PRINT_CHOICE_EVENT = 'gic-print-choice';

export function requestPrintChoice(request: PrintChoiceRequest) {
  window.dispatchEvent(new CustomEvent(PRINT_CHOICE_EVENT, { detail: request }));
}

export function PrintChoiceHost() {
  const [request, setRequest] = useState<PrintChoiceRequest | null>(null);
  useEffect(() => {
    const onRequest = (event: Event) => {
      setRequest((event as CustomEvent<PrintChoiceRequest>).detail);
    };
    window.addEventListener(PRINT_CHOICE_EVENT, onRequest);
    return () => window.removeEventListener(PRINT_CHOICE_EVENT, onRequest);
  }, []);
  if (!request) return null;
  return (
    <PrintChoiceModal
      open
      title={request.title}
      subtitle={request.subtitle}
      landscape={request.landscape}
      metaRight={request.metaRight}
      projectId={request.projectId}
      targets={request.targets}
      sections={request.sections}
      compose={request.compose}
      onClose={() => setRequest(null)}
    />
  );
}

export function PrintChoiceModal({
  open,
  title,
  subtitle,
  landscape,
  metaRight,
  projectId,
  targets,
  sections,
  compose,
  onClose,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  landscape?: boolean;
  metaRight?: string;
  projectId?: string;
  targets?: PrintTarget[];
  sections: PrintSection[];
  compose?: (chosen: PrintSection[]) => string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string[] | null>(null);
  const ids = sections.map((section) => `${section.id}:${section.defaultOff ? 1 : 0}`).join('|');
  const picked = selected ?? sections.filter((section) => !section.defaultOff).map((section) => section.id);

  useEffect(() => {
    if (open) setSelected(null);
  }, [open, ids]);

  const all = sections.length > 0 && picked.length === sections.length;
  const chosen = useMemo(
    () => sections.filter((section) => picked.includes(section.id)),
    [sections, picked],
  );

  function toggle(id: string) {
    setSelected(picked.includes(id) ? picked.filter((item) => item !== id) : [...picked, id]);
  }

  function printChosen() {
    if (!chosen.length) return;
    void printWithCompany({
      title,
      subtitle,
      landscape,
      metaRight,
      projectId,
      targets,
      bodyHtml: compose ? compose(chosen) : joinPrintSections(chosen),
    });
    onClose();
  }

  return (
    <Modal
      open={open}
      title={t('msg.printChooseTitle')}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Btn type="button" variant="secondary" onClick={onClose}>{t('common.cancel')}</Btn>
          <Btn type="button" disabled={!chosen.length} onClick={printChosen}>
            {t('common.print')} ({chosen.length})
          </Btn>
        </>
      }
    >
      <p className="text-[12px] text-gic-muted mb-3">{t('msg.printChooseHint')}</p>
      <label className="flex items-center gap-2 text-[13px] font-medium text-gic-ink mb-3">
        <input
          type="checkbox"
          checked={all}
          onChange={() => setSelected(all ? [] : sections.map((section) => section.id))}
        />
        {t('msg.printSelectAll')}
      </label>
      <div className="space-y-2 max-h-[55vh] overflow-y-auto">
        {sections.map((section) => (
          <label key={section.id} className="flex items-start gap-2 rounded-xl border border-gic-border px-3 py-2 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={picked.includes(section.id)}
              onChange={() => toggle(section.id)}
            />
            <span className="min-w-0">
              <span className="block text-[13px] text-gic-ink">{section.label}</span>
              {section.hint && <span className="block text-[11px] text-gic-muted">{section.hint}</span>}
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}
