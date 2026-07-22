import { useState } from 'react';
import type { UpdateStatus } from '../state/updateStatus';
import { dismissUpdateReady } from '../state/updateStatus';

// A slim strip under the header that surfaces the two update signals the service
// worker records (see state/updateStatus.ts):
//
//   • updateReady — Chrome has a newer build downloaded and waiting. Offer a
//     reload that applies it now (chrome.runtime.reload restarts the extension on
//     the pending version — the same thing a browser restart would do, just now).
//   • whatsNew    — a newer build is already running; invite the user into the
//     release notes.
//
// updateReady wins the slot when both are set: getting onto the new code matters
// more than reading notes about the current one. Renders nothing when idle.
export function UpdateBanner({
  status,
  onOpenWhatsNew,
}: {
  status: UpdateStatus;
  onOpenWhatsNew: () => void;
}) {
  const [applying, setApplying] = useState(false);

  if (status.updateReady) {
    const v = status.updateReady.version;
    const apply = async () => {
      setApplying(true);
      // requestUpdateCheck is throttled, so only ever from a user gesture like this.
      // It makes sure the download is finalised before we reload (a reported-but-
      // unfinished download is a known race). Best-effort — reload regardless.
      try {
        await chrome.runtime.requestUpdateCheck?.();
      } catch {
        /* throttled or unsupported — reload still applies a finished download */
      }
      chrome.runtime.reload();
    };
    return (
      <div className="update-banner update-banner--ready" role="status">
        <span className="update-banner-icon" aria-hidden="true">
          ⬆
        </span>
        <span className="update-banner-text">
          Version {v} is ready.{' '}
          <span className="update-banner-sub">Updating restarts the extension.</span>
        </span>
        <button className="update-banner-btn" onClick={() => void apply()} disabled={applying}>
          {applying ? 'Updating…' : 'Update now'}
        </button>
        <button
          className="update-banner-x"
          title="Dismiss"
          aria-label="Dismiss update notice"
          onClick={() => void dismissUpdateReady()}
          disabled={applying}
        >
          ✕
        </button>
      </div>
    );
  }

  if (status.whatsNew) {
    const v = status.whatsNew.version;
    return (
      <button className="update-banner update-banner--news" onClick={onOpenWhatsNew}>
        <span className="update-banner-icon" aria-hidden="true">
          ✨
        </span>
        <span className="update-banner-text">
          Updated to version {v}. <span className="update-banner-sub">See what’s new →</span>
        </span>
      </button>
    );
  }

  return null;
}
