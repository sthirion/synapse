import { expect, test } from './helpers/fixtures';
import { blockingAxeRules, expectNamedAndLargeControls } from './support/accessibility';
import { cspViolations, watchForProblems } from './support/console';
import { control, field, refuseSlideSaves, seedPresentation } from './support/editor';
import { renameByApi } from './support/presentations';
import { applyThemeState, THEME_STATES } from './support/theme';
import { ownerWithWorkspace } from './support/workspaces';

for (const theme of THEME_STATES.slice(0, 2)) {
  test.describe(`Editor accessibility in ${theme.name} @TEST`, () => {
    test('has no serious or critical axe violation when editing and when read-only', async ({
      page,
      request,
      baseURL,
    }) => {
      // Given
      await applyThemeState(page, theme);
      const problems = await watchForProblems(page);
      const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
      // The second slide has no title and no body, so the list shows a "Not ready" marker.
      const deck = await seedPresentation(api, workspace.id, [
        { title: 'Alpha', body: 'Body text', notes: 'A note' },
        { title: '' },
      ]);

      // When
      await page.goto(deck.path);
      await expect(field(page, 'Body')).toHaveValue('Body text');

      // Then: edit mode
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);

      // When
      await control(page, 'Delete slide 1').click();

      // Then: the delete dialog
      const dialog = page.getByRole('dialog', { name: 'Delete slide 1?' });
      await expect(dialog).toBeVisible();
      expect(await blockingAxeRules(page)).toEqual([]);
      await dialog.getByRole('button', { name: 'Cancel' }).click();

      // When
      await page.setViewportSize({ width: 767, height: 800 });
      await expect(
        page.getByText('Editing needs a screen at least 768 pixels wide.'),
      ).toBeVisible();

      // Then: read-only mode
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);
      expect(await cspViolations(page)).toEqual([]);
      expect(problems).toEqual({ consoleErrors: [], pageErrors: [], failedRequests: [] });
    });

    test('has no serious or critical axe violation with a refused title and in a conflict', async ({
      page,
      request,
      baseURL,
    }) => {
      // Given
      await applyThemeState(page, theme);
      const { api, workspace } = await ownerWithWorkspace(page, request, baseURL);
      const deck = await seedPresentation(api, workspace.id, [{ title: 'Alpha' }]);
      await page.goto(deck.path);
      await expect(field(page, 'Title')).toHaveValue('Alpha');
      await refuseSlideSaves(page, 'config.title', 'Refused by the stub');

      // When
      await field(page, 'Title').fill('Refused title');

      // Then: the message at the field and the notice with the unsaved title
      await expect(page.getByText('This value could not be saved.')).toBeVisible();
      await expect(page.getByLabel('Unsaved title of slide 1')).toBeVisible();
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);

      // When: saving works again, but the presentation has changed elsewhere
      await page.unrouteAll({ behavior: 'wait' });
      await control(page, 'Reload').click();
      await expect(field(page, 'Title')).toHaveValue('Alpha');
      await renameByApi(api, workspace.id, deck, 'Their title');
      await field(page, 'Body').fill('Draft');

      // Then: the conflict dialog with its closing sentence
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText(
        'Other unsaved changes (added, moved or deleted slides, slide settings, images) will be lost.',
      );
      expect(await blockingAxeRules(page)).toEqual([]);
      await expectNamedAndLargeControls(page);
    });
  });
}
