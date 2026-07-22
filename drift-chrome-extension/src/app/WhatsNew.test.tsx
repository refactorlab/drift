import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { installChromeMock } from '../test/chromeMock';
import { WhatsNew } from './WhatsNew';
import { getUpdateStatus, patchUpdateStatus } from '../state/updateStatus';
import { CHANGELOG } from '../core/changelog';

describe('WhatsNew view', () => {
  beforeEach(() => {
    installChromeMock();
  });

  it('renders the release headline for the current build', () => {
    render(<WhatsNew previousVersion="0.0.1" onBack={() => {}} />);
    // The mock manifest reports 0.1.0, so the shipped 0.1.0 note shows.
    expect(screen.getByText(CHANGELOG[CHANGELOG.length - 1].title)).toBeTruthy();
  });

  it('clears the pending what\'s-new flag on mount', async () => {
    await patchUpdateStatus({ whatsNew: { previousVersion: '0.0.1', version: '0.1.0' } });
    render(<WhatsNew previousVersion="0.0.1" onBack={() => {}} />);
    await waitFor(async () => expect((await getUpdateStatus()).whatsNew).toBeUndefined());
  });

  it('shows an up-to-date empty state when there is nothing newer', () => {
    // previousVersion === current (0.1.0) → no notes.
    render(<WhatsNew previousVersion="0.1.0" onBack={() => {}} />);
    expect(screen.getByText(/on the latest version/i)).toBeTruthy();
  });

  it('"Got it" calls back', () => {
    const onBack = vi.fn();
    render(<WhatsNew previousVersion="0.0.1" onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(onBack).toHaveBeenCalled();
  });
});
