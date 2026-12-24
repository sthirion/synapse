/**
 * Runs at most once per window. A request inside a window runs at its end, so `run` reads what is
 * current then. `run` must not throw.
 */
export class Throttle {
  private timer: NodeJS.Timeout | undefined;
  private ranAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly windowMs: number,
    private readonly now: () => number,
    private readonly run: () => void,
  ) {}

  request(): void {
    if (this.timer) return;
    const wait = this.ranAt + this.windowMs - this.now();
    if (wait <= 0) {
      this.fire();
      return;
    }
    // A clock that was set back must not hold the run longer than one window.
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.fire();
      },
      Math.min(wait, this.windowMs),
    );
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private fire(): void {
    this.ranAt = this.now();
    this.run();
  }
}
