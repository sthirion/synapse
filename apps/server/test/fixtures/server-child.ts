/**
 * The server process of `server-process.spec.ts`: the real `main()` with its signal handlers, with
 * the fixture slide types added. With `ZQ_HOLD_ANSWERS` set, accepted answers stay waiting and a
 * `zq_answer_waiting` line says so.
 */
import { RESPONSE_FLUSH_MS, ResponseQueue } from '../../src/live/response-queue.js';
import { main } from '../../src/main.js';
import { slideRegistry } from '../../src/slides/registry.js';
import { fixtureRegistry } from './slide-types.js';

Object.assign(slideRegistry, fixtureRegistry);

if (process.env['ZQ_HOLD_ANSWERS']) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((handler: () => void, ms?: number) =>
    real(handler, ms === RESPONSE_FLUSH_MS ? 600_000 : ms)) as unknown as typeof setTimeout;
  // Called with the queue as `this` below.
  const accept = ResponseQueue.prototype.accept;
  ResponseQueue.prototype.accept = function (this: ResponseQueue, ...args) {
    accept.apply(this, args);
    process.stdout.write(`${JSON.stringify({ msg: 'zq_answer_waiting' })}\n`);
  };
}

await main();
