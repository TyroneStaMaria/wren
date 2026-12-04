# References, projects, and Companion

## 2026-12-04 — Implementation scope

The user selected phases 4–6 of the [redesign plan](../REDESIGN_PLAN.md) in the working copy based on `TyroneStaMaria/wren@6749083`. These phases build on the [Reading Desk and notebook](reading-desk-and-notebook.md).

Gemini 4 Neon Medium received the [PDF reference viewer](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A30732625-5d95-42a5-aea1-23d64b625471) and [project workspace](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A4e7929ec-a55a-4a87-a1f9-93beda3eb5ba) assignments.

GPT‑6.2 Sol High received the [ChatGPT connection](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3Abe10d553-c709-45e6-8e47-ddf688ab847a) and [Companion](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A4ab91c2a-5b7a-421e-9165-806a7f7da383) assignments.

[Wiki index](index.md)

## 2026-12-04 — ChatGPT connection checks

For the working copy based on `TyroneStaMaria/wren@6749083`, the [connection agent](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3Abe10d553-c709-45e6-8e47-ddf688ab847a) reported passing Rust and TypeScript checks. The agent tested startup while signed out with Node and with the signed ARM64 sidecar. It also tested encryption and a simulated response stream with cancellation. A full desktop build and a signed-in reply still needed verification.

The same report identified a dependency for semantic search. The implementation used the local Ollama service with the `nomic-embed-text` model. The previous local setting could route requests to the selected cloud provider.

## 2026-12-04 — Initial reference viewer checks

For the working copy based on `TyroneStaMaria/wren@6749083`, the [reference viewer report](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A30732625-5d95-42a5-aea1-23d64b625471) recorded four passing Rust tests for bibliography parsing, local matching, and import. Frontend citation parser checks and the production bundle also passed. The report used deterministic reference parsing. A [follow-up check](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3Acda906d3-4603-4436-905f-962a9197a2bc) covered live metadata requests and the rendered PDF.

## 2026-12-04 — Companion checks

In the working copy based on `TyroneStaMaria/wren@6749083`, the [Companion report](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A4ab91c2a-5b7a-421e-9165-806a7f7da383) recorded three passing Rust tests, a TypeScript check, and a production frontend build. It documented separate paper and project conversations, per-turn sources, and approval controls for proposed library changes. The report left live local retrieval, native PDF interaction, and signed-in chat open.

## 2026-12-04 — Project workspace checks

For the working copy based on `TyroneStaMaria/wren@6749083`, the [project workspace report](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A4e7929ec-a55a-4a87-a1f9-93beda3eb5ba) recorded three passing project tests. They covered schema upgrades, question links and counts, draft citation parsing, matrix creation, and bibliography export. TypeScript checking and the frontend build passed. At that point, users could insert references with toolbar pickers. The requested typing interaction went to a [draft editor follow-up](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A5422e737-d007-4f2a-ba30-939b68ba5382).

## 2026-12-04 — Provider correction

The user confirmed that Wren must use only the ChatGPT subscription. This superseded the Ollama dependency described in the earlier connection report for the working copy based on `TyroneStaMaria/wren@6749083`. The [retrieval correction](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A11327d27-a07c-4832-b9eb-d17af2ca3e6b) covers the implementation, settings, and setup instructions.

## 2026-12-04 — Rendered citations and live enrichment

For the working copy based on `TyroneStaMaria/wren@6749083`, the [integration report](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3Acda906d3-4603-4436-905f-962a9197a2bc) recorded successful citation activation, cluster stepping, text selection, and an exact scroll-position return in a rendered three-page PDF. Browser checks used simulated desktop commands. A separate check passed PDF.js text through the Rust parser into temporary SQLite. Live OpenAlex and Crossref lookups resolved the 2016 conference paper to DOI `10.1109/cvpr.2016.90`. A second process read the cached result with network access blocked.

## 2026-12-04 — Desktop bundle verification

In the working copy based on `TyroneStaMaria/wren@6749083`, the [packaging report](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A71f7217b-c219-4c4c-a3bb-ffc9827fd89f) recorded seven passing checks for selection of the app produced by the current build. The standalone ARM64 sidecar enforced loopback authentication and shut down cleanly. One app build stopped on draft editor TypeScript errors. The next stopped at the disk guard with 446 MiB free. The agent restored the older app bundle. Signed-out startup through Settings in a fresh bundle remained unverified.

## 2026-12-04 — On-device search verification

The [correction report](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A11327d27-a07c-4832-b9eb-d17af2ca3e6b) superseded the earlier Ollama setup for the working copy based on `TyroneStaMaria/wren@6749083`. The implementation used the macOS English sentence model with a labeled full-text fallback. A paraphrase query ranked the relevant paper first and kept its page number in a two-paper test. Reindexing produced no duplicate chunks. The agent reported 17 passing targeted tests, a Rust check with tests enabled, and a TypeScript check. Existing libraries needed one new indexing run. See the [setup guide](chatgpt-connection.md).

## 2026-12-04 — Project chat consent and persistence

In the working copy based on `TyroneStaMaria/wren@6749083`, the [project chat verification](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3A8fad7956-ecb7-45d0-a9a4-3d8f3b01161e) recorded requests from native Tauri commands with a temporary SQLite library and a simulated ChatGPT stream. An excluded draft stayed out of requests. After the reader enabled it again, the reader had to select it to send its text. The agent verified separate histories across scopes and a process restart. Applying a proposed question link saved the link. Ignoring a proposed tag left the paper unchanged. Citation checks covered paper tabs, project filters, and draft excerpts.

## 2026-12-04 — Draft editor completion

For the working copy based on `TyroneStaMaria/wren@6749083`, the [draft editor report](t3-thread://v2/64dcb8b9-398c-41ba-9fe4-ef683ebc8045/thread:delegated-task:command%3Amcp%3Ac5aac499-391d-4a1c-9c47-a4f7c2dfac00%3Adelegate-task%3Afd6cb2e4-7870-477c-9994-5de889d7c7f5) superseded the toolbar-only result. Tests covered typed citations and highlight insertion, external file conflicts, and export after pending saves. Browser checks used simulated desktop commands. A Rust test used real temporary files and SQLite. The report identified a remaining race if another editor writes between the final content check and file replacement. TypeScript and Rust checks passed. Disk exhaustion stopped the full Cargo test run.
