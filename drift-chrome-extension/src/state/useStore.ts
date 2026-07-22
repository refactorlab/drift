// Reactive store for the side panel: account + settings. Reads initial state
// from chrome.storage and stays in sync via storage-change listeners.

import { useEffect, useState } from 'react';
import { getAuth, onAuthChange, type AuthState } from '../auth/google';
import { DEFAULT_SETTINGS, getSettings, onSettingsChange, type Settings } from './settings';
import {
  DEFAULT_UPDATE_STATUS,
  getUpdateStatus,
  onUpdateStatusChange,
  type UpdateStatus,
} from './updateStatus';

export interface Store {
  ready: boolean;
  auth: AuthState | null;
  settings: Settings;
  /** Update-lifecycle signals (what's-new pending / a downloaded build waiting). */
  updateStatus: UpdateStatus;
}

export function useStore(): Store {
  const [ready, setReady] = useState(false);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus>(DEFAULT_UPDATE_STATUS);

  useEffect(() => {
    let active = true;
    void Promise.all([getAuth(), getSettings(), getUpdateStatus()]).then(([a, s, u]) => {
      if (!active) return;
      setAuth(a);
      setSettings(s);
      setUpdateStatus(u);
      setReady(true);
    });
    const offAuth = onAuthChange(setAuth);
    const offSettings = onSettingsChange(setSettings);
    const offUpdate = onUpdateStatusChange(setUpdateStatus);
    return () => {
      active = false;
      offAuth();
      offSettings();
      offUpdate();
    };
  }, []);

  return { ready, auth, settings, updateStatus };
}
