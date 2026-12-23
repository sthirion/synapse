import { describe, expect, it } from 'vitest';
import { ImageReferenceProviderError, ImageReferenceRegistry } from './image-references.js';

describe('ImageReferenceRegistry', () => {
  it('claims nothing without providers', () => {
    expect(new ImageReferenceRegistry().claimedImageIds('w', ['a'])).toEqual(new Set());
  });

  it('returns the union of what every provider claims', () => {
    const registry = new ImageReferenceRegistry();
    registry.registerImageReferenceProvider({ name: 'one', claimedImageIds: () => new Set(['a']) });
    registry.registerImageReferenceProvider({ name: 'two', claimedImageIds: () => new Set(['b']) });

    expect(registry.claimedImageIds('w', ['a', 'b', 'c'])).toEqual(new Set(['a', 'b']));
  });

  it('hands the workspace and the ids to the provider', () => {
    const registry = new ImageReferenceRegistry();
    const seen: unknown[] = [];
    registry.registerImageReferenceProvider({
      name: 'spy',
      claimedImageIds: (workspaceId, ids) => {
        seen.push(workspaceId, ids);
        return new Set();
      },
    });

    registry.claimedImageIds('w1', ['a', 'b']);

    expect(seen).toEqual(['w1', ['a', 'b']]);
  });

  it('keeps registrations per instance', () => {
    const first = new ImageReferenceRegistry();
    const second = new ImageReferenceRegistry();
    first.registerImageReferenceProvider({ name: 'one', claimedImageIds: () => new Set(['a']) });

    expect(second.claimedImageIds('w', ['a'])).toEqual(new Set());
  });

  it('reports a throwing provider by name only', () => {
    const registry = new ImageReferenceRegistry();
    registry.registerImageReferenceProvider({
      name: 'sessions',
      claimedImageIds: () => {
        throw new Error('secret detail');
      },
    });

    let caught: unknown;
    try {
      registry.claimedImageIds('w', ['a']);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ImageReferenceProviderError);
    expect([
      (caught as ImageReferenceProviderError).providerName,
      (caught as Error).message,
    ]).toEqual(['sessions', 'An image reference provider failed.']);
  });
});
