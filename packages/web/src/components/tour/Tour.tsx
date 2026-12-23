// P-229: the walkthrough dialog. The native dialog element gives it the focus trap, the
// Escape key and the inert page behind it.

import { useEffect, useRef } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import { TOUR_STEPS } from './steps.js';
import { useTourStore } from '../../store/tour.js';
import { useT } from '../../i18n/index.js';

export function Tour(): JSX.Element | null {
  const { active, stepIdx, next, prev, close } = useTourStore();
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const step = TOUR_STEPS[stepIdx];
  const open = active && step !== undefined;

  useEffect(() => {
    if (open && dialog.current?.open === false) dialog.current.showModal();
  }, [open]);

  if (!open) return null;
  const last = stepIdx === TOUR_STEPS.length - 1;
  // Closing the element, not just unmounting it, puts focus back on the button that opened it.
  const dismiss = (): void => dialog.current?.close();
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowRight' && !last) next();
    if (event.key === 'ArrowLeft') prev();
  };

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby="tour-title"
      data-testid="tour-card"
      onClose={close}
      onKeyDown={onKeyDown}
    >
      <p className="hint">{t('tour.step', { current: stepIdx + 1, total: TOUR_STEPS.length })}</p>
      <h2 id="tour-title" className="text-title mt-1 font-semibold">
        {step.title}
      </h2>
      <p className="mt-2 min-h-24" aria-live="polite">
        {step.body}
      </p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-quiet me-auto" onClick={dismiss}>
          Close
        </button>
        <button type="button" className="btn" onClick={prev} disabled={stepIdx === 0}>
          Back
        </button>
        <button type="button" className="btn btn-primary" onClick={last ? dismiss : next}>
          {last ? 'Done' : 'Next'}
        </button>
      </div>
    </dialog>
  );
}
