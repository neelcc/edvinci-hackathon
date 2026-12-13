import { test, expect, type Page } from "@playwright/test";
const doc = "a931ceb1-892d-4b47-809e-ad17a8243760",
  revision = "78395373-8034-41ef-bd34-a056f82d3566",
  thread = "5dbe244c-130b-4829-b210-2ca5f1f028b3";
const id = "896612be-d034-4d62-bc31-8a5431e358aa",
  child = "996612be-d034-4d62-bc31-8a5431e358aa";
const opaque = doc + ":" + revision + ":#/texts/34";
const qs = [
  "Which material transfers heat most readily?",
  "Which color absorbs more radiant energy?",
].map((question, i) => ({
  id: "096612be-d034-4d62-bc31-8a5431e358a" + i,
  question,
  difficulty: "easy",
  options: (i
    ? ["White", "Black", "Yellow", "Blue"]
    : ["Copper", "Wood", "Glass", "Paper"]
  ).map((text, j) => ({ id: "ABCD"[j], text })),
}));
const summary = {
  id,
  documentId: doc,
  revision,
  source: { type: "document" },
  count: 2,
  threshold: 70,
  createdAt: "2026-01-02T10:00:00Z",
  status: "OPEN",
  score: null,
  percentage: null,
  mastered: null,
  parentId: null,
  retestId: null,
  retestAvailable: false,
  submittedAt: null,
};
const graded = {
  ...summary,
  status: "COMPLETED",
  submittedAt: summary.createdAt,
  score: 1,
  percentage: 50,
  mastered: false,
  retestAvailable: true,
};
const citation = {
  evidenceId: "e",
  chunkId: "c",
  documentId: doc,
  revision,
  supportingText: "Copper conducts heat readily.",
  headings: ["Thermal physics", "Conductors"],
  pageNumbers: [3],
  sourceItems: [],
};
async function fixture(page: Page, stale = false) {
  const state = {
    posts: [] as unknown[],
    submits: [] as unknown[],
    retests: 0,
    lists: 0,
    done: stale,
    fail: false,
    offline: false,
    historyError: false,
  };
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    const send = (json: unknown, status = 200) =>
      route.fulfill({ json, status });
    if (path.includes("get-session"))
      return send({
        session: { id: "s", userId: "test" },
        user: {
          id: "test",
          name: "Student",
          email: "student@example.test",
          emailVerified: true,
        },
      });
    if (path === "/api/documents")
      return send([
        {
          id: doc,
          name: "Thermal physics.pdf",
          revision: stale ? "different" : revision,
          status: "READY",
        },
        { id: "not-ready", name: "Hidden", status: "FAILED" },
      ]);
    if (path.includes("/not-ready/")) return send([]);
    if (path.endsWith("/sections"))
      return send({
        revision,
        sections: [
          {
            id: opaque,
            title: "Conductors",
            path: ["Thermal physics", "Conductors"],
            firstChunk: 0,
            lastChunk: 2,
            pageNumbers: [3, 4],
          },
        ],
      });
    if (path.endsWith("/conversations"))
      return send([
        { id: thread, title: "Where does heat go?", documentId: doc },
      ]);
    const parent = state.done
      ? {
          ...graded,
          retestAvailable: !state.retests,
          retestId: state.retests ? child : null,
        }
      : summary;
    const retest = {
      ...summary,
      id: child,
      parentId: id,
      count: 1,
      createdAt: "2026-01-03T10:00:00Z",
    };
    if (path.endsWith("/assessments")) {
      if (req.method() === "GET") {
        state.lists++;
        if (state.historyError)
          return send(
            { errors: [{ msg: "History unavailable", ref: "ref-list" }] },
            502,
          );
        return send([
          ...(state.posts.length || state.done ? [parent] : []),
          ...(state.retests ? [retest] : []),
        ]);
      }
      if (state.offline) {
        state.historyError = true;
        return route.abort();
      }
      if (state.fail) {
        expect(req.postDataJSON().source.selection).toBe("Chapter 2");
        return send(
          {
            errors: [
              {
                msg: "Ambiguous section. Available: Conductors",
                ref: "section-ref",
              },
            ],
          },
          422,
        );
      }
      state.posts.push(req.postDataJSON());
      return send({ ...summary, questions: qs }, 201);
    }
    if (path.endsWith("/" + id)) return send({ ...parent, questions: qs });
    if (path.endsWith("/" + child))
      return send({ ...retest, questions: [qs[0]] });
    if (path.endsWith("/retest")) {
      expect(req.method()).toBe("POST");
      expect(req.postData()).toBeNull();
      state.retests++;
      return send({ ...retest, questions: [qs[0]] }, 201);
    }
    if (path.endsWith("/results") || path.endsWith("/submit")) {
      if (path.endsWith("/submit")) {
        state.submits.push(req.postDataJSON());
        state.done = true;
      }
      return send({
        ...graded,
        retestId: state.retests ? child : null,
        retestAvailable: !state.retests,
        missedConcepts: ["Conduction"],
        questions: qs.map((q, i) => ({
          ...q,
          selected: "B",
          correct: i ? "B" : "A",
          explanation: i
            ? "Black absorbs more radiation."
            : "Copper is a conductor.",
          citations: i ? [] : [citation],
          concept: i ? "Radiation" : "Conduction",
        })),
      });
    }
    return send({}, 404);
  });
  await page.goto("/practice");
  await expect(
    page.getByRole("heading", { name: /brain workout/ }),
  ).toBeVisible();
  return state;
}
const create = (page: Page) =>
  page.getByRole("button", { name: "Create New Test" });
