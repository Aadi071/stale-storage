import { expect, type Page } from "@playwright/test";

/** What a returning customer must still see. A page that opens without an error can have lost the data. */
export default {
  "/cart": async (page: Page) => {
    await expect(page.getByRole("listitem")).toHaveCount(2, { timeout: 2000 });
  },
  "/settings": async (page: Page) => {
    await expect(page.getByLabel("Dark theme")).toBeChecked({ timeout: 2000 });
  },
};
