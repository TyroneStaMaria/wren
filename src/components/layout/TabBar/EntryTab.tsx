import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { PDFViewer, type PdfAnchorRequest } from "@/components/pdf/PDFViewer";
import type { PdfPassageActionPayload } from "@/components/pdf/SelectionActionPill";
import { HTMLViewer } from "@/components/viewer/HTMLViewer";
import { EPUBViewer } from "@/components/epub/EPUBViewer";
import { ImageViewer } from "@/components/viewer/ImageViewer";
import { NoteEditor } from "@/components/editor/NoteEditor";
import { ExtractedContentViewer } from "@/components/viewer/ExtractedContentViewer";
import { EntryInfoPanel } from "@/components/layout/RightPane/EntryInfoPanel";
import {
  PaperNotebookPanel,
  type NotebookAction,
} from "./PaperNotebookPanel";
import {
  PaperCompanionPanel,
  type CompanionPassageRequest,
} from "./PaperCompanionPanel";
import { getReadingQuestions } from "@/components/editor/extensions/readingQuestions";
import { Input } from "@/components/ui/input";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUIStore } from "@/stores/uiStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { useTabStore } from "@/stores/tabStore";
import {
  getEntry,
  getEntryCounts,
  openFileWithDefaultApp,
  recordReadingPosition,
  type Entry,
  type Attachment,
} from "@/services/tauri/commands";
import { formatPdfQuoteBlock, type ParsedPdfLink } from "@/lib/wrenLinks";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import { toast } from "@/stores/toastStore";
import { cn } from "@/lib/utils";

type WorkbenchTab = "notebook" | "companion" | "bib";

/** Auto-opens a file in the system default app on mount, then closes the tab */
function AutoOpenFile({ filePath, entryId }: { filePath: string; entryId: string }) {
  useEffect(() => {
    openFileWithDefaultApp(filePath)
      .catch((err) => toast.error(`Failed to open file: ${err}`))
      .finally(() => {
        // Close this tab since the file is handled externally
        const { tabs, closeTab } = useTabStore.getState();
        const tab = tabs.find(t => t.type === "entry" && t.entryId === entryId);
        if (tab) closeTab(tab.id);
      });
  }, [filePath, entryId]);

  return null;
}

interface EntryTabProps {
  entryId: string;
  attachmentId?: string; // Specific attachment to display
  viewMode?: "default" | "extracted" | "parsed"; // "extracted" shows markdown viewer, "parsed" shows AI-structured content
  initialPdfPage?: number;
  pdfPageRequestId?: number;
  initialPdfAnnotationKey?: string;
  initialHtmlScale?: number;
  onViewStateChange?: (state: Record<string, unknown>) => void;
}

