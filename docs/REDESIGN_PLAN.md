# Wren Redesign Plan: Editorial Research Notebook

## North Star
Transform Wren from a generic Zotero clone into a **calm, scholarly research notebook** built around how researchers actually think, read, and write:
1. **Read & annotate PDFs effortlessly** — no forced Edit Mode toggles, with your Markdown notebook directly beside the paper.
2. **Inspect citations inline without losing your place** — Google Scholar PDF Reader–style anchored popovers for single and clustered citations (`[3, 36, 50, ...]`, `(Author, Year)`), matched against your local library and enriched with abstracts/DOIs.
3. **Research Projects with real context** — attach Research Questions (RQs), working drafts (`.md`/`.tex`/`.typ`), rough notes, and study documents to a project so your workspace knows *what* you are investigating.
4. **First-class bibliography & metadata** — readable scholarly rows, direct inline editing, citekeys (`@author2025slug`), 1-click `\cite` / BibTeX / APA copy, and instant ingest via DOI, arXiv ID, ISBN, or drag-and-drop PDF.
5. **Calm, chat-first AI Research Companion via OpenAI BYOS (Sign in with ChatGPT)** — no API keys to manage, quiet until you talk to it; a clean chat workspace backed by your ChatGPT subscription (modeled after Maehwa's `siwc-local` integration) grounded in the current paper, your highlights, your library, and your active Project's RQs & drafts.

---

## Phase 1 — Editorial Typography, Restrained Palette Use & De-Slopped Window Chrome
**Goal:** Keep Wren's original color palette while eliminating every visual and structural sign of AI-generated SaaS slop before adding features.

### Original Palette Preservation & Restraint
- **Preserve Wren's existing light & dark CSS tokens** in [src/index.css](../src/index.css):
  - **Light:** `--background: 220 14% 98%`, `--sidebar: 220 14% 96%`, `--foreground: 224 40% 12%`, `--muted-foreground: 220 12% 45%`, `--border: 220 10% 87%`, `--primary: 235 55% 58%`.
  - **Dark:** `--background: 0 0% 25%`, `--sidebar: 0 0% 21%`, `--popover: 0 0% 21%`, `--foreground: 0 0% 93%`, `--muted-foreground: 0 0% 65%`, `--border: 0 0% 35%`, `--primary: 235 55% 65%`.
  - **Use `--primary` with discipline**: Reserve Wren's blue-indigo for active indicators, citation links, and primary actions — remove fake chrome gradients (`.sidebar-gradient`, `.titlebar-gradient`, `.profilebar-gradient`), remove the hardcoded `bg-indigo-100` Library tab box, and stop tinting every Markdown heading purple.
- Update the Tailwind CSS 4 `@theme` block in [src/index.css](../src/index.css) with an editorial 3-font stack:
  - `font-serif`: `"Newsreader", "Iowan Old Style", Georgia, serif` (paper titles, reading headings, blockquotes)
  - `font-sans`: `-apple-system, BlinkMacSystemFont, "Inter", sans-serif` (UI chrome & metadata)
  - `font-mono`: `"SF Mono", "JetBrains Mono", ui-monospace, monospace` with `tabular-nums` (years, citekeys, DOIs, page numbers, counts).
- Restyle [src/components/editor/extensions/markdownTheme.ts](../src/components/editor/extensions/markdownTheme.ts): clean foreground-colored serif headings and subtle neutral code spans (instead of purple-tinted headings and purple code pills).

### Window Chrome Collapse (`132px` → `36px`)
- **Remove** [ProfileBar.tsx](../src/components/layout/Sidebar/ProfileBar.tsx) and the standalone centered-search [TitleBar.tsx](../src/components/layout/TitleBar.tsx).
- Merge traffic-light drag region, sidebar toggle, minimal open tabs, compact `Search or add DOI… ⌘K` trigger, job indicator (shown *only* when jobs are active), and settings button into a single **36px unified macOS top bar** in [AppLayout.tsx](../src/components/layout/AppLayout.tsx) and [TabBar.tsx](../src/components/layout/TabBar/TabBar.tsx).
- Remove hardcoded indigo styling on the Library tab and the floating bottom indicator pill.
- Replace the sparkle-bird [AppLogo.tsx](../src/components/ui/AppLogo.tsx) with a clean monochrome geometric/typographic mark.
- Retire [WelcomeTab.tsx](../src/components/layout/TabBar/WelcomeTab.tsx) from startup (launch straight into the Reading Desk; show a calm inline import strip only when the library is genuinely empty).

### Icon & Noise Cleanup
- Standardize on **Lucide icons only** in [src/lib/icons.tsx](../src/lib/icons.tsx) (drop `@tabler/icons-react` duplicates, remove rainbow primary colors like the pink Trash icon, remove all `Sparkles` icons on AI UI).
- Remove green/yellow RAG-index dots from paper rows ([EntryTable.tsx](../src/components/layout/MiddlePane/EntryTable.tsx), [EntryCardView.tsx](../src/components/layout/MiddlePane/EntryCardView.tsx)); surface index status only in Settings / paper inspector diagnostics.
- Delete dead UI state (`claimRelationsDialog` in [uiStore.ts](../src/stores/uiStore.ts)) and disabled placeholder items (`Create New Reference` in [FilterSection.tsx](../src/components/layout/Sidebar/FilterSection.tsx)).

---

## Phase 2 — Scholarly Reading Desk, Triage & Bibliography Workflows
**Goal:** Replace Zotero's 2006 database spreadsheet with a fast, researcher-native library and citation flow.

### Database & Backend Additions (`src-tauri/src/`)
- **Migration** in [migrations.rs](../src-tauri/src/db/migrations.rs):
  - Add `reading_status TEXT NOT NULL DEFAULT 'inbox'` (`inbox | reading | read | archived`), `last_read_page INTEGER`, `total_pages INTEGER`, `last_opened_at TEXT`, and `citekey TEXT` (auto-generated `lastnameYearFirstword`, editable, unique per library) to `entries`.
- **Identifier Ingest (`import_by_identifier`)**:
  - New Tauri command accepting a **DOI**, **arXiv ID**, **ISBN**, or **URL** (plus pasted BibTeX).
  - Fetches canonical metadata from Crossref / arXiv API / OpenAlex, resolves open-access PDF if available (e.g. arXiv PDF / Unpaywall), downloads & indexes automatically, and generates a clean citekey.
- **Citation Formatting & Quick Copy**:
  - Add fast clipboard commands for `\cite{citekey}`, `@citekey`, BibTeX entry (using the stored `citekey`), and formatted reference (APA / Chicago / IEEE / Nature).
  - Support window-wide **drag-and-drop PDF import** directly onto the library or a project.

### Frontend Library & Inspector Redesign
- **Sidebar ([LibrarySidebar.tsx](../src/components/layout/Sidebar/LibrarySidebar.tsx))**:
  - Top group: **Reading Desk** (`Inbox`, `Reading`, `All Papers`, `Notebooks`, `Archive` / `Trash` tucked quietly at bottom).
  - Middle group: **Research Projects** (with subtle dot indicator and paper count).
  - Bottom group: **Tags** (clean flat list, no oversized nested search chrome when empty).
- **2-Line Editorial Paper List** (new default view in [MiddlePane.tsx](../src/components/layout/MiddlePane/MiddlePane.tsx), keeping optional compact table view):
  - Line 1: Full readable serif paper title + right-aligned tabular `Year`.
  - Line 2: Authors · Venue, plus quiet reading progress pill (`p. 4/14`, `Inbox`, `Read`), highlight/note counts, and hover-revealed `@citekey` one-click copy.
  - Consolidate the redundant toolbar controls (remove the `Select No Weblinks` dropdown; unify search with `⌘K` + clean inline filter).
- **Direct Inline Metadata Editing ([EntryInfoPanel.tsx](../src/components/layout/RightPane/EntryInfoPanel.tsx))**:
  - Replace the modal Pencil edit-mode form and native `<select>` elements with click-to-edit inline fields, a top **Citekey & Quick Copy** card (`Copy \cite`, `BibTeX`, `APA`), a segmented **Reading Status** bar, and clean hairline metadata rows.

---

## Phase 3 — Reading Notebook Workspace & Effortless PDF Highlighting
**Goal:** Make reading a paper, highlighting, and writing Markdown notes feel like one fluid motion.

- **Kill Forced Edit Mode in [PDFViewer.tsx](../src/components/pdf/PDFViewer.tsx)**:
  - Text selection works **immediately by default** in normal reading mode.
  - Selecting text surfaces a crisp floating action pill directly over the selection:
    - **Color swatches** (muted amber / sage / terracotta / slate) for 1-click highlight
    - **Add Comment** (inline margin note attached to the highlight)
    - **Quote → Note** (inserts formatted blockquote + clickable `p. N ↗` Wren anchor directly into the paper's paired Markdown note)
    - **Ask Companion** (sends passage + page context to the Companion chat)
  - Keep freehand drawing / area-crop / rectangle tools neatly behind an optional `Markup` toggle so reading chrome stays calm (1 slim 32px strip: page indicator, zoom, highlight palette, reference count, outline/highlights drawer toggle).
- **Unified Paper Workbench Right Dock ([EntryTab.tsx](../src/components/layout/TabBar/EntryTab.tsx))**:
  - Every opened paper gets a collapsible right workbench with 3 underlined tabs:
    1. **Notebook**: Automatically creates/opens the paper's primary Markdown reading note (via [RichMarkdownEditor.tsx](../src/components/editor/RichMarkdownEditor.tsx)) right beside the PDF. Supports KaTeX math, Shiki code blocks, slash-command `[[paper]]` / `[[RQ]]` links, and clickable `p. 4 ↗` quote anchors that scroll the PDF to that exact highlight.
    2. **Companion**: Quiet, chat-first Research Companion (Phase 6).
    3. **Bib**: Direct inline citation card, metadata, reading status, project/RQ assignment, tags, and backlinks.
- **Auto-track reading position**: Persist `last_read_page` / `total_pages` as you read and auto-promote `inbox → reading` on open.

---

## Phase 4 — Seamless Inline Reference Viewer (Google Scholar PDF Reader Style)
**Goal:** Click any in-text citation (`[50]`, `[3, 36, 50, 73, 79]`, or `(Liang et al., 2021)`) inside a PDF and inspect the cited work immediately without scrolling to page 14.

### Backend Extraction & Resolution (`src-tauri/src/`)
- **New table `entry_references`** (in [migrations.rs](../src-tauri/src/db/migrations.rs)):
  - `id, entry_id, ref_number, cite_label, raw_text, title, authors_json, year, venue, doi, abstract, pdf_url, page_number, matched_entry_id, enriched_at`.
- **Reference Parser Pipeline** (new `src-tauri/src/pdf/references.rs`):
  - Runs automatically after PDF text extraction (and on-demand if missing) using extracted text/blocks from `docparse` / PDFium.
  - Locates the `References` / `Bibliography` section and parses numbered (`[1]`, `1.`) and author-year entries into structured `entry_references` rows (with optional LLM fallback for messy layouts if configured).
  - **Local Library Matching**: Automatically matches parsed references against your existing `entries` (by DOI first, then normalized title + year) to populate `matched_entry_id`.
  - **Lazy Metadata Enrichment (`enrich_reference`)**: When the user opens a citation popover for a reference lacking an abstract/DOI/PDF URL, query **OpenAlex + Crossref** on demand (free, no API key required) and cache results in SQLite so previously opened citations work offline and load instantly.

### Frontend PDF Citation Layer & Popover (`src/components/pdf/`)
- **Citation Detection Layer** (`usePDFCitations.ts` + overlay inside [PDFViewer.tsx](../src/components/pdf/PDFViewer.tsx)):
  - Combines native PDF internal link annotations (which many LaTeX/ACM/IEEE PDFs already embed pointing to the References pages) with regex detection over the PDF.js text layer for numeric clusters (`[3, 36, 50, 73, 79]`, `[12–15]`) and author-year citations (`(Liang et al., 2021; Patel & Nakamura, 2023)`).
  - Renders subtle, non-intrusive underlines/hit-targets directly over citations.
- **Anchored Reference Popover** (`CitationPopover.tsx`):
  - **Cluster header**: Clickable pills `[3, 36, 50, 73, 79]` highlighting the active citation, plus `3 / 5  ‹  ›` keyboard/button stepper and close button.
  - **Card body**: Serif title, `In Library` badge vs `External` badge, authors · venue · year, 3-line expandable abstract preview.
  - **Actions**:
    - If `In Library`: **Open in Wren ↗** (opens in a new tab or split pane) + indicator if you already have notes on it.
    - If `External`: **+ Add to Library** (one-click ingest via DOI/OpenAlex + optional PDF fetch; optionally assign directly to current Project).
    - **Copy BibTeX** / **Copy Cite**
    - **See in References** (jumps to the exact reference page AND displays a floating `← Return to p. 4` breadcrumb pill so you never lose your reading spot).

---

## Phase 5 — Research Projects with Living Context (RQs, Drafts & Rough Notes)
**Goal:** Turn Zotero's passive "Collections" into real research project workspaces that carry your questions, drafts, and evolving thoughts.

### Data Model (`src-tauri/src/db/migrations.rs`)
Extend `collections` (or introduce project metadata linked 1:1 with collections so existing libraries migrate seamlessly):
- `collections` gains: `description TEXT`, `status TEXT DEFAULT 'active'` (`active | writing | archived`), `is_project INTEGER DEFAULT 1`.
- `project_questions` (`id, collection_id, code` e.g. `RQ1`, `text, notes, sort_order, created_at`).
- `project_artifacts` (`id, collection_id, kind` (`draft | rough_note | protocol | file`), `title, content_md, linked_file_path, include_in_ai_context INTEGER DEFAULT 1, updated_at`).
- `entry_question_links` (`entry_id, question_id, relevance_note`) — link specific papers or highlights to `RQ1`, `RQ2`, etc.

### Project Workspace View (`src/components/projects/ProjectWorkspace.tsx`)
Opening a Research Project opens a dedicated 2-pane editorial workspace (can live in its own tab alongside open papers):
- **Left Context Rail**:
  - Project title, concise research framing, and status.
  - **Research Questions**: Editable `RQ1`, `RQ2`, … cards showing linked paper & note counts. Clicking an RQ filters the project's papers to that question.
  - **Attached Drafts & Rough Notes** (both modes): Create in-app Markdown drafts/rough notes (using Wren's `RichMarkdownEditor` with `@citekey` autocomplete and `[[highlight]]` embedding) **and** link external local files (`study_protocol.pdf`, local `.md`, `.tex`, `.typ` files from your manuscript repo, read live from disk without duplicating them). Each artifact has a clear **`In AI ctx`** toggle so you control exactly what context the Companion sees.
- **Right Project Canvas**:
  - Sub-tabs: **Papers** (filtered by RQ/reading status), **Synthesis Matrix** (leverages Wren's existing `inline_tables` to compare papers across columns like Method / Sample / Key Finding / Limitation), and **Drafts** (side-by-side editing of attached drafts).
  - One-click **Export Project `.bib`** (only the papers cited in your drafts or belonging to this project).

---

## Phase 6 — OpenAI BYOS (Sign in with ChatGPT) & Calm, Chat-First Research Companion
**Goal:** Replace Wren's sprawling 6-provider API-key setup with **Sign in with ChatGPT (BYOS)** — modeled directly on Maehwa's `vendor/siwc-local` integration — and build a quiet, chat-first AI research collaborator that stays out of your way until you invoke it.

### 1. OpenAI BYOS Connection Layer (`Sign in with ChatGPT` via `siwc-local` Node Sidecar)
Replaces the multi-provider API-key plumbing (`anthropic.rs`, `gemini.rs`, `ollama.rs`, `omlx.rs`, and the 732-line [AISearchSection.tsx](../src/components/settings/sections/AISearchSection.tsx)) with a single clean ChatGPT subscription connection powered by unmodified `vendor/siwc-local`:
- **Vendor Copy**: Copy OpenAI's official `siwc-local` devkit (preserving `LICENSE` and `THIRD_PARTY_NOTICES.md`) verbatim into `vendor/siwc-local` so upstream updates stay a drop-in replacement.
- **Lightweight Node Sidecar (`services/chatgpt-sidecar/`)**:
  - Small (~150-line) local HTTP server bound strictly to `127.0.0.1:0` (ephemeral port), authenticated with a random per-launch bearer secret passed from Rust via env/stdin.
  - Wraps `createChatGPT` from `@siwc/local` with `appName: "Wren"`, `appId: "wren.desktop"`, `redirectPort: 0`, `sendHostId: true`, `storageDir` in Wren's app data directory, and macOS Keychain-backed AES-256-GCM encryption via `@napi-rs/keyring` (`wren.desktop` / `chatgpt-credential-key-v1`).
  - Exposes a minimal local API to Wren's Rust backend only:
    - `GET /session`, `POST /signin`, `POST /signin/complete-callback` (manual return-URL paste fallback), `POST /signin/cancel`, `POST /disconnect`
    - `GET /models` (filtered `visibility === "list"`)
    - `POST /responses/stream` (SSE passthrough of `streamResponse` supporting text + bounded `input_image` parts, `reasoningEffort`, and `store: false`)
  - **Lifecycle owned by Rust (`src-tauri/src/llm/sidecar.rs`)**: Spawned lazily or on startup by Tauri, monitored/restarted if crashed, cleanly terminated on app exit (`RunEvent::Exit`). Uses local `node` in dev (with optional bundled Node binary for standalone `.app` packaging).
  - **Zero token exposure to WebView**: Frontend talks only to Rust Tauri commands (`chatgpt_session`, `chatgpt_sign_in`, `chatgpt_complete_callback`, `chatgpt_disconnect`, `chatgpt_list_models`, `companion_send_message`), which return only sanitized `SessionState` and streamed text/reasoning events.
- **Rust `LlmProvider` Integration**: Add `ChatGptSidecarProvider` implementing Wren's existing `LlmProvider` trait (plus streaming support for the Companion) so existing background jobs (optional metadata extraction, doc parsing) and the new Companion all route through the same ChatGPT BYOS connection.
- **Embeddings / Semantic Search**: Keep Wren's **local embeddings** (`embeddingSource: "local"`) for RAG indexing so semantic search stays 100% local and requires no separate OpenAI API key.
- **Simplified Settings UI**: Replace the 732-line multi-provider form in [AISearchSection.tsx](../src/components/settings/sections/AISearchSection.tsx) with a clean **ChatGPT Account** panel (Sign in / Continue in ChatGPT ↗ / manual callback fallback / Account email & plan-sharing status / Model picker / Usage link `https://chatgpt.com/settings/usage` / Disconnect + Local Semantic Index controls).

### 2. Chat-First Research Companion (Quiet, Grounded, Non-Spoonfeeding)
1. **Chat-First, Quiet by Default**:
   - **No unsolicited banners, popups, or auto-nagging** in the library or PDF reader. The Companion lives cleanly in its own dock tab (or project chat panel) and speaks only when you message it or send a highlighted passage (`Ask Companion`).
   - Full multi-turn conversation history persisted per paper or per project (`companion_threads` / `companion_messages` tables), with SSE streaming responses and inline clickable citations (`[p. 4]`, `@citekey`, `RQ1`).
2. **Transparent Context Assembler (`companion_context.rs`)**:
   - A minimal, toggleable context bar above the chat composer shows exactly what is attached to the turn:
     - Active paper text / current page & any quoted passage (or cropped figure image via `input_image`)
     - Your own reading notes & highlights on this paper
     - Relevant snippets retrieved via local RAG from your library when needed
     - Active **Project Context** (RQs + artifacts toggled `In AI ctx`: in-app or linked local drafts & rough notes)
3. **Thoughtful Research Posture (Helpful, Never Spoonfeeding, Never Annoying)**:
   - Answers your direct questions clearly and concisely (explaining dense math, methods, notation, or how a paper relates to your RQs/drafts) without writing your paper for you or dumping unsolicited TL;DR summaries.
   - Gently nudges deeper understanding *when natural* — e.g., pointing to a specific section/equation to verify, flagging a tension with your own notes or draft, or offering a follow-up check rather than relentlessly quizzing you on every message.
4. **On-Demand Library Organization via Chat**:
   - Ask the Companion directly in chat (e.g., *"Help me triage my Inbox into projects"*, *"Which papers in this project fit RQ2?"*, *"Find missing DOIs in this collection"*).
   - Returns **inline reviewable action cards inside the chat** (`Add to CHI '26 → RQ2`, `Tag #methodology`, `Update metadata`) that you explicitly click to apply or ignore — never silently mutating your library and never cluttering the library view with unrequested banners.

---

## Implementation Sequence & Milestones

| Milestone | Scope | Ship Check |
| :--- | :--- | :--- |
| **M1 — Foundation & Chrome** | Phase 1 (preserve original Wren colors with restrained usage, editorial typography, 36px unified bar, icon cleanup, markdown theme, retire WelcomeTab & dead code) | App keeps Wren's crisp colors while feeling calm and scholarly; zero sparkles/chrome gradients; `tsc` & `cargo check` clean |
| **M2 — Library & Bibliography** | Phase 2 (reading status, citekeys, 2-line editorial list, inline metadata editing, DOI/arXiv ingest, quick citation copy) | Paste an arXiv ID or drop a PDF → appears cleanly in Inbox with citekey & 1-click BibTeX copy |
| **M3 — Reading Notebook Loop** | Phase 3 (effortless PDF selection/highlight pill, side-by-side Notebook/Bib dock, Quote→Note page links) | Select text in PDF → highlight or Quote→Note with clickable `p. N` jump in 1 click |
| **M4 — Inline Reference Viewer** | Phase 4 (`entry_references` extraction, PDF citation cluster overlay, anchored popover, OpenAlex/Crossref enrichment, jump-back breadcrumb) | Click `[3, 36, 50]` in a PDF → step through cluster, see library match & abstract, 1-click Save or Jump |
| **M5 — Research Projects** | Phase 5 (project RQs, attached drafts & rough notes, `In AI ctx` toggles, RQ paper filtering, project `.bib` export) | Open a project → manage RQs, edit rough notes/drafts, filter papers by RQ |
| **M6 — OpenAI BYOS (`siwc-local` Sidecar) & Chat-First Companion** | Phase 6 (vendored `siwc-local` + `@napi-rs/keyring` Node sidecar managed by Rust + clean Settings panel; quiet chat-first Companion dock, persisted threads, transparent context bar, on-demand inline organization action cards) | Sign in with ChatGPT (no API key) → pick model → chat with paper + project RQs/drafts; ask to triage Inbox → apply inline action cards |
