import { z } from 'zod';

// The server's Content Security Policy has no 'unsafe-eval': Zod must not probe `new Function`.
z.config({ jitless: true });
