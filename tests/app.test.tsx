import { describe, expect, it, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '../src/App';

describe('Revise App end-to-end UI integration', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('boots into minimal one-pane editor, toggles Preview, opens Export and Storage modals', async () => {
    render(<App />);

    // Wait for boot into minimal editor with floating Preview & Export buttons
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Preview/i })).toBeTruthy();
    });

    // Switch to typeset Preview mode
    fireEvent.click(screen.getByRole('button', { name: /Preview/i }));

    await waitFor(() => {
      expect(screen.getByText('Abstract')).toBeTruthy();
      expect(screen.getByText('References')).toBeTruthy();
    });

    // Return to Write mode
    fireEvent.click(screen.getByRole('button', { name: /Write/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /More Options/i })).toBeTruthy();
    });

    // Open Export modal and verify self-contained LaTeX preview
    fireEvent.click(screen.getByRole('button', { name: /Export/i }));
    await waitFor(() => {
      expect(screen.getByText(/Export LaTeX/i)).toBeTruthy();
      expect(screen.getByText(/\\usepackage\{lmodern\}/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    // Open More Options -> Local Storage & Backups
    fireEvent.click(screen.getByRole('button', { name: /More Options/i }));
    fireEvent.click(screen.getByText(/Local Storage & Backups/i));

    await waitFor(() => {
      expect(screen.getByText(/Local Storage & Zero-Cloud Privacy/i)).toBeTruthy();
    });
  });
});
