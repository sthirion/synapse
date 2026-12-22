import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from './api';
import { reportAccessChangeOnce } from './workspaces';

describe('reportAccessChangeOnce', () => {
  it('reports the same error object only once', () => {
    const report = vi.fn();
    const error = new ApiRequestError(403, 'forbidden', 'x');

    reportAccessChangeOnce(report, error);
    reportAccessChangeOnce(report, error);

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(error);
  });

  it('reports a new error object again', () => {
    const report = vi.fn();

    reportAccessChangeOnce(report, new ApiRequestError(403, 'forbidden', 'x'));
    reportAccessChangeOnce(report, new ApiRequestError(404, 'workspace_not_found', 'x'));

    expect(report).toHaveBeenCalledTimes(2);
  });

  it.each([
    new ApiRequestError(403, 'cannot_modify_owner', 'x'),
    new ApiRequestError(500, 'internal_error', 'x'),
    new Error('offline'),
    null,
  ])('never reports %s', (error) => {
    const report = vi.fn();

    reportAccessChangeOnce(report, error);

    expect(report).not.toHaveBeenCalled();
  });
});
