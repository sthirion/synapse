import { randomUUID } from 'node:crypto';
import { slideMutationResponse } from '@synapse/shared';
import { seedPresentation, type SeededPresentation } from './editor';
import { updateSlideByApi, uploadImageByApi } from './presentations';
import { callApi, type ApiActor } from './workspaces';

export interface PollSeed {
  readonly question: string;
  /** Option texts in order. */
  readonly options: readonly string[];
  /** A file uploaded and attached to the slide, with this alt text. */
  readonly image?: { readonly path: string; readonly alt: string };
  /** Default: false. */
  readonly multiple?: boolean;
  /** Default: false. */
  readonly hideResults?: boolean;
}

/** A presentation with a ready content slide and then the poll slides, created through the API. */
export async function seedPollDeck(
  actor: ApiActor,
  workspaceId: string,
  polls: PollSeed | readonly PollSeed[],
  title?: string,
): Promise<SeededPresentation> {
  const deck = await seedPresentation(actor, workspaceId, [{ title: 'Intro' }], title);
  const slideIds = [...deck.slideIds];
  let { version } = deck;
  for (const poll of [polls].flat()) {
    const added = slideMutationResponse.parse(
      await callApi(
        actor,
        'POST',
        `/api/workspaces/${workspaceId}/presentations/${deck.id}/slides`,
        { type: 'poll', position: slideIds.length },
        { 'If-Match': String(version) },
      ),
    );
    const config = {
      title: poll.question,
      options: poll.options.map((text) => ({ id: randomUUID(), text })),
      multiple: poll.multiple ?? false,
      hideResults: poll.hideResults ?? false,
    };
    const image = poll.image
      ? {
          imageId: (await uploadImageByApi(actor, workspaceId, poll.image.path)).id,
          imageAlt: poll.image.alt,
        }
      : {};
    ({ version } = await updateSlideByApi(
      actor,
      workspaceId,
      { id: deck.id, version: added.version },
      added.slide.id,
      { config, ...image },
    ));
    slideIds.push(added.slide.id);
  }
  return { ...deck, version, slideIds };
}