test("chapter, draft restore, submission, citation, history and retest", async ({
  page,
}) => {
  const state = await fixture(page);
  if (process.env.PRACTICE_SHOTS)
    await page.screenshot({ path: "test-results/home.png" });
  await page.getByRole("button", { name: "Thermal physics.pdf" }).click();
  await expect(page.getByText("Hidden")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Thermal physics.pdf" })
    .last()
    .click();
  await page.getByRole("button", { name: /Chapter or topic/ }).click();
  const outline = page.getByLabel("Document outline");
  await expect(outline).toContainText("Thermal physics › Conductors · p. 3, 4");
  await outline.selectOption(opaque);
  await page.getByLabel("Questions", { exact: true }).fill("2");
  await create(page).click();
  await expect(page.getByRole("radio")).toHaveCount(4);
  expect(state.posts).toEqual([
    { source: { type: "section", selection: opaque }, count: 2 },
  ]);
  await expect(page.getByText("Copper is a conductor.")).toHaveCount(0);
  await page.getByRole("radio", { name: /Wood/ }).check();
  if (process.env.PRACTICE_SHOTS)
    await page.screenshot({ path: "test-results/test.png" });
  await page.reload();
  await page.getByRole("button", { name: "Previous" }).click();
  await expect(page.getByRole("radio", { name: /Wood/ })).toBeChecked();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Submit test" }).click();
  await expect(page.getByText(/1 unanswered question/)).toBeVisible();
  expect(state.submits).toHaveLength(0);
  await page.getByRole("radio", { name: /Black/ }).check();
  await page.getByRole("button", { name: "Submit test" }).click();
  await expect(page.getByText("50%")).toBeVisible();
  expect(state.submits).toEqual([
    { answers: { [qs[0].id]: "B", [qs[1].id]: "B" } },
  ]);
  await expect(page.getByText("Copper is a conductor.")).toBeVisible();
  if (process.env.PRACTICE_SHOTS)
    await page.screenshot({ path: "test-results/results.png" });
  await page.getByRole("button", { name: /Source 1/ }).click();
  await expect(page.getByText("Page 3")).toBeVisible();
  await expect(page.getByText(citation.supportingText)).toBeVisible();
  await page.getByRole("button", { name: "Close source viewer" }).click();
  await page.getByRole("button", { name: "Practice Weak Concepts" }).click();
  await expect(page.getByText("Question 1 of 1")).toBeVisible();
  await page.getByRole("link", { name: "Past Assessments" }).click();
  await expect(page.locator(".pr-entry").first()).toContainText("Retest");
  await page.getByText(/Needs practice/i).click();
  await page.getByRole("link", { name: "Open retest" }).click();
  await expect(page.getByText("Question 1 of 1")).toBeVisible();
  expect(state.retests).toBe(1);
});
test("ambiguous free text keeps selection, refreshes history and supports conversations", async ({
  page,
}) => {
  const state = await fixture(page);
  state.fail = true;
  await page.getByRole("button", { name: /Chapter or topic/ }).click();
  await page.getByLabel("Chapter or topic request").fill("Chapter 2");
  await create(page).click();
  await expect(page.getByText(/Ambiguous section/)).toBeVisible();
  await expect(page.getByText(/section-ref/)).toBeVisible();
  await expect(page.getByLabel("Chapter or topic request")).toHaveValue(
    "Chapter 2",
  );
  expect(state.lists).toBeGreaterThan(1);
  await page
    .getByRole("link", { name: "Past Assessments", exact: true })
    .first()
    .click();
  await page
    .getByRole("link", { name: "New Assessment", exact: true })
    .first()
    .click();
  await expect(page.getByLabel("Chapter or topic request")).toHaveValue(
    "Chapter 2",
  );
  state.fail = false;
  await page.getByRole("button", { name: /Learn conversation/ }).click();
  await page
    .getByRole("combobox", { name: "Learn conversation" })
    .selectOption(thread);
  await create(page).click();
  await expect(page.getByRole("radio")).toHaveCount(4);
  expect(state.posts).toEqual([
    { source: { type: "conversation", conversationId: thread }, count: 10 },
  ]);
});
test("historical version keeps citations detached", async ({ page }) => {
  await fixture(page, true);
  await page.getByRole("link", { name: "Results", exact: true }).click();
  await page.getByText(/Needs practice/i).click();
  await expect(page.getByText(/Historical result/)).toBeVisible();
  await expect(page.getByText(/Saved excerpt/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Source 1|Practice Weak/ }),
  ).toHaveCount(0);
});
test("mobile whole-document creation blocks retry after disconnection until history returns", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  state.offline = true;
  await create(page).click();
  await expect(page.getByText("Reference ref-list").first()).toBeVisible();
  await expect(create(page)).toBeDisabled();
  state.offline = state.historyError = false;
  await page.getByRole("button", { name: "Retry" }).first().click();
  await create(page).click();
  await expect(page.getByRole("radio")).toHaveCount(4);
  expect(state.posts).toEqual([{ source: { type: "document" }, count: 10 }]);
  expect(
    await page
      .locator(".pr-scroll")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});
