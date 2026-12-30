# Mnemos

Mnemos is a local-first chat app with memory. It talks to Ollama on your own machine, stores memories and documents in an encrypted SQLite database, and can cite the notes you attach.

Nothing in the chat store is sent to a cloud model. The default chat model is `qwen2.5:7b`. Default embeddings come from `nomic-embed-text`. Both can be switched from Settings if other local Ollama models are installed.

## Features

- Grounded chat with hybrid retrieval: in-memory SQLite FTS5 lexical search fused with vector ranking through Reciprocal Rank Fusion (RRF). The durable `mnemos.db` file stays encrypted at rest; the FTS5 index lives only in process memory.
- Ranked memory recall: cosine similarity, recency, effective importance, lexical score, and RRF
- Memory contradiction detection and consolidation: a newer fact can supersede an older one. History and superseded memories stay inspectable and restorable.
- Memory lifecycle: recall boost, type-aware decay, and related second-hop recall
- SSE streaming chat with a live recall panel. Stop cancels an in-flight reply.
- Document attach for Markdown, text, and PDF, with a full read before chunks are stored
- Citations that name the file and the heading or page
- Interactive memory and document graph, with kind and text filters, a node inspector, and an expanded layout
- Settings & Privacy modal: local Ollama model switcher, re-embed, JSON export, round-trip JSON import with merge or confirmed replace, and confirmed wipe
- Memory and document inspectors
- Encryption at rest for memories, documents, and chat contents
- Encrypted conversation search: titles and messages are decrypted in process memory, indexed in an in-memory SQLite FTS5 table, and never written as plaintext search files
- Episodic session auto-summaries stored as inspectable memories after a chat accumulates enough turns
- Pinned chats stay at the top of the sidebar. Pinned memories are decay-immune and keep their ranking until they are unpinned
- Light (`Warm Minimalist`) and Dark (`Futuristic Tech`) themes, switched with the theme toggle
- A custom SVG brand icon and favicon
- A retrieval and groundedness eval harness that runs in an isolated temporary directory

## Architecture

```mermaid
flowchart LR
  UI[Browser UI] --> API[Mnemos server]
  API --> Stream[SSE chat stream]
  API --> Chat[Ollama chat model]
  API --> Embed[Ollama embedding model]
  API --> Hybrid[Hybrid retrieval]
  Hybrid --> Vector[Vector ranking]
  Hybrid --> FTS[In-memory SQLite FTS5]
  Vector --> RRF[RRF fusion]
  FTS --> RRF
  API --> ChatSearch[Encrypted chat search]
  ChatSearch --> ChatFTS[In-memory chat FTS5]
  API --> Summaries[Session auto-summaries]
  API --> Pins[Pinned chats and memories]
  API --> Graph[Memory and document graph]
  API --> Consolidate[Contradiction consolidation]
  RRF --> DB[(Encrypted SQLite mnemos.db)]
  ChatFTS --> DB
  Summaries --> DB
  Pins --> DB
  Consolidate --> DB
  Graph --> DB
  API --> Key[DPAPI-protected master key]
  Eval[Eval harness] --> Hybrid
  Eval --> Chat
```

## Endpoints

The server listens on `127.0.0.1:3847` and serves the browser UI plus a local JSON API.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Ollama and model readiness |
| `GET` | `/api/state` | Active conversation and public app state |
| `GET` | `/api/chats` | List chats, with pinned conversations first |
| `GET` | `/api/chats/search` | Search encrypted chats by title or message. Pass `q` |
| `GET` | `/api/models` | Installed local Ollama models and the active pair |
| `POST` | `/api/settings/models` | Switch chat and embedding models |
| `POST` | `/api/settings/reembed` | Recompute stored embeddings after a model change |
| `GET` | `/api/export` | Decrypt and download a JSON backup on this machine |
| `POST` | `/api/import` | Restore a JSON backup with `merge`, or `replace` after `{ "confirm": "REPLACE" }` |
| `POST` | `/api/wipe` | Delete local store contents after `{ "confirm": "WIPE" }` |
| `POST` | `/api/chat` | Non-streaming grounded chat |
| `POST` | `/api/chat/stream` | Server-sent events for tokens, live recall, and completion |
| `GET` | `/api/memories` | List memories. Pass `includeSuperseded=1` for history |
| `GET` | `/api/memories/:id` | Inspect one memory |
| `POST` | `/api/memories` | Add a memory |
| `PATCH` | `/api/memories/:id` | Edit a memory |
| `DELETE` | `/api/memories/:id` | Delete a memory |
| `POST` | `/api/memories/:id/pin` | Pin or unpin a memory. Pass `{ "pinned": true }` or `{ "pinned": false }` |
| `POST` | `/api/memories/:id/restore` | Restore a superseded memory |
| `GET` | `/api/documents` | List documents |
| `GET` | `/api/documents/:id` | Inspect a document and its chunks |
| `POST` | `/api/documents` | Ingest Markdown, text, or PDF |
| `DELETE` | `/api/documents/:id` | Delete a document |
| `GET` | `/api/graph` | Memory and document graph nodes and edges |
| `POST` | `/api/conversations` | Create a chat |
| `POST` | `/api/conversations/:id/select` | Switch the active chat |
| `POST` | `/api/chats/:id/rename` | Rename a chat |
| `POST` | `/api/chats/:id/pin` | Pin or unpin a chat |
| `POST` | `/api/chats/:id/summarize` | Write or refresh a session summary for a chat |
| `DELETE` | `/api/chats/:id` | Delete a chat |
| `GET` | `/api/eval/latest` | Latest isolated eval report |
| `POST` | `/api/eval/run` | Run the isolated eval harness |

