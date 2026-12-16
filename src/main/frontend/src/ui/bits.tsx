import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { pathParts } from '../lib/jaxrs-router';
import type { Check } from '../core/validate';
import { tipProps, type UiTipSpec } from '../core/uitips';
import { acquireInert, ESCAPE_PRIORITY, isInsideInert, onInertChange, useEscape } from '../lib/overlay';

export { acquireInert };

export const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const METHOD_TIPS: Record<string, UiTipSpec> = {
  GET: { title: 'HTTP GET', body: 'Read-only request that retrieves data without modifying server state.' },
  HEAD: { title: 'HTTP HEAD', body: 'Read-only request that returns response headers without a body.' },
  OPTIONS: { title: 'HTTP OPTIONS', body: 'Read-only request that queries supported HTTP methods and CORS options.' },
  POST: { title: 'HTTP POST', body: 'Write request that creates a resource or triggers an action on the server.', tone: 'warn' },
  PUT: { title: 'HTTP PUT', body: 'Write request that creates or completely replaces a target resource.', tone: 'warn' },
  PATCH: { title: 'HTTP PATCH', body: 'Write request that applies a partial update to an existing resource.', tone: 'warn' },
  DELETE: { title: 'HTTP DELETE', body: 'Destructive write request that removes the target resource on the server.', tone: 'danger' },
};

export function MethodBadge({ method, showTip = false }: { method: string; showTip?: boolean }) {
  const m = method.toUpperCase();
  const cls = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m) ? m.toLowerCase() : 'other';
  const tip = showTip ? tipProps(METHOD_TIPS[m] ?? { title: `HTTP ${m}`, body: `Sends an HTTP ${m} request.` }) : {};
  return m === 'DELETE'
    ? <span class={'rab-n-method rab-n-method-' + cls} {...tip}><span aria-hidden="true">DEL</span><span class="rab-n-sr">DELETE</span></span>
    : <span class={'rab-n-method rab-n-method-' + cls} {...tip}>{m}</span>;
}

/**
 * A path with its parts told apart: the first resource word bold, the second bold in its own color, separators,
 * versions and the module prefix fainter, {templates} in the path parameters' color, the search's words marked.
 */
export function PathText({ path, prefix, words, rank }: { path: string; prefix?: number; words?: string[]; rank?: boolean }) {
  return (
    <>
      {pathParts(path, { prefix, words, rank }).map((p, i) =>
        p.kind === 'text' && !p.hit ? p.text : <span key={i} class={'rab-n-pp-' + p.kind + (p.hit ? ' rab-n-pp-hit' : '')}>{p.text}</span>,
      )}
    </>
  );
}

