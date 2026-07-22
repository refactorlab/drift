// Background service worker (MV3). Three jobs:
//   1. Open the side panel on demand (needs a user gesture).
//   2. Toolbar click opens the side panel.
//   3. Download GitHub Actions artifacts — done HERE because an extension SW
//      with host_permissions is CORS-exempt for the signed-blob redirect. We
//      fetch with the user's GitHub session cookies and unzip the result.

import type { Message, Response as MsgResponse } from '../core/messaging';
import { downloadArtifact } from './download';
import { patchUpdateStatus } from '../state/updateStatus';

chrome.runtime.onInstalled.addListener((details) => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => void 0);

  // A newer build just replaced the old one. Stash the version delta so the side
  // panel can surface "what's new" on next open (previousVersion is undefined if
  // the old build predates this feature). The running code IS the latest now, so
  // any earlier "reload to update" nudge is stale — drop it.
  if (details.reason === 'update') {
    void patchUpdateStatus({
      whatsNew: {
        previousVersion: details.previousVersion,
        version: chrome.runtime.getManifest().version,
      },
      updateReady: undefined,
    });
  }
});

// Chrome has DOWNLOADED a newer build and is holding it until the extension goes
// idle (service worker not running) — which for an active user can be a long time.
// Record it so the panel can offer an explicit reload. We deliberately do NOT call
// chrome.runtime.reload() here: that would tear down an open chat / in-flight scan
// without warning. The user pushes the button.
chrome.runtime.onUpdateAvailable.addListener((details) => {
  void patchUpdateStatus({ updateReady: { version: details.version } });
});

chrome.runtime.onMessage.addListener(
  (msg: Message, sender, sendResponse: (r: MsgResponse) => void) => {
    if (msg.type === 'OPEN_SIDE_PANEL') {
      const tabId = msg.tabId ?? sender.tab?.id;
      const open = async () => {
        try {
          if (tabId !== undefined) {
            await chrome.sidePanel.open({ tabId });
          } else {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab?.windowId !== undefined) await chrome.sidePanel.open({ windowId: tab.windowId });
          }
          sendResponse({ ok: true });
        } catch (e) {
          sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
        }
      };
      void open();
      return true;
    }

    if (msg.type === 'FETCH_ARTIFACT') {
      void downloadArtifact(msg.url, msg.binary).then((fetched) => sendResponse({ ok: true, fetched }));
      return true; // async response
    }

    return false;
  },
);
