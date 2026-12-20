import { emailSchema } from '@synapse/shared';
import type { App } from '../app.js';
import { ValidationError } from '../errors.js';
import type { OutboxStore } from '../mail/outbox-transport.js';

const INVALID_TO = [{ path: 'to', message: 'A valid email address is required.' }];

/** Development and test only: the captured mail of one address, oldest first. */
export function registerDevOutbox(app: App, store: OutboxStore): void {
  app.get('/api/dev/outbox', (c) => {
    const values = c.req.queries('to') ?? [];
    const parsed = values.length === 1 ? emailSchema.safeParse(values[0]) : undefined;
    if (!parsed?.success) throw new ValidationError(INVALID_TO);

    const messages = store
      .listFor(parsed.data)
      .map(({ kind, subject, text, links, sentAt }) => ({ kind, subject, text, links, sentAt }));
    return c.json({ messages });
  });
}
