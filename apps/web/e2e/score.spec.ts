/**
 * Entering a score, as the page lays it out.
 *
 * The unit tests find both fields by their label, which a screen reader hears
 * and nobody sees. Only a browser can say whether the name is still on screen.
 */

import { expect, test } from "@playwright/test";

test("a score field leaves its player's name in sight", async ({ page }) => {
  await page.goto("#/new");
  await page.locator("input").first().fill("Friday cup");
  await page.locator("textarea").fill(["Emma", "Lucas", "Nina", "Oscar"].join("\n"));
  await page.getByRole("button", { name: /^create$/i }).click();
  await page.getByRole("button", { name: /start the tournament/i }).click();
  await page.getByRole("link", { name: "Draw", exact: true }).click();
  await page.getByRole("button", { name: /Emma/ }).last().click();

  const field = page.getByLabel("Score for Emma");
  await expect(field).toBeVisible();
  const width = (await field.boundingBox())!.width;
  expect(width).toBeLessThan(100);

  const name = (await field.locator("xpath=preceding-sibling::span").first().boundingBox())!;
  expect(name.width).toBeGreaterThan(40);
});