export function EntryTab({
  entryId,
  attachmentId,
  viewMode = "default",
  initialPdfPage,
  pdfPageRequestId,
  initialPdfAnnotationKey,
  initialHtmlScale,
  onViewStateChange,
}: EntryTabProps) {
  const readerRef = useRef<HTMLDivElement>(null);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { libraryLayout } = useUIStore();
  const { entryVersion } = useLibraryStore();

  // Collapsible right workbench state (3 tabs: Notebook, Companion, Bib)
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [activeWorkbenchTab, setActiveWorkbenchTab] = useState<WorkbenchTab>("notebook");
  const hasAutoOpenedWorkbenchRef = useRef(false);

  // Cross-pane coordination state (PDF <-> Notebook <-> Companion)
  const [currentPdfPage, setCurrentPdfPage] = useState<number>(initialPdfPage ?? 1);
  const [anchorRequest, setAnchorRequest] = useState<PdfAnchorRequest | null>(null);
  const [notebookActions, setNotebookActions] = useState<NotebookAction[]>([]);
  const [notebookMarkdown, setNotebookMarkdown] = useState<string | null>(null);
  const questions = useMemo(() => getReadingQuestions(notebookMarkdown ?? ""), [notebookMarkdown]);
  const [pendingPassage, setPendingPassage] = useState<CompanionPassageRequest | null>(null);

  const latestProgressRef = useRef<{ entryId: number; page: number; totalPages?: number } | null>(null);
  const hasRecordedOpenRef = useRef<string | null>(null);

  const toggleWorkbench = useCallback(() => setWorkbenchOpen((prev) => !prev), []);

  // Listen for Cmd+I toggle event from keyboard shortcuts
  useEffect(() => {
    const handler = () => setWorkbenchOpen((prev) => !prev);
    window.addEventListener("wren:toggle-info-pane", handler);
    return () => window.removeEventListener("wren:toggle-info-pane", handler);
  }, []);

  // Load entry details with attachments (also refetch when entryVersion changes)
  useEffect(() => {
    let cancelled = false;
    async function loadEntry() {
      setError(null);

      try {
        const entryData = await getEntry(Number(entryId));
        if (!cancelled) setEntry(entryData);
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to load entry:", err);
        const errorMsg = err instanceof Error ? err.message : "Failed to load entry";
        setError(errorMsg);

        // If entry not found (deleted), automatically close this tab
        if (errorMsg.toLowerCase().includes("not found")) {
          const { tabs, closeTab } = useTabStore.getState();
          const tab = tabs.find(t => t.type === "entry" && t.entryId === entryId);
          if (tab) {
            toast.info("Entry was deleted, closing tab");
            closeTab(tab.id);
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadEntry();
    return () => { cancelled = true; };
  }, [entryId, entryVersion]);

  // All hooks must be before early returns (Rules of Hooks)
  const handlePdfViewStateChange = useCallback(
    (s: { page: number; scale: number }) => {
      onViewStateChange?.({ pdfPage: s.page, pdfScale: s.scale });
    },
    [onViewStateChange],
  );

  const handleHtmlViewStateChange = useCallback(
    (s: { scale: number }) => {
      onViewStateChange?.({ htmlScale: s.scale });
    },
    [onViewStateChange],
  );

  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      if (latestProgressRef.current) {
        const { entryId: id, page, totalPages } = latestProgressRef.current;
        void recordReadingPosition(id, page, totalPages).catch(console.error);
      }
    };
  }, []);

  const resolvedEntryId = entry?.id;
  const handlePdfProgressChange = useCallback(
    (page: number, totalPages: number) => {
      setCurrentPdfPage(page);
      if (resolvedEntryId === undefined) return;
      latestProgressRef.current = { entryId: resolvedEntryId, page, totalPages };
      if (progressTimerRef.current) {
        clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = setTimeout(() => {
        progressTimerRef.current = null;
        latestProgressRef.current = null;
        void recordReadingPosition(resolvedEntryId, page, totalPages).catch(console.error);
      }, 800);
    },
    [resolvedEntryId],
  );

  const entrySummary = useMemo(() => {
    if (!entry) return null;
    return {
      id: entry.id,
      key: entry.key,
      itemType: entry.itemType,
      itemTypeDisplay: entry.itemTypeDisplay,
      title: entry.title,
      creatorsDisplay: entry.creators?.map(c =>
        c.name || [c.firstName, c.lastName].filter(Boolean).join(" ")
      ).join(", ") || "",
      year: entry.date?.split("-")[0],
      dateAdded: entry.dateAdded,
      tags: entry.tags,
      attachmentCount: entry.attachmentCount,
      hasPdf: entry.attachments?.some(a => a.attachmentType === "pdf") || false,
      hasEpub: entry.attachments?.some(a => a.attachmentType === "epub") || false,
      hasNote: entry.attachments?.some(a => a.attachmentType === "note") || false,
      hasWeblink: entry.attachments?.some(a => a.attachmentType === "weblink") || false,
      hasExtractedText: entry.attachments?.some(a => !!a.markdownPath) || false,
      hasStructuredContent: false,
      readingStatus: entry.readingStatus,
      lastReadPage: entry.lastReadPage,
      totalPages: entry.totalPages,
      citekey: entry.citekey,
    };
  }, [entry]);

  // Find the target attachment (computed from entry, not a hook)
  const targetAttachment = useMemo(() => {
    if (!entry) return undefined;
    let target: Attachment | undefined;

    if (attachmentId) {
      target = entry.attachments?.find(
        (a: Attachment) => String(a.id) === attachmentId
      );
    }

    if (!target) {
      const viewableTypes = ["pdf", "epub", "snapshot", "image"];
      for (const type of viewableTypes) {
        target = entry.attachments?.find(
          (a: Attachment) => a.attachmentType === type
        );
        if (target) break;
      }
    }
    if (!target) {
      target = entry.attachments?.find(
        (a: Attachment) => a.filePath
      );
    }
    return target;
  }, [entry, attachmentId]);

  const isPdfView =
    viewMode === "default" &&
    targetAttachment?.attachmentType === "pdf" &&
    Boolean(targetAttachment.filePath);

  // Open the Notebook workbench by default for PDF papers so reading + notes work side by side
  useEffect(() => {
    if (!entry || hasAutoOpenedWorkbenchRef.current) return;
    hasAutoOpenedWorkbenchRef.current = true;
    if (isPdfView) {
      setWorkbenchOpen(true);
      setActiveWorkbenchTab("notebook");
    }
  }, [entry, isPdfView]);

  // Record opening a paper once so backend persists last_opened_at and promotes inbox -> reading
  useEffect(() => {
    if (!entry) return;
    const openKey = `${entry.id}:${targetAttachment?.id ?? "none"}`;
    if (hasRecordedOpenRef.current === openKey) return;
    hasRecordedOpenRef.current = openKey;

    const restoredPage = initialPdfPage ?? entry.lastReadPage ?? 1;
    setCurrentPdfPage(restoredPage);
    void recordReadingPosition(entry.id).then(async (reading) => {
      if (entry.readingStatus === reading.readingStatus) return;
      setEntry((current) => current?.id === entry.id ? { ...current, readingStatus: reading.readingStatus } : current);
      const counts = await getEntryCounts();
      useLibraryStore.getState().setEntryCounts(counts);
    }).catch(console.error);
  }, [entry, targetAttachment, initialPdfPage]);

  // Sync resolved attachmentId back to the tab store so context menu actions work
  useEffect(() => {
    if (targetAttachment && !attachmentId) {
      const { tabs, updateTab } = useTabStore.getState();
      const tab = tabs.find(t => t.type === "entry" && t.entryId === entryId);
      if (tab) {
        updateTab(tab.id, { attachmentId: String(targetAttachment.id) });
      }
    }
  }, [targetAttachment, attachmentId, entryId]);

  // Handle PDF -> Notebook quote insertion
  const handleQuoteToNote = useCallback(
    (payload: PdfPassageActionPayload) => {
      if (!entry) return;
      const markdown = formatPdfQuoteBlock({
        text: payload.text,
        page: payload.page,
        entryKey: entry.key,
        attachmentKey: targetAttachment?.key,
        annotationKey: payload.annotationKey,
      });
      setWorkbenchOpen(true);
      setActiveWorkbenchTab("notebook");
      setNotebookActions((previous) => [...previous, { kind: "append", markdown }]);
    },
    [entry, targetAttachment?.key],
  );

  const consumeNotebookActions = useCallback((count: number) => {
    setNotebookActions((previous) => previous.slice(count));
  }, []);

  const openNotebook = (action: NotebookAction) => {
    setActiveWorkbenchTab("notebook");
    setNotebookActions((previous) => [...previous, action]);
  };

  // Handle PDF -> Companion passage handoff
  const handleAskCompanion = useCallback((payload: PdfPassageActionPayload) => {
    setWorkbenchOpen(true);
    setActiveWorkbenchTab("companion");
    setPendingPassage({ ...payload, attachmentId: targetAttachment?.id, requestId: Date.now() });
  }, [targetAttachment?.id]);

  const handlePassageConsumed = useCallback((requestId: number) => {
    setPendingPassage((prev) => (prev?.requestId === requestId ? null : prev));
  }, []);

  const handleJumpToPdfLocation = useCallback((page: number, annotationKey?: string) => {
    setAnchorRequest({ page, annotationKey, requestId: Date.now() });
  }, []);

  useEffect(() => {
    if (pdfPageRequestId === undefined) return;
    setAnchorRequest({
      page: initialPdfPage,
      annotationKey: initialPdfAnnotationKey,
      requestId: pdfPageRequestId,
    });
  }, [initialPdfPage, initialPdfAnnotationKey, pdfPageRequestId]);

  useEffect(() => {
    if (!isPdfView) return;
    const handleJumpAnchor = (event: Event) => {
      const detail = (event as CustomEvent<ParsedPdfLink>).detail;
      if (detail.entryKey !== entry?.key || detail.attachmentKey !== targetAttachment?.key) return;
      const readerPane = readerRef.current?.closest("[data-pane]")?.getAttribute("data-pane");
      const source = event.target;
      if (source instanceof Element && source.closest("[data-pane]")?.getAttribute("data-pane") !== readerPane) return;
      event.preventDefault();
      setAnchorRequest({ page: detail.page, annotationKey: detail.annotationKey, requestId: Date.now() });
    };
    window.addEventListener("wren:jump-to-pdf-anchor", handleJumpAnchor);
    return () => window.removeEventListener("wren:jump-to-pdf-anchor", handleJumpAnchor);
  }, [entry?.key, isPdfView, targetAttachment?.key]);

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  if (error || !entry || !entrySummary) {
    return (
      <div className="flex-1 flex items-center justify-center text-destructive">
        {error || "Failed to load entry"}
      </div>
    );
  }

  const isStacked = libraryLayout === "stacked";
  const resolvedInitialPdfPage = initialPdfPage ?? entry.lastReadPage ?? undefined;

  // Render main content based on attachment type
  const renderMainContent = () => {
    // Extracted/parsed text view: unified viewer handles both raw and structured
    if ((viewMode === "extracted" || viewMode === "parsed") && targetAttachment) {
      return (
        <ExtractedContentViewer
          attachmentId={targetAttachment.id}
          entryId={entry.id}
          infoPaneOpen={workbenchOpen}
          onToggleInfoPane={toggleWorkbench}
        />
      );
    }

    if (targetAttachment?.attachmentType === "pdf" && targetAttachment.filePath) {
      return (
        <PDFViewer
          key={targetAttachment.id}
          filePath={targetAttachment.filePath}
          attachmentId={String(targetAttachment.id)}
          entryId={entry.id}
          activeCollectionId={entry.collections?.[0] ?? null}
          entryKey={entry.key}
          attachmentKey={targetAttachment.key}
          infoPaneOpen={workbenchOpen}
          onToggleInfoPane={toggleWorkbench}
          initialPage={resolvedInitialPdfPage}
          pageRequestId={pdfPageRequestId}
          anchorRequest={anchorRequest}
          onViewStateChange={onViewStateChange ? handlePdfViewStateChange : undefined}
          onProgressChange={handlePdfProgressChange}
          onQuoteToNote={handleQuoteToNote}
          onAskCompanion={handleAskCompanion}
        />
      );
    }

    if (targetAttachment?.attachmentType === "snapshot" && targetAttachment.filePath) {
      return (
        <HTMLViewer
          filePath={targetAttachment.filePath}
          attachmentId={String(targetAttachment.id)}
          title={targetAttachment.title}
          infoPaneOpen={workbenchOpen}
          onToggleInfoPane={toggleWorkbench}
          initialScale={initialHtmlScale}
          onViewStateChange={onViewStateChange ? handleHtmlViewStateChange : undefined}
        />
      );
    }

    if (targetAttachment?.attachmentType === "epub" && targetAttachment.filePath) {
      return (
        <EPUBViewer
          filePath={targetAttachment.filePath}
          attachmentId={String(targetAttachment.id)}
          title={targetAttachment.title}
          infoPaneOpen={workbenchOpen}
          onToggleInfoPane={toggleWorkbench}
        />
      );
    }

    if (targetAttachment?.attachmentType === "image" && targetAttachment.filePath) {
      return <ImageViewer filePath={targetAttachment.filePath} title={targetAttachment.title} />;
    }

    if (targetAttachment?.attachmentType === "note") {
      return (
        <NoteEditor
          attachmentId={targetAttachment.id}
          infoPaneOpen={workbenchOpen}
          onToggleInfoPane={toggleWorkbench}
        />
      );
    }

    // Weblink: show link with button to open in browser
    if (targetAttachment?.attachmentType === "weblink" && targetAttachment.filePath) {
      const url = targetAttachment.filePath;
      return (
        <div className="flex-1 flex items-center justify-center text-muted-foreground">
          <div className="text-center space-y-3">
            <ExternalLink className="h-10 w-10 mx-auto opacity-40" />
            <p className="font-medium">{targetAttachment.title || entry.title}</p>
            <p className="text-xs opacity-60 max-w-md truncate">{url}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => shellOpen(url).catch(() => toast.error("Failed to open link"))}
            >
              <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
              Open in Browser
            </Button>
          </div>
        </div>
      );
    }

    // Other file types with a file path: auto-open in system default app
    if (targetAttachment?.filePath) {
      return <AutoOpenFile filePath={targetAttachment.filePath} entryId={entryId} />;
    }

    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground">
        <div className="text-center">
          <p className="font-medium">{entry.title}</p>
          <p className="text-sm mt-2">
            {entry.attachments?.length === 0
              ? "No attachments"
              : "No viewable attachments"}
          </p>
        </div>
      </div>
    );
  };

  const mainContent = renderMainContent();

  const direction = isStacked ? "vertical" : "horizontal";
  const workbenchPanelPercent = isStacked ? 35 : 34;
  const handleClass = isStacked
    ? "h-px bg-border hover:bg-primary/50 transition-colors"
    : "w-px bg-border hover:bg-primary/50 transition-colors";

  const workbenchTabs: Array<{ id: WorkbenchTab; label: string }> = [
    { id: "notebook", label: "Notebook" },
    { id: "companion", label: "Companion" },
    { id: "bib", label: "Bib" },
  ];

  return (
    <div ref={readerRef} className="h-full w-full overflow-hidden">
      <ResizablePanelGroup direction={direction}>
        <ResizablePanel
          id="paper-content"
          order={1}
          defaultSize={workbenchOpen ? 100 - workbenchPanelPercent : 100}
          minSize={isStacked ? 30 : 40}
          className="overflow-hidden"
        >
          {mainContent}
        </ResizablePanel>

        {workbenchOpen && (
          <>
            <ResizableHandle className={handleClass} />
            <ResizablePanel
              id="paper-workbench"
              order={2}
              defaultSize={workbenchPanelPercent}
              minSize={20}
              maxSize={isStacked ? 55 : 50}
              className="flex flex-col bg-background overflow-hidden"
            >
              {/* Unified Paper Workbench underlined tab header */}
              <div
                className="flex h-8 shrink-0 items-center gap-1 border-b px-3"
                role="tablist"
                aria-label="Paper workbench"
              >
                {workbenchTabs.map((tab) => {
                  const isActive = activeWorkbenchTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setActiveWorkbenchTab(tab.id)}
                      className={cn(
                        "relative flex h-full items-center px-2 text-xs font-medium transition-colors",
                        isActive
                          ? "text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {tab.label}
                      {isActive && (
                        <span className="absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-primary" />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="min-h-0 flex-1 overflow-hidden">
                {(isPdfView || activeWorkbenchTab === "notebook") && (
                  <div className={cn("h-full", activeWorkbenchTab !== "notebook" && "hidden")}>
                    <PaperNotebookPanel
                      entryId={entry.id}
                      visible={activeWorkbenchTab === "notebook"}
                      pendingActions={notebookActions}
                      onActionsConsumed={consumeNotebookActions}
                      onContentChange={setNotebookMarkdown}
                    />
                  </div>
                )}
                <div className={cn("h-full", activeWorkbenchTab !== "companion" && "hidden")}>
                  <PaperCompanionPanel
                    entryId={entry.id}
                    entryTitle={entry.title}
                    attachmentId={isPdfView ? targetAttachment?.id : undefined}
                    currentPage={isPdfView ? currentPdfPage : undefined}
                    pendingPassage={pendingPassage}
                    onPassageConsumed={handlePassageConsumed}
                    onJumpToPage={handleJumpToPdfLocation}
                  />
                </div>
                {activeWorkbenchTab === "bib" && (
                  <EntryInfoPanel entry={entrySummary}>
                    {isPdfView && (
                      <div className="space-y-2 border-b px-3 py-2">
                        <h3 className="text-sm font-medium">Research questions ({questions.length})</h3>
                        {questions.map(({ code, text }) => (
                          <button
                            key={code}
                            type="button"
                            className="block text-left text-xs text-primary hover:underline"
                            onClick={() => openNotebook({ kind: "jump", code })}
                          >
                            {code} · {text}
                          </button>
                        ))}
                        <form
                          className="flex gap-1"
                          onSubmit={(event) => {
                            event.preventDefault();
                            const text = new FormData(event.currentTarget).get("question");
                            if (typeof text !== "string" || !text.trim()) return;
                            let number = 1;
                            while (questions.some(({ code }) => code === `RQ${number}`)) number += 1;
                            openNotebook({ kind: "append", markdown: `### RQ${number}: ${text.trim()}\n` });
                          }}
                        >
                          <Input
                            name="question"
                            aria-label="Research question"
                            placeholder="Add a question to this note"
                            className="h-7 text-xs"
                            disabled={notebookMarkdown === null}
                            required
                          />
                          <Button type="submit" size="sm" variant="outline" className="h-7" disabled={notebookMarkdown === null}>Add</Button>
                        </form>
                      </div>
                    )}
                  </EntryInfoPanel>
                )}
              </div>
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
    </div>
  );
}
