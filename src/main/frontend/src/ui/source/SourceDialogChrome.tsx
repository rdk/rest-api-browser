import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { memo } from 'preact/compat';
import type { RefObject } from 'preact';
import { fetchClassSearch, type ClassSearchHit } from '../../core/codeintel';
import { mapDecompiledToOriginal } from '../../core/sourcelines';
import { UNDO_CLOSE_SHORTCUT, type ClosedSnapshot, type SourceTab } from '../../core/sourcetabs';
import type { ResizeDir } from '../../core/sourcewindow';
import { tipProps } from '../../core/uitips';
import { ESCAPE_PRIORITY, useEscape } from '../../lib/overlay';
import { formatBytes } from '../../core/bytes';
import { MaximizeButton, plural } from '../bits';
import type { LineTracker, TabMeta } from './SourceTabPane';

export const RESIZE_DIRS: { dir: ResizeDir; testId?: string }[] = [
  { dir: 'n' }, { dir: 's' }, { dir: 'e' }, { dir: 'w' },
  { dir: 'ne' }, { dir: 'nw' }, { dir: 'sw' }, { dir: 'se', testId: 'source-dialog-resize-se' },
];

/** Isolated status bar leaf: line-number updates during scroll never re-render SourceDialog or ClassOutline. */
export const StatusBar = memo(function StatusBar({
  tabCount,
  hasActive,
  meta,
  lineTracker,
}: {
  tabCount: number;
  hasActive: boolean;
  meta: TabMeta | null;
  lineTracker: LineTracker;
}) {
  const [line, setLine] = useState(() => lineTracker.current());
  useEffect(() => {
    setLine(lineTracker.current());
    return lineTracker.subscribe(setLine);
  }, [lineTracker, meta]);

  const pct = meta && meta.totalLines > 0 ? Math.min(100, Math.round((line / meta.totalLines) * 100)) : 0;
  const origLine = meta && !meta.pretty && meta.lineMap?.length ? mapDecompiledToOriginal(meta.lineMap, line) : null;

  return (
    <div class="rab-n-modal-status" data-testid="source-dialog-status">
      {hasActive && meta ? (
        <>
          <span class="rab-n-modal-stat" data-testid="source-dialog-pos">
            Line {line.toLocaleString()} / {meta.totalLines.toLocaleString()} ({pct}%)
            {origLine !== null ? ` · orig :${origLine.toLocaleString()}` : ''}
          </span>
          <span class="rab-n-modal-stat-sep" aria-hidden="true">·</span>
          <span class="rab-n-modal-stat">{plural(meta.methods, 'method')}</span>
          <span class="rab-n-modal-stat-sep" aria-hidden="true">·</span>
          <span class="rab-n-modal-stat">{plural(meta.refs, 'class ref')}</span>
          <span class="rab-n-modal-stat-sep" aria-hidden="true">·</span>
          <span class="rab-n-modal-stat">{formatBytes(meta.bytes)}</span>
          {meta.bundleId !== undefined && meta.bundleId >= 0 && (
            <>
              <span class="rab-n-modal-stat-sep" aria-hidden="true">·</span>
              <span class="rab-n-modal-stat">OSGi bundle #{meta.bundleId}</span>
            </>
          )}
          <span class="rab-n-spacer" />
          <span class="rab-n-modal-stat">
            {meta.decompiler} ({meta.cached ? 'cached' : meta.decompileMs !== undefined ? `${meta.decompileMs} ms` : 'ready'})
          </span>
          <span class="rab-n-modal-stat-sep" aria-hidden="true">·</span>
          <span class="rab-n-modal-stat">{plural(tabCount, 'tab')}</span>
        </>
      ) : (
        <>
          <span class="rab-n-modal-stat">Ready</span>
          <span class="rab-n-spacer" />
          <span class="rab-n-modal-stat">{plural(tabCount, 'tab')}</span>
        </>
      )}
    </div>
  );
});

