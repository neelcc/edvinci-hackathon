import { test, expect, type Page, type WebSocketRoute } from "@playwright/test";
test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
});
const doc = "a931ceb1-892d-4b47-809e-ad17a8243760",
  revision = "78395373-8034-41ef-bd34-a056f82d3566",
  id = "5dbe244c-130b-4829-b210-2ca5f1f028b3";
const sectionId = doc + ":" + revision + ":#/texts/4";
const session = {
  id,
  documentId: doc,
  revision,
  sectionId,
  topic: "Algorithms / Binary search",
  status: "PAUSED",
  startedAt: new Date().toISOString(),
  endedAt: null,
  turns: [],
  incomplete: false,
  feedback: null,
};
const turn = {
  role: "student",
  text: "It halves a sorted list.",
  partial: false,
};
const citation = {
  chunkId: id,
  evidenceId: id,
  documentId: doc,
  revision,
  headings: ["Binary search"],
  pageNumbers: [6],
  sourceItems: [],
  supportingText: "Binary search halves a sorted list.",
};
async function setup(page: Page) {
  let socket: WebSocketRoute;
  const stats = { frames: 0, creates: 0, joins: 0, muted: false, ended: false };
  const finished = {
    ...session,
    status: "COMPLETED",
    endedAt: new Date().toISOString(),
    turns: [turn],
    feedback: {
      score: 1,
      total: 1,
      clarity: "Clear and concise.",
      revisionTopics: ["Boundaries"],
      findings: [
        {
          concept: "Halving",
          kind: "correct",
          studentQuote: "halves a sorted list",
          note: "You identified the key step.",
          citations: [citation],
        },
      ],
    },
  };
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    const send = (json: unknown) => route.fulfill({ json });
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
        { id: doc, name: "Algorithms.pdf", revision, status: "READY" },
      ]);
    if (path.endsWith("/sections"))
      return send({
        revision,
        sections: [
          {
            id: sectionId,
            title: "Binary search",
            path: ["Algorithms", "Binary search"],
            pageNumbers: [6],
          },
        ],
      });
    if (path.endsWith("/recall")) {
      if (req.method() === "GET")
        return send(stats.ended ? [finished] : [session]);
      expect(req.postDataJSON().sectionId).toBe(sectionId);
      expect(req.postDataJSON().clientId).toMatch(/^[a-f0-9-]{36}$/);
      stats.creates++;
      return send(session);
    }
    if (path.endsWith("/end")) {
      stats.ended = true;
      return send(finished);
    }
    if (path.endsWith(id)) return send(stats.ended ? finished : session);
    return route.abort();
  });
  await page.routeWebSocket("**/live", (ws) => {
    socket = ws;
    stats.joins++;
    ws.onMessage((data) => {
      if (typeof data !== "string") {
        expect(data.byteLength).toBe(1280);
        stats.frames++;
        return;
      }
      const command = JSON.parse(data);
      if (command.type === "mute") stats.muted = true;
      if (command.type === "stop") ws.send(JSON.stringify({ type: "stopped" }));
    });
    ws.send(
      JSON.stringify({ type: "ready", turns: stats.joins > 1 ? [turn] : [] }),
    );
  });
  await page.goto("/recall");
  await page.getByLabel("Topic").selectOption(sectionId);
  return {
    stats,
    send: (data: object) => socket.send(JSON.stringify(data)),
    speak: () => socket.send(Buffer.alloc(96000)),
    drop: () => socket.close(),
    flood: () => socket.send(Buffer.alloc(480000)),
  };
}
test("Recall captures audio, responds to interruption and opens grounded feedback", async ({
  page,
}) => {
  const io = await setup(page);
  if (process.env.RECALL_SHOTS)
    await page.screenshot({ path: "test-results/setup.png" });
  await page.getByRole("button", { name: "Start Session" }).click();
  await expect(page.getByRole("status")).toContainText("Listening");
  await expect.poll(() => io.stats.frames).toBeGreaterThan(0);
  if (process.env.RECALL_SHOTS)
    await page.screenshot({ path: "test-results/voice.png" });
  io.send({ type: "turn", index: 0, turn });
  await expect(page.getByRole("status")).toContainText("Thinking");
  io.speak();
  await expect(page.getByRole("status")).toContainText("Speaking");
  io.send({ type: "interrupted" });
  await expect(page.getByRole("status")).toContainText("Listening");
  await page.getByRole("button", { name: "Transcript" }).click();
  await expect(page.locator(".rc-transcript")).toContainText(turn.text);
  await page.getByRole("button", { name: "Close transcript" }).click();
  await page
    .getByRole("button", { name: "Mute microphone", exact: true })
    .click();
  await expect.poll(() => io.stats.muted).toBeTruthy();
  await page.getByRole("button", { name: "End Session" }).click();
  await expect(page.getByText("1 / 1")).toBeVisible();
  if (process.env.RECALL_SHOTS)
    await page.screenshot({ path: "test-results/feedback.png" });
  await page.getByRole("button", { name: /Source 1/ }).click();
  await expect(page.getByText(citation.supportingText)).toBeVisible();
  await page.getByRole("link", { name: "Past Feedback" }).click();
  await page.locator(".rc-entry").click();
  await expect(page.getByText("Clear and concise.")).toBeVisible();
});
test("reconnect keeps the session, restores turns and reports quota", async ({
  page,
}) => {
  const io = await setup(page);
  await page.getByRole("button", { name: "Start Session" }).click();
  await expect(page.getByRole("status")).toContainText("Listening");
  await io.drop();
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByText(/It halves/)).toBeVisible();
  expect(io.stats.creates).toBe(1);
  io.send({ type: "error", code: "quota" });
  await expect(page.getByRole("alert")).toContainText("quota");
  await page.getByRole("link", { name: "Session History" }).click();
  await page.locator(".rc-entry").click();
  await expect(page.getByRole("button", { name: "Reconnect" })).toBeVisible();
});
test("denied microphone does not create a session on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("denied", "NotAllowedError");
    };
  });
  const io = await setup(page);
  await page.getByRole("button", { name: "Start Session" }).click();
  await expect(page.getByRole("alert")).toContainText("Allow microphone");
  expect(io.stats.creates).toBe(0);
  if (process.env.RECALL_SHOTS)
    await page.screenshot({ path: "test-results/mobile.png" });
  expect(
    await page
      .locator(".rc-stage")
      .evaluate((e) => e.scrollWidth <= e.clientWidth),
  ).toBeTruthy();
});
test("rejects unavailable topics and keeps the same idempotency key after network failure", async ({
  page,
}) => {
  const io = await setup(page);
  const keys: string[] = [];
  await page.route("**/recall", (route) => {
    const r = route.request();
    if (r.method() !== "POST") return route.fallback();
    keys.push(r.postDataJSON().clientId);
    if (keys.length === 1) return route.abort();
    return route.fulfill({
      status: 422,
      json: {
        errors: [
          {
            ref: "ref",
            msg: "Ambiguous section. Available: Algorithms / Binary search",
          },
        ],
      },
    });
  });
  const start = page.getByRole("button", { name: "Start Session" });
  await start.click();
  await expect(page.getByRole("alert")).toBeVisible();
  await start.click();
  await expect(page.getByRole("alert")).toContainText(
    "Available: Algorithms / Binary search",
  );
  await expect(start).toBeDisabled();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(io.stats.joins).toBe(0);
});
test("switches input without reconnecting and bounds playback", async ({
  page,
}) => {
  const io = await setup(page);
  await page.getByRole("button", { name: "Start Session" }).click();
  await expect(page.getByRole("status")).toContainText("Listening");
  const select = page.getByLabel("Microphone input");
  await select.selectOption({ index: 1 });
  await expect(select).toBeEnabled();
  await expect.poll(() => io.stats.frames).toBeGreaterThan(1);
  expect(io.stats.joins).toBe(1);
  io.flood();
  await expect(page.getByRole("alert")).toContainText("slow");
  await expect(page.getByRole("button", { name: "Reconnect" })).toBeVisible();
});
test("history blocks expired voice sessions and renders incomplete unscored reviews", async ({
  page,
}) => {
  const io = await setup(page);
  const old = {
    ...session,
    startedAt: new Date(Date.now() - 800000).toISOString(),
  };
  await page.route("**/recall/" + id, (route) => route.fulfill({ json: old }));
  await page
    .getByRole("link", { name: "Session History", exact: true })
    .first()
    .click();
  await expect(page.locator(".rc-entry")).toContainText("paused");
  await page.locator(".rc-entry").click();
  await expect(page.getByText(/This session expired/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Reconnect" })).toHaveCount(0);
  const result = {
    ...old,
    status: "COMPLETED",
    endedAt: new Date().toISOString(),
    incomplete: true,
  };
  await page.route("**/recall/" + id, (route) =>
    route.fulfill({ json: result }),
  );
  await page.route("**/end", (route) => route.fulfill({ json: result }));
  await page.getByRole("button", { name: "End Session" }).click();
  await expect(page.getByText(/No score was assigned/)).toBeVisible();
  await expect(page.getByText("Limited confidence.")).toBeVisible();
  expect(io.stats.joins).toBe(0);
});
test("retry feedback after evaluation failure without a new voice session", async ({
  page,
}) => {
  const io = await setup(page);
  let count = 0;
  await page.route("**/end", (route) =>
    ++count === 1
      ? route.fulfill({
          status: 502,
          json: { errors: [{ msg: "Retry feedback." }] },
        })
      : route.fallback(),
  );
  await page.route("**/recall/" + id, (route) =>
    io.stats.ended
      ? route.fallback()
      : route.fulfill({
          json: {
            ...session,
            status: "ENDED",
            endedAt: new Date().toISOString(),
          },
        }),
  );
  await page.getByRole("button", { name: "Start Session" }).click();
  await expect(page.getByRole("status")).toContainText("Listening");
  await page.getByRole("button", { name: "End Session" }).click();
  await page.getByRole("button", { name: "Retry feedback" }).click();
  await expect(page.getByText("1 / 1")).toBeVisible();
  expect(io.stats.joins).toBe(1);
});
