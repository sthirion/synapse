import {
  displaySessionRequest,
  joinSessionRequest,
  type DisplaySessionResponse,
} from '@synapse/shared';
import type { Context } from 'hono';
import type { App } from '../app.js';
import type { Logger } from '../logger.js';
import type { AppEnv } from '../middleware.js';
import { clientIpKey } from '../workspaces/invitation-limits.js';
import { parseJsonBody } from '../workspaces/parse-body.js';
import {
  displayCookieName,
  participantCookieName,
  readParticipantToken,
  setLiveCookie,
} from './cookies.js';
import type { JoinService } from './join-service.js';
import { guardFailedTries, type FailedTryLimiter } from './limits.js';

export const LIVE_PATH = '/api/live';

export interface LiveRoutesOptions {
  service: JoinService;
  logger: Logger;
  /** Called after a new participant is stored (not for a return to a seat). */
  onParticipantJoined?: (sessionId: string) => void;
  /** Whether the cookies carry `Secure`. */
  secureCookies: boolean;
  /** Shared by lookups and joins; absent means no limit (test seam). */
  joinLimiter?: FailedTryLimiter | undefined;
  /** Its own counter, so mistyped codes in a room cannot block the big screen. */
  displayLimiter?: FailedTryLimiter | undefined;
}

/**
 * The public routes by code and display token. The origin check covers the two `POST`s. A join and
 * an exchange validate the body first, then apply the limit; a lookup applies the limit first.
 */
export function registerLiveRoutes(
  app: App,
  {
    service,
    logger,
    onParticipantJoined,
    secureCookies,
    joinLimiter,
    displayLimiter,
  }: LiveRoutesOptions,
): void {
  const ipKey = (c: Context<AppEnv>): string => clientIpKey(c.req.raw.headers);

  app.get(`${LIVE_PATH}/codes/:code`, (c) => {
    const body = guardFailedTries(joinLimiter, ipKey(c), () =>
      service.lookup(c.req.param('code'), (sessionId) => readParticipantToken(c, sessionId)),
    );
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });

  app.post(`${LIVE_PATH}/join`, async (c) => {
    const request = await parseJsonBody(c, joinSessionRequest);
    const { body, token } = guardFailedTries(joinLimiter, ipKey(c), () =>
      service.join(request, (sessionId) => readParticipantToken(c, sessionId)),
    );
    c.header('Cache-Control', 'no-store');
    if (token === undefined) return c.json(body);
    setLiveCookie(c, participantCookieName(body.sessionId), token, secureCookies);
    logger.info('participant_joined', {
      requestId: c.get('requestId'),
      sessionId: body.sessionId,
      participantId: body.participant.id,
    });
    onParticipantJoined?.(body.sessionId);
    return c.json(body, 201);
  });

  app.post(`${LIVE_PATH}/display`, async (c) => {
    const { token } = await parseJsonBody(c, displaySessionRequest);
    const sessionId = guardFailedTries(displayLimiter, ipKey(c), () =>
      service.exchangeDisplayToken(token),
    );
    setLiveCookie(c, displayCookieName(sessionId), token, secureCookies);
    logger.info('display_joined', { requestId: c.get('requestId'), sessionId });
    c.header('Cache-Control', 'no-store');
    const body: DisplaySessionResponse = { sessionId };
    return c.json(body);
  });
}
