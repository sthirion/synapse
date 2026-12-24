import { describe, expect, it } from 'vitest';
import { SessionManager } from './session-manager.js';

describe('SessionManager', () => {
  const session = { sessionId: 's1', workspaceId: 'w1' };

  it('holds an added session', () => {
    const manager = new SessionManager();

    manager.add(session);

    expect(manager.get('s1')).toEqual(session);
  });

  it('forgets a removed session', () => {
    const manager = new SessionManager();
    manager.add(session);

    manager.remove('s1');

    expect(manager.get('s1')).toBeUndefined();
  });
});
