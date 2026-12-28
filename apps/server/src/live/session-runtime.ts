import type {
  ControlCommand,
  DisplayParticipantsEvent,
  EndedReason,
  HostParticipantsEvent,
  LiveAck,
  LiveRole,
  RespondRequest,
  SessionContentSnapshot,
  SessionState,
  SlideRegistry,
} from '@synapse/shared';
import type { Logger } from '../logger.js';
import type { ResponseRepository } from './response-repository.js';
import { safeError } from './safe-error.js';
import { SessionResponses, type CurrentSlide, type Reply } from './session-responses.js';
import type { RuntimeSessionRow, SessionRepository } from './session-repository.js';
import {
  isScoredSlide,
  participantStandings,
  rankPlayers,
  revealedScoredSlideIds,
  staffStandings,
} from './standings.js';
import {
  expireDeadline,
  transition,
  type LiveState,
  type Slides,
  type StateCommand,
  type Transition,
} from './state-machine.js';
import { Throttle } from './throttle.js';
import { createViews, type Views } from './views.js';

export const PARTICIPANTS_THROTTLE_MS = 250;
export const STANDINGS_THROTTLE_MS = 250;
export const DEADLINE_RETRY_MS = 1000;
/** The longest delay a Node timer takes. */
const MAX_TIMER_MS = 2_147_483_647;

export type ClientIdentity =
  | { role: 'host'; userId: string; authSessionId?: string }
  | { role: 'participant'; participantId: string; nickname: string }
  | { role: 'display' };

export type ServerEvent =
  'state' | 'participants' | 'counts' | 'results' | 'feedback' | 'standings' | 'removed' | 'ended';

/** One connected socket, as the runtime sees it. */
export interface LiveClient {
  readonly identity: ClientIdentity;
  send(event: ServerEvent, payload: object): void;
  disconnect(): void;
}

export interface RuntimeDeps {
  repository: SessionRepository;
  responses: ResponseRepository;
  registry: SlideRegistry;
  logger: Logger;
  now: () => number;
  /** Called once the session has ended, so the manager forgets it. */
  onEnded: () => void;
  /** Called when a host socket joins or leaves, with the number that stay. */
  onHostsChanged?: (count: number) => void;
}

export interface CommandOutcome {
  ack: LiveAck;
  /** What has to happen after the ack reaches the sender. */
  finish?: () => void;
}

const OK: CommandOutcome = { ack: { ok: true } };
const INVALID: CommandOutcome = { ack: { ok: false, error: 'invalid_command' } };
const ENDED: LiveAck = { ok: false, error: 'session_ended' };

/**
 * One active session: its state, its connected clients and its timers. Everything is synchronous,
 * so a command runs from its checks to its broadcast without anything in between.
 */
export class SessionRuntime {
  private readonly sessionId: string;
  private readonly title: string;
  private readonly joinCode: string | null;
  private readonly content: SessionContentSnapshot;
  private status: LiveState['status'];
  private state: SessionState;
  private readonly clients = new Set<LiveClient>();
  private deadlineTimer: NodeJS.Timeout | undefined;
  private readonly participantsThrottle: Throttle;
  /** For removals and restores; a delayed run sends what holds then. */
  private readonly standingsThrottle: Throttle;
  private readonly answers: SessionResponses;
  private disposed = false;

  constructor(
    row: RuntimeSessionRow,
    private readonly deps: RuntimeDeps,
  ) {
    this.sessionId = row.id;
    this.title = row.title;
    this.joinCode = row.joinCode;
    this.content = row.contentSnapshot;
    this.status = row.status;
    this.state = row.state;
    this.participantsThrottle = new Throttle(PARTICIPANTS_THROTTLE_MS, deps.now, () =>
      this.broadcastParticipants(),
    );
    this.standingsThrottle = new Throttle(STANDINGS_THROTTLE_MS, deps.now, () =>
      this.sendStandings(this.clients),
    );
    this.answers = new SessionResponses({
      ...deps,
      sessionId: this.sessionId,
      current: () => this.currentSlide(),
      clients: () => this.clients,
    });
    this.scheduleDeadline();
  }

