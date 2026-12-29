# Mnemos

Mnemos is a local-first chat app with memory. It talks to Ollama on your own machine, stores memories and documents in an encrypted SQLite database, and can cite the notes you attach.

Nothing in the chat store is sent to a cloud model. The chat model is `qwen2.5:7b`. Embeddings come from `nomic-embed-text`.

## Features

- Grounded chat with ranked memory recall: cosine similarity, recency, and effective importance
- Memory lifecycle: recall boost, type-aware decay, and related second-hop recall
- Document attach for Markdown, text, and PDF, with a full read before chunks are stored
- Citations that name the file and the heading or page
- Memory and document inspectors
- JSON export, confirmed wipe, and encryption at rest
- Light (`Warm Minimalist`) and Dark (`Futuristic Tech`) themes, switched with the theme toggle
- A custom SVG brand icon and favicon
- A retrieval and groundedness eval harness that runs in an isolated temporary directory

## Architecture

```mermaid
flowchart LR
  UI[Browser UI] --> API[Mnemos server]
  API --> Chat[Ollama qwen2.5:7b]
  API --> Embed[Ollama nomic-embed-text]
  API --> Rank[Memory and document ranking]
  Rank --> DB[(Encrypted SQLite)]
  API --> Key[DPAPI-protected master key]
  Eval[Eval harness] --> Rank
  Eval --> Chat
```

## Eval benchmark

The harness uses a synthetic persona, Avery Quinn, and fictional workshop notes. It does not read the live store.

| Metric | Baseline v1 | Tuned, idle run |
| --- | --- | --- |
| Cases passed | 16 / 18 | 18 / 18 |
| Retrieval Top-1 | 93.3% | 100% |
| Recall@3 | 93.3% | 100% |
| MRR | 0.933 | 1.000 |
| Negative false-positive rate | 33.3% | 0% |
| Lifecycle pass rate | 100% | 100% |
| Document citation hit rate | 100% | 100% |
| Groundedness | 100% | 100% |
| Unanswerable abstention | 100% | 100% |
| Latency mean / p50 / p95 | 502 / 472 / 1162 ms | 443 / 406 / 974 ms |

Two fixes closed the baseline gaps:

1. Self-identity paraphrases, such as asking who you are or how to introduce yourself, now retrieve the stored name memory. The earlier rule only recognized a few literal name questions, so a natural paraphrase scored just under the memory similarity floor.
2. Document retrieval now ignores weak unrelated chunks. A negative question had been matching a note just above the old similarity floor, while genuine document hits scored much higher.

The baseline latency came from the first full run. The tuned latency is from a later idle full run with the same 18 cases. Reports: `eval/results/baseline-v1.md` and `eval/results/latest-report.md`.

## Screenshots

These screenshots come from an isolated synthetic instance with the Avery Quinn persona. They do not use a personal store.

The Light theme is Warm Minimalist. The Dark theme is Futuristic Tech. Use the theme toggle in the header to switch.

![Mnemos Light theme with synthetic memory recall and document citation](docs/screenshots/mnemos-ui-light.png)

![Mnemos Dark theme with synthetic memory recall and document citation](docs/screenshots/mnemos-ui-dark.png)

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
- The 32-byte master key is protected with Windows DPAPI, scoped to the current Windows user. The key file is not stored in plaintext.
- Live data stays in the local `data/` folder, which is gitignored.
- Export decrypts on this machine only. Wipe requires typing `WIPE`.
- The eval harness creates its own temporary directory and refuses to open the live store.

DPAPI protection is tied to the Windows user who created the key. Copying the data folder to another account will not unlock it.
