// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { EngineStatus } from '../../src/renderer/audio/engine';
import { ListeningStatus } from '../../src/renderer/ui/ListeningStatus';

const engine = (model: EngineStatus['model'] = { state: 'ready', progress: 1 }): EngineStatus => ({ call: 'on', mic: 'on', model, queued: 0 });

describe('ListeningStatus', () => {
  afterEach(cleanup);

  it('says the speech engine is restarting instead of failed', () => {
    render(<ListeningStatus engine={engine({ state: 'loading', progress: 1, restarting: true })} />);
    expect(screen.getByText(/Speech model: restarting/)).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/)).toBeNull();
  });

  it('warns when there is no backup AI provider', () => {
    render(<ListeningStatus engine={engine()} noFallback="Only NVIDIA has a key, so there is no backup AI." />);
    expect(screen.getByText(/no backup AI/)).toBeTruthy();
  });

  it('shows a small chip in the compact copilot', () => {
    render(<ListeningStatus engine={engine()} compact noFallback="Only NVIDIA has a key." />);
    expect(screen.getByText(/AI: no backup/)).toBeTruthy();
    expect(screen.queryByText('Only NVIDIA has a key.')).toBeNull();
  });

  it('shows nothing extra with a fallback', () => {
    render(<ListeningStatus engine={engine()} />);
    expect(screen.queryByText(/no backup/)).toBeNull();
  });
});
