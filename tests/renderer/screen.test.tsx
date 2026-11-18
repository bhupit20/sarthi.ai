// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionState } from '../../src/core/meeting/session';
import { ScreenAsk } from '../../src/renderer/ui/ScreenAsk';

const IMG = 'data:image/jpeg;base64,QUJD';
const state = (over: Partial<SessionState> = {}) => ({ screen: null, ...over }) as SessionState;

describe('ScreenAsk', () => {
  afterEach(cleanup);

  it('shows the screenshot first and sends only on Send', async () => {
    const asked: Array<[string, string]> = [];
    render(<ScreenAsk state={state()} askScreen={(i, q) => asked.push([i, q])} dismissScreen={() => {}} copy={() => {}} capture={async () => ({ image: IMG })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask about my screen' }));
    const img = (await screen.findByAltText('The screenshot you are about to send')) as HTMLImageElement;
    expect(img.src).toBe(IMG);
    expect(asked).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByAltText('The screenshot you are about to send')).toBeNull();
    expect(asked).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Ask about my screen' }));
    await screen.findByAltText('The screenshot you are about to send');
    fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'What is this error?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(asked).toEqual([[IMG, 'What is this error?']]);
  });

  it('explains when the screenshot cannot be taken', async () => {
    render(<ScreenAsk state={state()} askScreen={() => {}} dismissScreen={() => {}} copy={() => {}} capture={async () => ({ error: 'SARTHI is not allowed to see your screen.' })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask about my screen' }));
    expect((await screen.findByRole('alert')).textContent).toBe('SARTHI is not allowed to see your screen.');
  });

  it('shows the answer and the words to say', () => {
    let closed = false;
    render(
      <ScreenAsk
        state={state({ screen: { question: 'What is this?', answer: 'A 404 on checkout.', say: 'I will fix it today.', busy: false } })}
        askScreen={() => {}}
        dismissScreen={() => (closed = true)}
        copy={() => {}}
      />,
    );
    expect(screen.getByText('A 404 on checkout.')).toBeTruthy();
    expect(screen.getByText('I will fix it today.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close the screen answer' }));
    expect(closed).toBe(true);
  });
});
