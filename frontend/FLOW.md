# SnowCode frontend

## Development

Use Node 24 and npm. From `frontend/`, run `npm ci`, copy `.env.example` to `.env.local`, then run `npm run dev`. The browser origin defaults to http://localhost:5173. Start the backend and its existing database, email relay, ingestion and model services as described in `Backend/FLOW.md`. The browser needs only `VITE_API_ORIGIN` (development default http://localhost:3000, production default the current origin). Set the backend's CLIENT_URL to the exact browser origin and BETTER_AUTH_URL to the auth server. Use same-site hosts and HTTPS in production. Serve index.html for client routes on refresh. Send API requests to Express.

Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`. The production build goes to dist/. Use `npm run preview` to serve it locally. For browser tests run `npx playwright install chromium` then `npx playwright test`. Set BROWSER_CHANNEL=chrome to use an installed Chrome. Workspace regression tests intercept backend requests. Set LIVE_BACKEND=1 to include the separate live session-guard and invalid-login smoke test against the running backend.

## Structure and routing

- `src/main.tsx` mounts BrowserRouter, the session guard, an account-specific QueryClient and lazy page modules.
- `src/Shell.tsx` owns the primary module rail, contextual navigation, collapsible document history and account controls. Resize navigation or the source panel by dragging the separator or focusing it and pressing an arrow key. On narrow screens these panels overlay the workspace.
- `src/components/` contains the shared panel control and the local shadcn/ui Button. Tailwind and workspace styles live in styles.css.
- `src/features/auth/`, `documents/` and `learn/` own forms, queries, page components and stream handling. `src/lib/api.ts` handles credentialed JSON requests, streaming negotiation and backend errors.
- Home is the protected index. Recall uses /recall, /recall/history and /recall/feedback. Courses and Progress are hidden from navigation. Practice uses /practice, /practice/history and /practice/results. Learn uses /learn, /learn/documents, /learn/chat/:documentId and /learn/chat/:documentId/:conversationId.

## Home

The protected index renders src/features/home/Home.tsx. It reuses the authenticated document library and per-document Learn, Practice and Recall queries. Totals include all documents and only COMPLETED assessments and sessions. The three most recent items per mode are sorted across documents by chat update, assessment submission or session start. Only recent completed Recall sessions fetch detail for scores. Missing feedback stays unscored. Failed lists offer Retry and suppress partial totals. Run npx playwright test home for navigation, ordering, scores, mobile width and empty library recovery.

## Authentication

Better Auth uses /api/auth on the configured origin. Email sign-up supplies a /verified callback and leads to /verify. The relay delivers the verification link. Verification auto-signs in. The callback checks the cookie session before opening Home. Callback errors offer resend. Email/password and Google sign-in lead to the same session guard. The frontend requires emailVerified for workspace access. Backend middleware currently requires a session only. Logout ends the session and discards account-specific caches. HTTP-only cookies remain under backend control.

## Document management

GET /api/documents supplies the authoritative rows. TanStack Query shares the list with history and the selector and polls every three seconds while mounted. Search and status filters operate locally. Each import requests a fresh /api/documents/picker configuration. The access token remains in memory. The Google script loads on demand and Picker limits selection to 50 allowed files. A missing Drive grant offers /api/integrations/drive/connect. Consent opens separately because its callback redirects to /documents on the backend origin. Return to the frontend tab and choose Import documents after consent.

Picker returns Drive IDs for /api/documents/import. Make ready and Retry send application document IDs to /api/documents/enqueue in batches of 50. The list refreshes after mutations, including partial batch failures. NOT_INDEXED and FAILED rows are eligible. READY is required for a new chat.

## Conversations and streaming

The first question creates a document-scoped conversation. Its whitespace-normalized title uses up to 80 characters from the question. The client navigates to the scoped URL and passes the initial question and UUID through a single-use, account-scoped memory entry. History uses the server's most recent 100 messages and a cache key containing document, conversation and revision. Opening a sidebar group fetches that document's conversations. Reload restores committed history.

POST to the conversation's messages path with a UUID clientMessageId, question, cookies and Accept application/x-ndjson. Decode UTF-8 incrementally, preserving partial lines across reads. Progress sets a stage. Tokens append to a provisional draft at most once per animation frame. Reset discards the draft. Final replaces provisional text with the server pair and merges by message ID, including replays. Error, cancellation or EOF clears the draft and retains its question and UUID for retry while mounted. Navigation or revision changes abort active requests. Transcript scrolling follows output while near the bottom. Final Markdown enables GFM, math and syntax highlighting with raw HTML disabled.

## Citations and PDF geometry

The backend joins verified claims into Markdown and returns a flat list of citations. It supplies no character offsets or claim-to-citation mapping in that Markdown. Numbered references therefore appear at answer level. Selecting a reference displays the exact supportingText, headings, document name and one-based page numbers. Old revisions suppress citations. Show Sources opens the source panel and its close control restores the chat width.

The API exposes neither a secure original PDF byte stream nor a revision-scoped download URL. The prototype uses the excerpt viewer for all formats. A future PDF renderer needs the matching revision's bytes, a reliable mapping from extraction-page dimensions and coordinate origins to PDF user space, and an unambiguous supporting source item. Docling boxes describe items that can span more text than the excerpt. For a matching unrotated page, convert top-origin y to pageHeight - y, preserve bottom-origin y, account for crop-box offsets and scale from extraction units. Apply the PDF.js page viewport transform with its rotation and zoom to all rectangle corners, normalize minima/maxima, and position the overlay in CSS pixels on the same page viewport. If the mapping is uncertain, retain the excerpt.

## State boundaries

Better Auth owns session state. TanStack Query caches backend records within an account. Learn drafts, filters, selection, panel widths and scroll position live in the components that use them. Practice persists option IDs for unfinished tests as described below. The URL identifies the workspace and conversation. No access tokens or transcript data are written to local storage.


## Practice Mode

The protected /practice/* route lazy-loads src/features/practice/Practice.tsx inside the existing Shell and account QueryClient. The module uses the workspace Button, Geist typography, Lucide icons, scoped practice.css and Motion with the user's reduced-motion preference. Shared.tsx contains the original reading fox SVG, loading states and error display. The sidebar links to New Assessment, Past Assessments and Results.

### Creation and API access

Create.tsx defaults to the first READY document and ten questions. The searchable DocumentSelector is shared with Learn. Changing documents resets dependent choices. Choose the entire document, select a chapter by its opaque ID or enter a topic, or select a Learn conversation. Section paths and page numbers come from the outline for the active revision. Conversation titles come from Learn's existing threads query. The backend validates source evidence and any ambiguity. The count must be an integer from 1 to 20.

data.ts defines the JSON contracts and TanStack queries and mutations. Every request goes through the existing credentialed src/lib/api.ts client. GET queries pass TanStack's cancellation signal. An omitted body selects GET and an explicit null selects POST without a body. The following paths are relative to /api/documents/:documentId/practice.

| Request | Purpose |
| --- | --- |
| GET /sections | Load verified outline on demand |
| GET /assessments | Load one document's history |
| POST /assessments | Send source and count, receive an OPEN test |
| GET /assessments/:id | Resume public questions or redirect completed tests to review |
| POST /assessments/:id/submit | Send the complete answers map and receive graded results |
| GET /assessments/:id/results | Open saved results |
| POST /assessments/:id/retest | Create one linked test without a request body |

Generation shows an indeterminate activity indicator. A mutation key prevents a second creation for the same document or retest for the same parent while a request is pending. A successful response populates the test cache, invalidates history and opens /practice/test/:documentId/:id. The API returns a single response. Practice uses neither streaming nor polling.

### Answer state and grading

Take.tsx renders one native radio group at a time. Previous, Next and the numbered navigator change the active question. Each selection writes only the question ID to option ID map under snowcode:practice:<userId>:<documentId>:<assessmentId> in local storage. Restore checks IDs against the returned options and opens the first unanswered question. Storage failures leave an in-memory draft and a warning.

An incomplete submission prompts the student to review unanswered questions. No request is sent until every question is answered. Editing and duplicate submission are blocked during the mutation. The server grades the attempt and subsequent submissions return the committed result. On success the page removes the draft, caches results, invalidates the public test and history, and replaces the test route with /practice/results/:documentId/:id. The browser never infers correctness from a question or computes a grade.

### History, review and retests

History combines document-scoped lists newest first. The dashboard shows up to three recent attempts. Past Assessments includes unfinished tests and Results filters to completed attempts. Results.tsx displays the server score, percentage, threshold, mastery, missed concepts and explanations with mistakes first. Strong results can show brief confetti, suppressed under reduced motion.

Citations must match the saved document ID and revision. The Learn Sources panel focuses the selected heading, page and quotation on the current revision. For a changed or unavailable document version, only saved excerpts appear inline. There is no PDF byte endpoint. Original results can offer Practice Weak Concepts when retestAvailable is true and the revision is current. An existing retestId opens the child instead. Children link to the original and cannot start another retest.

### Recovery and testing

The shared client preserves backend error references and delegates 401 to the session guard. Practice displays input and source errors (400, 409, 422), missing resources (404) and provider or server errors (500, 502, 504). Failed generation keeps the setup in the account cache, refreshes history before retry and blocks creation while the list is unavailable. Check history for a saved attempt after a disconnect. Failed submission keeps selected answers. A failed retest refreshes both history and original results.

Run npx playwright test practice with the browser setup above. tests/browser/practice.spec.ts intercepts JSON requests and exercises the selector, source choices, draft restoration, submission, citations, prior revisions, history, retesting, duplicate actions, reduced motion and recovery at mobile width.

## Recall Mode

The protected /recall route lazy-loads src/features/recall/Recall.tsx inside the existing Shell. Studio.tsx uses DocumentSelector, READY documents and the same verified outline query as Practice. Select an opaque section ID, then press Start Session. An unsuccessful microphone request creates no record. The authenticated client retries a failed start with the same client-generated UUID. The API origin must permit cookies and WebSocket upgrades, and the page needs HTTPS or localhost.

### Audio and the character

Voice in voice.ts owns an AudioContext, microphone stream, AudioWorklet and a same-session WebSocket. public/recall-capture.js integrates samples at the actual AudioContext rate with fractional weights carried between render blocks into 40 ms frames of 16 kHz mono signed little-endian PCM16. Capture requests echo cancellation and noise suppression. Audio leaves the browser only after ready. Mute disables the track, stops forwarding and sends mute. The server alone holds Gemini credentials.

Incoming binary audio is scheduled on the AudioContext timeline at 24 kHz. An interruption stops queued sources immediately. Pip.tsx uses an original SVG with Motion tilt, CSS breathing and blinking, and amplitude-driven mouth and head movement. Connection readiness sets listening, completed input can trigger thinking, and playback controls speaking. Interrupted returns to listening. Reduced motion suppresses looping effects. Text messages replace transcript entries by index so a growing fragment appears once. The timer measures elapsed session time and has no scoring role.

### Voice transport and motion

- data.ts shares the document-scoped /api/documents/:documentId/recall root for POST creation, GET history, GET /:id and POST /:id/end. Studio creates with {clientId, sectionId} only after audio setup succeeds. Changing topic creates a new request identity. Refresh the outline and document metadata on a conflict. Notice.tsx preserves server alternatives and request references.
- Start or reconnect is a user gesture. Voice.open resumes Web Audio, loads the worklet, and requests a mono input. Studio listens for devicechange. Labels and choices depend on browser permissions. Voice.selectDevice connects a replacement track to the same worklet and preserves mute state without changing the session.
- Each worklet frame contains 640 samples (1,280 bytes) and a local RMS level. The main thread forwards only the bytes. The transferable buffers are discarded after sending. No microphone recordings are retained. If outbound backlog exceeds 32,000 bytes, the client closes the connection and offers manual recovery.
- Voice.join derives ws or wss from VITE_API_ORIGIN and connects to /:id/live using the eligible session cookie. The setup deadline is 25 seconds. An HTTP detail check after a socket failure lets the existing 401 handler refresh Better Auth. Reconnect is explicit and a dropped server lease can take 30 seconds to expire.
- Voice.play decodes signed little-endian PCM into a mono AudioBuffer. Sources share a playback clock with a 45 ms lead at the start of a queue. The queue is capped at eight seconds and 400 source nodes. An AnalyserNode samples actual output amplitude. Both input and output use Motion values so waveform updates bypass React rendering. Reduced motion disables the decorative loops and reactive character transforms.
- Pip floats and blinks while idle. The ready event restores turns and enables listening. Microphone energy raises Pip and the input meter. A completed student turn or thinking displays thought dots. Queued audio takes precedence over listening until it drains. Interrupted disconnects all sources, clears the clock and mouth amplitude, and immediately returns to listening. A disconnected character keeps a neutral expression.

~~~mermaid
sequenceDiagram
    participant UI as Studio
    participant V as Voice
    participant B as Recall backend
    UI->>V: Open microphone from user gesture
    UI->>B: POST verified section and client UUID
    V->>B: Upgrade saved session
    B-->>V: ready with checkpoint
    loop Live conversation
        V->>B: PCM16 at 16 kHz
        B-->>V: Indexed turn updates and PCM16 at 24 kHz
        opt interrupted
            V->>V: Stop and disconnect queued sources
        end
    end
    UI->>V: End capture and playback
    V->>B: stop
    B-->>V: stopped
    V->>V: Close socket and audio context
    UI->>B: POST end
    B-->>UI: Saved result or retryable error
~~~

### Session management and feedback

- On page exit, disconnect or device failure, Voice closes audio nodes, tracks and the socket. Server checkpoints remain available in /recall/history. Resume explicitly through /recall/session/:doc/:id. Reconnecting uses the same ID, restores saved turns and creates a fresh provider conversation. Quota, provider, permission and device errors offer recovery without manufacturing text.
- End Session stops capture, requests a final transcript checkpoint, then POSTs end. TanStack Query updates detail and invalidates history. A failed evaluation can be retried without recording again. The server limits the active window to twelve minutes from creation, including pauses. The local deadline disables reconnect. If stopped is missing after four seconds, the UI reports an unconfirmed checkpoint and allows another end attempt. A 409 can mean another active lease. A 502 or 504 opens saved feedback for a manual retry.
- History merges per-document summaries in descending start order. Duration is elapsed wall time including pauses. The summary omits feedback, so IncompleteReview checks detail only for incomplete completed sessions to distinguish reduced confidence from no score.
- /recall/feedback lists ended sessions. /recall/feedback/:doc/:id presents verified concepts, student excerpts, missed ideas, misconceptions, clarity, revision topics and transcript. The score is correct findings out of sampled concepts. It is an AI estimate. Missing speech receives no fabricated score. Current-version citations use Learn Sources. Earlier revisions show saved quotations only.
- Run npx playwright test recall to exercise the worklet with Chromium synthetic microphone input, mocked WebSocket audio, interruption, reconnect, quota, denied permission, feedback and source viewing. The test sends no student audio to Google. Set BROWSER_CHANNEL=chrome for installed Chrome and RECALL_SHOTS=1 to capture setup, live, feedback and mobile screenshots in test-results. npm test also verifies exact PCM frame counts, endianness and sample values at 16, 44.1, 48 and 96 kHz. For a live check, sign in against the running backend, use a READY document with verified headings and an approved test microphone, wait for a complete two-way exchange and the return to Listening, then end and check both roles and feedback. This consumes Gemini quota.
