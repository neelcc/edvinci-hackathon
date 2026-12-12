# SnowCode backend flow

## Document ingestion

The Documents page imports Drive metadata. Explicitly making a document ready creates one PostgreSQL ingestion job. The worker in `src/documents/worker.ts` claims jobs with `SKIP LOCKED`, streams Drive content into Docling, and checkpoints the Docling chunks and each pending vector batch. It advances the offset only after Qdrant confirms an upsert. `finalizeIndex` checks the expected point count before the worker sets `READY`. Leases, deterministic point IDs, and PostgreSQL retry times make recovery possible after throttling or a crash.

## Learn Mode architecture

| Layer | Actual implementation |
| --- | --- |
| React | `documents-web/learn.tsx` adds `LearnPanel` to the existing Documents page. |
| Route | `src/learn/learn.routes.ts` registers endpoints, assigns a request ID, calls `requireAuth`, and validates params and bodies with Zod. |
| Controller | `LearnController` extracts the authenticated user and validated input, delegates to `LearnService`, and sends JSON. The router binds its methods. |
| Service | `LearnService` manages PostgreSQL history, ownership, message idempotency, and the conversation lease. `RetrievalService` checks the document and retrieves ranked points. Prisma calls stay in the services because their transactions are part of the workflow. |
| Integrations | `LearnGemini.structured` handles Gemini structured output. `sharedEmbeddings` wraps the existing embedding transport and PostgreSQL quota budget. `src/documents/vectors.ts` provides the existing Qdrant collection and HTTP client. |
| Orchestration | `LearnWorkflow.run` executes a typed LangGraph `StateGraph`. PostgreSQL stores the final conversation history. The graph has no checkpointer or tools. |

## Complete request lifecycle

1. In `LearnPanel`, a student selects a READY document and a conversation. The browser sends the question and a UUID called `clientMessageId`.
2. `LearnService.send` finds the conversation under both the authenticated user and the requested document, checks the active revision, and looks for an already committed turn. It takes a short conversation lease before generating a new reply.
3. The workflow uses up to eight messages from the active revision. `resolveQuery` skips the model for a standalone question and uses a structured rewrite for likely follow-up references. Only the retrieval query can change. The original question remains available to the evaluator and answer generator.
4. `retrieve` calls `RetrievalService.retrieve`. `assessEvidence` decides whether the supplied excerpts cover the question. If the assessment suggests a distinct rephrasing, `refineQuery` can run retrieval one additional time.
5. `generateAnswer` drafts supported claims. `verifyGrounding` validates their citation IDs and exact quotes, then asks Gemini in a separate call whether the cited evidence entails each claim and how much of the question is covered. A rejected draft can be repaired once.
6. `finalize` returns an answer, a partial answer, or the fixed refusal. The service locks the PostgreSQL document row, checks the revision again, and saves both messages and citations in one transaction. Express sends ordinary JSON after the commit.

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
    K --> L["Return JSON with citations"]
```

Text flow for a successful request:

```text
LearnPanel -> learn.routes -> LearnController.send -> LearnService.send
  -> LearnWorkflow.run -> RetrievalService.retrieve -> sharedEmbeddings and Qdrant
  -> LearnGemini.structured (assessment, claims, verification)
  -> PostgreSQL transaction -> validated response
