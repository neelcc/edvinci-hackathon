# SnowCode frontend

## Development

Use Node 24 and npm. From `frontend/`, run `npm ci`, copy `.env.example` to `.env.local`, then run `npm run dev`. The browser origin defaults to http://localhost:5173. Start the backend and its existing database, email relay, ingestion and model services as described in `Backend/FLOW.md`. The browser needs only `VITE_API_ORIGIN` (development default http://localhost:3000, production default the current origin). Set the backend's CLIENT_URL to the exact browser origin and BETTER_AUTH_URL to the auth server. Use same-site hosts and HTTPS in production. Serve index.html for client routes on refresh. Send API requests to Express.

Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`. The production build goes to dist/. Use `npm run preview` to serve it locally. For browser tests run `npx playwright install chromium` then `npx playwright test`. Set BROWSER_CHANNEL=chrome to use an installed Chrome. Workspace regression tests intercept backend requests. Set LIVE_BACKEND=1 to include the separate live session-guard and invalid-login smoke test against the running backend.

## Structure and routing

- `src/main.tsx` mounts BrowserRouter, the session guard, an account-specific QueryClient and lazy page modules.
- `src/Shell.tsx` owns the primary module rail, contextual navigation, collapsible document history and account controls. Resize navigation or the source panel by dragging the separator or focusing it and pressing an arrow key. On narrow screens these panels overlay the workspace.
- `src/components/` contains the shared panel control and the local shadcn/ui Button. Tailwind and workspace styles live in styles.css.
- `src/features/auth/`, `documents/` and `learn/` own forms, queries, page components and stream handling. `src/lib/api.ts` handles credentialed JSON requests, streaming negotiation and backend errors.
- Home is the protected index. Practice, Recall, Courses and Progress have navigation and empty workspaces. Learn uses /learn, /learn/documents, /learn/chat/:documentId and /learn/chat/:documentId/:conversationId.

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

Better Auth owns session state. TanStack Query caches backend records within an account. Drafts, filters, selection, panel widths and scroll position live in the components that use them. The URL identifies the workspace and conversation. No access tokens or transcript data are written to local storage.

