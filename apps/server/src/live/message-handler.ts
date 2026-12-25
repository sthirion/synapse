import { controlCommand, respondRequest, type LiveAck, type LiveErrorCode } from '@synapse/shared';
import type { Logger } from '../logger.js';
import { answerRights, commandRights, type AccessDeps, type Admission } from './access.js';
import { MessageLimiter } from './message-limiter.js';
import { safeError } from './safe-error.js';
import type { LiveClient, SessionRuntime } from './session-runtime.js';

export interface MessageHandlerOptions extends Admission {
  access: AccessDeps;
  runtime: Pick<SessionRuntime, 'execute' | 'end' | 'respond'>;
  client: Pick<LiveClient, 'disconnect'>;
  logger: Logger;
  /** True once the server stop has begun: nothing is accepted or acked any more. */
  stopped?: () => boolean;
}

/** Handles everything one socket sends. Nothing thrown here reaches the caller. */
export function createMessageHandler({
  sessionId,
  credential,
  access,
  runtime,
  client,
  logger,
  stopped,
}: MessageHandlerOptions): (event: string, ...args: unknown[]) => void {
  const limiter = new MessageLimiter(access.now);
  const { role } = credential;

  /** A participant's answer. Only refusals are logged here; stored ones are logged per batch. */
  const answer = (args: unknown[], reply: ((ack: LiveAck) => void) | null): void => {
    // The slide id is logged only once the message has passed its schema.
    const send = (ack: LiveAck, slideId?: string): void => {
      if (!ack.ok) {
        logger.info('live_response', {
          sessionId,
          slideId,
          participantId: credential.role === 'participant' ? credential.participantId : undefined,
          result: ack.error,
        });
      }
      reply?.(ack);
    };
    const refuse = (error: LiveErrorCode): void => send({ ok: false, error });

    if (credential.role !== 'participant') return refuse('forbidden');
    const { participantId } = credential;
    const rights = answerRights(access, sessionId, participantId);
    if (rights === 'removed') {
      refuse('forbidden');
      client.disconnect();
      return;
    }
    const parsed = args.length === 1 ? respondRequest.safeParse(args[0]) : undefined;
    if (!parsed?.success) return refuse('invalid_response');
    const { slideId } = parsed.data;
    if (rights === 'ended') return send({ ok: false, error: 'session_ended' }, slideId);
    runtime.respond(participantId, parsed.data, (ack) => send(ack, slideId));
  };

  return (event, ...args) => {
    if (stopped?.()) return;
    // Socket.IO appends the ack function; a client cannot send one.
    const last = args.at(-1);
    const respond =
      typeof last === 'function' ? (args.pop(), last as (ack: LiveAck) => void) : null;
    const refuse = (error: LiveErrorCode): void => respond?.({ ok: false, error });
    let command: string | undefined;
    try {
      if (!limiter.tryAccept()) {
        refuse('rate_limited');
        return;
      }
      if (event === 'respond') {
        answer(args, respond);
        return;
      }
      // The name and payload of an unknown event are the client's text: neither is logged.
      if (event !== 'control') {
        logger.debug('live_unknown_event', { sessionId, role });
        return;
      }
      if (credential.role !== 'host') {
        refuse('forbidden');
        return;
      }
      const parsed = args.length === 1 ? controlCommand.safeParse(args[0]) : undefined;
      if (!parsed?.success) {
        refuse('invalid_command');
        return;
      }
      command = parsed.data.cmd;
      const log = (result: string): void =>
        logger.info('live_command', { sessionId, userId: credential.userId, command, result });
      const rights = commandRights(access, sessionId, credential);
      if (rights !== 'ok') {
        const error = rights === 'forbidden' ? 'forbidden' : 'session_ended';
        log(error);
        refuse(error);
        if (rights === 'forbidden') client.disconnect();
        if (rights === 'gone') runtime.end('host');
        return;
      }
      const outcome = runtime.execute(parsed.data);
      log(outcome.ack.ok ? 'ok' : outcome.ack.error);
      respond?.(outcome.ack);
      outcome.finish?.();
    } catch (error) {
      // No ack: the client times out and nothing is claimed about the command.
      logger.error('live_message_failed', { sessionId, role, command, error: safeError(error) });
    }
  };
}
