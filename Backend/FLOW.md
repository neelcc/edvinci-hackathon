# SnowCode backend flow

## Document ingestion

The Documents page imports Drive metadata. Explicitly making a document ready creates one PostgreSQL ingestion job. The worker in `src/documents/worker.ts` claims jobs with `SKIP LOCKED`, streams Drive content into Docling, and checkpoints the Docling chunks and each pending vector batch. It advances the offset only after Qdrant confirms an upsert. `finalizeIndex` checks the expected point count before the worker sets `READY`. Leases, deterministic point IDs, and PostgreSQL retry times make recovery possible after throttling or a crash.

## Learn Mode architecture

| Layer | Actual implementation |
| --- | --- |
| React | `documents-web/learn.tsx` adds `LearnPanel` to the existing Documents page. |
| Route | `src/learn/learn.routes.ts` registers endpoints, assigns a request ID, calls `requireAuth`, and validates params and bodies with Zod. |
| Controller | `LearnController` extracts the authenticated user and validated input, delegates to `LearnService`, and negotiates JSON or a newline-delimited JSON stream. The router binds its methods. |
| Service | `LearnService` manages PostgreSQL history, ownership, message idempotency, and the conversation lease. `RetrievalService` checks the document and retrieves ranked points. Prisma calls stay in the services because their transactions are part of the workflow. |
| Integrations | `OllamaIntegration.structured` in `src/integrations/ollama.ts` adapts LangChain ChatOllama. `sharedEmbeddings` wraps the existing embedding transport and PostgreSQL quota budget. `src/documents/vectors.ts` provides the existing Qdrant collection and HTTP client. |
| Orchestration | `LearnWorkflow.run` executes a typed LangGraph `StateGraph`. PostgreSQL stores the final conversation history. The graph has no checkpointer or tools. |

## Complete request lifecycle

1. In `LearnPanel`, a student selects a READY document and a conversation. The browser sends the question and a UUID called `clientMessageId`.
2. `LearnService.send` finds the conversation under both the authenticated user and the requested document, checks the active revision, and looks for an already committed turn. It takes a short conversation lease before generating a new reply.
3. The workflow uses up to eight messages from the active revision. `resolveQuery` skips the model for a standalone question and uses a structured rewrite for likely follow-up references. Only the retrieval query can change. The original question remains available to the evaluator and answer generator.
4. `retrieve` calls `RetrievalService.retrieve`. `assessEvidence` decides whether the supplied excerpts cover the question. If the assessment suggests a distinct rephrasing, `refineQuery` can run retrieval one additional time.
5. `generateAnswer` drafts supported claims. `verifyGrounding` validates their citation IDs and exact quotes, then asks Ollama in a separate call whether the cited evidence entails each claim and how much of the question is covered. A rejected draft can be repaired once.
6. `finalize` returns an answer, a partial answer, or the fixed refusal. The service locks the PostgreSQL document row, checks the revision again, and saves both messages and citations in one transaction. Express sends the authoritative final pair after commit.

```mermaid
flowchart TD
    A["LearnPanel submits question"] --> B["Auth and Zod validation"]
    B --> C["Check ownership, READY status, revision and lease"]
    C --> D["Resolve conversational query"]
    D --> E["Embed query and retrieve scoped Qdrant evidence"]
    E --> F{"Assess evidence"}
    F -->|Refinement available, once| E
    F -->|Insufficient| H["Prepare refusal"]
    F -->|Partial or complete| G["Generate claims with quotes"]
    G --> I{"Check citations and semantic support"}
    I -->|Repair, once| G
    I -->|Still unsupported| H
    I -->|Supported| J["Prepare verified response"]
    H --> K["Recheck revision and persist turn atomically"]
    J --> K
    K --> L["Send committed citations and final"]
```

Text flow for a successful request:

```text
LearnPanel -> learn.routes -> LearnController.send -> LearnService.send
  -> LearnWorkflow.run -> RetrievalService.retrieve -> sharedEmbeddings and Qdrant
  -> OllamaIntegration.structured (assessment, claims, verification)
  -> PostgreSQL transaction -> validated response
```