```

## Retrieval internals

- The existing collection is `document_chunks_v1`. It holds 3,072-dimensional cosine vectors produced by `gemini-embedding-001`. The ingestion request omits `taskType`. Google supports the `RETRIEVAL_DOCUMENT` and `RETRIEVAL_QUERY` pair, but Learn uses the same existing untyped request for compatibility with the persisted index. There is no re-index requirement for this phase.
- The backend reads the active `Document.revision` from PostgreSQL. The Qdrant `/points/query` request requires simultaneous `userId`, `documentId`, and `revision` matches. The service checks returned payloads against that same scope and checks that the payload chunk ID matches the point ID.
- `LEARN_CANDIDATE_LIMIT` defaults to 10. The graph uses the first five usable chunks by default, controlled by `LEARN_CONTEXT_LIMIT`, and caps each excerpt at 3,000 characters. It prefers raw chunk text and sends headings separately. Similarity ranks candidates. A high score alone cannot establish that a document answers a question.
- The API and ingestion worker call `sharedEmbeddings`. A PostgreSQL row lock protects the shared rolling request/token budget and provider cooldown across processes. The client retains its local pacing and in-flight guard. The shared scope is one model per application database. Interactive retrieval waits once for up to 5.3 seconds for local-style pacing, then returns HTTP 429 when still blocked. Provider 429s are surfaced without an automatic HTTP retry.

## Generation, grounding and citations

`LearnGemini.structured` calls the Gemini Developer API with configurable `LEARN_GENERATION_MODEL`, defaulting to `gemini-3.5-flash-lite`. Its system instructions define the trust boundary. User text, previous turns, and retrieved excerpts travel as JSON data in the user turn. No web or execution tools are available. Zod produces a provider schema and validates the returned JSON locally. An invalid grounding result fails closed, and a malformed answer can use the one repair attempt.

Claim citations use stable evidence IDs equal to the stored chunk UUID. Ingestion generates each point ID with UUIDv5 from the document ID and chunk index. The backend resolves each requested quote against the exact supplied excerpt, allowing whitespace normalization, then copies provenance from the Qdrant payload. Docling page numbers, `bbox` and coordinate origin when present, `charspan`, heading lists, and document-item references come from the stored data. A bounding box locates a source item and may cover more than the quoted words. Text-only sources may have headings or document-item references without pages. The browser toggle only shows or hides sources already generated and saved.

The semantic judge uses a separate request to the same generation model. It can miss subtle errors or misunderstand evidence. Structured output and exact quotes make citations traceable, while semantic evaluation and human review remain important for claims about answer quality.

## Conversation persistence and failure scenarios

- `Conversation` pins a user and document. A different conversation or document never contributes to generation history. The conversation lease prevents concurrent sends in the same thread and expires after a crashed request.
- `Message` stores a role, content, client request UUID and document revision. Assistant messages additionally store a response status and JSON citations. A unique key on conversation, client request UUID and role prevents duplicate committed turns. The same question and UUID replay the stored pair. A different question with the same UUID returns 409.
- History shows up to the latest 100 messages. Older-revision responses stay in history with `citationsStale` and no source payload. The graph excludes those turns. A document revision change during generation returns 409 before commit.
- Embedding and generation throttling return separate 429 messages with `Retry-After`. Embedding shares a persisted budget and provider cooldown with ingestion. Generation uses one in-flight call and its own process-local cooldown. No SDK retry loops run underneath the graph.
- Qdrant failures or malformed point payloads return 502. Missing or unsupported evidence produces a persisted `INSUFFICIENT_EVIDENCE` response. Failed provider calls give the browser a retryable error where appropriate and leave no partial turn.
- Invalid citations or unsupported claims trigger the one repair attempt and then a refusal. Auth middleware returns 401 for a missing session. Inaccessible documents and conversations return 404. The designated document must be READY to create a conversation or send.
- Learn logs use the request ID, document ID and conversation ID for tracing. They include timing, ranking scores, counts, and status. Question text, excerpts, prompts and credentials stay out of application logs.

## API reference

All endpoints use the existing Better Auth session cookie. The document and conversation path parameters are UUIDs. Requests and responses use JSON.

| Method and path | Request | Response |
| --- | --- | --- |
| POST /api/documents/{documentId}/conversations | `{"title":"Battery notes"}` | 201 with the conversation |
| GET /api/documents/{documentId}/conversations | None | 200 with an array of up to 100 conversations |
| GET /api/documents/{documentId}/conversations/{conversationId}/messages | None | 200 with `activeRevision` and `messages` |
| POST /api/documents/{documentId}/conversations/{conversationId}/messages | `{"clientMessageId":"b58b77d8-34d8-49b8-a733-e819710ced33","question":"What affects battery weight?"}` | 201 with the user and assistant messages, or 200 for an idempotent replay |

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

- **Synchronous JSON** makes it possible to verify the full draft before display. A streaming UX would need to buffer claims or stream progress separately.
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
3. When does `resolveQuery` call Gemini, and how does the original question remain available?
4. Why does the graph assess evidence independently of similarity rank?
5. What can an exact-source quote verify, and what must the semantic judge still check?
6. How do the conversation lease and unique message key solve different concurrency problems?
7. Why is the document revision checked again at commit?
8. Which part of the embedding rate limiter is shared across processes, and which part is local?
9. What can the mocked evaluation baseline reveal about retrieval regressions, and what requires a live labeled evaluation?
