import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { installChromeMock } from '../test/chromeMock';
import { UpdateBanner } from './UpdateBanner';
import { getUpdateStatus, patchUpdateStatus } from '../state/updateStatus';

describe('UpdateBanner', () => {
  beforeEach(() => {
    installChromeMock();
  });

  it('renders nothing when there is no update signal', () => {
    const { container } = render(<UpdateBanner status={{}} onOpenWhatsNew={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  it('shows the what\'s-new invite and calls the handler on click', () => {
    const onOpen = vi.fn();
    render(<UpdateBanner status={{ whatsNew: { version: '0.2.0' } }} onOpenWhatsNew={onOpen} />);
    fireEvent.click(screen.getByText(/Updated to version 0\.2\.0/));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('prioritises the "ready to reload" banner over what\'s-new', () => {
    render(
      <UpdateBanner
        status={{ whatsNew: { version: '0.2.0' }, updateReady: { version: '0.3.0' } }}
        onOpenWhatsNew={() => {}}
      />,
    );
    expect(screen.getByText(/Version 0\.3\.0 is ready/)).toBeTruthy();
    expect(screen.queryByText(/See what/)).toBeNull();
  });

  it('reloads the extension when Reload is clicked', async () => {
    const reload = vi.spyOn(chrome.runtime, 'reload');
    const check = vi.spyOn(chrome.runtime, 'requestUpdateCheck');
    render(<UpdateBanner status={{ updateReady: { version: '0.3.0' } }} onOpenWhatsNew={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(check).toHaveBeenCalled(); // finalise the download before reloading
  });

  it('dismisses the ready banner without reloading', async () => {
    const reload = vi.spyOn(chrome.runtime, 'reload');
    await patchUpdateStatus({ updateReady: { version: '0.3.0' } });
    render(<UpdateBanner status={{ updateReady: { version: '0.3.0' } }} onOpenWhatsNew={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }));
    await waitFor(async () => expect((await getUpdateStatus()).updateReady).toBeUndefined());
    expect(reload).not.toHaveBeenCalled();
  });
});