## Retrieval internals

- The existing collection is `document_chunks_v1`. It holds 3,072-dimensional cosine vectors produced by `gemini-embedding-001`. The ingestion request omits `taskType`. Google supports the `RETRIEVAL_DOCUMENT` and `RETRIEVAL_QUERY` pair, but Learn uses the same existing untyped request for compatibility with the persisted index. There is no re-index requirement for this phase.
- The backend reads the active `Document.revision` from PostgreSQL. The Qdrant `/points/query` request requires simultaneous `userId`, `documentId`, and `revision` matches. The service checks returned payloads against that same scope and checks that the payload chunk ID matches the point ID.
- `LEARN_CANDIDATE_LIMIT` defaults to 10. The graph uses the first five usable chunks by default, controlled by `LEARN_CONTEXT_LIMIT`, and caps each excerpt at 3,000 characters. It prefers raw chunk text and sends headings separately. Similarity ranks candidates. A high score alone cannot establish that a document answers a question.
- The API and ingestion worker call `sharedEmbeddings`. A PostgreSQL row lock protects the shared rolling request/token budget and provider cooldown across processes. The client retains its local pacing and in-flight guard. The shared scope is one model per application database. Interactive retrieval waits once for up to 5.3 seconds for local-style pacing, then returns HTTP 429 when still blocked. Provider 429s are surfaced without an automatic HTTP retry.

## Generation, grounding and citations

