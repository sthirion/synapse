import {
  imageUploadResponse,
  slideMutationResponse,
  versionResponse,
  type AddSlideRequest,
  type ImageUploadResponse,
  type SlideMutationResponse,
  type UpdateSlideRequest,
  type VersionResponse,
} from '@synapse/shared';
import { apiRequest } from './api';

function workspacePath(workspaceId: string): string {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}`;
}

function presentationPath(workspaceId: string, presentationId: string): string {
  return `${workspacePath(workspaceId)}/presentations/${encodeURIComponent(presentationId)}`;
}

function slidePath(workspaceId: string, presentationId: string, slideId: string): string {
  return `${presentationPath(workspaceId, presentationId)}/slides/${encodeURIComponent(slideId)}`;
}

export async function addSlide(
  workspaceId: string,
  presentationId: string,
  body: AddSlideRequest,
  version: number,
): Promise<SlideMutationResponse> {
  const path = `${presentationPath(workspaceId, presentationId)}/slides`;
  return slideMutationResponse.parse(await apiRequest<unknown>(path, { body, ifMatch: version }));
}

export async function updateSlide(
  workspaceId: string,
  presentationId: string,
  slideId: string,
  body: UpdateSlideRequest,
  version: number,
): Promise<SlideMutationResponse> {
  return slideMutationResponse.parse(
    await apiRequest<unknown>(slidePath(workspaceId, presentationId, slideId), {
      method: 'PATCH',
      body,
      ifMatch: version,
    }),
  );
}

export async function deleteSlide(
  workspaceId: string,
  presentationId: string,
  slideId: string,
  version: number,
): Promise<VersionResponse> {
  return versionResponse.parse(
    await apiRequest<unknown>(slidePath(workspaceId, presentationId, slideId), {
      method: 'DELETE',
      ifMatch: version,
    }),
  );
}

export async function duplicateSlide(
  workspaceId: string,
  presentationId: string,
  slideId: string,
  version: number,
): Promise<SlideMutationResponse> {
  const path = `${slidePath(workspaceId, presentationId, slideId)}/duplicate`;
  return slideMutationResponse.parse(
    await apiRequest<unknown>(path, { method: 'POST', ifMatch: version }),
  );
}

export async function reorderSlides(
  workspaceId: string,
  presentationId: string,
  slideIds: readonly string[],
  version: number,
): Promise<VersionResponse> {
  const path = `${presentationPath(workspaceId, presentationId)}/slide-order`;
  return versionResponse.parse(
    await apiRequest<unknown>(path, { method: 'PUT', body: { slideIds }, ifMatch: version }),
  );
}

/** Images belong to the workspace, not to one presentation. */
export async function uploadImage(
  workspaceId: string,
  file: File,
): Promise<ImageUploadResponse['image']> {
  const body = new FormData();
  body.append('file', file);
  const path = `${workspacePath(workspaceId)}/images`;
  return imageUploadResponse.parse(await apiRequest<unknown>(path, { body })).image;
}