export function SourceDialogHeader({
  tabs,
  active,
  tabstripRef,
  showOpenInput,
  zipping,
  zipFlash,
  lastUndo,
  maximized,
  onStartDrag,
  onToggleMaximize,
  onTabListKeyDown,
  onTabStripWheel,
  onSelectTab,
  onCloseTab,
  onToggleOpenInput,
  onDownloadAllZip,
  onUndo,
  onCloseAll,
  onMinimize,
}: {
  tabs: SourceTab[];
  active: SourceTab | undefined;
  tabstripRef: RefObject<HTMLDivElement | null>;
  showOpenInput: boolean;
  zipping: boolean;
  zipFlash: 'idle' | 'done' | 'failed';
  lastUndo: ClosedSnapshot | undefined;
  maximized: boolean;
  onStartDrag: (e: PointerEvent) => void;
  onToggleMaximize: () => void;
  onTabListKeyDown: (e: KeyboardEvent) => void;
  onTabStripWheel: (e: WheelEvent) => void;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onToggleOpenInput: () => void;
  onDownloadAllZip: () => void;
  onUndo: () => void;
  onCloseAll: () => void;
  onMinimize: () => void;
}) {
  return (
    <div
      class="rab-n-modal-tabs"
      data-testid="source-dialog-header"
      onPointerDown={onStartDrag}
      onDblClick={(e) => {
        if (!(e.target as HTMLElement | null)?.closest('button, input')) onToggleMaximize();
      }}
    >
      <span class="rab-n-modal-grip" title="Drag to move, double-click to maximize" aria-hidden="true">⋮⋮</span>
      <div
        ref={tabstripRef}
        class="rab-n-modal-tabstrip"
        role="tablist"
        aria-label="Open Java classes"
        onKeyDown={onTabListKeyDown}
        onWheel={onTabStripWheel}
      >
        {tabs.map((t) => {
          const selected = active && t.id === active.id;
          return (
            <div
              key={t.uid}
              class={'rab-n-modal-tab' + (selected ? ' on' : '')}
              data-testid="source-dialog-tab"
              data-class={t.id}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(t.id);
                }
              }}
            >
              <button
                type="button"
                id={`rab-n-src-tab-${t.uid}`}
                role="tab"
                aria-selected={!!selected}
                aria-controls="rab-n-source-tabpanel"
                tabIndex={selected ? 0 : -1}
                class="rab-n-modal-tab-btn"
                data-class-ref={t.id}
                data-class-open="true"
                data-class-candidates={t.candidates.join(',')}
                data-class-bundle={t.fromBundle !== undefined && t.fromBundle >= 0 ? String(t.fromBundle) : undefined}
                data-class-op={t.opKey}
                onClick={() => onSelectTab(t.id)}
              >
                {t.label}
              </button>
              <button
                type="button"
                class="rab-n-modal-tab-close"
                data-testid="source-dialog-tab-close"
                aria-label={`Close ${t.label}`}
                {...tipProps({ title: `Close ${t.label}`, body: 'Close this class tab (can be reopened with Undo).' })}
                onClick={(e) => { e.stopPropagation(); onCloseTab(t.id); }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        class={'rab-n-modal-hbtn rab-n-modal-add' + (showOpenInput ? ' on' : '')}
        data-testid="source-dialog-add"
        aria-label="Open Java class by name"
        onClick={onToggleOpenInput}
        {...tipProps({ title: 'Open class by name', body: 'Decompile any Java class by entering its fully qualified class name.' })}
      >
        +
      </button>
      <div class="rab-n-modal-win-tools">
        <button
          type="button"
          class={'rab-n-modal-hbtn' + (zipFlash === 'done' ? ' done' : zipFlash === 'failed' ? ' failed' : '')}
          data-testid="source-dialog-download-zip"
          disabled={tabs.length === 0 || zipping}
          onClick={onDownloadAllZip}
          {...tipProps({
            title: 'Download all as ZIP',
            body: `Export ${plural(tabs.length, 'open class', 'open classes')} as .java source files plus a metadata.json manifest.`,
          })}
        >
          <svg class="rab-n-svg" width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M8 2.5v7.5M5 7.2L8 10.2l3-3M2.8 12.8h10.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {zipping ? 'Zipping…' : zipFlash === 'done' ? 'Saved' : zipFlash === 'failed' ? 'Failed' : 'ZIP'}
        </button>
        <button
          type="button"
          class="rab-n-modal-hbtn"
          data-testid="source-dialog-undo"
          disabled={!lastUndo}
          onClick={onUndo}
          {...tipProps(lastUndo
            ? { title: 'Undo close', body: `Reopen ${lastUndo.label}.`, shortcut: UNDO_CLOSE_SHORTCUT }
            : { title: 'Undo close', body: 'No recently closed tabs to restore.' })}
        >
          Undo
        </button>
        <button
          type="button"
          class="rab-n-modal-hbtn"
          data-testid="source-dialog-close-all"
          disabled={tabs.length === 0}
          onClick={onCloseAll}
          {...tipProps({ title: 'Close all tabs', body: 'Close every open class tab (can be restored with Undo).' })}
        >
          Close all
        </button>
        <span class="rab-n-modal-hsep" aria-hidden="true" />
        <MaximizeButton
          on={maximized}
          onToggle={onToggleMaximize}
          what="decompiler window"
          testId="source-dialog-maximize"
          shortcut=""
          tip={maximized
            ? { title: 'Restore decompiler window', body: 'Return the decompiler window to its floating size (Esc minimizes).' }
            : { title: 'Maximize decompiler window', body: 'Expand the decompiler window to fill the viewport.' }}
        />
        <button
          type="button"
          class="rab-n-tool rab-n-modal-close"
          aria-label="Hide dialog (keeps open tabs)"
          data-testid="source-dialog-close"
          onClick={onMinimize}
          {...tipProps({ title: 'Hide window', body: 'Minimize the decompiler window while keeping all open tabs in the top bar\'s Classes button.', shortcut: 'Esc' })}
        >
          —
        </button>
      </div>
    </div>
  );
}

function parseClassInput(raw: string): { prefix: string; line?: number } {
  const trimmed = raw.trim();
  const match = /^(.+?):(\d+)$/.exec(trimmed);
  return {
    prefix: (match ? match[1] : trimmed).trim(),
    line: match ? Number(match[2]) : undefined,
  };
}

function ClassSearchInput({
  baseUrl,
  inputRef,
  value,
  seedSeq,
  placeholder,
  onChange,
  onPickSuggestion,
}: {
  baseUrl?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  value: string;
  /** Changes when the value was typed in for the user: the box takes the focus and lists its suggestions. */
  seedSeq?: number;
  placeholder: string;
  onChange: (value: string) => void;
  onPickSuggestion?: (fqcn: string, bundleId: number | undefined, line?: number) => void;
}) {
  const listId = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [suggestions, setSuggestions] = useState<ClassSearchHit[]>([]);
  const [sugOpen, setSugOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [touched, setTouched] = useState(false);
  const seqRef = useRef(0);
  const parsed = parseClassInput(value);
  const ownInputRef = useRef<HTMLInputElement>(null);
  const boxRef = inputRef ?? ownInputRef;

  useEffect(() => {
    if (!seedSeq) return;
    setTouched(true);
    const frame = requestAnimationFrame(() => boxRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [seedSeq, boxRef]);

  useEffect(() => {
    const req = ++seqRef.current;
    if (!touched || baseUrl === undefined || parsed.prefix.length < 2 || parsed.prefix.includes('..')) {
      setSuggestions([]);
      setSugOpen(false);
      setActiveIdx(-1);
      return;
    }
    const timer = setTimeout(() => {
      fetchClassSearch(baseUrl, { query: parsed.prefix, limit: 12 }).then(
        (res) => {
          if (seqRef.current !== req) return;
          const hits = res.results ?? [];
          setSuggestions(hits);
          setSugOpen(hits.length > 0);
          setActiveIdx(hits.length > 0 ? 0 : -1);
        },
        () => {
          if (seqRef.current !== req) return;
          setSuggestions([]);
          setSugOpen(false);
          setActiveIdx(-1);
        },
      );
    }, 180);
    return () => {
      clearTimeout(timer);
      seqRef.current++;   // a search still on its way answers nobody: neither an older prefix nor a closed box
    };
  }, [baseUrl, parsed.prefix, touched]);

  const showList = sugOpen && suggestions.length > 0;

  useEscape(showList, () => {
    setSugOpen(false);
    setActiveIdx(-1);
    return true;
  }, ESCAPE_PRIORITY.MODAL + 2);

  const pick = (hit: ClassSearchHit) => {
    setSugOpen(false);
    setActiveIdx(-1);
    setTouched(false);
    if (onPickSuggestion) {
      onPickSuggestion(hit.class, hit.bundleId >= 0 ? hit.bundleId : undefined, parsed.line);
    } else {
      onChange(parsed.line ? `${hit.class}:${parsed.line}` : hit.class);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!showList) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (i + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === 'Enter' && activeIdx >= 0 && activeIdx < suggestions.length) {
      e.preventDefault();
      e.stopPropagation();
      pick(suggestions[activeIdx]);
    }
  };

  return (
    <div
      ref={wrapRef}
      class="rab-n-quickopen-wrap"
      onFocusOut={(e) => {
        const next = e.relatedTarget as Node | null;
        if (!next || !wrapRef.current?.contains(next)) {
          setSugOpen(false);
        }
      }}
    >
      <input
        ref={boxRef}
        type="text"
        class="rab-n-input"
        placeholder={placeholder}
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={showList ? listId : undefined}
        aria-label="Java class name to decompile"
        onFocus={() => {
          if (suggestions.length > 0) setSugOpen(true);
        }}
        onInput={(e) => {
          setTouched(true);
          onChange((e.target as HTMLInputElement).value);
        }}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <ul id={listId} class="rab-n-quickopen-list" role="listbox" data-testid="quickopen-suggestions">
          {suggestions.map((hit, i) => (
            <li key={`${hit.bundleId}:${hit.class}`} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected={i === activeIdx}
                class={'rab-n-quickopen-item' + (i === activeIdx ? ' active' : '')}
                data-testid="quickopen-suggestion"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(hit)}
              >
                <span class="rab-n-quickopen-name">{hit.simpleName || hit.class}</span>
                <span class="rab-n-quickopen-fqcn">{hit.class}</span>
                {(hit.plugin || hit.bundle) && (
                  <span class="rab-n-quickopen-meta">{hit.plugin || hit.bundle}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SourceDialogQuickOpen({
  baseUrl,
  inputRef,
  value,
  seedSeq,
  onChange,
  onPickSuggestion,
  onSubmit,
}: {
  baseUrl?: string;
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  seedSeq?: number;
  onChange: (value: string) => void;
  onPickSuggestion?: (fqcn: string, bundleId: number | undefined, line?: number) => void;
  onSubmit: (e: Event) => void;
}) {
  return (
    <form class="rab-n-modal-quickopen" onSubmit={onSubmit} data-testid="source-dialog-quickopen">
      <ClassSearchInput
        baseUrl={baseUrl}
        inputRef={inputRef}
        value={value}
        seedSeq={seedSeq}
        placeholder="Fully qualified class name, search prefix, or Class:line"
        onChange={onChange}
        onPickSuggestion={onPickSuggestion}
      />
      <button type="submit" class="rab-n-button" disabled={!value.trim()}>Decompile</button>
    </form>
  );
}

export function SourceDialogEmpty({
  baseUrl,
  value,
  seedSeq,
  lastUndo,
  onChange,
  onPickSuggestion,
  onSubmit,
  onUndo,
}: {
  baseUrl?: string;
  value: string;
  seedSeq?: number;
  lastUndo: ClosedSnapshot | undefined;
  onChange: (value: string) => void;
  onPickSuggestion?: (fqcn: string, bundleId: number | undefined, line?: number) => void;
  onSubmit: (e: Event) => void;
  onUndo: () => void;
}) {
  return (
    <div class="rab-n-modal-empty" data-testid="source-dialog-empty">
      <p class="rab-n-subtle">No open class tabs. Click any Java type in the browser, or search for a class below.</p>
      <form class="rab-n-modal-empty-form" onSubmit={onSubmit}>
        <ClassSearchInput
          baseUrl={baseUrl}
          value={value}
          seedSeq={seedSeq}
          placeholder="Search class name or enter FQCN / Class:line"
          onChange={onChange}
          onPickSuggestion={onPickSuggestion}
        />
        <button type="submit" class="rab-n-button" disabled={!value.trim()}>Decompile</button>
        {lastUndo && (
          <button type="button" class="rab-n-button" onClick={onUndo}>
            Undo close ({lastUndo.label})
          </button>
        )}
      </form>
    </div>
  );
}