  /**
   * Sends the client its first `state` (and list), then what its role is missing. Changes nothing
   * but storing the waiting answers. Throws on a failed view.
   */
  join(client: LiveClient): void {
    const { identity } = client;
    if (identity.role === 'participant') this.answers.flush();
    const views = this.views({ status: this.status, state: this.state }, this.deps.now());
    const slideId = this.currentSlide()?.slide.id;
    const response =
      identity.role === 'participant' && slideId !== undefined
        ? this.answers.answerOf(identity.participantId, slideId)
        : null;
    client.send('state', viewFor(views, identity, response));
    if (identity.role !== 'participant') {
      client.send('participants', this.participantsFor(this.readParticipants(), identity.role));
    }
    this.clients.add(client);
    if (identity.role === 'host') this.hostsChanged();
    this.answers.connected(client);
    this.sendStandings([client]);
  }

  /** A participant's answer; `reply` is not called for one that cannot be stored. */
  respond(participantId: string, request: RespondRequest, reply: Reply): void {
    if (this.disposed) return reply(ENDED);
    this.answers.respond(participantId, request, reply);
  }

  leave(client: LiveClient): void {
    if (this.clients.delete(client) && client.identity.role === 'host') this.hostsChanged();
  }

  /** Disconnects the host sockets whose user may no longer host. */
  dropHosts(lostRights: (identity: Extract<ClientIdentity, { role: 'host' }>) => boolean): void {
    for (const client of this.clientsWhere(
      (identity) => identity.role === 'host' && lostRights(identity),
    )) {
      this.drop(client);
    }
  }

  /** Stores the waiting answers ahead of an automatic ending. */
  flushForEnding(): void {
    this.answers.strictly(() => this.answers.flush());
  }

  /** Right after a restart: closes a slide whose time ran out and rebuilds its results. */
  restore(): void {
    this.answers.strictly(() => {
      const { phase, deadline } = this.state;
      if (this.status === 'live' && phase === 'open' && deadline !== null) {
        if (deadline <= this.deps.now()) {
          clearTimeout(this.deadlineTimer);
          this.onDeadline();
        }
      }
      if (!this.disposed) this.answers.restore();
    });
  }

  /** For a server stop: stores and acks the waiting answers, then stops the timers. */
  stop(): void {
    this.flushForEnding();
    this.dispose();
  }

  /** Throws when a view or the write fails; nothing has changed or been sent then. */
  execute(command: ControlCommand): CommandOutcome {
    if (this.disposed) return { ack: ENDED };
    // Whatever the command does, it sees every accepted answer.
    this.answers.flush();
    switch (command.cmd) {
      case 'end':
        return this.endByCommand();
      case 'removeParticipant':
        return this.setParticipantStatus(command.participantId, 'removed');
      case 'restoreParticipant':
        return this.setParticipantStatus(command.participantId, 'active');
      default:
        return this.change(command);
    }
  }

  /** Sends the list and the counts, each at most once per throttle window. */
  participantsChanged(): void {
    if (this.disposed) return;
    this.participantsThrottle.request();
    this.answers.countsChanged();
  }

  disconnectDisplays(): void {
    for (const client of this.clientsWhere((identity) => identity.role === 'display')) {
      this.drop(client);
    }
  }

  /** Tells everyone the session is over and disconnects them. */
  end(reason: EndedReason): void {
    if (this.disposed) return;
    const automatic = reason !== 'host';
    // Their acks go out before `ended`.
    if (automatic) this.flushForEnding();
    else this.answers.flush();
    this.dispose();
    for (const client of [...this.clients]) {
      client.send('ended', { reason });
      this.drop(client);
    }
    this.deps.logger.info('live_session_ended', {
      sessionId: this.sessionId,
      ...(automatic ? { reason } : { result: reason }),
    });
    this.deps.onEnded();
  }

  /** Stops the timers and drops waiting answers. */
  dispose(): void {
    this.disposed = true;
    clearTimeout(this.deadlineTimer);
    this.participantsThrottle.cancel();
    this.standingsThrottle.cancel();
    this.answers.dispose();
  }

