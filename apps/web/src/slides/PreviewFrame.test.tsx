import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import '../i18n';
import { PreviewFrame } from './PreviewFrame';

describe('PreviewFrame', () => {
  it('takes the keyboard focus under its translated name', async () => {
    const user = userEvent.setup();
    render(<PreviewFrame variant="screen">Text</PreviewFrame>);

    await user.tab();

    expect(screen.getByRole('group', { name: 'Slide preview' })).toHaveFocus();
  });

  it('has no axe violations', async () => {
    const { container } = render(<PreviewFrame variant="phone">Text</PreviewFrame>);

    const report = await axe.run(container, { rules: { region: { enabled: false } } });

    expect(report.violations).toEqual([]);
  });
});
