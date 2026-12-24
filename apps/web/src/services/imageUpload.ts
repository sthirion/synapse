import { ACCEPTED_IMAGE_TYPES, IMAGE_MAX_BYTES } from '@synapse/shared';
import { ApiRequestError } from './api';
import type { MessageKey } from './validation';

const SECONDS_PER_MINUTE = 60;

export interface UploadProblem {
  readonly key: MessageKey;
  readonly minutes?: number;
}

/** Checked before anything is sent. */
export function fileProblem(file: File): UploadProblem | null {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return { key: 'editor.image.wrongType' };
  }
  return file.size > IMAGE_MAX_BYTES ? { key: 'editor.image.tooLarge' } : null;
}

/** The message for a failed upload; access changes and `401` are handled before this. */
export function uploadProblem(error: unknown): UploadProblem {
  if (!(error instanceof ApiRequestError)) return { key: 'editor.image.failed' };
  if (error.status === 413) return { key: 'editor.image.tooLarge' };
  if (error.status === 415) return { key: 'editor.image.unreadable' };
  if (error.status === 409 && error.code === 'storage_quota_exceeded') {
    return { key: 'editor.image.quota' };
  }
  if (error.status === 429) {
    const seconds = error.retryAfterSeconds;
    if (seconds === null) return { key: 'editor.image.busyLater' };
    if (seconds <= SECONDS_PER_MINUTE) return { key: 'editor.image.busy' };
    return { key: 'editor.image.hourly', minutes: Math.ceil(seconds / SECONDS_PER_MINUTE) };
  }
  return { key: 'editor.image.failed' };
}
