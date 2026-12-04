import { useState, useCallback, useRef, useEffect } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import { ArrowLeft, X } from "lucide-react";

import "pdfjs-dist/web/pdf_viewer.css";
import "@/components/pdf/pdfjs/style/style.css";
import "./PDFViewer.css";

import {
  PdfLoader,
  PdfHighlighter,
  type PdfHighlighterUtils,
  type PdfSelection,
} from "@/components/pdf/pdfjs";

import { PDFToolbar } from "./PDFToolbar";
import { HighlightRenderer } from "./HighlightRenderer";
import { PDFLeftPanel } from "./PDFLeftPanel";
import {
  SelectionActionPill,
  type PdfPassageActionPayload,
} from "./SelectionActionPill";
import { useUIStore } from "@/stores/uiStore";
import { useTabStore } from "@/stores/tabStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import { usePDFAnnotations, type ToolMode } from "./usePDFAnnotations";
import { usePDFNavigation } from "./usePDFNavigation";
import { usePDFTextSelection } from "./usePDFTextSelection";
import { usePDFCitations } from "./usePDFCitations";
import { CitationPopover } from "./CitationPopover";

GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

export interface PdfAnchorRequest {
  page?: number;
  annotationKey?: string;
  requestId: number;
}

interface PDFViewerProps {
  filePath: string;
  attachmentId: string;
  entryId?: number;
  activeCollectionId?: number | null;
  entryKey?: string;
  attachmentKey?: string;
  infoPaneOpen?: boolean;
  onToggleInfoPane?: () => void;
  initialPage?: number;
  pageRequestId?: number;
  anchorRequest?: PdfAnchorRequest | null;
  onViewStateChange?: (state: { page: number; scale: number }) => void;
  onProgressChange?: (page: number, totalPages: number) => void;
  onQuoteToNote?: (payload: PdfPassageActionPayload) => void;
  onAskCompanion?: (payload: PdfPassageActionPayload) => void;
}

