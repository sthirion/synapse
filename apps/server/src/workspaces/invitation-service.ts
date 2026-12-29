import { randomUUID } from 'node:crypto';
import {
  invitationTokenSchema,
  type AssignableRole,
  type InvitationPreviewResponse,
  type InvitationSummary,
} from '@synapse/shared';
import { z } from 'zod';
import {
  AlreadyMemberError,
  EmailNotVerifiedError,
  InvitationEmailMismatchError,
  InvitationNotFoundError,
  RateLimitedError,
  TooManyInvitationsError,
} from '../errors.js';
import type { AuthUser, WorkspaceContext } from '../middleware.js';
import type { InvitationLimiter } from './invitation-limits.js';
import type { InvitationMailer } from './invitation-mailer.js';
import type { InvitationRepository, InvitationRow } from './invitation-repository.js';
import { hashInvitationToken, mintInvitationToken, type MintedToken } from './invitation-token.js';

export const INVITATION_LIFETIME_MS = 604_800_000;
export const MAX_PENDING_INVITATIONS = 100;

const uuidSchema = z.uuid();

/**
 * The one form of an address used on both sides of every comparison: the same trim and lower case
 * as the shared `emailSchema`, which is how invited addresses are stored.
 */
export function normalizeInvitationEmail(email: string): string {
  return email.trim().toLowerCase();
}

export interface InvitationServiceOptions {
  /** Absent means no limit (test seam). */
  limiter?: InvitationLimiter | undefined;
  newId?: () => string;
  now?: () => Date;
  mintToken?: () => MintedToken;
}

export interface Inviter {
  id: string;
  displayName: string;
}

