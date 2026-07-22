import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installChromeMock } from '../test/chromeMock';
import {
  dismissUpdateReady,
  dismissWhatsNew,
  getUpdateStatus,
  onUpdateStatusChange,
  patchUpdateStatus,
} from './updateStatus';

describe('updateStatus store', () => {
  beforeEach(() => {
    installChromeMock();
  });

  it('defaults to empty', async () => {
    expect(await getUpdateStatus()).toEqual({});
  });

  it('merges patches without dropping other fields', async () => {
    await patchUpdateStatus({ whatsNew: { previousVersion: '0.1.0', version: '0.2.0' } });
    await patchUpdateStatus({ updateReady: { version: '0.3.0' } });
    const s = await getUpdateStatus();
    expect(s.whatsNew).toEqual({ previousVersion: '0.1.0', version: '0.2.0' });
    expect(s.updateReady).toEqual({ version: '0.3.0' });
  });

  it('dismissWhatsNew clears only the whatsNew field', async () => {
    await patchUpdateStatus({
      whatsNew: { version: '0.2.0' },
      updateReady: { version: '0.3.0' },
    });
    await dismissWhatsNew();
    const s = await getUpdateStatus();
    expect(s.whatsNew).toBeUndefined();
    expect(s.updateReady).toEqual({ version: '0.3.0' });
  });

  it('dismissUpdateReady clears only the updateReady field', async () => {
    await patchUpdateStatus({
      whatsNew: { version: '0.2.0' },
      updateReady: { version: '0.3.0' },
    });
    await dismissUpdateReady();
    const s = await getUpdateStatus();
    expect(s.updateReady).toBeUndefined();
    expect(s.whatsNew).toEqual({ version: '0.2.0' });
  });

  it('notifies subscribers on change and stops after unsubscribe', async () => {
    const cb = vi.fn();
    const off = onUpdateStatusChange(cb);
    await patchUpdateStatus({ updateReady: { version: '0.2.0' } });
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({ updateReady: { version: '0.2.0' } }));
    off();
    cb.mockClear();
    await patchUpdateStatus({ lastCheckedAt: 123 });
    expect(cb).not.toHaveBeenCalled();
  });
});
