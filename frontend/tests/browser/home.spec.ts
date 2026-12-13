import { test, expect } from "@playwright/test";

const docs = ["Algorithms.pdf", "Biology.pdf"].map((name, i) => ({
  name,
  id: "d" + i,
  status: "READY",
  revision: "r",
  mimeType: "application/pdf",
}));
test.beforeEach(async ({ page }) => {
  await page.route("**/api/auth/get-session**", (r) =>
    r.fulfill({
      json: {
        session: { id: "s" },
        user: { id: "u", name: "Student", emailVerified: true },
      },
    }),
  );
});

test("Home merges histories across documents, preserves zero scores and opens each module", async ({
  page,
}) => {
  await page.route("**/api/documents**", (r) => {
    const path = new URL(r.request().url()).pathname;
    const documentId = path.split("/")[3];
    const send = (json: unknown) => r.fulfill({ json });
    if (path === "/api/documents") return send(docs);
    const rows = [0, 1, 2].map((i) => {
      const day = i * 2 + (documentId === "d0" ? 1 : 2);
      const date = new Date(2026, 11, day).toISOString();
      return {
        id: documentId + i,
        documentId,
        revision: "r",
        title: "Chat " + day,
        topic: "Topic " + day,
        startedAt: date,
        endedAt: date,
        updatedAt: date,
        submittedAt: date,
        createdAt: date,
        source: { type: "document" },
        status: "COMPLETED",
        score: i,
        percentage: i * 25,
        count: 4,
      };
    });
    if (path.endsWith("/conversations")) return send(rows);
    if (path.endsWith("/assessments"))
      return send([
        ...rows,
        {
          ...rows[0],
          id: documentId + "draft",
          status: "OPEN",
          score: null,
          percentage: null,
        },
      ]);
    if (path.endsWith("/recall"))
      return send(
        rows.map((s, i) =>
          i === 0 ? { ...s, status: "PAUSED", endedAt: null } : s,
        ),
      );
    if (path.includes("/recall/"))
      return send({ ...rows[2], feedback: { score: 0, total: 3 } });
    if (path.endsWith("/sections"))
      return send({ revision: "r", sections: [] });
    return r.abort();
  });
  await page.goto("/");
  await expect(page.locator(".home-metric strong")).toHaveText(["2", "6", "4"]);
  await expect(
    page.locator(".home-activity").first().locator("strong"),
  ).toHaveText(["Chat 6", "Chat 5", "Chat 4"]);
  await expect(page.locator(".home-activity a")).toHaveCount(9);
  await expect(page.getByText("0 / 3")).toHaveCount(3);
  await expect(page.getByText("2 / 4")).toHaveCount(2);
  await expect(
    page.getByRole("link", { name: /Courses|Progress/ }),
  ).toHaveCount(0);
  await expect(page.locator(".home-activity a").first()).toHaveAttribute(
    "href",
    "/learn/chat/d1/d12",
  );
  await expect(page.locator(".home-activity a").nth(3)).toHaveAttribute(
    "href",
    "/practice/results/d1/d12",
  );
  await expect(page.locator(".home-activity a").nth(6)).toHaveAttribute(
    "href",
    "/recall/feedback/d1/d12",
  );
  await page.screenshot({ path: "test-results/home.png" });
  for (const [name, heading] of [
    ["Learn", "Start a conversation"],
    ["Practice", "brain workout"],
    ["Recall", "Teach Pip"],
  ]) {
    await page.locator(".home-metric").filter({ hasText: name }).click();
    await expect(page.locator("main h1").first()).toContainText(heading);
    await page
      .getByRole("navigation", { name: "Modules" })
      .getByRole("link", { name: "Home", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Welcome back, Student" }),
    ).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page
      .locator(".home-scroll")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});

test("Home retries a failed library request and links to import", async ({
  page,
}) => {
  let recovered = false;
  await page.route("**/api/documents", (r) =>
    recovered ? r.fulfill({ json: [] }) : r.fulfill({ status: 503, json: {} }),
  );
  await page.goto("/");
  await expect(page.getByRole("alert")).toBeVisible();
  recovered = true;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Import a document")).toHaveAttribute(
    "href",
    "/learn/documents",
  );
  await expect(page.locator(".home-metric strong")).toHaveText(["0", "0", "0"]);
});
