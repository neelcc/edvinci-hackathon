import { test, expect } from "@playwright/test";
const doc = "a931ceb1-892d-4b47-809e-ad17a8243760",
  thread = "5dbe244c-130b-4829-b210-2ca5f1f028b3",
  revision = "78395373-8034-41ef-bd34-a056f82d3566";
const row = {
  id: doc,
  name: "Thermal notes.pdf",
  status: "READY",
  revision,
  mimeType: "application/pdf",
  sizeBytes: "900",
  processingError: null,
};
test("signed-out protected route and registration validation", async ({
  page,
}) => {
  await page.route("**/api/auth/get-session**", (r) =>
    r.fulfill({ json: null }),
  );
  await page.goto("/learn/documents");
  await expect(
    page.getByRole("heading", { name: "Welcome back" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Create account" }).click();
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Enter your name.")).toBeVisible();
});
test("retry indexing, start grounded chat, open citation and restore history", async ({
  page,
}) => {
  let queued = false,
    committed = false,
    created = false;
  const title = "How does heat move?",
    citation = {
      evidenceId: "e",
      chunkId: "c",
      documentId: doc,
      revision,
      supportingText: "Heat moves by conduction.",
      headings: ["Conduction"],
      pageNumbers: [3],
      sourceItems: [],
    };
  const base = {
    clientMessageId: "turn",
    revision,
    createdAt: new Date().toISOString(),
    citationsStale: false,
  };
  const messages = [
    {
      ...base,
      id: "u",
      role: "USER",
      content: title,
      status: null,
      citations: [],
    },
    {
      ...base,
      id: "a",
      role: "ASSISTANT",
      content: "Heat transfers through contact.",
      status: "ANSWERED",
      citations: [citation],
    },
  ];
  const conversation = {
    id: thread,
    documentId: doc,
    title,
    createdAt: base.createdAt,
    updatedAt: base.createdAt,
  };
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname,
      post = req.method() === "POST";
    if (path.includes("/auth/get-session"))
      return route.fulfill({
        json: {
          session: { id: "s", userId: "test" },
          user: {
            id: "test",
            email: "student@example.test",
            name: "Student",
            emailVerified: true,
          },
        },
      });
    if (path.endsWith("/enqueue")) {
      queued = true;
      return route.fulfill({ json: { queued: ["other"] } });
    }
    if (path.endsWith("/documents"))
      return route.fulfill({
        json: [
          row,
          {
            ...row,
            id: "other",
            name: "Outline.md",
            mimeType: "text/markdown",
            status: queued ? "QUEUED" : "FAILED",
          },
        ],
      });
    if (path.endsWith("/conversations")) {
      if (post) {
        expect(req.postDataJSON().title).toBe(title);
        created = true;
      }
      return route.fulfill({
        json: post ? conversation : created ? [conversation] : [],
      });
    }
    if (path.endsWith("/messages")) {
      if (!post)
        return route.fulfill({
          json: {
            activeRevision: revision,
            messages: committed ? messages : [],
          },
        });
      expect(req.postDataJSON().question).toBe(title);
      committed = true;
      return route.fulfill({
        contentType: "application/x-ndjson",
        body:
          JSON.stringify({
            event: "final",
            data: { messages, replayed: false },
          }) + "\n",
      });
    }
    return route.abort();
  });
  await page.goto("/learn/documents");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(
    page.getByRole("cell", { name: "Queued", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("row")
    .filter({ hasText: "Thermal notes" })
    .getByRole("link", { name: "Learn" })
    .click();
  await page.getByRole("textbox", { name: "Question" }).fill(title);
  await page.getByRole("button", { name: "Send question" }).click();
  await expect(page).toHaveURL(new RegExp(thread));
  await page.getByRole("button", { name: "Open citation 1" }).click();
  await expect(page.locator("blockquote")).toHaveText(citation.supportingText);
  await expect(page.getByText("Page 3", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close source viewer" }).click();
  await page.reload();
  await expect(
    page.getByText(messages[1].content, { exact: true }),
  ).toBeVisible();
});