function toSummary(row: InvitationRow): InvitationSummary {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    invitedBy:
      row.invitedByUserId !== null && row.inviterName !== null
        ? { id: row.invitedByUserId, displayName: row.inviterName }
        : null,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

/** Newest first, ties by id. */
export function compareInvitations(a: InvitationRow, b: InvitationRow): number {
  const byCreated = b.createdAt.getTime() - a.createdAt.getTime();
  if (byCreated !== 0) return byCreated;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Invitation rules. Every method is synchronous: the limiter check, the write and the limiter
 * record of one request run without an `await`, so two requests cannot both take the last slot.
 */
export class InvitationService {
  private readonly limiter: InvitationLimiter | undefined;
  private readonly newId: () => string;
  private readonly now: () => Date;
  private readonly mintToken: () => MintedToken;

  constructor(
    private readonly repository: InvitationRepository,
    private readonly mailer: InvitationMailer,
    options: InvitationServiceOptions = {},
  ) {
    this.limiter = options.limiter;
    this.newId = options.newId ?? randomUUID;
    this.now = options.now ?? (() => new Date());
    this.mintToken = options.mintToken ?? mintInvitationToken;
  }

  /** Pending invitations, newest first; expired ones are deleted first. */
  list(workspaceId: string): InvitationSummary[] {
    const now = this.now();
    this.repository.deleteExpired(workspaceId, now);
    return this.repository.listPending(workspaceId, now).sort(compareInvitations).map(toSummary);
  }

  /**
   * Invites an address, replacing a pending invitation for it. The order of the rules is: member,
   * pending cap (a replacement does not count), rate limit, write. The limiter records only after
   * the transaction committed.
   */
  invite(
    workspace: WorkspaceContext,
    caller: Inviter,
    email: string,
    role: AssignableRole,
  ): InvitationSummary {
    const now = this.now();
    this.repository.deleteExpired(workspace.id, now);
    const minted = this.mintToken();
    const created: InvitationRow = {
      id: this.newId(),
      workspaceId: workspace.id,
      email,
      role,
      tokenHash: minted.tokenHash,
      invitedByUserId: caller.id,
      inviterName: caller.displayName,
      expiresAt: new Date(now.getTime() + INVITATION_LIFETIME_MS),
      createdAt: now,
    };
    this.repository.transaction((tx) => {
      if (tx.hasMemberWithEmail(workspace.id, normalizeInvitationEmail(email)))
        throw new AlreadyMemberError();
      const existing = tx.findPendingByEmail(workspace.id, email, now);
      if (!existing && tx.countPending(workspace.id, now) >= MAX_PENDING_INVITATIONS) {
        throw new TooManyInvitationsError();
      }
      this.assertWithinLimits(workspace.id, email);
      if (existing) tx.deleteById(existing.id);
      tx.insert({
        id: created.id,
        workspaceId: workspace.id,
        email,
        role,
        tokenHash: minted.tokenHash,
        invitedByUserId: caller.id,
        expiresAt: created.expiresAt,
        createdAt: now,
      });
    });
    this.limiter?.record(workspace.id, email);
    this.mailer.send({
      to: email,
      inviterId: caller.id,
      inviterName: caller.displayName,
      workspaceName: workspace.name,
      role,
      token: minted.token,
      expiresAt: created.expiresAt,
    });
    return toSummary(created);
  }

  /** New token and expiry for a pending invitation; the old token stops working. */
  resend(workspace: WorkspaceContext, caller: Inviter, rawInvitationId: string): InvitationSummary {
    const now = this.now();
    this.repository.deleteExpired(workspace.id, now);
    const existing = this.pendingInWorkspace(workspace.id, rawInvitationId, now);
    this.assertWithinLimits(workspace.id, existing.email);
    const minted = this.mintToken();
    const expiresAt = new Date(now.getTime() + INVITATION_LIFETIME_MS);
    this.repository.reissue(existing.id, {
      tokenHash: minted.tokenHash,
      invitedByUserId: caller.id,
      expiresAt,
    });
    this.limiter?.record(workspace.id, existing.email);
    this.mailer.send({
      to: existing.email,
      inviterId: caller.id,
      inviterName: caller.displayName,
      workspaceName: workspace.name,
      role: existing.role,
      token: minted.token,
      expiresAt,
    });
    return toSummary({
      ...existing,
      tokenHash: minted.tokenHash,
      invitedByUserId: caller.id,
      inviterName: caller.displayName,
      expiresAt,
    });
  }

  /** Deletes a pending invitation and returns its id. */
  revoke(workspace: WorkspaceContext, rawInvitationId: string): string {
    const now = this.now();
    this.repository.deleteExpired(workspace.id, now);
    const existing = this.pendingInWorkspace(workspace.id, rawInvitationId, now);
    this.repository.deleteById(existing.id);
    return existing.id;
  }

  /** Whether the token is of a pending, unexpired invitation for this address. Changes nothing. */
  isPendingFor(token: string, email: string): boolean {
    const found = this.lookupByToken(this.repository, token);
    return found !== undefined && found.email === normalizeInvitationEmail(email);
  }

  preview(token: string): InvitationPreviewResponse {
    const found = this.findByToken(this.repository, token);
    return {
      workspaceName: found.workspaceName,
      inviterName: found.inviterName,
      role: found.role,
      email: found.email,
      expiresAt: found.expiresAt.toISOString(),
    };
  }

  /**
   * The invited user joins. Order after the token lookup: verified email, then the same address.
   * A user who is already a member keeps their role and the invitation is still used up. The check,
   * the membership insert and the delete are one transaction. Returns the workspace id.
   */
  accept(token: string, user: AuthUser): { workspaceId: string; invitationId: string } {
    return this.repository.transaction((tx) => {
      const found = this.findByToken(tx, token);
      if (!user.emailVerified) throw new EmailNotVerifiedError();
      if (normalizeInvitationEmail(user.email) !== found.email)
        throw new InvitationEmailMismatchError();
      if (tx.findMembershipRole(found.workspaceId, user.id) === undefined) {
        tx.insertMembership(found.workspaceId, user.id, found.role, this.now());
      }
      tx.deleteById(found.id);
      return { workspaceId: found.workspaceId, invitationId: found.id };
    });
  }

  /** Deletes the invitation for anyone who holds the token; returns the invitation id. */
  decline(token: string): { workspaceId: string; invitationId: string } {
    const found = this.findByToken(this.repository, token);
    this.repository.deleteById(found.id);
    return { workspaceId: found.workspaceId, invitationId: found.id };
  }

  /** A malformed token is as unknown as any other: no query is made for it. */
  private lookupByToken(repository: InvitationRepository, token: string) {
    if (!invitationTokenSchema.safeParse(token).success) return undefined;
    return repository.findPendingByTokenHash(hashInvitationToken(token), this.now());
  }

  private findByToken(repository: InvitationRepository, token: string) {
    const found = this.lookupByToken(repository, token);
    if (!found) throw new InvitationNotFoundError();
    return found;
  }

  private pendingInWorkspace(workspaceId: string, rawId: string, now: Date): InvitationRow {
    const found = uuidSchema.safeParse(rawId).success
      ? this.repository.findPendingById(workspaceId, rawId, now)
      : undefined;
    if (!found) throw new InvitationNotFoundError();
    return found;
  }

  private assertWithinLimits(workspaceId: string, email: string): void {
    const check = this.limiter?.check(workspaceId, email);
    if (check && !check.allowed) throw new RateLimitedError(check.retryAfterSeconds);
  }
}
