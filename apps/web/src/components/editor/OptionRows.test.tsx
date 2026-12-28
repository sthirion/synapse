import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../i18n';
import { OptionRows } from './OptionRows';

describe('OptionRows', () => {
  it('shows no "Correct" checkbox when options cannot be marked', () => {
    render(
      <OptionRows
        options={[
          { id: 'a', text: 'Red' },
          { id: 'b', text: 'Green' },
        ]}
        min={2}
        max={6}
        textMax={100}
        issues={{}}
        createOption={() => ({ id: 'c', text: '' })}
        onChange={() => undefined}
        onFocus={() => undefined}
        onBlur={() => undefined}
      />,
    );

    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
