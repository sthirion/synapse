import { act } from '@testing-library/react';

type Listener = (...args: unknown[]) => void;
type Ack = (failure: Error | null, ack?: unknown) => void;

export interface Emitted {
  readonly event: string;
  readonly message: unknown;
  /** Answers the message as the server would. */
  readonly reply: (ack: unknown) => Promise<void>;
}

/** A stand-in for one `socket.io-client` socket, driven by the test as the server. */
export class FakeSocket {
  connected = false;
  closed = false;
  readonly emitted: Emitted[] = [];
  private readonly listeners = new Map<string, Listener[]>();
  private readonly waiting = new Set<Ack>();

  constructor(
    readonly url: string,
    readonly options: unknown,
  ) {}

  on(event: string, listener: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  off(): this {
    this.listeners.clear();
    return this;
  }

  disconnect(): this {
    this.closed = true;
    this.connected = false;
    this.failWaiting();
    return this;
  }

  timeout(milliseconds: number) {
    return {
      emit: (event: string, message: unknown, ack: Ack) => {
        const timer = setTimeout(() => {
          this.waiting.delete(settle);
          ack(new Error('operation has timed out'));
        }, milliseconds);
        const settle: Ack = (failure, value) => {
          clearTimeout(timer);
          this.waiting.delete(settle);
          ack(failure, value);
        };
        this.waiting.add(settle);
        this.emitted.push({
          event,
          message,
          reply: (value) => act(async () => settle(null, value)),
        });
      },
    };
  }

  get listenerCount(): number {
    return [...this.listeners.values()].reduce((sum, list) => sum + list.length, 0);
  }

  private failWaiting() {
    for (const ack of [...this.waiting]) ack(new Error('socket has been disconnected'));
  }

  private dispatch(event: string, ...args: unknown[]) {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  /** The handshake succeeds and, when given, the first `state` follows. */
  accept(state?: unknown): void {
    act(() => {
      this.connected = true;
      if (state !== undefined) this.dispatch('state', state);
    });
  }

  send(event: string, payload: unknown): void {
    act(() => this.dispatch(event, payload));
  }

  refuse(code: string): void {
    act(() => this.dispatch('connect_error', new Error(code)));
  }

  drop(reason = 'transport close'): void {
    act(() => {
      this.connected = false;
      this.dispatch('disconnect', reason);
      this.failWaiting();
    });
  }
}

export const sockets: FakeSocket[] = [];

export function fakeIo(url: string, options: unknown): FakeSocket {
  const socket = new FakeSocket(url, options);
  sockets.push(socket);
  return socket;
}

export function latestSocket(): FakeSocket {
  const socket = sockets.at(-1);
  if (!socket) throw new Error('No socket was opened.');
  return socket;
}

export function openSockets(): FakeSocket[] {
  return sockets.filter((socket) => !socket.closed);
}
