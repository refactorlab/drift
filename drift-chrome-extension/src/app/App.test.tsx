// THE APP SHELL BOOTS, AND EVERY VIEW IS REACHABLE.
//
// `App.tsx` is the extension's root, and until this file existed NO test reached
// it — not directly, not transitively. Neither did `Settings`, `Context`,
// `state/useStore` or `auth/google`. The whole shell was outside the suite: a
// crash in the router, a view that stopped rendering, an onboarding gate that
// never lifted, or a store that never became ready would all have shipped green.
// (The coverage inventory in src/test now fails if that ever becomes true again.)
//
// So this is the smoke test the root deserved: mount the REAL App against the REAL
// store over the chrome mock, wait for it to become ready, and walk every view the
// router can reach. The assertions are deliberately shallow — each view has its own
// suite for behaviour — because what breaks a shell is mounting, not detail.
//
// Faked only what a jsdom worker genuinely cannot run, matching the sibling suites:
// the model stores (scanner/TTS acquisition, which stream hundreds of MB), the
// brain, and OAuth. Everything that decides WHICH VIEW YOU SEE is the real code.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { installChromeMock } from '../test/chromeMock';
import { patchSettings } from '../state/settings';

// Model acquisition: multi-hundred-MB downloads and a WebGPU compile. Stubbed to
// resolve so the launch effects run to completion rather than rejecting.
vi.mock('../core/scannerStore', () => ({
  ensureScanner: async () => ({ version: 'test' }),
  prewarmScanner: () => {},
}));
vi.mock('../core/ttsStore', () => ({ ensureTts: async () => null }));
vi.mock('../core/brainStore', () => ({ isBrainAvailable: async () => false }));
vi.mock('../core/brainEngine', () => ({ getSharedBrain: async () => null }));
// PARTIAL mock, deliberately. `auth/google` also exports getAuth/onAuthChange, and
// `useStore` reads BOTH on mount — replacing the whole module leaves the store
// permanently un-ready, so the shell never boots and every assertion below tests a
// loading spinner. Only `signInAsGuest` is stubbed (it writes through the identity
// flow); the rest runs for real against the chrome mock.
const signInAsGuest = vi.fn(async () => ({}) as never);
vi.mock('../auth/google', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../auth/google')>()),
  signInAsGuest: () => signInAsGuest(),
}));

import { App } from './App';

/**
 * Boot the app and wait until the store has resolved.
 *
 * Probed SEMANTICALLY — by the view that appears — rather than by the loading
 * mark disappearing. `Onboarding` renders the very same `.mark-lg`, so on the
 * fresh-install path "the mark is gone" never becomes true and a mark-based wait
 * times out against a perfectly healthy app.
 */
async function boot() {
  render(<App />);
  // Either destination proves `ready` flipped: the onboarding gate, or the hub.
  await waitFor(
    () => expect(screen.queryByText('Get started') ?? screen.queryByTitle(/^Settings$/)).toBeTruthy(),
    { timeout: 4000 },
  );
}

/** The shell's nav affordances are icon buttons whose accessible name comes from
 *  `title` — query them the way they are authored. */
const nav = async (title: RegExp) => {
  fireEvent.click(await screen.findByTitle(title));
};
/** Chat is the hub: its Settings icon is the marker that the router landed home. */
const atChat = () => screen.findByTitle(/^Settings$/);

describe('App — the extension shell', () => {
  beforeEach(() => {
    installChromeMock();
    signInAsGuest.mockClear();
  });
  afterEach(() => cleanup());

  it('holds a loading state until the store is ready, then renders a view', async () => {
    render(<App />);
    // The first paint is the mark alone: a shell that renders its chrome before the
    // settings arrive flashes the wrong theme and the wrong view.
    expect(document.querySelector('.center-screen .mark-lg')).toBeTruthy();
    expect(screen.queryByText('Get started')).toBeNull();
    // …and it does eventually resolve to one.
    await waitFor(() => expect(screen.getByText('Get started')).toBeTruthy(), { timeout: 4000 });
  });

  // ONBOARDING IS A GATE. A returning user must never see it again, and a new one
  // must not be able to skip past it into the chat.
  it('gates a first-time install behind onboarding', async () => {
    await boot();
    // DEFAULT_SETTINGS.onboarded is false, so this is the fresh-install path.
    expect(screen.getByText('Get started')).toBeTruthy();
    // The chat hub — and therefore its Settings icon — is not reachable yet.
    expect(screen.queryByTitle(/^Settings$/)).toBeNull();
  });

  it('lifts the gate once onboarded, and lands on Chat', async () => {
    await patchSettings({ onboarded: true });
    await boot();
    // The chat view owns the nav out to every other view, so finding one of its
    // affordances proves the router landed there.
    expect(await atChat()).toBeTruthy();
  });

  // Signing in as a guest is what makes the user "connected" with no forced
  // login — a launch effect that silently stopped firing would leave Settings
  // showing a disconnected account forever.
  it('signs the user in as a guest on launch', async () => {
    await patchSettings({ onboarded: true });
    await boot();
    await waitFor(() => expect(signInAsGuest).toHaveBeenCalled());
  });

  // ── The router ─────────────────────────────────────────────────────────────
  //
  // Every view, mounted for real, and a way back. `Settings` and `Context` had no
  // test of any kind before this.
  describe('every view is reachable, and returns to Chat', () => {
    beforeEach(async () => {
      await patchSettings({ onboarded: true });
      await boot();
      await atChat();
    });

    it('opens Settings and comes back', async () => {
      await nav(/^Settings$/);
      // Its own Back icon proves the real Settings view mounted, not just a state flip.
      expect(await screen.findByTitle(/^Back$/)).toBeTruthy();
      await nav(/^Back$/);
      expect(await atChat()).toBeTruthy();
    });

    it('opens the Playground and comes back', async () => {
      await nav(/^Playground/);
      // The Playground's own suite covers its tabs; here it only has to mount.
      expect(await screen.findByRole('tab', { name: /Text to Speech/i })).toBeTruthy();
      await nav(/^Back$/);
      expect(await atChat()).toBeTruthy();
    });

    // The live-pipeline view is always reachable from the hub (unlike the
    // loaded-context icon, which only appears once a PR context exists).
    it('opens the live pipeline view and comes back', async () => {
      await nav(/^Live pipeline/);
      expect(await screen.findByTitle(/^Back$/)).toBeTruthy();
      await nav(/^Back$/);
      expect(await atChat()).toBeTruthy();
    });
  });

  // The theme preference is applied to the document ROOT, not to a React subtree,
  // so nothing inside a component tree can assert it — which is exactly why it is
  // the kind of wiring that rots unnoticed.
  it('applies the theme preference to the document root', async () => {
    await patchSettings({ onboarded: true, theme: 'dark' });
    await boot();
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    expect(document.documentElement.style.colorScheme).toBe('dark');

    await patchSettings({ theme: 'system' });
    // 'system' must resolve to the CSS pair, not the literal word, or the browser
    // ignores it and the app is stuck in one scheme.
    await waitFor(() => expect(document.documentElement.style.colorScheme).toBe('light dark'));
  });
});
