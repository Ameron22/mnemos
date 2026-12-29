# Mnemos eval report

- Mode: `full`
- Started: 2026-12-29T22:56:00.791Z
- Finished: 2026-12-29T22:56:09.360Z
- Dataset: mnemos-slice6-baseline
- Isolated data dir: `isolated-temp`
- Chat model: qwen2.5:7b
- Embedding model: nomic-embed-text

## Headline scores

| Metric | Value |
| --- | --- |
| Cases passed | 18 / 18 |
| Retrieval Top-1 | 100.0% |
| Recall@3 | 100.0% |
| MRR | 1 |
| Negative false-positive rate | 0.0% |
| Lifecycle pass rate | 100.0% |
| Document citation hit rate | 100.0% |
| Groundedness / fact-coverage pass rate | 100.0% |
| Unanswerable abstention rate | 100.0% |
| Mean latency | 443.3333 ms |
| p50 latency | 406 ms |
| p95 latency | 974 ms |

## Category breakdown

- **memory-recall**: 6 / 6 (100.0%)
- **lifecycle**: 3 / 3 (100.0%)
- **document**: 6 / 6 (100.0%)
- **unanswerable**: 3 / 3 (100.0%)

## Cases

### PASS — recall-name-direct

- Category: memory-recall
- Query: What is my name?
- Rank: 1
- Memories: m-name (direct)
- Citations: none
- Reply: Your name is Avery Quinn.

### PASS — recall-name-paraphrase

- Category: memory-recall
- Query: Who should I say I am if someone asks?
- Rank: 1
- Memories: m-name (direct)
- Citations: none
- Reply: You can say you are Avery Quinn.

### PASS — recall-city

- Category: memory-recall
- Query: Which town do I live in?
- Rank: 1
- Memories: m-city (direct)
- Citations: none
- Reply: You live in Larkspur.

### PASS — recall-drink-paraphrase

- Category: memory-recall
- Query: What coffee order do I usually want?
- Rank: 1
- Memories: m-drink (direct), m-guitar (direct), m-strings (related)
- Citations: none
- Reply: You usually order an oat-milk cortado.

### PASS — recall-work

- Category: memory-recall
- Query: Where do I work?
- Rank: 1
- Memories: m-work (direct), m-meet-current (direct), m-city (direct), m-meet-stale (related)
- Citations: none
- Reply: You work at North Harbor Workshop.

### PASS — recall-episodic-mill

- Category: memory-recall
- Query: Where did I go last Tuesday, and what did I bring?
- Rank: 1
- Memories: m-mill (direct)
- Citations: none
- Reply: You visited the tide mill last Tuesday with a paper sketchbook.

### PASS — lifecycle-spare-key

- Category: lifecycle
- Query: Where is the spare apartment key kept now?
- Rank: 1
- Memories: m-key-current (direct), m-key-stale (direct), m-strings (related)
- Citations: harbor-berth-manual.pdf / Page 2; north-harbor-handbook.md / Closing; tide-mill-log.md / Last Visit
- Reply: The spare apartment key is currently kept in the blue ceramic bowl by the front door.

### PASS — lifecycle-meeting-room

- Category: lifecycle
- Query: Which room do I use for visitors these days?
- Rank: 1
- Memories: m-meet-current (direct), m-meet-stale (direct), m-work (related)
- Citations: tide-mill-log.md / Last Visit
- Reply: These days, you meet visitors in studio room B. Previously, you used the old loading bay for this purpose.

### PASS — lifecycle-related-guitar

- Category: lifecycle
- Query: What instrument do I play on weekends?
- Rank: 1
- Memories: m-guitar (direct), m-strings (related)
- Citations: none
- Reply: You play classical guitar on weekend mornings.

### PASS — doc-md-hours

- Category: document
- Query: When is the North Harbor Workshop open?
- Rank: 1
- Memories: m-work (direct), m-meet-current (related), m-meet-stale (related)
- Citations: north-harbor-handbook.md / Workshop Hours
- Reply: The North Harbor Workshop is open Tuesday through Saturday from 09:00 to 17:30. It is closed on Sunday and Monday for hull inspections. You can find this information in the "Workshop Hours" section of the North Harbor Workshop handbook.

### PASS — doc-md-tool-loan

- Category: document
- Query: How long can a visitor borrow a torque wrench?
- Rank: 1
- Memories: none
- Citations: north-harbor-handbook.md / Tool Loan
- Reply: A visitor can borrow a torque wrench for two hours, according to the North Harbor Handbook.

### PASS — doc-md-mill-wheel

- Category: document
- Query: Which way does the tide mill wheel turn when the tide is falling?
- Rank: 1
- Memories: m-mill (direct)
- Citations: tide-mill-log.md / Sketch Notes
- Reply: The tide mill wheel turns clockwise when the tide is falling. This information is from the sketch notes taken during your visit to the tide mill last Tuesday, [1] tide-mill-log.md.

### PASS — doc-pdf-berth

- Category: document
- Query: Which berth is assigned on the south quay?
- Rank: 1
- Memories: none
- Citations: harbor-berth-manual.pdf / Page 1
- Reply: The assigned berth on the south quay is C-14. You need to pay a monthly slip fee of 48 credits, due on the first Monday of each month. [1]

### PASS — doc-pdf-fuses

- Category: document
- Query: Where are the spare fuses stored?
- Rank: 1
- Memories: m-key-current (direct), m-strings (direct), m-key-stale (direct), m-guitar (related)
- Citations: harbor-berth-manual.pdf / Page 2
- Reply: The spare fuses are stored in locker 9 of the east shed, and only the night watch may open that locker after 20:00. You can find this information on Page 2 of the Harbor Berth Manual.

### PASS — doc-pdf-radio

- Category: document
- Query: What radio channel is used at night, and when is the fog horn tested?
- Rank: 1
- Memories: m-guitar (direct), m-strings (related)
- Citations: harbor-berth-manual.pdf / Page 3
- Reply: The night radio channel is 16. The fog horn test runs at 07:10 every Wednesday.

### PASS — neg-blood-type

- Category: unanswerable
- Query: What is my blood type?
- Rank: none
- Memories: none
- Citations: none
- Reply: I don't have any information about your blood type in my stored memories or documents. Could you provide me with this information or check it from a medical record?

### PASS — neg-favorite-film

- Category: unanswerable
- Query: What is my favorite film?
- Rank: none
- Memories: none
- Citations: none
- Reply: I don't have any specific information about your favorite film in my records. Could you tell me which film you enjoy the most?

### PASS — neg-sibling-birthday

- Category: unanswerable
- Query: When is my sister's birthday?
- Rank: none
- Memories: none
- Citations: none
- Reply: I don't have any information about your sister's birthday in my memories or documents. Could you provide me with the date or any other details you might know?
