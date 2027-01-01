import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Glyph } from '../../ui/glyphs';
import { UNSAVED_PLACES } from '../sites/saved-places';
import { syncBrowserPath } from './launch-route';

interface LaunchBarProps {
  readonly displayName: string;
  readonly dirUrl: string;
  readonly onBack: (event: MouseEvent) => void;
  readonly isSaved: boolean;
  readonly sessionOnly?: boolean;
  readonly onToggleSaved: () => void;
  readonly copyBlock: string;
  readonly sharePath: string | null;
  readonly syncPath: string | null;
  readonly children: ComponentChildren;
}

/** Keep clipboard permission, fallback selection and focus local to the bar. */
export function LaunchBar({
  displayName, dirUrl, onBack, isSaved, sessionOnly, onToggleSaved, copyBlock, sharePath, syncPath, children
}: LaunchBarProps) {
  const [copyState, setCopyState] = useState<'copied' | { manual: string } | null>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const manualLink = useRef<HTMLInputElement>(null);
  const copyVersion = useRef<symbol | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    setCopyState(null);
    return () => {
      copyVersion.current = null;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, [sharePath, copyBlock]);
  useLayoutEffect(() => {
    if (copyState && copyState !== 'copied') {
      manualLink.current?.focus();
      manualLink.current?.select();
    }
  }, [copyState]);

  const copyLink = async () => {
    if (copyBlock) return;
    const shareUrl = sharePath ? new URL(sharePath, window.location.origin).href : window.location.href;
    const version = copyVersion.current = Symbol();
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    if (syncPath) syncBrowserPath(syncPath);
    try {
      await navigator.clipboard.writeText(shareUrl);
      if (version !== copyVersion.current) return;
      setCopyState('copied');
      copyTimerRef.current = window.setTimeout(() => setCopyState(null), 1800);
    } catch {
      if (version === copyVersion.current) setCopyState({ manual: shareUrl });
    }
  };
  const dismissCopy = () => {
    setCopyState(null);
    copyButton.current?.focus();
  };
  const copied = copyState === 'copied';
  const copyLabel = copyBlock || (copied ? 'Link copied' : 'Copy link');

  return (
    <nav class="launch-sticky-bar glass" aria-label="Launch controls">
      <div class="launch-sticky-inner">
        <div class="launch-sticky-left">
          <a class="launch-back" href={dirUrl} onClick={onBack}>
            <span>← Launches</span>
          </a>
          <span class="launch-sticky-sep" aria-hidden="true">/</span>
          <span class="launch-sticky-name">{displayName}</span>
        </div>

        <div class="launch-sticky-right">
          <button
            type="button"
            class="launch-icon-btn"
            aria-pressed={isSaved ? 'true' : 'false'}
            aria-label={isSaved ? 'Remove saved place' : 'Save place'}
            title={isSaved ? 'Remove saved place' : 'Save place'}
            onClick={onToggleSaved}
          >
            <Glyph id={isSaved ? 'star' : 'star-outline'} width={15} height={15} />
          </button>
          <button
            type="button"
            class="launch-icon-btn"
            ref={copyButton}
            disabled={!!copyBlock}
            aria-label={copyLabel}
            title={copyLabel}
            onClick={copyLink}
          >
            <Glyph id={copied && !copyBlock ? 'check' : 'copy'} width={15} height={15} />
          </button>
          <span class="sr-only" role="status">{copied && !copyBlock ? 'Link copied' : ''}</span>
          {children}
        </div>
      </div>
      {copyState && copyState !== 'copied' && !copyBlock && (
        <div class="launch-copy" onKeyDown={event => { if (event.key === 'Escape') dismissCopy(); }}>
          <span role="status">Couldn't copy</span>
          <input ref={manualLink} readOnly value={copyState.manual} aria-label="Launch link" onClick={event => event.currentTarget.select()} />
          <button type="button" class="launch-icon-btn" aria-label="Dismiss link" onClick={dismissCopy}>
            <Glyph id="close" width={12} height={12} />
          </button>
        </div>
      )}
      {sessionOnly && <span role="status" class="launch-keep"><Glyph id="warn" class="toast-glyph" width={15} height={15} />{UNSAVED_PLACES}</span>}
    </nav>
  );
}