  private change(command: StateCommand): CommandOutcome {
    // Read once, so a new deadline is exactly the limit after the `serverNow` sent with it.
    const now = this.deps.now();
    const result = transition(
      { status: this.status, state: this.state },
      command,
      this.slides(),
      now,
    );
    if (result.kind === 'invalid') return INVALID;
    if (result.kind === 'noop') return OK;
    if (this.commit(result, now)) return OK;
    return { ack: ENDED, finish: () => this.end('host') };
  }

  /** Numbers, builds, writes and then sends a change. False when the session row is gone. */
  private commit({ next }: Extract<Transition, { kind: 'change' }>, now: number): boolean {
    const state: SessionState = { ...next.state, seq: this.state.seq + 1 };
    const views = this.views({ status: next.status, state }, now);
    const slideId = next.status === 'live' ? this.content.slides[state.slideIndex]?.id : undefined;
    const responses =
      slideId === undefined ? new Map<string, unknown>() : this.answers.answersOf(slideId);
    const messages = [...this.clients].map((client) => {
      const { identity } = client;
      const response =
        identity.role === 'participant' ? (responses.get(identity.participantId) ?? null) : null;
      return [client, viewFor(views, identity, response)] as const;
    });
    const written =
      next.status === this.status
        ? this.deps.repository.saveState(this.sessionId, state)
        : this.deps.repository.start(this.sessionId, state);
    if (!written) return false;
    const slideChanged = next.status !== this.status || state.slideIndex !== this.state.slideIndex;
    const revealed = state.phase === 'results' && (slideChanged || this.state.phase !== 'results');
    const viewChanged = state.standings !== this.state.standings;
    this.status = next.status;
    this.state = state;
    this.scheduleDeadline();
    for (const [client, view] of messages) client.send('state', view);
    this.answers.changed({ slideChanged, revealed });
    // A reveal gives participants their standing; showing a view is for hosts and displays only.
    if (revealed) this.sendStandings(this.clients);
    else if (viewChanged) {
      this.sendStandings(this.clientsWhere((identity) => identity.role !== 'participant'));
    }
    return true;
  }

  private endByCommand(): CommandOutcome {
    this.deps.repository.end(this.sessionId, new Date(this.deps.now()), 'host');
    return { ...OK, finish: () => this.end('host') };
  }

  private setParticipantStatus(
    participantId: string,
    status: 'active' | 'removed',
  ): CommandOutcome {
    const { repository } = this.deps;
    if (!repository.exists(this.sessionId)) return { ack: ENDED, finish: () => this.end('host') };
    const participant = repository.findParticipant(this.sessionId, participantId);
    if (!participant) return INVALID;
    if (participant.status === status) return OK;
    const removedAt = status === 'removed' ? new Date(this.deps.now()) : null;
    repository.setParticipantStatus(participantId, status, removedAt);
    if (status === 'removed') {
      const theirs = this.clientsWhere(
        (identity) => identity.role === 'participant' && identity.participantId === participantId,
      );
      for (const client of theirs) {
        client.send('removed', {});
        this.drop(client);
      }
    }
    this.participantsChanged();
    this.answers.statusChanged(participantId, status);
    this.standingsThrottle.request();
    return OK;
  }

  private currentSlide(): CurrentSlide | undefined {
    if (this.status === 'lobby') return undefined;
    const { slideIndex, phase, deadline } = this.state;
    const slide = this.content.slides[slideIndex];
    return slide ? { slide, phase, deadline } : undefined;
  }

  private clientsWhere(matches: (identity: ClientIdentity) => boolean): LiveClient[] {
    return [...this.clients].filter((client) => matches(client.identity));
  }

  private drop(client: LiveClient): void {
    this.leave(client);
    client.disconnect();
  }

  private hostsChanged(): void {
    this.deps.onHostsChanged?.(this.clientsWhere((identity) => identity.role === 'host').length);
  }

  private readParticipants() {
    return this.deps.repository.listParticipants(this.sessionId);
  }