test("generation and submission stay single-flight and a mastered test has no retest", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await fixture(page);
  let creates = 0,
    submissions = 0;
  const creation = Promise.withResolvers<void>(),
    submission = Promise.withResolvers<void>();
  await page.route("**/practice/assessments", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    creates++;
    await creation.promise;
    return route.fulfill({
      status: 201,
      json: { ...summary, count: 1, questions: [qs[0]] },
    });
  });
  await page.route("**/submit", async (route) => {
    submissions++;
    await submission.promise;
    return route.fulfill({
      json: {
        ...graded,
        count: 1,
        score: 1,
        percentage: 100,
        mastered: true,
        retestAvailable: false,
        missedConcepts: [],
        questions: [
          {
            ...qs[0],
            selected: "A",
            correct: "A",
            concept: "Conduction",
            explanation: "Copper is a conductor.",
            citations: [citation],
          },
        ],
      },
    });
  });
  await page.getByLabel("Questions", { exact: true }).fill("1");
  await create(page).evaluate((el: HTMLButtonElement) => {
    el.click();
    el.click();
  });
  await expect(page.getByRole("status")).toContainText(
    "Putting your questions together",
  );
  await expect(create(page)).toHaveCount(0);
  creation.resolve();
  await page.getByRole("radio", { name: /Copper/ }).check();
  await page
    .getByRole("button", { name: "Submit test" })
    .evaluate((el: HTMLButtonElement) => {
      el.click();
      el.click();
    });
  await expect(page.getByRole("button", { name: /Submitting/ })).toBeDisabled();
  await expect(page.getByRole("radio").first()).toBeDisabled();
  submission.resolve();
  await expect(page.getByText("100%")).toBeVisible();
  await expect(page.getByText("Nicely done!")).toBeVisible();
  await expect(page.locator(".pr-confetti")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Practice Weak/ })).toHaveCount(
    0,
  );
  expect([creates, submissions]).toEqual([1, 1]);
});