/** The button that makes a box take the whole screen, and gives it back its place (Escape unless overridden). */
export function MaximizeButton({ on, onToggle, what, testId, shortcut, tip }: {
  on: boolean; onToggle: () => void; what: string; testId: string; shortcut?: string; tip?: UiTipSpec;
}) {
  const resolvedShortcut = shortcut === undefined ? (on ? 'Esc' : undefined) : (shortcut || undefined);
  const label = on
    ? (resolvedShortcut ? `Restore the ${what} (${resolvedShortcut})` : `Restore the ${what}`)
    : `Show the ${what} on the whole screen`;
  const resolvedTip: UiTipSpec = tip ?? (on
    ? { title: `Restore ${what}`, body: `Return the ${what} to its normal size.`, shortcut: resolvedShortcut }
    : { title: `Maximize ${what}`, body: `Expand the ${what} to fill the viewport.` });
  return (
    <button
      class={'rab-n-tool' + (on ? ' on' : '')}
      onClick={onToggle}
      aria-label={label}
      aria-pressed={on}
      data-testid={testId}
      data-state={on ? 'max' : 'normal'}
      {...tipProps(resolvedTip)}
    >
      <svg class="rab-n-svg" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d={on ? 'M6 2.5v3.5H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5' : 'M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10'}
              stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

/** The key that pins a rich tooltip: Alt+P (by key position, so Option+P on a Mac works too). */
const isPinKey = (e: KeyboardEvent) => e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyP';

/** What a pin holds: a rich tooltip or card, or a dialog (the site dialog's Pin button). */
export type PinKind = 'tip' | 'dialog';

let releaseActivePin: (() => void) | null = null;
let activePin: { box: { current: HTMLElement | null }; kind: PinKind } | null = null;

/**
 * What is pinned (only one thing can be) while its box is in the page, else null: hover cards and tips stay away
 * from it. Read on every pointer move over links, so it asks this module, never the page (a search of a big page
 * costs milliseconds). A pin whose box is gone (its card hidden while pinned) counts as none, as it did in the page.
 */
export function pinnedKind(): PinKind | null {
  return activePin?.box.current?.isConnected ? activePin.kind : null;
}

/**
 * Pinning of a rich tooltip (the list's hover card, the header's about): Alt+P while it shows pins it, so it stays
 * and takes the pointer (its text can be selected, its links clicked); a click outside `box`, Escape or Alt+P again
 * lets it go, and `onRelease` hides it. Coordinates globally so only one tooltip is pinned at a time.
 */
export function usePin(
  shown: () => boolean,
  box: { current: HTMLElement | null },
  onRelease?: () => void,
  isInert?: () => boolean,
  kind: PinKind = 'tip',
): [boolean, (next: boolean) => void] {
  const [pinned, setPinned] = useState(false);
  const latest = useRef({ shown, onRelease, isInert });
  latest.current = { shown, onRelease, isInert };

  const inert = () => (latest.current.isInert ? latest.current.isInert() : isInsideInert(box.current));

  const releaseRef = useRef<() => void>(() => undefined);
  const pinTokenRef = useRef<(() => void) | null>(null);
  if (!pinTokenRef.current) {
    pinTokenRef.current = () => releaseRef.current();
  }

  // Takes the one pin: the previous holder lets go (its own setPin(false) then finds the pin taken, and leaves it).
  const claim = () => {
    const token = pinTokenRef.current!;
    const prev = releaseActivePin;
    releaseActivePin = token;
    activePin = { box, kind };
    if (prev && prev !== token) prev();
  };
  const letGo = () => {
    if (releaseActivePin !== pinTokenRef.current) return;
    releaseActivePin = null;
    activePin = null;
  };

  const setPin = (next: boolean) => {
    if (next) claim();
    else letGo();
    setPinned(next);
  };

  const release = () => {
    setPin(false);
    latest.current.onRelease?.();
  };
  releaseRef.current = release;

  useEffect(() => letGo, []);

  useEscape(pinned, () => {
    if (inert()) {
      release();
      return false;
    }
    release();
    return true;
  }, ESCAPE_PRIORITY.TOOLTIP);

  useEffect(() => {
    if (pinned) claim();
    const onKey = (e: KeyboardEvent) => {
      if (inert()) {
        if (pinned) release();
        return;
      }
      if (isPinKey(e) && (pinned || latest.current.shown())) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (pinned) release();
        else setPin(true);
      }
    };
    const onDown = (e: PointerEvent) => {
      if (pinned && (inert() || !box.current?.contains(e.target as Node))) release();
    };
    const onFocusIn = () => {
      if (pinned && inert()) release();
    };
    const offInert = pinned ? onInertChange(() => {
      if (inert()) release();
    }) : undefined;
    const obs = pinned && typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => {
        if (inert()) release();
      })
      : null;
    if (obs && typeof document !== 'undefined' && document.body) {
      obs.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['inert'] });
    }
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      offInert?.();
      obs?.disconnect();
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [pinned]);
  return [pinned, setPin];
}

/**
 * How a rich tooltip behaves (the header's about, RichTip): CSS shows it after a short rest of the pointer on `wrap`
 * or on keyboard focus (:focus-visible) inside it; Escape hides it, and only that, until the pointer or the focus
 * comes back; Alt+P pins it (usePin), and non-link/non-button targets can also toggle pinning on click.
 */
