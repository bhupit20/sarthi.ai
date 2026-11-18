import { describe, expect, it } from 'vitest';
import { CALL_END_MISSES, CallTracker, detectCall, type DetectedCall } from '../../../src/core/audio/calls';

describe('detectCall', () => {
  it('finds Google Meet in a browser window, with its code', () => {
    expect(detectCall(['Inbox - Gmail', 'Meet - abc-defg-hij'])).toEqual({ app: 'meet', meetCode: 'abc-defg-hij' });
    expect(detectCall(['Meet – Weekly sync with Acme'])).toEqual({ app: 'meet' });
    expect(detectCall(['https://meet.google.com/xyz-abcd-efg'])).toEqual({ app: 'meet', meetCode: 'xyz-abcd-efg' });
  });

  it('finds Zoom, Teams and Webex meetings', () => {
    expect(detectCall(['Zoom Meeting'])).toEqual({ app: 'zoom' });
    expect(detectCall(['Meeting in General | Microsoft Teams'])).toEqual({ app: 'teams' });
    expect(detectCall(['Call with Sarah Lee | Microsoft Teams'])).toEqual({ app: 'teams' });
    expect(detectCall(['Cisco Webex Meetings - Weekly meeting'])).toEqual({ app: 'webex' });
  });

  it('finds Zoom from its in-meeting helper when window titles are not readable', () => {
    expect(detectCall([], ['/Applications/zoom.us.app/Contents/Frameworks/CptHost.app/Contents/MacOS/CptHost'])).toEqual({ app: 'zoom' });
  });

  it('ignores apps that are open without a call', () => {
    expect(detectCall(['Zoom Workplace', 'Chat | Microsoft Teams', 'Google Meet', 'Meeting notes.docx', 'Home - Webex'], ['/Applications/zoom.us.app/Contents/MacOS/zoom.us'])).toBeNull();
    expect(detectCall([])).toBeNull();
  });
});

describe('CallTracker', () => {
  it('starts at once, keeps a short gap, and ends after several misses', () => {
    const events: Array<DetectedCall | null> = [];
    const tracker = new CallTracker((c) => events.push(c));
    tracker.look(null);
    tracker.look({ app: 'zoom' });
    tracker.look({ app: 'zoom' });
    tracker.look(null);
    tracker.look({ app: 'zoom' });
    expect(events).toEqual([{ app: 'zoom' }]);
    for (let i = 0; i < CALL_END_MISSES; i++) tracker.look(null);
    expect(events).toEqual([{ app: 'zoom' }, null]);
    expect(tracker.active).toBeNull();
  });

  it('reports a Meet code seen after the call started, and keeps it when a look shows none', () => {
    const events: Array<DetectedCall | null> = [];
    const tracker = new CallTracker((c) => events.push(c));
    tracker.look({ app: 'meet' });
    tracker.look({ app: 'meet', meetCode: 'abc-defg-hij' });
    tracker.look({ app: 'meet' });
    expect(events).toEqual([{ app: 'meet' }, { app: 'meet', meetCode: 'abc-defg-hij' }]);
    expect(tracker.active).toEqual({ app: 'meet', meetCode: 'abc-defg-hij' });
  });
});
