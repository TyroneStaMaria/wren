import { useEffect, type MutableRefObject } from "react";
import type { PdfHighlighterUtils } from "@/components/pdf/pdfjs";

interface UsePDFInteractionsOptions {
  pdfHighlighterUtilsRef: MutableRefObject<PdfHighlighterUtils | null>;
  containerRef: MutableRefObject<HTMLDivElement | null>;
  viewerReady: boolean;
  zoomIn: () => void;
  zoomOut: () => void;
  fitWidth: () => void;
  fitPage: () => void;
  handlePrint: () => void;
  onToggleMarkup: () => void;
  filePath: string;
}

export function usePDFInteractions({
  pdfHighlighterUtilsRef,
  containerRef,
  viewerReady,
  zoomIn,
  zoomOut,
  fitWidth,
  fitPage,
  handlePrint,
  onToggleMarkup,
  filePath,
}: UsePDFInteractionsOptions) {
  // PDF-specific keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isMeta = e.metaKey || e.ctrlKey;

      const target = e.target as HTMLElement;
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
      ) {
        return;
      }

      if (isMeta && (e.key === "+" || e.key === "=")) {
        e.preventDefault();
        zoomIn();
        return;
      }

      if (isMeta && e.key === "-") {
        e.preventDefault();
        zoomOut();
        return;
      }

      if (isMeta && e.key === "0") {
        e.preventDefault();
        fitWidth();
        return;
      }

      if (isMeta && e.key === "p") {
        e.preventDefault();
        e.stopPropagation();
        handlePrint();
        return;
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [zoomIn, zoomOut, fitWidth, filePath, handlePrint]);

  // Listen for Command Palette events
  useEffect(() => {
    const events: [string, () => void][] = [
      ["wren:pdf-zoom-in", zoomIn],
      ["wren:pdf-zoom-out", zoomOut],
      ["wren:pdf-fit-width", fitWidth],
      ["wren:pdf-fit-page", fitPage],
      ["wren:pdf-toggle-edit", onToggleMarkup],
      ["wren:pdf-print", handlePrint],
    ];
    for (const [name, handler] of events) window.addEventListener(name, handler);
    return () => {
      for (const [name, handler] of events) window.removeEventListener(name, handler);
    };
  }, [zoomIn, zoomOut, fitWidth, fitPage, handlePrint, onToggleMarkup]);

  // CMD/Ctrl + scroll wheel zoom
  useEffect(() => {
    const viewer = pdfHighlighterUtilsRef.current?.getViewer();
    const container = (viewer?.container ||
      containerRef.current?.querySelector(".PdfHighlighter")) as HTMLElement | null;
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;

      e.preventDefault();
      e.stopPropagation();

      if (e.deltaY < 0) {
        zoomIn();
      } else if (e.deltaY > 0) {
        zoomOut();
      }
    };

    const options: AddEventListenerOptions = { passive: false, capture: true };
    container.addEventListener("wheel", handleWheel, options);
    return () => container.removeEventListener("wheel", handleWheel, options);
  }, [zoomIn, zoomOut, viewerReady, pdfHighlighterUtilsRef, containerRef]);
}
