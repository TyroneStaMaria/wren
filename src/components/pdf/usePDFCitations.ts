import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  getEntryReferences,
  extractEntryReferences,
  enrichReference,
  importReferenceToLibrary,
  type EntryReference,
  type ImportReferenceResult,
  type PageTextInput,
} from "@/services/tauri/references";
import {
  detectCitationsInText,
  resolveCitationCluster,
  type ResolvedCitationItem,
} from "./citationParser";
import type { ToolMode } from "./pdfAnnotationUtils";

export interface CitationAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ActiveCitationCluster {
  items: ResolvedCitationItem[];
  activeIndex: number;
  anchorRect: CitationAnchorRect;
  sourcePage: number;
}

interface UsePDFCitationsArgs {
  entryId?: number;
  pdfDocument: PDFDocumentProxy | null;
  containerRef: React.RefObject<HTMLDivElement | null>;
  currentPage: number;
  scale?: number | string;
  toolMode: ToolMode;
  isSelecting: boolean;
  goToPage: (page: number) => void;
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

function buildTextSegments(textLayer: HTMLElement): { fullText: string; segments: TextSegment[] } {
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let fullText = "";
  let node: Node | null;

  while ((node = walker.nextNode())) {
    const textNode = node as Text;
    const value = textNode.nodeValue ?? "";
    if (!value) continue;
    // Separate adjacent span text nodes with a single space if neither has whitespace at the boundary
    if (
      fullText.length > 0 &&
      !/\s$/.test(fullText) &&
      !/^\s/.test(value) &&
      !/^[,.;:\])}]/.test(value) &&
      !/[[({]$/.test(fullText)
    ) {
      fullText += " ";
    }
    const start = fullText.length;
    fullText += value;
    segments.push({ node: textNode, start, end: fullText.length });
  }

  return { fullText, segments };
}

function getRectsForRange(
  segments: TextSegment[],
  start: number,
  end: number,
): DOMRect[] {
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;

  for (const seg of segments) {
    if (!startNode && start >= seg.start && start < seg.end) {
      startNode = seg.node;
      startOffset = start - seg.start;
    }
    if (end > seg.start && end <= seg.end) {
      endNode = seg.node;
      endOffset = end - seg.start;
      break;
    }
  }

  if (!startNode || !endNode) return [];

  try {
    const range = document.createRange();
    range.setStart(startNode, Math.max(0, Math.min(startOffset, startNode.length)));
    range.setEnd(endNode, Math.max(0, Math.min(endOffset, endNode.length)));
    return Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
  } catch {
    return [];
  }
}

async function extractTextPagesFromPdfJs(
  pdfDocument: PDFDocumentProxy,
): Promise<PageTextInput[]> {
  const numPages = pdfDocument.numPages;
  // Scan from the back half (or all pages if <= 25 pages) to keep extraction fast
  const startPage = numPages > 25 ? Math.max(1, Math.floor(numPages * 0.45)) : 1;
  const pages: PageTextInput[] = [];

  for (let p = startPage; p <= numPages; p++) {
    try {
      const page = await pdfDocument.getPage(p);
      const content = await page.getTextContent();
      let pageText = "";
      for (const item of content.items) {
        if ("str" in item) {
          pageText += item.str;
          if (item.hasEOL) {
            pageText += "\n";
          } else if (item.str && !item.str.endsWith(" ")) {
            pageText += " ";
          }
        }
      }
      if (pageText.trim()) {
        pages.push({ pageNumber: p, text: pageText });
      }
    } catch {
      // Skip pages that fail text extraction
    }
  }

  return pages;
}

export function usePDFCitations({
  entryId,
  pdfDocument,
  containerRef,
  currentPage,
  scale,
  toolMode,
  isSelecting,
  goToPage,
}: UsePDFCitationsArgs) {
  const [references, setReferences] = useState<EntryReference[]>([]);
  const [activeCluster, setActiveCluster] = useState<ActiveCitationCluster | null>(null);
  const [enrichingIds, setEnrichingIds] = useState<Set<number>>(() => new Set());
  const [returnPage, setReturnPage] = useState<number | null>(null);

  const attemptedEnrichRef = useRef<Set<number>>(new Set());
  const returnScrollRef = useRef<{ scrollTop: number; scrollLeft: number; scale: typeof scale } | null>(null);
  const referencesRef = useRef<EntryReference[]>([]);
  referencesRef.current = references;
  const currentPageRef = useRef<number>(currentPage);
  currentPageRef.current = currentPage;
  const toolModeRef = useRef<ToolMode>(toolMode);
  toolModeRef.current = toolMode;
  const isSelectingRef = useRef<boolean>(isSelecting);
  isSelectingRef.current = isSelecting;

  const referencesStartPage = useMemo(() => {
    let minPage: number | null = null;
    for (const ref of references) {
      if (ref.pageNumber && ref.pageNumber > 0) {
        if (minPage === null || ref.pageNumber < minPage) {
          minPage = ref.pageNumber;
        }
      }
    }
    return minPage;
  }, [references]);

  const referencesStartPageRef = useRef<number | null>(null);
  referencesStartPageRef.current = referencesStartPage;

  useEffect(() => {
    setReferences([]);
    attemptedEnrichRef.current.clear();
    returnScrollRef.current = null;
    setActiveCluster(null);
    setReturnPage(null);
    if (!entryId || !pdfDocument) return;

    let cancelled = false;
    async function load(id: number, document: PDFDocumentProxy) {
      try {
        let refs = await getEntryReferences(id);
        if (cancelled) return;
        if (refs.length === 0) {
          refs = await extractEntryReferences(id);
        }
        if (cancelled) return;
        if (refs.length === 0) {
          const pages = await extractTextPagesFromPdfJs(document);
          if (cancelled) return;
          if (pages.length > 0) refs = await extractEntryReferences(id, pages);
        }
        if (!cancelled) setReferences(refs);
      } catch (err) {
        console.warn("Failed to load entry references:", err);
      }
    }

    void load(entryId, pdfDocument);
    return () => {
      cancelled = true;
    };
  }, [entryId, pdfDocument]);

  const triggerEnrichIfNeeded = useCallback(async (ref: EntryReference | null) => {
    if (!ref) return;
    if (ref.enrichedAt && (ref.abstract || ref.doi)) return;
    if (attemptedEnrichRef.current.has(ref.id)) return;

    attemptedEnrichRef.current.add(ref.id);
    setEnrichingIds((prev) => {
      const next = new Set(prev);
      next.add(ref.id);
      return next;
    });

    try {
      const updated = await enrichReference(ref.id);
      setReferences((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      setActiveCluster((prev) => {
        if (!prev) return prev;
        const hasTarget = prev.items.some((i) => i.reference?.id === updated.id);
        if (!hasTarget) return prev;
        return {
          ...prev,
          items: prev.items.map((item) =>
            item.reference?.id === updated.id ? { ...item, reference: updated } : item,
          ),
        };
      });
    } catch (err) {
      console.warn(`Failed to enrich reference ${ref.id}:`, err);
    } finally {
      setEnrichingIds((prev) => {
        const next = new Set(prev);
        next.delete(ref.id);
        return next;
      });
    }
  }, []);

  // Automatically lazily enrich the currently focused reference in the popover
  useEffect(() => {
    if (!activeCluster) return;
    const item = activeCluster.items[activeCluster.activeIndex];
    if (item?.reference) {
      void triggerEnrichIfNeeded(item.reference);
    }
  }, [activeCluster, triggerEnrichIfNeeded]);

  const openCluster = useCallback(
    (items: ResolvedCitationItem[], rect: DOMRect, sourcePage: number) => {
      const currentItems = items.map((item) => {
        const current = referencesRef.current.find((ref) => ref.id === item.reference?.id);
        return current ? { ...item, reference: current } : item;
      });
      // Focus the first item that resolved to an EntryReference
      const firstResolvedIdx = Math.max(
        0,
        currentItems.findIndex((i) => i.reference !== null),
      );
      setActiveCluster({
        items: currentItems,
        activeIndex: firstResolvedIdx,
        anchorRect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        },
        sourcePage,
      });
    },
    [],
  );

  const closePopover = useCallback(() => {
    setActiveCluster(null);
  }, []);

  const setActiveClusterIndex = useCallback((index: number) => {
    setActiveCluster((prev) => {
      if (!prev) return prev;
      const clamped = Math.max(0, Math.min(index, prev.items.length - 1));
      return { ...prev, activeIndex: clamped };
    });
  }, []);

  const jumpToReferencePage = useCallback(
    (targetPage: number, fromPage?: number) => {
      const origin = fromPage ?? currentPageRef.current;
      if (origin && origin > 0 && origin !== targetPage) {
        const scroll = containerRef.current?.querySelector<HTMLElement>(".PdfHighlighter");
        returnScrollRef.current = scroll
          ? { scrollTop: scroll.scrollTop, scrollLeft: scroll.scrollLeft, scale }
          : null;
        setReturnPage(origin);
      }
      setActiveCluster(null);
      goToPage(targetPage);
    },
    [containerRef, goToPage, scale],
  );

  const returnToReadingSpot = useCallback(() => {
    if (returnPage && returnPage > 0) {
      const position = returnScrollRef.current;
      returnScrollRef.current = null;
      setReturnPage(null);
      goToPage(returnPage);
      if (position && position.scale === scale) {
        const scroll = containerRef.current?.querySelector<HTMLElement>(".PdfHighlighter");
        scroll?.scrollTo(position.scrollLeft, position.scrollTop);
      }
    }
  }, [returnPage, containerRef, goToPage, scale]);

  const dismissReturnPage = useCallback(() => {
    returnScrollRef.current = null;
    setReturnPage(null);
  }, []);

  const handleImportReference = useCallback(
    async (
      referenceId: number,
      collectionId?: number | null,
    ): Promise<ImportReferenceResult> => {
      const result = await importReferenceToLibrary(referenceId, collectionId);
      setReferences((prev) =>
        prev.map((r) => (r.id === result.reference.id ? result.reference : r)),
      );
      setActiveCluster((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          items: prev.items.map((item) =>
            item.reference?.id === result.reference.id
              ? { ...item, reference: result.reference }
              : item,
          ),
        };
      });
      return result;
    },
    [],
  );

  // Render subtle clickable citation overlays on visible PDF pages
  useEffect(() => {
    const container = containerRef.current;
    if (!container || references.length === 0) return;

    let rafId: number | null = null;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const decoratePages = () => {
      const refs = referencesRef.current;
      if (refs.length === 0) return;
      const refStart = referencesStartPageRef.current;

      const pages = container.querySelectorAll<HTMLElement>(".page[data-page-number]");
      pages.forEach((pageEl) => {
        const pageNum = Number(pageEl.dataset.pageNumber);
        if (!pageNum) return;

        // Skip reference pages themselves so bibliography labels aren't underlined as citations
        if (refStart !== null && pageNum >= refStart) {
          const existing = pageEl.querySelector(".wren-citation-layer");
          if (existing) existing.remove();
          return;
        }

        const textLayer = pageEl.querySelector<HTMLElement>(".textLayer");
        if (!textLayer || textLayer.childElementCount === 0) return;

        const pageRect = pageEl.getBoundingClientRect();
        if (pageRect.width === 0 || pageRect.height === 0) return;

        // Avoid redundant work if textLayer + scale + ref count haven't changed
        const sig = `${refs.length}:${Math.round(pageRect.width)}x${Math.round(pageRect.height)}:${textLayer.childElementCount}`;
        const existingLayer = pageEl.querySelector<HTMLElement>(".wren-citation-layer");
        if (existingLayer && existingLayer.dataset.sig === sig) {
          return;
        }

        const { fullText, segments } = buildTextSegments(textLayer);
        if (!fullText) return;

        const detected = detectCitationsInText(fullText);
        const resolved = detected
          .map((m) => resolveCitationCluster(m, refs))
          .filter((c): c is NonNullable<typeof c> => c !== null);

        if (resolved.length === 0) {
          if (existingLayer) existingLayer.remove();
          return;
        }

        const layer = existingLayer ?? document.createElement("div");
        layer.className = "wren-citation-layer";
        layer.dataset.sig = sig;
        layer.innerHTML = "";

        for (const cluster of resolved) {
          const rects = getRectsForRange(segments, cluster.start, cluster.end);
          for (const rect of rects) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "wren-citation-hit";
            btn.setAttribute("aria-label", `Inspect citation ${cluster.raw}`);
            btn.title =
              cluster.items.length === 1 && cluster.items[0].reference?.title
                ? cluster.items[0].reference.title
                : `Inspect ${cluster.items.length} references (${cluster.raw})`;
            btn.style.left = `${rect.left - pageRect.left}px`;
            btn.style.top = `${rect.top - pageRect.top}px`;
            btn.style.width = `${rect.width}px`;
            btn.style.height = `${rect.height}px`;

            btn.addEventListener("click", (ev) => {
              if (toolModeRef.current !== null || isSelectingRef.current) return;
              const sel = window.getSelection();
              if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
              ev.preventDefault();
              ev.stopPropagation();
              openCluster(cluster.items, btn.getBoundingClientRect(), pageNum);
            });

            layer.appendChild(btn);
          }
        }

        if (!existingLayer) {
          pageEl.appendChild(layer);
        }
      });
    };

    const scheduleDecorate = () => {
      if (timerId) clearTimeout(timerId);
      timerId = setTimeout(() => {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(decoratePages);
      }, 120);
    };

    scheduleDecorate();

    const observer = new MutationObserver(scheduleDecorate);
    observer.observe(container, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      if (timerId) clearTimeout(timerId);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [containerRef, references, scale, currentPage, openCluster]);

  // Let the PDF text layer receive pointer events so a drag can start on a citation.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || references.length === 0) return;

    const handleCitationClick = (ev: MouseEvent) => {
      if (toolModeRef.current !== null || isSelectingRef.current) return;
      if (!(ev.target instanceof Element)) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim()) return;

      const pageEl = ev.target.closest<HTMLElement>(".page[data-page-number]");
      if (!pageEl) return;
      const anchor = ev.target.closest<HTMLAnchorElement>(".annotationLayer a");
      if (/^https?:\/\//i.test(anchor?.getAttribute("href") ?? "")) return;

      if (ev.detail > 0) {
        const buttons = pageEl.querySelectorAll<HTMLButtonElement>(".wren-citation-hit");
        for (const button of buttons) {
          const { left, top, right, bottom } = button.getBoundingClientRect();
          if (ev.clientX < left || ev.clientX > right || ev.clientY < top || ev.clientY > bottom) {
            continue;
          }
          ev.preventDefault();
          ev.stopPropagation();
          button.click();
          return;
        }
      }

      // Intercept native internal links that have no text-layer citation hit.
      if (!anchor) return;
      const pageNum = Number(pageEl.dataset.pageNumber ?? currentPageRef.current);
      const refStart = referencesStartPageRef.current;
      if (refStart !== null && pageNum >= refStart) return;

      // Find text layer text overlapping this link annotation
      const linkRect = anchor.getBoundingClientRect();
      const textLayer = pageEl.querySelector<HTMLElement>(".textLayer");
      let linkText = anchor.textContent?.trim() ?? "";

      if (!linkText && textLayer) {
        const overlapping: string[] = [];
        textLayer.querySelectorAll("span").forEach((span) => {
          const r = span.getBoundingClientRect();
          const intersects =
            r.left < linkRect.right + 2 &&
            r.right > linkRect.left - 2 &&
            r.top < linkRect.bottom + 2 &&
            r.bottom > linkRect.top - 2;
          if (intersects && span.textContent) {
            overlapping.push(span.textContent.trim());
          }
        });
        linkText = overlapping.join(" ");
      }

      if (!linkText) return;

      const refs = referencesRef.current;
      // Try exact citation detection first, then bare number (common in LaTeX hyperref links like "50")
      const candidateText = /^\d{1,4}$/.test(linkText) ? `[${linkText}]` : linkText;
      const detected = detectCitationsInText(candidateText);
      for (const match of detected) {
        const resolved = resolveCitationCluster(match, refs);
        if (resolved) {
          ev.preventDefault();
          ev.stopPropagation();
          openCluster(resolved.items, linkRect, pageNum);
          return;
        }
      }
    };

    container.addEventListener("click", handleCitationClick, true);
    return () => container.removeEventListener("click", handleCitationClick, true);
  }, [containerRef, references.length, openCluster]);

  return {
    references,
    referencesStartPage,
    activeCluster,
    enrichingIds,
    returnPage,
    closePopover,
    setActiveClusterIndex,
    jumpToReferencePage,
    returnToReadingSpot,
    dismissReturnPage,
    handleImportReference,
  };
}