## Eval benchmark

The harness uses a synthetic persona, Avery Quinn, and fictional workshop notes. It does not read the live store.

The current dataset has 24 cases, including exact-identifier hybrid retrieval and contradiction freshness. Earlier runs used the original 18-case set.

| Metric | Baseline v1 | Tuned, 18 cases | Latest full run |
| --- | --- | --- | --- |
| Cases passed | 16 / 18 | 18 / 18 | 24 / 24 |
| Retrieval Top-1 | 93.3% | 100% | 100% |
| Recall@3 | 93.3% | 100% | 100% |
| MRR | 0.933 | 1.000 | 1.000 |
| Negative false-positive rate | 33.3% | 0% | 0% |
| Lifecycle pass rate | 100% | 100% | 100% |
| Document citation hit rate | 100% | 100% | 100% |
| Contradiction freshness | — | — | 100% |
| Hybrid exact-match rate | — | — | 100% |
| Hybrid exact-match Top-1 | — | — | 100% |
| Groundedness | 100% | 100% | 100% |
| Unanswerable abstention | 100% | 100% | 100% |
| Latency mean / p50 / p95 | 502 / 472 / 1162 ms | 443 / 406 / 974 ms | 508 / 423 / 1013 ms |

Two fixes closed the baseline gaps:

1. Self-identity paraphrases, such as asking who you are or how to introduce yourself, now retrieve the stored name memory. The earlier rule only recognized a few literal name questions, so a natural paraphrase scored just under the memory similarity floor.
2. Document retrieval now ignores weak unrelated chunks. A negative question had been matching a note just above the old similarity floor, while genuine document hits scored much higher.

The latest full run then added exact-identifier and contradiction cases. Hybrid FTS5 plus vector RRF kept exact identifiers at Top-1, and contradiction freshness stayed at 100%.

The baseline latency came from the first full run. The tuned latency is from a later idle 18-case full run. The latest latency is from the verified 24-case full run in `eval/results/latest-report.md`. Reports: `eval/results/baseline-v1.md` and `eval/results/latest-report.md`.

## Screenshots

These screenshots come from an isolated synthetic instance with the Avery Quinn persona. They do not use a personal store.

Light (`Warm Minimalist`) and Dark (`Futuristic Tech`) themes both exist. Each screenshot below is a distinct view in a single theme.

![Hybrid retrieval chat with lexical, vector, and RRF ranks](docs/screenshots/mnemos-hybrid.png)

![Contradiction update with superseded commute history](docs/screenshots/mnemos-contradiction.png)

![Streaming reply with live recall and Stop](docs/screenshots/mnemos-streaming.png)

![Settings and Privacy modal with model switcher and JSON import](docs/screenshots/mnemos-settings.png)

![Interactive memory and document graph](docs/screenshots/mnemos-graph.png)

![Encrypted chat search, a pinned chat, and a session summary with a pinned memory](docs/screenshots/mnemos-chat-search-pins.png)

## Quickstart

Requirements:

- Node.js 22 or newer, with `node:sqlite`
- [Ollama](https://ollama.com/) running locally

```bat
ollama pull qwen2.5:7b
ollama pull nomic-embed-text
npm start
```

On Windows you can also double-click `start.bat`. Then open [http://127.0.0.1:3847](http://127.0.0.1:3847).

Attach a `.md`, `.txt`, or `.pdf` file in the chat composer and send. Mnemos reads the whole document before it stores chunks.

## Tests and evals

```bat
npm test
npm run eval
npm run eval:retrieval
```

`npm run eval` writes `eval/results/latest-report.json` and `eval/results/latest-report.md`.

## Privacy

- Memory text, tags, embeddings, document text, and chat contents are encrypted with AES-256-GCM.
- Conversation search decrypts titles and messages in process memory. The chat FTS5 index lives only in memory and is not written into `mnemos.db`.
- Session summaries and pin flags are stored with the encrypted conversation and memory records.
- The durable store is `mnemos.db`. Hybrid FTS5 tables are created in memory and are not written into that encrypted file.
- The 32-byte master key is protected with Windows DPAPI, scoped to the current Windows user. The key file is not stored in plaintext.
- Live data stays in the local `data/` folder, which is gitignored.
- Export decrypts on this machine only. Import can merge into the current store, or replace it after an explicit confirmation. Wipe requires typing `WIPE`.
- The eval harness creates its own temporary directory and refuses to open the live store.

DPAPI protection is tied to the Windows user who created the key. Copying the data folder to another account will not unlock it.
