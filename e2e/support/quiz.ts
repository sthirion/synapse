import { randomUUID } from 'node:crypto';
import { slideMutationResponse } from '@synapse/shared';
import { seedPresentation, type SeededPresentation } from './editor';
import { updateSlideByApi, uploadImageByApi } from './presentations';
import { callApi, type ApiActor } from './workspaces';

export interface QuizSeed {
  readonly question: string;
  /** Option texts in order. */
  readonly options: readonly string[];
  /** Indexes of the correct options; default: the first one. */
  readonly correct?: readonly number[];
  /** A file uploaded and attached to the slide, with this alt text. */
  readonly image?: { readonly path: string; readonly alt: string };
}

/** A presentation with a ready content slide and then the quiz slides, created through the API. */
export async function seedQuizDeck(
  actor: ApiActor,
  workspaceId: string,
  quizzes: QuizSeed | readonly QuizSeed[],
  title?: string,
): Promise<SeededPresentation> {
  const deck = await seedPresentation(actor, workspaceId, [{ title: 'Intro' }], title);
  const slideIds = [...deck.slideIds];
  let { version } = deck;
  for (const quiz of [quizzes].flat()) {
    const added = slideMutationResponse.parse(
      await callApi(
        actor,
        'POST',
        `/api/workspaces/${workspaceId}/presentations/${deck.id}/slides`,
        { type: 'quiz', position: slideIds.length },
        { 'If-Match': String(version) },
      ),
    );
    const correct = new Set(quiz.correct ?? [0]);
    const config = {
      title: quiz.question,
      options: quiz.options.map((text, index) => ({
        id: randomUUID(),
        text,
        correct: correct.has(index),
      })),
      timeLimitSeconds: 120,
    };
    const image = quiz.image
      ? {
          imageId: (await uploadImageByApi(actor, workspaceId, quiz.image.path)).id,
          imageAlt: quiz.image.alt,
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
