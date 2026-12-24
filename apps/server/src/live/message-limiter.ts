export const MAX_MESSAGES_PER_SECOND = 20;
const WINDOW_MS = 1000;

/** The rolling one-second limit of one socket; refused messages do not count. */
export class MessageLimiter {
  private accepted: number[] = [];

  constructor(private readonly now: () => number) {}

  tryAccept(): boolean {
    const now = this.now();
    this.accepted = this.accepted.filter((at) => at > now - WINDOW_MS);
    if (this.accepted.length >= MAX_MESSAGES_PER_SECOND) return false;
    this.accepted.push(now);
    return true;
  }
}