export function useTip(wrap: { current: HTMLElement | null }, clickPin = false) {
  const [dismissed, setDismissed] = useState(false);
  const dismissedRef = useRef(false);
  dismissedRef.current = dismissed;
  const shown = () => {
    const el = wrap.current;
    const tip = el?.querySelector('[role="tooltip"]');
    return !!el && !dismissedRef.current && !isInsideInert(el) && (el.matches(':hover') || !!el.querySelector(':focus-visible'))
      && (!tip || getComputedStyle(tip).visibility !== 'hidden');
  };
  const [pinned, setPinned] = usePin(shown, wrap, () => setDismissed(true));
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;

  useEscape(!dismissed && !pinned, () => {
    if (!shown()) return false;
    setDismissed(true);
    return true;
  }, ESCAPE_PRIORITY.TOOLTIP);

  return {
    pinned,
    setPinned,
    state: pinned ? ' pinned' : dismissed ? ' dismissed' : '',
    onMouseEnter: () => setDismissed(false),
    onFocusIn: (e: FocusEvent) => {
      if ((e.target as Element | null)?.matches?.(':focus-visible')) setDismissed(false);
    },
    onTargetClick: clickPin
      ? (e: MouseEvent) => {
          e.stopPropagation();
          if (pinnedRef.current) {
            setPinned(false);
            setDismissed(true);
          } else {
            setDismissed(false);
            setPinned(true);
          }
        }
      : undefined,
  };
}

/**
 * A small rich tooltip below `children`, which it makes focusable and described by it. For non-link, non-button
 * elements (`clickPin = true`, the default), clicking the target also pins/unpins the tooltip.
 */
export function RichTip({ tip, children, testId, clickPin = true, onOpen, className }: {
  tip: ComponentChildren; children: ComponentChildren; testId?: string; clickPin?: boolean;
  onOpen?: () => void; className?: string;
}) {
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const { pinned, state, onMouseEnter, onFocusIn, onTargetClick } = useTip(wrap, clickPin);
  const [side, setSide] = useState('');
  const place = () => {
    const el = wrap.current;
    const box = el?.querySelector('.rab-n-tip') as HTMLElement | null;
    const app = el?.closest('.rab-n');
    if (!el || !box || !app) return;
    const r = el.getBoundingClientRect();
    const a = app.getBoundingClientRect();
    const w = box.offsetWidth;
    const h = box.offsetHeight + 10;
    const up = r.bottom + h > a.bottom - 8 && r.top - h >= a.top + 8;
    const clampedLeft = Math.max(a.left + 8, Math.min(r.left, a.right - w - 8));
    box.style.left = Math.round(clampedLeft - r.left) + 'px';
    box.style.right = 'auto';
    setSide(up ? ' above' : '');
  };
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    if (pinned || el.matches(':hover') || el.querySelector(':focus-visible')) place();
  }, [tip, pinned]);
  return (
    <span ref={wrap} class={'rab-n-tip-wrap' + state + side + (className ? ' ' + className : '')}
          onMouseEnter={() => { onOpen?.(); place(); onMouseEnter(); }}
          onFocusIn={(e) => { onOpen?.(); place(); onFocusIn(e); }}>
      <span
        class={'rab-n-tip-target' + (clickPin ? ' is-clickable' : '')}
        role={clickPin ? 'button' : undefined}
        aria-pressed={clickPin ? pinned : undefined}
        tabIndex={0}
        aria-describedby={id}
        onClick={onTargetClick ? (e) => { onOpen?.(); place(); onTargetClick(e); } : undefined}
        onKeyDown={onTargetClick ? (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen?.();
            place();
            onTargetClick(e as unknown as MouseEvent);
          }
        } : undefined}
      >
        {children}
      </span>
      <span id={id} class="rab-n-tip" role="tooltip" data-testid={testId}>
        {tip}
        <PinHint pinned={pinned} clickable={clickPin} />
      </span>
    </span>
  );
}

