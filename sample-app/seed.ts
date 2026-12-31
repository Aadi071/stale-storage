import { expect, type Page } from "@playwright/test";

/** Use the shop as a customer does. */
export default async (page: Page): Promise<void> => {
  const status = page.getByRole("status");
  await page.goto("/login");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(status).toHaveText("Welcome");

  await page.goto("/");
  await page.getByRole("button", { name: "Add lamp" }).click();
  await page.getByRole("button", { name: "Add chair" }).click();

  await page.goto("/settings");
  await page.getByLabel("Dark theme").check();

  await page.goto("/notes");
  await page.getByLabel("Note").fill("Measure the door first");
  await page.getByRole("button", { name: "Keep note" }).click();
  await expect(status).toHaveText("Kept");
};