  private participantsFor(
    rows: ReturnType<SessionRepository['listParticipants']>,
    role: Exclude<LiveRole, 'participant'>,
  ): HostParticipantsEvent | DisplayParticipantsEvent {
    const active = rows.filter((row) => row.status === 'active');
    return role === 'host'
      ? { count: active.length, list: rows }
      : { count: active.length, list: active.map(({ nickname }) => ({ nickname })) };
  }

  private broadcastParticipants(): void {
    try {
      const rows = this.readParticipants();
      for (const client of this.clients) {
        const { role } = client.identity;
        if (role !== 'participant') client.send('participants', this.participantsFor(rows, role));
      }
    } catch (error) {
      this.deps.logger.error('live_participants_failed', {
        sessionId: this.sessionId,
        error: safeError(error),
      });
    }
  }

  /**
   * Sends `standings` to those of `clients` that are due one now: participants on a revealed scored
   * slide, hosts and displays also only while a view is shown. One query for all of them, and a
   * failure leaves only this event out.
   */
  private sendStandings(clients: Iterable<LiveClient>): void {
    try {
      const current = this.currentSlide();
      const { registry, responses } = this.deps;
      if (current?.phase !== 'results' || !isScoredSlide(current.slide, registry)) return;
      const view = this.state.standings;
      const recipients = [...clients].filter(
        ({ identity }) => identity.role === 'participant' || view !== 'hidden',
      );
      if (recipients.length === 0) return;
      const slideIds = revealedScoredSlideIds(this.content, this.state, registry);
      const ranked = rankPlayers(responses.listTotals(this.sessionId, slideIds));
      const own = participantStandings(ranked);
      const staff = view === 'hidden' ? undefined : staffStandings(view, ranked);
      for (const client of recipients) {
        const { identity } = client;
        const event = identity.role === 'participant' ? own.get(identity.participantId) : staff;
        if (event) client.send('standings', event);
      }
    } catch (error) {
      this.deps.logger.error('live_standings_failed', {
        sessionId: this.sessionId,
        error: safeError(error),
      });
    }
  }

  private views(live: LiveState, serverNow: number): Views {
    return createViews({
      ...live,
      sessionId: this.sessionId,
      title: this.title,
      joinCode: this.joinCode,
      content: this.content,
      serverNow,
      registry: this.deps.registry,
    });
  }

  private slides(): Slides {
    const { slides } = this.content;
    const slideAt = (index: number) => {
      const slide = slides[index];
      if (!slide) throw new Error('The slide is not in the snapshot.');
      return slide;
    };
    return {
      count: slides.length,
      idAt: (index) => slideAt(index).id,
      isScored: (index) => isScoredSlide(slideAt(index), this.deps.registry),
      at: (index) => {
        const { id, type, config } = slideAt(index);
        const live = this.deps.registry.live(type);
        return {
          id,
          acceptsResponses: live.acceptsResponses,
          timeLimitMs: live.timeLimitMs?.(config) ?? null,
        };
      },
    };
  }

  private scheduleDeadline(): void {
    clearTimeout(this.deadlineTimer);
    const { phase, deadline } = this.state;
    if (this.status !== 'live' || phase !== 'open' || deadline === null) return;
    this.armDeadline(Math.min(Math.max(0, deadline - this.deps.now()), MAX_TIMER_MS));
  }

  private armDeadline(delayMs: number): void {
    this.deadlineTimer = setTimeout(() => this.onDeadline(), delayMs);
  }

  private onDeadline(): void {
    this.answers.flush();
    try {
      const now = this.deps.now();
      const result = expireDeadline({ status: this.status, state: this.state }, now);
      // A timer can fire a little early.
      if (result.kind !== 'change') this.scheduleDeadline();
      else if (!this.commit(result, now)) this.end('host');
    } catch (error) {
      this.answers.failed('live_deadline_failed', error);
      this.armDeadline(DEADLINE_RETRY_MS);
    }
  }
}

function viewFor(views: Views, identity: ClientIdentity, response: unknown): object {
  if (identity.role === 'host') return views.host();
  if (identity.role === 'display') return views.display();
  const { participantId: id, nickname } = identity;
  return views.participant({ id, nickname, response });
}
