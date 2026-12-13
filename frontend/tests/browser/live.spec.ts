import { test, expect } from "@playwright/test";
test("live backend session guard and rejected login", async ({
  page,
  request,
}) => {
  test.skip(
    process.env.LIVE_BACKEND !== "1",
    "Requires the configured local Express backend",
  );
  const backend = process.env.VITE_API_ORIGIN ?? "http://localhost:3000";
  expect((await request.get(backend + "/health")).ok()).toBeTruthy();
  expect((await request.get(backend + "/api/documents")).status()).toBe(401);
  await page.goto("/learn");
  await expect(page).toHaveURL(/sign-in$/);
  await page.getByLabel("Email address").fill("frontend-smoke@example.invalid");
  await page.getByLabel("Password").fill("invalid-smoke-password");
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/auth/sign-in/email"),
  );
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  expect((await response).status()).toBe(401);
  await expect(page.getByRole("alert")).toBeVisible();
});