/** The last line of a rich tooltip: how to pin it, or how to let it go. */
export function PinHint({ pinned, clickable }: { pinned: boolean; clickable?: boolean }) {
  return (
    <span class={'rab-n-pin-hint' + (pinned ? ' pinned' : '')} data-testid="pin-hint">
      <svg class="rab-n-svg" width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M6 2.5h4M7 2.5v4L4.5 9h7L9 6.5v-4M8 9v4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {pinned
        ? <span>Pinned: <kbd>Esc</kbd> or a click outside closes it</span>
        : clickable
          ? <span>Click or <kbd>Alt</kbd>+<kbd>P</kbd> pins it</span>
          : <span><kbd>Alt</kbd>+<kbd>P</kbd> pins it</span>}
    </span>
  );
}

export function WarnGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg class="rab-n-svg" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.4l6 10.6H2L8 2.4z" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 6.6v2.9M8 11.4v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** The form's mark beside a value: a warning sign with the reason, a green check once it is fine; the slot stays when empty. */
export function CheckMark({ check }: { check: Check }) {
  if (!check) return <span class="rab-n-check" aria-hidden="true" />;
  const ok = check.state === 'ok';
  return (
    <span
      class={'rab-n-check ' + (ok ? 'is-ok' : 'is-warn')}
      role="img"
      aria-label={check.message}
      data-testid="check"
      data-state={check.state}
      {...tipProps({
        title: ok ? 'Valid parameter' : 'Validation warning',
        body: check.message,
        tone: ok ? undefined : 'warn',
      })}
    >
      {ok ? (
        <svg class="rab-n-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.4 8.6l2.9 2.9 6.3-6.6" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <WarnGlyph />
      )}
    </span>
  );
}

/** The id of a tab of `Tabs` with this panel id; the panel names its selected tab with it (aria-labelledby). */
export const tabId = (panelId: string, id: string) => panelId + '-tab-' + id;

export function Tabs<T extends string>({ tabs, value, onChange, label, panelId }: {
  tabs: { id: T; label: ComponentChildren; tip?: UiTipSpec }[]; value: T; onChange: (id: T) => void;
  /** The tab list's accessible name. */
  label?: string;
  /** The id of the panel the tabs show (role="tabpanel", aria-labelledby={tabId(panelId, value)}). */
  panelId?: string;
}) {
  const at = tabs.findIndex((t) => t.id === value);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const i = Math.max(0, at);
    const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (next === null || !tabs.length) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length];
    onChange(t.id);
    const list = e.currentTarget as HTMLElement;
    requestAnimationFrame(() => (list.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus());
  };
  return (
    <div class="rab-n-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t, idx) => (
        <button
          key={t.id}
          id={panelId ? tabId(panelId, t.id) : undefined}
          role="tab"
          aria-selected={t.id === value}
          aria-controls={panelId}
          tabIndex={t.id === value || (at < 0 && idx === 0) ? 0 : -1}
          class={'rab-n-tab' + (t.id === value ? ' on' : '')}
          onClick={() => onChange(t.id)}
          {...tipProps(t.tip)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Escape in a search box with text in it: clears the text and takes the key, so nothing behind closes (GUIDELINES:
 * a search box clears itself explicitly, browsers differ). True when it did; with an empty box Escape goes on.
 */
export function clearOnEscape(e: KeyboardEvent, value: string, clear: () => void): boolean {
  if (e.key !== 'Escape' || !value || e.ctrlKey || e.metaKey || e.altKey) return false;
  e.preventDefault();
  e.stopPropagation();
  clear();
  return true;
}

/**
 * A search box (type="search") that clears itself on Escape (clearOnEscape): every search box uses it, or calls
 * clearOnEscape from its own key handler. `onValue` gets each change, the clearing too (or `onClear`, when given).
 */
export function SearchInput({ value, onValue, onClear, onKeyDown, inputRef, class: className, placeholder, ariaLabel, testId }: {
  value: string;
  onValue: (value: string) => void;
  onClear?: () => void;
  onKeyDown?: (e: KeyboardEvent) => void;
  inputRef?: { current: HTMLInputElement | null };
  class?: string;
  placeholder?: string;
  ariaLabel: string;
  testId?: string;
}) {
  return (
    <input
      ref={inputRef}
      class={className}
      type="search"
      placeholder={placeholder}
      aria-label={ariaLabel}
      data-testid={testId}
      value={value}
      onInput={(e) => onValue((e.target as HTMLInputElement).value)}
      onKeyDown={(e) => {
        if (!clearOnEscape(e, value, onClear ?? (() => onValue('')))) onKeyDown?.(e);
      }}
    />
  );
}

/** Copies text: the Clipboard API, else an invisible textarea (older browsers, no permission); true when it worked. */
export async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const focused = document.activeElement as HTMLElement | null;
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    document.body.appendChild(area);
    try {
      area.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
      focused?.focus();
    }
  }
}

