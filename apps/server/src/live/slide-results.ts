import type { SlideAggregator } from '@synapse/shared';

export interface SlideResultsSource {
  create(): SlideAggregator<unknown, unknown>;
  /** The stored answers of the active participants. */
  answers(): { participantId: string; payload: unknown }[];
  failed(error: unknown): void;
}

/**
 * The aggregate of the slide that is current, for one visit to it. Once the slide type throws, it
 * gives no results until it is rebuilt from the stored answers.
 */
export class SlideResults {
  private aggregator: SlideAggregator<unknown, unknown> | undefined;
  /** The JSON last sent to hosts and displays, and to participants. */
  sentToStaff: string | undefined;
  sentToAudience: string | undefined;

  constructor(
    readonly slideId: string,
    private readonly source: SlideResultsSource,
  ) {
    this.rebuild();
  }

  get broken(): boolean {
    return this.aggregator === undefined;
  }

  /** A stored answer the slide type cannot take is left out; the others still count. */
  rebuild(): void {
    this.attempt(() => {
      const aggregator = this.source.create();
      let failure: { error: unknown } | undefined;
      for (const { participantId, payload } of this.source.answers()) {
        try {
          aggregator.add(participantId, payload);
        } catch (error) {
          failure ??= { error };
          // Takes back whatever the failed call kept; a second throw breaks the whole aggregate.
          aggregator.remove(participantId);
        }
      }
      this.aggregator = aggregator;
      // Once per rebuild, however many answers failed.
      if (failure) this.source.failed(failure.error);
    });
  }

  add(participantId: string, payload: unknown): void {
    this.attempt(() => this.aggregator?.add(participantId, payload));
  }

  remove(participantId: string): void {
    this.attempt(() => this.aggregator?.remove(participantId));
  }

  /** The results as JSON text, a copy the slide type cannot change afterwards. */
  read(): string | undefined {
    let json: string | undefined;
    this.attempt(() => {
      if (this.aggregator) json = JSON.stringify(this.aggregator.results() ?? null);
    });
    return json;
  }

  private attempt(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.aggregator = undefined;
      this.source.failed(error);
    }
  }
}
