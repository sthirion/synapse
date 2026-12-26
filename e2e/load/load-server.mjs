/** The built server with the load-only slide type; `live-load.mjs` runs it as its own process. */
import process from 'node:process';
import { createSlideRegistry, slideTypeDefinitions } from '@synapse/shared';
import { startServer } from '../../apps/server/dist/server.js';
import { loadSlideType } from './load-slide-type.mjs';

try {
  await startServer({
    slideRegistry: createSlideRegistry([...slideTypeDefinitions, loadSlideType]),
  });
} catch (error) {
  process.stdout.write(
    `${JSON.stringify({ level: 'error', msg: 'startup_failed', name: error?.name })}\n`,
  );
  process.exitCode = 1;
}
