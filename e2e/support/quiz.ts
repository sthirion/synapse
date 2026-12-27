import { randomUUID } from 'node:crypto';
import { slideMutationResponse } from '@synapse/shared';
import { seedPresentation, type SeededPresentation } from './editor';
import { updateSlideByApi } from './presentations';
import { callApi, type ApiActor } from './workspaces';

export interface QuizSeed {
  readonly question: string;
  /** Option texts in order; the first one is the correct one. */
  readonly options: readonly string[];
}

/** A presentation with a ready content slide and then one quiz slide, created through the API. */
export async function seedQuizDeck(
  actor: ApiActor,
  workspaceId: string,
  quiz: QuizSeed,
): Promise<SeededPresentation> {
  const deck = await seedPresentation(actor, workspaceId, [{ title: 'Intro' }]);
  const added = slideMutationResponse.parse(
    await callApi(
      actor,
      'POST',
      `/api/workspaces/${workspaceId}/presentations/${deck.id}/slides`,
      { type: 'quiz', position: 1 },
      { 'If-Match': String(deck.version) },
    ),
  );
  const config = {
    title: quiz.question,
    options: quiz.options.map((text, index) => ({
      id: randomUUID(),
      text,
      correct: index === 0,
    })),
    timeLimitSeconds: 120,
  };
  const { version } = await updateSlideByApi(
    actor,
    workspaceId,
    { id: deck.id, version: added.version },
    added.slide.id,
    { config },
  );
  return { ...deck, version, slideIds: [...deck.slideIds, added.slide.id] };
}