type FlashState = 'idle' | 'done' | 'failed';

/** The copy icon, a check once copied, a warning sign when the browser refused. */
export function CopyIcon({ state, size = 13 }: { state: FlashState; size?: number }) {
  return (
    <svg class="rab-n-svg" width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {state === 'done' ? (
        <path d="M3.2 8.4l3 3 6.6-6.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      ) : state === 'failed' ? (
        <>
          <path d="M8 2.4l6 10.6H2L8 2.4z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M8 6.6v2.9M8 11.4v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </>
      ) : (
        <>
          <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
          <path d="M10.5 5.5V4a1.5 1.5 0 00-1.5-1.5H4A1.5 1.5 0 002.5 4v5A1.5 1.5 0 004 10.5h1.5" stroke="currentColor" strokeWidth="1.4" />
        </>
      )}
    </svg>
  );
}

/**
 * How a copy button looks where it stands: a button with its label (`button`, `quiet`), the response toolbar's icon
 * (`tool`), the site dialog's action with a label (`site`) or its icon after a value (`site-icon`).
 */
export type CopyLook = 'button' | 'quiet' | 'tool' | 'site' | 'site-icon';

const COPY_LOOKS: Record<CopyLook, { cls: string; done: string; icon: number; text: boolean }> = {
  button: { cls: 'rab-n-button rab-n-copy', done: ' copied', icon: 13, text: true },
  quiet: { cls: 'rab-n-quiet rab-n-copy', done: ' copied', icon: 13, text: true },
  tool: { cls: 'rab-n-tool', done: ' done', icon: 14, text: false },
  site: { cls: 'rab-n-site-action', done: ' copied', icon: 12, text: true },
  'site-icon': { cls: 'rab-n-site-copy-icon', done: ' copied', icon: 12, text: false },
};

/**
 * Whether the component is still there, for what a promise does when it resolves: a button that is gone copies and
 * saves nothing (its click was for what the user saw then). A layout effect: its cleanup runs as the component
 * goes, where an effect's waits for the next frame and an answer can come first.
 */
export function useLive(): { readonly current: boolean } {
  const live = useRef(true);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  return live;
}

/**
 * The one copy button: copies what `text` gives (a promise too), then says Copied or that it failed, for a moment.
 * Empty text or null is a failure; undefined means nothing is to be done any more (what it was for changed while
 * the text was being made), and so does the button being gone by then: the clipboard is the user's.
 * `label` is the text shown, or the accessible name of a button that shows an icon only.
 */
