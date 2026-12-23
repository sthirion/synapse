/**
 * A feature that keeps images alive without a slide using them (for example the session
 * snapshots of story 34). Synchronous: the cleanup calls it inside its transaction.
 */
export interface ImageReferenceProvider {
  name: string;
  claimedImageIds(workspaceId: string, imageIds: readonly string[]): ReadonlySet<string>;
}

/** A provider threw; carries its name only, never the cause (it may hold anything). */
export class ImageReferenceProviderError extends Error {
  readonly providerName: string;

  constructor(providerName: string) {
    super('An image reference provider failed.');
    this.name = 'ImageReferenceProviderError';
    this.providerName = providerName;
  }
}

/** One per app; no module-level state. */
export class ImageReferenceRegistry {
  private readonly providers: ImageReferenceProvider[] = [];

  registerImageReferenceProvider(provider: ImageReferenceProvider): void {
    this.providers.push(provider);
  }

  /** The union of the ids every provider claims; throws `ImageReferenceProviderError` on a failure. */
  claimedImageIds(workspaceId: string, imageIds: readonly string[]): ReadonlySet<string> {
    const claimed = new Set<string>();
    for (const provider of this.providers) {
      let ids: ReadonlySet<string>;
      try {
        ids = provider.claimedImageIds(workspaceId, imageIds);
      } catch {
        throw new ImageReferenceProviderError(provider.name);
      }
      for (const id of ids) claimed.add(id);
    }
    return claimed;
  }
}
