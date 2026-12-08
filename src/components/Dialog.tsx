import {
  type FC,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

/**
 * In-app stand-in for `window.confirm` / `window.prompt`: a native `<dialog>` (top layer, focus
 * trap, Escape, inert page) in the playground's palette. `useDialog` gives a component one dialog
 * slot and a promise-returning opener, so a confirmation reads like the blocking call it replaces.
 */

export interface DialogSpec {
  title: string;
  body: ReactNode;
  /** Label of the affirmative button; omit for a notice that only closes. */
  confirm?: string;
  /** Label of the dismissing button when it is a real choice ("Keep going"), not just "Cancel". */
  cancel?: string;
  /** The affirmative action discards work: red button. */
  danger?: boolean;
  /** A catalog or table rather than a sentence: wider panel, body scrolls. */
  wide?: boolean;
  /** A figure: the widest panel, body scrolls. */
  figure?: boolean;
  /** The page behind is what is being confirmed (a timed session about to start): the backdrop blurs and darkens it. */
  conceal?: boolean;
}

const buttonClass = 'rounded-lg px-3 py-1.5 text-[12px] font-semibold transition';
const cancelClass = `${buttonClass} border border-ink-600 text-ink-200 hover:border-ink-500 hover:text-ink-50`;
const confirmClass = `${buttonClass} bg-iris-400 text-ink-950 hover:bg-iris-300`;
const dangerClass = `${buttonClass} bg-danger-400 text-ink-950 hover:bg-danger-300`;

const Dialog: FC<{spec: DialogSpec; onClose: (ok: boolean) => void}> = memo(({spec, onClose}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const dismiss = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el !== null && !el.open) el.showModal();
    // showModal() focuses the first focusable element inside, which in a figure is a part that opens
    // a tooltip: focus belongs on the dismissing button, as its autoFocus says.
    dismiss.current?.focus();
  }, []);
  // Every way out closes the element itself first, as Escape does: closing is what makes the browser hand
  // the focus back to the control that opened the dialog; removing an open one does not.
  const leave = useCallback(
    (ok: boolean) => {
      ref.current?.close();
      onClose(ok);
    },
    [onClose],
  );
  const cancel = useCallback(() => leave(false), [leave]);
  const confirm = useCallback(() => leave(true), [leave]);
  // The panel fills the element, so a click whose target is the element itself landed on the backdrop.
  const onClick = useCallback(
    (e: MouseEvent<HTMLDialogElement>) => {
      if (e.target === e.currentTarget) leave(false);
    },
    [leave],
  );
  // A held Enter repeats: the press that opened the dialog must not also answer it and then, with the
  // focus back on the opener, open it again.
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.repeat && e.key === 'Enter') e.preventDefault();
  }, []);
  return (
    <dialog
      aria-labelledby="lb-dialog-title"
      className={`border-ink-600 bg-ink-800 text-ink-200 overflow-visible rounded-xl border p-0 shadow-2xl ${
        spec.conceal === true ? 'backdrop:bg-ink-950/65 backdrop:backdrop-blur-md' : 'backdrop:bg-ink-950/70'
      } ${
        spec.figure === true
          ? 'w-[min(96vw,64rem)]'
          : spec.wide === true
          ? 'w-[min(94vw,40rem)]'
          : 'w-[min(92vw,26rem)]'
      }`}
      onClick={onClick}
      onClose={cancel}
      onKeyDown={onKeyDown}
      ref={ref}>
      <div className="p-4">
        <h2 className="text-ink-50 text-[15px] font-bold" id="lb-dialog-title">
          {spec.title}
        </h2>
        <div
          className={`text-ink-300 mt-2 text-[13px] leading-relaxed ${
            spec.wide === true || spec.figure === true ? 'max-h-[75vh] overflow-y-auto pr-1' : ''
          }`}>
          {spec.body}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          {spec.confirm === undefined ? (
            <button autoFocus className={cancelClass} onClick={cancel} ref={dismiss} type="button">
              Close
            </button>
          ) : (
            <>
              <button autoFocus className={cancelClass} onClick={cancel} ref={dismiss} type="button">
                {spec.cancel ?? 'Cancel'}
              </button>
              <button className={spec.danger === true ? dangerClass : confirmClass} onClick={confirm} type="button">
                {spec.confirm}
              </button>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
});
Dialog.displayName = 'Dialog';

/** `[dialog, openDialog]`: render `dialog` anywhere in the component; `openDialog(spec)` resolves true on confirm. */
export function useDialog(): [ReactNode, (spec: DialogSpec) => Promise<boolean>] {
  const [spec, setSpec] = useState<DialogSpec | null>(null);
  const resolve = useRef<((ok: boolean) => void) | null>(null);
  const open = useCallback(
    (next: DialogSpec) =>
      new Promise<boolean>(r => {
        resolve.current = r;
        setSpec(next);
      }),
    [],
  );
  const close = useCallback((ok: boolean) => {
    setSpec(null);
    resolve.current?.(ok);
    resolve.current = null;
  }, []);
  return [spec === null ? null : <Dialog onClose={close} spec={spec} />, open];
}