export function CopyButton({ text, label, testId, quiet, look = quiet ? 'quiet' : 'button', disabled, title, tip, doneLabel = 'Copied', failedLabel = 'Copy failed' }: {
  text: () => string | null | undefined | Promise<string | null | undefined>;
  label: string; testId?: string;
  /** Same as look="quiet". */
  quiet?: boolean;
  look?: CopyLook;
  /** Nothing to copy: the button is disabled and `title` or `tip` says why. */
  disabled?: boolean; title?: string; tip?: UiTipSpec | null;
  doneLabel?: string; failedLabel?: string;
}) {
  const [state, setState] = useState<FlashState>('idle');
  const flash = useFlash<'done' | 'failed'>(setState);
  const live = useLive();
  const copy = async () => {
    const value = await text();
    if (value === undefined || !live.current) return;
    flash(value !== null && value !== '' && (await copyText(value)) ? 'done' : 'failed');
  };
  const style = COPY_LOOKS[look];
  const shown = state === 'done' ? doneLabel : state === 'failed' ? failedLabel : label;
  const resolvedTip: UiTipSpec | null = tip !== undefined ? tip : {
    title: label,
    body: title ?? `Copy ${label.replace(/^Copy\s+/i, '').toLowerCase()} to your clipboard.`,
    tone: disabled ? 'warn' : undefined,
  };
  return (
    <button type="button" class={style.cls + (state === 'done' ? style.done : state === 'failed' ? ' failed' : '')}
            onClick={copy} disabled={disabled} data-testid={testId} data-state={state}
            aria-label={style.text ? undefined : shown} {...tipProps(resolvedTip)}>
      <CopyIcon state={state} size={style.icon} />
      {style.text && (look === 'site' ? <span>{shown}</span> : shown)}
    </button>
  );
}

/** What a busy-then-flash button shows: working, then done or failed for a moment, else idle. */
export type BusyPhase = 'idle' | 'busy' | 'done' | 'failed';

/**
 * Runs a task one at a time, for a button that is busy while it runs and then says Saved or Failed for a moment
 * (useFlash). The task answers 'done' or 'failed', or nothing when its result no longer matters (the operation
 * changed); a task that throws failed. Nothing is set after the component is gone.
 */
export function useBusyFlash(): { phase: BusyPhase; run: (task: () => Promise<'done' | 'failed' | void>) => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<FlashState>('idle');
  const flash = useFlash<'done' | 'failed'>(setState);
  const running = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const run = async (task: () => Promise<'done' | 'failed' | void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const result = await task();
      if (result) flash(result);
    } catch {
      flash('failed');
    } finally {
      running.current = false;
      if (live.current) setBusy(false);
    }
  };
  return { phase: busy ? 'busy' : state, run };
}

/**
 * The one button that saves something and says so: disabled and `busy` while it works, then `done` or `failed`
 * for a moment, else `idle` (the labels). `doneClass` marks the done state for the button's own style.
 */
export function BusyButton({ phase, idle, busy, done = 'Saved', failed = 'Failed', class: base, doneClass = ' copied', testId, disabled, tip, onClick, icon }: {
  phase: BusyPhase; idle: string; busy: string; done?: string; failed?: string;
  class: string; doneClass?: string; testId?: string; disabled?: boolean; tip?: UiTipSpec; onClick: () => void;
  icon?: ComponentChildren;
}) {
  return (
    <button type="button" class={base + (phase === 'done' ? doneClass : phase === 'failed' ? ' failed' : '')}
            data-testid={testId} data-state={phase} disabled={disabled || phase === 'busy'} onClick={onClick} {...tipProps(tip)}>
      {icon}
      {phase === 'busy' ? busy : phase === 'done' ? done : phase === 'failed' ? failed : idle}
    </button>
  );
}

/**
 * A short feedback state (copied, failed) that goes back to idle after 1.5 s; safe after the component is gone,
 * when a copy finishes late (the clipboard can take a while to answer).
 */
export function useFlash<S extends string>(set: (s: S | 'idle') => void): (s: S) => void {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  return (s: S) => {
    if (!live.current) return;
    set(s);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => live.current && set('idle'), 1500);
  };
}

/** "1 module", "3 modules": a count with its noun, singular or plural. */
export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