`OllamaIntegration.structured` calls LangChain ChatOllama.stream against OLLAMA_BASE_URL (default http://localhost:11434) with OLLAMA_MODEL (default qwen2.5-coder:7b). Its system instructions define the trust boundary. User text, previous turns, and retrieved excerpts travel as JSON data in the user turn. No web or execution tools are available. Zod produces a provider schema and validates the returned JSON locally. An invalid grounding result fails closed, and a malformed answer can use the one repair attempt.

Claim citations use stable evidence IDs equal to the stored chunk UUID. Ingestion generates each point ID with UUIDv5 from the document ID and chunk index. The backend resolves each requested quote against the exact supplied excerpt, allowing whitespace normalization, then copies provenance from the Qdrant payload. Docling page numbers, `bbox` and coordinate origin when present, `charspan`, heading lists, and document-item references come from the stored data. A bounding box locates a source item and may cover more than the quoted words. Text-only sources may have headings or document-item references without pages. The browser toggle only shows or hides sources already generated and saved.

The semantic judge uses a separate request to the same generation model. It can miss subtle errors or misunderstand evidence. Structured output and exact quotes make citations traceable, while semantic evaluation and human review remain important for claims about answer quality.

## Conversation persistence and failure scenarios

- `Conversation` pins a user and document. A different conversation or document never contributes to generation history. The conversation lease prevents concurrent sends in the same thread and expires after a crashed request.
- `Message` stores a role, content, client request UUID and document revision. Assistant messages additionally store a response status and JSON citations. A unique key on conversation, client request UUID and role prevents duplicate committed turns. The same question and UUID replay the stored pair. A different question with the same UUID returns 409.
- History shows up to the latest 100 messages. Older-revision responses stay in history with `citationsStale` and no source payload. The graph excludes those turns. A document revision change during generation returns 409 before commit.
- Embedding throttling carries Retry-After. The shared budget protects both ingestion and retrieval. Ollama connection and streaming failures return 502. The workflow deadline is five minutes and the lease expires after five minutes and thirty seconds.
- Qdrant failures or malformed point payloads return 502. Missing or unsupported evidence produces a persisted `INSUFFICIENT_EVIDENCE` response. Failed provider calls give the browser a retryable error where appropriate and leave no partial turn.
- Invalid citations or unsupported claims trigger the one repair attempt and then a refusal. Auth middleware returns 401 for a missing session. Inaccessible documents and conversations return 404. The designated document must be READY to create a conversation or send.
- Learn logs use the request ID, document ID and conversation ID for tracing. They include timing, ranking scores, counts, and status. Question text, excerpts, prompts and credentials stay out of application logs.

## API reference

All endpoints use the existing Better Auth session cookie. The document and conversation path parameters are UUIDs. JSON is the default. The message POST also supports NDJSON.

| Method and path | Request | Response |
| --- | --- | --- |
| POST /api/documents/{documentId}/conversations | `{"title":"Battery notes"}` | 201 with the conversation |
| GET /api/documents/{documentId}/conversations | None | 200 with an array of up to 100 conversations |
| GET /api/documents/{documentId}/conversations/{conversationId}/messages | None | 200 with `activeRevision` and `messages` |
| POST /api/documents/{documentId}/conversations/{conversationId}/messages | `{"clientMessageId":"b58b77d8-34d8-49b8-a733-e819710ced33","question":"What affects battery weight?"}` | 201 with the user and assistant messages, or 200 for an idempotent replay or stream |

Example create result:

```json
{"id":"<conversation UUID>","documentId":"<document UUID>","title":"Battery notes","createdAt":"2026-12-12T15:00:00.000Z","updatedAt":"2026-12-12T15:00:00.000Z"}
```

A send returns `{"messages":[<user message>,<assistant message>],"replayed":false}`. Each message supplies `id`, `clientMessageId`, `role`, `content`, `status`, `revision`, `createdAt`, `citationsStale`, and `citations`. An assistant citation may look like this:

```json
{
  "evidenceId":"<chunk UUID>",
  "chunkId":"<chunk UUID>",
  "documentId":"<document UUID>",
  "revision":"<revision UUID>",
  "supportingText":"Lithium iron phosphate cells can be heavier for the same stored energy.",
  "headings":["Battery notes"],
  "pageNumbers":[1],
  "sourceItems":[{"reference":"#/texts/1","provenance":[{"page_no":1,"bbox":{"l":1,"t":2,"r":3,"b":0,"coord_origin":"BOTTOMLEFT"}}]}]
}
```

Validation errors use 400. Missing ownership uses 404, and a non-READY document, active lease or changed revision uses 409. Provider errors may return 429, 502, 503 or 504. Document errors have the shape `{"errors":[{"ref":"<request UUID>","msg":"The document must be ready for learning."}]}`. The rate-limited response includes the `Retry-After` header. The auth middleware uses its existing `{"success":false,"message":"Unauthorized"}` body.

## Engineering decisions and evaluation

- **Content negotiation** preserves synchronous JSON callers. The bundled client opts into NDJSON for provisional answer fragments and progress, then replaces its draft with the committed pair.
- **PostgreSQL lease and transaction** keep provider calls outside database transactions while protecting the final state. If the provider returns but the response is lost before persistence, retrying may repeat generation. A successfully committed turn can be replayed without another model call.
- **Dense retrieval baseline** reuses the existing collection. Candidate ranking and semantic grounding can be evaluated independently before adding any other retrieval strategy.
- **Evaluation harness** in `src/learn/evaluation.ts` accepts labeled cases and a runner returning ranked chunks, supplied evidence, workflow output and durations. Hit Rate@3 and MRR use human-labeled item references. Citation validity checks chunk/revision identity and substring support. False rejection and out-of-scope rejection compare response status to fixture labels. Mean retrieval latency includes embedding and Qdrant. The fixture's end-to-end timing covers the workflow. The battery test dataset labels `#/texts/0` for thermal stability and `#/texts/1` for weight versus energy, with an unrelated Mars question as a negative. Mock Gemini responses make this a regression baseline. They provide no measurement of real model answer quality. The metrics are project-specific and have no RAGAS affiliation.

The executed three-case fixture run produced Hit Rate@3, MRR, citation validity and out-of-scope rejection of 1.0, with a false rejection rate of 0.0. Mean retrieval took about 34 ms and mean workflow time took about 53 ms on the local mocked-provider run. These small-fixture timings exclude live Gemini latency.

## Development and testing guide

Set `GOOGLE_API_KEY` for a manual Google-backed test. Optional Learn settings are documented in `.env.example`. Start or reuse local PostgreSQL, Qdrant, and Docling. Apply the migration before restarting the API and worker.

```powershell
docker compose up -d
npm.cmd run db:deploy
npm.cmd run db:generate
npm.cmd run build:documents
npm.cmd run dev
```

Open `/documents/` on the backend origin. Sign in, select a READY document in Learn Mode, create a conversation and ask a question whose answer you can check in the source. Ask a follow-up using a pronoun, toggle Show Sources, then ask an unrelated question. Refresh and switch conversations to check that history persists and remains isolated. Rebuild only the Documents assets after UI changes. Run `npm.cmd run start:ingestion` separately when indexing a test document.

For automated tests, set `DATABASE_URL` to a disposable local database whose name ends in `_test`. Leave the real API and ingestion worker pointed at their usual development database. The integration suites reserve and clean quota state in the disposable database and use uniquely scoped Qdrant fixtures. They run serially against the shared test database and use mocked Gemini requests.

```powershell
npm.cmd run db:deploy
npm.cmd run db:generate
npx.cmd prisma validate
npm.cmd run typecheck
$env:RUN_INGESTION_TESTS = "1"
$env:RUN_LEARN_TESTS = "1"
npm.cmd test -- --no-file-parallelism
```

## Learning checkpoint

1. Why does the retrieval service check both PostgreSQL ownership and Qdrant payload scope?
2. Why was an explicit query embedding task type avoided for this index?
3. When does `resolveQuery` call Ollama, and how does the original question remain available?
4. Why does the graph assess evidence independently of similarity rank?
5. What can an exact-source quote verify, and what must the semantic judge still check?
6. How do the conversation lease and unique message key solve different concurrency problems?
7. Why is the document revision checked again at commit?
8. Which part of the embedding rate limiter is shared across processes, and which part is local?
9. What can the mocked evaluation baseline reveal about retrieval regressions, and what requires a live labeled evaluation?

## Streaming lifecycle

The streaming entry point is the existing authenticated message POST with Accept: application/x-ndjson. LearnController.send installs a response-close listener before calling LearnService.send. The service checks ownership and revision, replays any matching committed pair, claims the lease, loads recent same-revision history and invokes LearnWorkflow.run. Each node can publish a progress frame. The controller starts the stream lazily so validation, authorization and lease conflicts can still use normal HTTP error responses.

OllamaIntegration.structured supplies the Zod-derived JSON Schema to the local model and consumes the LangChain async iterator. For generation only, the workflow extracts incremental claim text from partially decoded JSON and emits append-only Markdown fragments. Sources and model metadata stay internal until verification. The complete JSON must finish normally and pass schema validation. Assessment, reference resolution and entailment checking also run locally. Gemini supplies the query embedding. Local schema constraints enforce output shape, while the judge can still misclassify coverage.

~~~mermaid
sequenceDiagram
 participant UI as LearnPanel
 participant C as LearnController
 participant S as LearnService
 participant G as LearnWorkflow
 participant O as Ollama
 participant DB as PostgreSQL
 UI->>C: Authenticated POST with Accept application/x-ndjson
 C->>S: send with disconnect signal
 S->>DB: Check replay and acquire lease
 S->>G: run with history and progress callback
 G-->>UI: progress during resolution, retrieval and assessment
 G->>O: Stream structured claims
 O-->>G: Incremental JSON fragments
 G-->>UI: token with provisional claim text
 G->>G: Resolve citation IDs and exact quotes
 G->>O: Audit entailment and coverage
 opt Repair once
 G-->>UI: reset then new generation and verification
 end
 G->>S: Verified answer, partial answer or refusal
 S->>DB: Recheck revision and lease, commit pair
 C-->>UI: citations then final
~~~

Each line has the shape {"event":"token","data":{"text":"fragment"}}. Progress carries stage (resolveQuery, retrieve, assessEvidence, generateAnswer or verifyGrounding). Reset carries {}. Citations carries {citations}, final carries {messages,replayed}, and error carries {status,message,retryAfter?}. On disconnect, the request abort signal reaches the graph and Ollama fetch. The service releases its lease in finally. A disconnect after commit can lose delivery, and resending the same question and UUID recovers the pair. After headers have been sent, failures are terminal error frames. An interrupted transport may end without one. LearnPanel clears provisional state in both cases. See FRONTEND_DETAILS.md for the complete client contract.

Winston records retrieval duration, local invocation stage/model, time to first provider fragment, model invocation duration, grounding verdict, completion/cancellation and request duration. A cold model may spend most of its time loading before its first fragment.

~~~powershell
ollama list
# If the configured model is missing:
ollama pull qwen2.5-coder:7b
# Run ollama serve separately if the daemon is down.
$env:RUN_OLLAMA_TESTS = "1"
npx.cmd vitest run src/test/ollama.live.test.ts
~~~

The live test uses real Ollama with fixed retrieval evidence. The Learn HTTP tests exercise PostgreSQL, Qdrant, cancellation, persistence and provider failures with deterministic provider fixtures. For the combined suite, follow the disposable database setup above and enable all three RUN_*_TESTS flags. Rebuild the UI with npm run build:documents. For each future feature or API modification, update both FLOW.md and FRONTEND_DETAILS.md in the same change.
The combined HTTP/live test uses real Qdrant retrieval, Ollama generation, streamed frames, PostgreSQL persistence and message replay with a fixture identity and deterministic Gemini query embeddings.

## Practice Mode

Express mounts `src/practice/routes.ts` at `/api/documents`. The seven handlers use the existing `requireAuth` middleware. `PracticeController.handle` supplies request IDs, no-store headers, validated UUIDs, an abort signal and Winston timing. Its sections, create, list, get, submit, results and retest handlers delegate to `PracticeService`. See FRONTEND_DETAILS.md for HTTP contracts.

### Evidence and boundaries

- `PracticeService.sections` and `generate` reuse Learn's `ownedDocument` and `readyRevision`. `RetrievalService.ordered` scrolls Qdrant in pages of 128, verifies each point's ID, owner, document and revision and sorts by chunkIndex. It shares the filter and validation with Learn retrieval. A semantic top-k could omit headings or duplicate titles. Enumeration needs no query embedding or new quota handling.
- Docling's `chunkDocument` calls `readingOrder` to track title and section_header references by heading level in body traversal order. For flat Markdown conversions, `sectionPath` uses this path only when its titles agree with Docling's chunk headings. Otherwise it follows explicit parent pointers to the body. Only headings shared by all original item references qualify. The worker stores this path in the existing checkpoint and vector payload. Mixed chunks can belong to a common parent but cannot support a narrower child.
- `outline` groups by document, revision and Docling reference, retaining paths, pages and first/last chunk indices. `resolveSection` accepts an opaque ID, full path, heading, topic without numeric prefix, or a numbered request such as “Test me on Chapter 2”. A number must end at a real boundary. Chapter 20 and Chapter 2.1 cannot satisfy Chapter 2. Missing and ambiguous matches return 422 with alternatives. Membership is checked per chunk, including descendants. An index range alone never authorizes evidence.
- `PracticeRepository.citations` scopes the conversation to the user and document. Answered and partially answered turns must all match the revision. `fromCitations` checks each stored quotation against its own indexed chunk. Only verified quotations enter the prompt. User text and generated Learn prose are excluded.

### Generation and storage

`PracticeGenerator.generate` uses the shared `OllamaIntegration.structured` and OLLAMA_MODEL (default `qwen2.5-coder:7b`). It samples up to eight 1,600-character excerpts per batch, prioritizing evidence for missed retest concepts.

1. **Draft.** The practice-generate call requests up to four different facts with one provable answer and three clearly incorrect, non-overlapping distractors per question. Zod requires four options in A–D order, one key, difficulty, concept, explanation, a zero-based source index and a verbatim quote.
2. **Validate locally.** `prepare` checks source bounds, targeted concepts, normalized stems and distinct options, including equivalent simple durations. Learn's `resolveCitations` checks the quote against that excerpt and copies provenance. Invalid candidates skip model review.
3. **Verify independently.** `PracticeGenerator.review` sends the surviving questions, options, concepts, explanations and verified quotations without the proposed keys. The practice-review schema returns an ordered item index, a CORRECT, WRONG or UNCLEAR judgment for each option, a grounding status and a duplicateOf reference. `reviewFailure` requires SUPPORTED, exactly one CORRECT matching the stored key, three WRONG and NONE for duplicateOf. The quote must support the premise, answer and entire explanation. A paraphrase references a prior stem (P index) or an earlier candidate (Q index). A shared topic alone is allowed. Out-of-order and invalid references fail closed. This separates answer ambiguity from question duplication, which the former unique flag could not diagnose reliably. Semantic verification remains probabilistic.
4. **Repair.** Accepted questions stay in memory. Only missing slots are requested again, with rejected drafts, rejection codes, the same indexed excerpts, accepted stems to avoid and remaining target concepts. Every replacement passes the same local and model checks. Malformed generation retries the missing slots. A malformed review cannot authorize its candidates. The entire assessment shares two extra attempts, for at most ceil(count / 4) + 2 generation calls. Exhausted validation returns 422, or 502 for a final malformed output. Neither writes a partial test.
5. **Observe.** Winston groups batch and final events by generationId. generated counts parsed drafts across attempts, rejected counts discarded drafts, accepted counts verified questions and repaired counts accepted replacements. Reason counts distinguish failures such as QUOTE_MISMATCH, WRONG_KEY, MULTIPLE_CORRECT, AMBIGUOUS_DISTRACTOR, UNSUPPORTED_EXPLANATION and PARAPHRASE. Malformed generation has no parsed drafts and is counted separately in reasons. Logs omit excerpts, choices and keys.

Only a full set reaches `PracticeRepository.insert`. A short transaction locks and rechecks the READY document revision and inserts one Assessment with immutable question UUIDs, JSON questions and source, count and threshold. The document relation supplies ownership. No transaction spans model calls. `get` and `list` scope reads by owner and document. Public views explicitly select safe fields. History and grading use the saved revision snapshot even if the document later changes.

### Grading and retesting

`PracticeService.submit` requires one valid option per stored UUID. TypeScript counts exact ID matches. `PracticeRepository.complete` updates only OPEN rows, then reloads the winner, including after a race. `results` returns the stored selections, keys, explanations, citations and unique missed concepts. Percentage is 100 times score divided by count. At or above the stored threshold the learner has mastered the assessment. Both outcomes are COMPLETED.

`PracticeService.retest` accepts only a completed original below threshold with no child. It revalidates the revision and source, limits evidence to missed chunks, requests one new question per distinct missed concept and excludes previous stems. The original threshold is retained. A unique parentId and an existence check under the document lock prevent multiple children. Failed generation leaves the offer available.

~~~mermaid
flowchart TD
    A[Practice route and requireAuth] --> B[PracticeController]
    B --> C[PracticeService]
    C -->|Outline or create| D[Owned READY revision]
    D --> E[Ordered scoped Qdrant chunks]
    E -->|Outline| F[Verified Docling paths]
    E --> G[Document, section or Learn quotes]
    G --> H[Ollama draft and Zod]
    H --> I[Exact citations and Ollama review]
    I -->|Enough verified items| J[Lock revision and insert OPEN]
    I -->|Exhausted| K[Error without insert]
    J --> L[Public questions]
    C -->|History or get| M[Scoped repository read]
    C -->|Submit| N[Compare IDs and conditionally complete]
    N --> O[Persisted results]
    C -->|Results| O
    O -->|Below threshold and original| P[Offer one optional retest]
    P -->|Requested| D
~~~

### Practice operations

Apply `npm.cmd run db:deploy` and `npm.cmd run db:generate`, then restart the API and ingestion worker. **Existing indexed documents require reprocessing for section mode.** Whole-document and cited conversation mode can use old points. A missing sectionPath returns 409. An empty path means no verified structure. The current enqueue route skips READY documents. For a controlled rebuild, an operator must mark the selected idle document NOT_INDEXED and enqueue it again for a fresh revision and checkpoint. Old Learn citations then become stale.

PRACTICE_THRESHOLD defaults to 70 (1–100). PRACTICE_TIMEOUT_MS defaults to 300000. Winston records retrieval, validation, generation, creation, grading, retests, request errors and durations. Unavailable providers or repeatedly malformed output return 502, timeouts 504, insufficient verified content 422 and stale state 409. No partial assessment is persisted. Model calls are synchronous from the HTTP client's perspective.

Run `npx.cmd vitest run practice` for fixtures. For HTTP tests set DATABASE_URL to a migrated disposable database ending in _test, start Qdrant and set RUN_PRACTICE_TESTS=1. RUN_PRACTICE_LIVE=1 enables a separate one-question local Ollama smoke test using fixed evidence.

## Recall Mode

Run npm.cmd run db:deploy and npm.cmd run db:generate before restarting the API. Use a backend GOOGLE_API_KEY with Gemini Live access. GEMINI_LIVE_MODEL defaults to gemini-3.1-flash-live-preview on v1beta. The server uses @google/genai and ws. Configure CLIENT_URL to the browser origin and forward WebSocket upgrades through the HTTPS reverse proxy.

1. src/recall/routes.ts uses requireAuth. RecallController.handle dispatches to RecallService.list, create, find and finish. Creation checks ownership and READY status, uses RetrievalService.ordered and Practice outline/resolveSection, then selects up to six evenly spaced 1,600-character excerpts whose Docling paths contain the verified ID. Section reprocessing requirements match Practice. A short transaction checks the document revision again. A user-scoped unique clientId makes retries idempotent. The private evidence snapshot and provenance stay in PostgreSQL.
2. RecallSocket.attach checks Origin and the Better Auth cookie before upgrading. RecallService.claim checks scope and revision and atomically leases one PAUSED session or recovers a stale ACTIVE lease. GeminiLive.connect supplies the verified topic, bounded evidence and at most twelve recent turns to a new Live connection. The model listens first and asks one short question at a time. Gemini can request additional evidence through the lookup function. Google receives microphone audio and this context. SnowCode stores transcript text and evidence, never raw audio.
3. Binary PCM travels at 16 kHz in and 24 kHz out. Automatic voice detection interrupts generation when the student speaks. The server signals playback cancellation and preserves interrupted text as partial. Input and output transcription fragments are accumulated separately. Turn completion and ten-second heartbeats checkpoint ordered snapshots and renew the 30-second lease. Connection loss releases to PAUSED. Reconnection restores transcript context, not exact provider audio state. The 12-minute wall clock limit includes time disconnected. Quota, expiry and transport failures are surfaced without provider details. Winston records connection timing, lifecycle and error codes without speech or keys.
4. Stop flushes audio and allows up to 1.2 seconds for final transcripts. After stopped, POST end claims evaluation and sets ENDED. RecallEvaluator.evaluate sends only complete student speech and the evidence to OllamaIntegration.structured. It checks exact student quotations for correct or contradicted claims and uses Learn resolveCitations to validate source quotes for every finding. Up to five sampled concepts each earn one point for correct and zero for missing or misconception. Clarity and duration add no points. Feedback JSON contains findings, citations, clarity and revision topics. This is a subjective snapshot. Missing usable speech yields COMPLETED with null feedback. Unverified output leaves ENDED retryable. Completed requests replay the stored result.
5. Run npx.cmd vitest run recall with RUN_RECALL_TESTS=1 and a migrated disposable DATABASE_URL ending in _test. The test uses real HTTP, WebSocket and PostgreSQL with fixture identity, retrieval, Gemini and Ollama.

### Recall sequence and recovery

~~~mermaid
sequenceDiagram
    participant B as Browser
    participant C as RecallController
    participant S as RecallService
    participant Q as RetrievalService and Qdrant
    participant P as PostgreSQL
    participant W as RecallSocket
    participant G as Gemini Live
    participant O as RecallEvaluator and Ollama
    B->>C: POST selection and clientId
    C->>S: create
    S->>Q: ordered by owner, document and revision
    S->>P: Lock READY document and upsert snapshot
    S-->>B: PAUSED detail
    B->>W: Upgrade with cookie and Origin
    W->>S: claim after Better Auth
    S->>P: Lock user and lease session
    W->>G: GeminiLive.connect with excerpts
    G-->>W: setupComplete
    W-->>B: ready and transcript
    loop While active
        B->>W: PCM16
        W->>G: sendRealtimeInput
        opt Extra evidence requested
            G->>W: lookup keywords
            W->>S: lookup under current lease
            S->>Q: ordered on pinned scope
            S->>P: Append passage with provenance
            W-->>G: sendToolResponse
        end
        G-->>W: Audio, transcription or interruption
        W-->>B: PCM or JSON
        W->>S: checkpoint at turn completion or heartbeat
    end
    B->>W: stop
    W->>S: checkpoint and release
    W-->>B: stopped
    B->>C: POST end
    C->>S: finish
    S->>P: Claim evaluation and read stored evidence
    S->>O: evaluate complete student turns
    S->>P: Save validated feedback
    S-->>B: COMPLETED detail
~~~

~~~mermaid
stateDiagram-v2
    [*] --> PAUSED: create
    PAUSED --> ACTIVE: claim
    ACTIVE --> PAUSED: stop, disconnect, failure or stale lease
    PAUSED --> ENDED: end or abandoned past time limit
    ACTIVE --> ENDED: end after stale lease
    ENDED --> ENDED: validation failure or retry
    ENDED --> COMPLETED: verified result or no usable speech
    COMPLETED --> [*]
~~~

**Limits and recovery.** The proxy accepts up to 32 upgraded clients per process. Claim locks the user row to allow one live lease per account across processes. Setup has a 20-second deadline. The proxy pings every ten seconds and closes slow clients above 256,000 queued audio bytes. Checkpoints require a current lease and recheck the document revision on renewal. Release preserves the transcript even if the document changed. RecallSocket.close terminates clients and waits up to five seconds for pending work. A crash can lose fragments since the last checkpoint.

Every 30 seconds RecallService.sweep recovers expired ACTIVE leases as incomplete PAUSED sessions and moves over-age PAUSED rows to ENDED. It retains history without automatically spending model quota. The recall_expiry migration indexes status and start time. POST end takes a separate 120-second lease. After a crash retry when that lease expires. A current live or evaluation lease yields 409. Duration includes pauses and delays before cleanup.

**Evidence lookup.** RecallService.lookup accepts keywords only. One search runs at once, with three attempts per connection and a four-second retrieval signal. RetrievalService.ordered checks Qdrant payloads against owner, document and revision. The service ranks unseen chunks in the selected Docling path by distinct keyword matches and appends up to one 1,000-character passage per call, capped at nine chunks per session. It persists provenance before returning text. Tool cancellation aborts retrieval. No hit, failure or budget exhaustion returns a null excerpt. The model is instructed to acknowledge insufficient evidence. Live speech has no independent factual verifier. Evaluation reads the stored snapshot even after reindexing.

**Provider checks.** Google documents [audio formats](https://ai.google.dev/gemini-api/docs/live), [session limits](https://ai.google.dev/gemini-api/docs/live-session) and [function calls](https://ai.google.dev/gemini-api/docs/live-tools). General audio-only sessions without compression have a 15-minute context limit. Individual sockets can expire around ten minutes. A goAway prompts explicit reconnection. There is no provider fallback or automatic Live retry. Verify setupComplete because a model listing alone cannot establish quota. RUN_RECALL_OLLAMA=1 enables a synthetic local evaluation test.

### Recall feedback verification

The evaluator limits the student input to the last 10,000 normalized characters of complete student statements. It excludes AI and partial turns. A second structured recall-review call reclassifies the drafted findings and provides clarity advice. Each retained classification must agree with the draft and have an exact evidence phrase in its verified citation. Rejected findings contribute neither points nor revision topics. Revision topics come from retained missing or contradicted concepts. Invalid structured output or unverified evidence can trigger one retry within the shared 90-second budget. The number of concepts selected and semantic judgments remain model dependent.

The server numbers evidence statements before drafting. Each accepted finding uses one distinct statement, with the concept label taken from its text or the full statement if the proposed label is not present. The reviewer's source choice is restricted to these statements or NONE. It must select the exact matching statement for that finding. This prevents an unrelated generated topic from becoming the title of a revision recommendation.