export function PDFViewer({
  filePath,
  attachmentId,
  entryId,
  activeCollectionId,
  entryKey,
  attachmentKey,
  infoPaneOpen: infoPaneOpenProp,
  onToggleInfoPane,
  initialPage,
  pageRequestId,
  anchorRequest,
  onViewStateChange,
  onProgressChange,
  onQuoteToNote,
  onAskCompanion,
}: PDFViewerProps) {
  const [pdfUrl, setPdfUrl] = useState<string>("");
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const pdfDocRef = useRef<PDFDocumentProxy | null>(null);
  const [toolMode, setToolMode] = useState<ToolMode>(null);
  const [markupOpen, setMarkupOpen] = useState(false);
  const [leftPanelTab, setLeftPanelTab] = useState<"thumbnails" | "outline" | "annotations">("thumbnails");

  const containerRef = useRef<HTMLDivElement>(null);
  const pdfHighlighterUtilsRef = useRef<PdfHighlighterUtils | null>(null);

  const { infoPaneOpen: globalInfoPaneOpen, libraryLayout } = useUIStore();
  const infoPaneOpen = infoPaneOpenProp ?? globalInfoPaneOpen;
  const toggleInfoPane = onToggleInfoPane ?? (() => {});

  const [pdfLeftPanelOpen, setPdfLeftPanelOpen] = useState(false);
  const togglePdfLeftPanel = useCallback(() => setPdfLeftPanelOpen((prev) => !prev), []);

  const handleOpenAnnotationsPanel = useCallback(() => {
    setLeftPanelTab("annotations");
    setPdfLeftPanelOpen((prev) => (prev && leftPanelTab === "annotations" ? false : true));
  }, [leftPanelTab]);

  const handleToggleMarkup = useCallback(() => {
    setMarkupOpen((prev) => {
      if (prev) {
        setToolMode(null);
      }
      return !prev;
    });
  }, []);

  const handleToolModeChange = useCallback((nextTool: ToolMode) => {
    if (nextTool) setMarkupOpen(true);
    setToolMode(nextTool);
  }, []);

  const annotations = usePDFAnnotations({ attachmentId, toolMode });
  const navigation = usePDFNavigation({
    filePath,
    initialPage,
    pageRequestId,
    pdfHighlighterUtilsRef,
    containerRef,
    onToggleMarkup: handleToggleMarkup,
    onViewStateChange,
  });

  // Text selection is active by default whenever a specialized markup tool is not selected.
  const isTextSelectionMode = toolMode === null;

  const { selectionRects, isSelecting } = usePDFTextSelection({
    containerRef,
    isTextSelectionMode,
    highlights: annotations.highlights,
  });

  const citations = usePDFCitations({
    entryId,
    pdfDocument: pdfDoc,
    containerRef,
    currentPage: navigation.currentPage,
    scale: navigation.scale,
    toolMode,
    isSelecting,
    goToPage: navigation.goToPage,
  });

  const handleOpenCitationInWren = useCallback(
    (matchedEntryId: number, title: string, openInSplit?: boolean) => {
      const tabStore = useTabStore.getState();
      if (openInSplit && !tabStore.splitEnabled) {
        tabStore.enableSplit();
      }
      tabStore.openTab({
        type: "entry",
        entryId: String(matchedEntryId),
        title,
        pane: openInSplit ? "right" : undefined,
      });
      citations.closePopover();
    },
    [citations],
  );

  const handleImportCitationReference = useCallback(
    async (referenceId: number, collectionId?: number | null) => {
      const result = await citations.handleImportReference(referenceId, collectionId);
      const lib = useLibraryStore.getState();
      lib.invalidateEntry();
      void lib.refreshLibrary();
      return result;
    },
    [citations],
  );

  const handleJumpToReferences = useCallback(() => {
    if (citations.referencesStartPage) {
      citations.jumpToReferencePage(citations.referencesStartPage, navigation.currentPage);
    }
  }, [citations, navigation.currentPage]);

  const viewStateCallbackRef = useRef(onViewStateChange);
  viewStateCallbackRef.current = onViewStateChange;
  useEffect(() => {
    return () => {
      viewStateCallbackRef.current?.(navigation.viewStateRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Report reading progress changes (page / totalPages) to parent once viewer is ready
  useEffect(() => {
    if (navigation.viewerReady && navigation.totalPages > 0 && navigation.currentPage > 0) {
      onProgressChange?.(navigation.currentPage, navigation.totalPages);
    }
  }, [navigation.viewerReady, navigation.currentPage, navigation.totalPages, onProgressChange]);

  // Handle exact highlight/page jump requests from Notebook quote anchors
  const lastAnchorRequestRef = useRef<number | null>(null);
  useEffect(() => {
    if (!navigation.viewerReady || !anchorRequest) return;
    if (lastAnchorRequestRef.current === anchorRequest.requestId) return;

    const { annotationKey, page } = anchorRequest;
    if (annotationKey) {
      if (!annotations.annotationsLoaded) return;
      const targetHighlight = annotations.highlights.find(
        (h) => h.dbKey === annotationKey || h.id === annotationKey,
      );
      if (targetHighlight && pdfHighlighterUtilsRef.current) {
        try {
          pdfHighlighterUtilsRef.current.scrollToHighlight(targetHighlight);
          lastAnchorRequestRef.current = anchorRequest.requestId;
          return;
        } catch {
          // Fall back to page navigation if page view is not initialized yet
        }
      }
    }

    if (page && page > 0) {
      lastAnchorRequestRef.current = anchorRequest.requestId;
      navigation.goToPage(page);
    }
  }, [anchorRequest, annotations.annotationsLoaded, annotations.highlights, navigation.viewerReady, navigation.goToPage]);

  useEffect(() => {
    navigation.resetOnUrlChange();
  }, [pdfUrl, navigation.resetOnUrlChange]);

  useEffect(() => {
    if (toolMode !== "drawing") return;
    const handleMouseUp = () => {
      setTimeout(() => {
        const doneButton = document.querySelector(".DrawingCanvas__doneButton") as HTMLButtonElement;
        if (doneButton) doneButton.click();
      }, 100);
    };
    document.addEventListener("mouseup", handleMouseUp);
    return () => document.removeEventListener("mouseup", handleMouseUp);
  }, [toolMode]);

  useEffect(() => {
    if (filePath) setPdfUrl(convertFileSrc(filePath));
  }, [filePath]);

  const handleHighlightSelection = useCallback(
    async (selection: PdfSelection, color: string, comment?: string) => {
      const created = await annotations.createHighlightFromSelection(selection, { color, comment });
      if (!created) toast.error("Could not save the highlight.");
    },
    [annotations],
  );

  const handleQuoteSelectionToNote = useCallback(
    async (selection: PdfSelection, color: string) => {
      const text = (selection.content?.text ?? "").trim();
      const page = selection.position.boundingRect.pageNumber;
      const created = await annotations.createHighlightFromSelection(selection, { color });
      if (!created) {
        toast.error("Could not save the quote highlight.");
        return;
      }
      if (text && onQuoteToNote) {
        onQuoteToNote({
          text,
          page,
          annotationKey: created.dbKey,
        });
      }
    },
    [annotations, onQuoteToNote],
  );

  const handleAnnotationClick = useCallback(
    (id: string, page: number) => {
      const target = annotations.highlights.find((h) => h.id === id);
      if (target && pdfHighlighterUtilsRef.current) {
        try {
          pdfHighlighterUtilsRef.current.scrollToHighlight(target);
          return;
        } catch {
          // Fall back to page navigation
        }
      }
      navigation.goToPage(page);
    },
    [annotations.highlights, navigation],
  );

  if (!pdfUrl) {
    return (
      <div className="flex items-center justify-center h-full w-full">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-tool-mode={toolMode ?? "none"}
      data-selecting={isSelecting ? "true" : "false"}
      className="pdf-viewer-container flex h-full flex-col bg-muted/30 overflow-hidden"
    >
      <PDFToolbar
        scale={navigation.displayScale}
        onZoomIn={navigation.zoomIn}
        onZoomOut={navigation.zoomOut}
        onFitWidth={navigation.fitWidth}
        onFitPage={navigation.fitPage}
        onScaleChange={navigation.handleScaleChange}
        highlightColor={annotations.highlightColor}
        onColorChange={annotations.setHighlightColor}
        areaHighlightColor={annotations.areaHighlightColor}
        onAreaColorChange={annotations.setAreaHighlightColor}
        currentPage={navigation.currentPage}
        totalPages={navigation.totalPages}
        onPageChange={navigation.goToPage}
        onPrevPage={navigation.prevPage}
        onNextPage={navigation.nextPage}
        toolMode={toolMode}
        onToolModeChange={handleToolModeChange}
        markupOpen={markupOpen}
        onToggleMarkup={handleToggleMarkup}
        drawingColor={annotations.drawingColor}
        onDrawingColorChange={annotations.setDrawingColor}
        shapeColor={annotations.shapeColor}
        onShapeColorChange={annotations.setShapeColor}
        annotationCount={annotations.highlights.length}
        onOpenAnnotationsPanel={handleOpenAnnotationsPanel}
        referenceCount={citations.references.length}
        onJumpToReferences={citations.referencesStartPage ? handleJumpToReferences : undefined}
        leftPanelOpen={pdfLeftPanelOpen}
        onToggleLeftPanel={togglePdfLeftPanel}
        infoPaneOpen={infoPaneOpen}
        onToggleInfoPane={toggleInfoPane}
        isStackedLayout={libraryLayout === "stacked"}
        onSearch={navigation.handleSearch}
        onSearchNext={navigation.handleSearchNext}
        onSearchPrev={navigation.handleSearchPrev}
        onSearchClear={navigation.handleSearchClear}
        searchMatchCount={navigation.searchMatchCount}
        searchCurrentMatch={navigation.searchCurrentMatch}
        isFullscreen={navigation.isFullscreen}
        onToggleFullscreen={navigation.toggleFullscreen}
        onPrint={navigation.handlePrint}
      />

      <div className="relative flex-1 overflow-hidden flex h-full">
        <PdfLoader document={pdfUrl}>
          {(pdfDocument) => {
            if (pdfDocument.numPages !== navigation.totalPages) {
              queueMicrotask(() => navigation.setTotalPages(pdfDocument.numPages));
            }
            if (pdfDocRef.current !== pdfDocument) {
              pdfDocRef.current = pdfDocument;
              queueMicrotask(() => setPdfDoc(pdfDocument));
            }

            return (
              <div className="flex h-full w-full">
                {pdfLeftPanelOpen && (
                  <PDFLeftPanel
                    leftPanelTab={leftPanelTab}
                    setLeftPanelTab={setLeftPanelTab}
                    annotations={annotations.highlights}
                    onAnnotationClick={handleAnnotationClick}
                    onQuoteToNote={onQuoteToNote}
                    onAskCompanion={onAskCompanion}
                    onDelete={annotations.handleDelete}
                    pdfDocument={pdfDocument}
                    goToPage={navigation.goToPage}
                    currentPage={navigation.currentPage}
                    pdfHighlighterUtils={pdfHighlighterUtilsRef.current}
                    togglePdfLeftPanel={togglePdfLeftPanel}
                    entryKey={entryKey}
                    attachmentKey={attachmentKey}
                  />
                )}

                <div className="flex-1 relative overflow-hidden">
                  <PdfHighlighter
                    pdfDocument={pdfDocument}
                    pdfScaleValue={navigation.scale}
                    highlights={annotations.highlights}
                    theme={{ mode: navigation.darkMode ? "dark" : "light" }}
                    utilsRef={navigation.onUtilsRef}
                    textSelectionColor={
                      isTextSelectionMode ? "hsl(var(--primary) / 0.25)" : undefined
                    }
                    selectionTip={
                      isTextSelectionMode ? (
                        <SelectionActionPill
                          activeColor={annotations.highlightColor}
                          onSelectColor={annotations.setHighlightColor}
                          onHighlight={handleHighlightSelection}
                          onQuoteToNote={onQuoteToNote ? handleQuoteSelectionToNote : undefined}
                          onAskCompanion={onAskCompanion}
                        />
                      ) : undefined
                    }
                    onSelection={toolMode === "area" ? annotations.handleSelection : undefined}
                    enableAreaSelection={() => toolMode === "area"}
                    areaSelectionMode={toolMode === "area"}
                    enableFreetextCreation={() => toolMode === "freetext"}
                    onFreetextClick={annotations.handleFreetextClick}
                    enableDrawingMode={toolMode === "drawing"}
                    onDrawingComplete={annotations.handleDrawingComplete}
                    onDrawingCancel={() => setToolMode(null)}
                    drawingStrokeColor={annotations.drawingColor}
                    drawingStrokeWidth={3}
                    enableShapeMode={toolMode === "rectangle" ? "rectangle" : null}
                    onShapeComplete={annotations.handleShapeComplete}
                    onShapeCancel={() => setToolMode(null)}
                    shapeStrokeColor={annotations.shapeColor}
                    shapeStrokeWidth={2}
                    style={{ height: "100%" }}
                  >
                    <HighlightRenderer
                      onColorChange={annotations.handleColorChange}
                      onCommentChange={annotations.handleCommentChange}
                      onQuoteToNote={onQuoteToNote}
                      onAskCompanion={onAskCompanion}
                      onDelete={annotations.handleDelete}
                      onEdit={annotations.handleEdit}
                      isEditable={true}
                      showTipEnabled={true}
                      selectionRects={selectionRects}
                    />
                  </PdfHighlighter>
                </div>
              </div>
            );
          }}
        </PdfLoader>

        {citations.activeCluster && (
          <CitationPopover
            cluster={citations.activeCluster}
            enrichingIds={citations.enrichingIds}
            referencesStartPage={citations.referencesStartPage}
            activeCollectionId={activeCollectionId}
            onSelectIndex={citations.setActiveClusterIndex}
            onClose={citations.closePopover}
            onOpenInWren={handleOpenCitationInWren}
            onImportReference={handleImportCitationReference}
            onSeeInReferences={citations.jumpToReferencePage}
          />
        )}

        {citations.returnPage !== null && (
          <div
            role="status"
            className="pointer-events-auto absolute bottom-4 left-1/2 z-40 -translate-x-1/2 flex items-center gap-1 rounded-full border border-border bg-popover/95 px-1.5 py-1 text-xs shadow-md backdrop-blur-sm"
          >
            <button
              type="button"
              onClick={citations.returnToReadingSpot}
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium text-foreground hover:bg-muted transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-primary" />
              <span className="font-mono tabular-nums">
                Return to p. {citations.returnPage}
              </span>
            </button>
            <button
              type="button"
              onClick={citations.dismissReturnPage}
              aria-label="Dismiss return breadcrumb"
              className="rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default PDFViewer;
