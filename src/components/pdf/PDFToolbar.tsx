import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Pencil,
  Printer,
  PanelRightClose,
  PanelRight,
  Highlighter,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ZoomControls } from "./ZoomControls";
import { PageNavigation } from "./PageNavigation";
import { SearchPopover, type SearchOptions } from "./SearchPopover";
import { EditToolbar } from "./EditToolbar";
import { SCHOLARLY_HIGHLIGHT_COLORS, type ToolMode } from "./pdfAnnotationUtils";

export type { SearchOptions };

interface PDFToolbarProps {
  scale: number | string;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  onScaleChange: (scale: number) => void;
  highlightColor: string;
  onColorChange: (color: string) => void;
  areaHighlightColor: string;
  onAreaColorChange: (color: string) => void;
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPrevPage: () => void;
  onNextPage: () => void;
  toolMode: ToolMode;
  onToolModeChange: (mode: ToolMode) => void;
  markupOpen?: boolean;
  onToggleMarkup?: () => void;
  /** @deprecated Kept optional for EPUBViewer compatibility */
  mode?: "pan" | "edit";
  /** @deprecated Kept optional for EPUBViewer compatibility */
  onModeChange?: (mode: "pan" | "edit") => void;
  drawingColor: string;
  onDrawingColorChange: (color: string) => void;
  shapeColor: string;
  onShapeColorChange: (color: string) => void;
  annotationCount?: number;
  onOpenAnnotationsPanel?: () => void;
  referenceCount?: number;
  onJumpToReferences?: () => void;
  leftPanelOpen: boolean;
  onToggleLeftPanel: () => void;
  infoPaneOpen: boolean;
  onToggleInfoPane: () => void;
  isStackedLayout: boolean;
  onSearch?: (query: string, options: SearchOptions) => void;
  onSearchNext?: () => void;
  onSearchPrev?: () => void;
  onSearchClear?: () => void;
  searchMatchCount?: number;
  searchCurrentMatch?: number;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  hideMarkup?: boolean;
  /** @deprecated Alias for hideMarkup, kept for EPUBViewer compatibility */
  hideEditMode?: boolean;
  onPrint?: () => void;
}

export function PDFToolbar({
  scale,
  onZoomIn,
  onZoomOut,
  onFitWidth,
  onFitPage,
  onScaleChange,
  highlightColor,
  onColorChange,
  areaHighlightColor,
  onAreaColorChange,
  currentPage,
  totalPages,
  onPageChange,
  onPrevPage,
  onNextPage,
  toolMode,
  onToolModeChange,
  markupOpen = false,
  onToggleMarkup,
  drawingColor,
  onDrawingColorChange,
  shapeColor,
  onShapeColorChange,
  annotationCount = 0,
  onOpenAnnotationsPanel,
  referenceCount = 0,
  onJumpToReferences,
  leftPanelOpen,
  onToggleLeftPanel,
  infoPaneOpen,
  onToggleInfoPane,
  isStackedLayout,
  onSearch,
  onSearchNext,
  onSearchPrev,
  onSearchClear,
  searchMatchCount = 0,
  searchCurrentMatch = 0,
  isFullscreen = false,
  onToggleFullscreen,
  hideMarkup = false,
  hideEditMode = false,
  onPrint,
}: PDFToolbarProps) {
  const effectiveHideMarkup = hideMarkup || hideEditMode;
  const scalePercent = typeof scale === "number" ? Math.round(scale * 100) : 100;
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [isCompact, setIsCompact] = useState(false);

  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setIsCompact(entry.contentRect.width < 620);
      }
    });
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);

  return (
    <TooltipProvider delayDuration={300}>
      <div
        ref={toolbarRef}
        className="flex flex-col border-b bg-background/95 backdrop-blur-sm supports-backdrop-filter:bg-background/70"
      >
        <div className="flex h-8 items-center justify-between gap-2 px-2.5 overflow-hidden min-w-0">
          <ZoomControls
            scalePercent={scalePercent}
            isCompact={isCompact}
            onZoomIn={onZoomIn}
            onZoomOut={onZoomOut}
            onFitWidth={onFitWidth}
            onFitPage={onFitPage}
            onScaleChange={onScaleChange}
            leftPanelOpen={leftPanelOpen}
            onToggleLeftPanel={onToggleLeftPanel}
            isFullscreen={isFullscreen}
            onToggleFullscreen={onToggleFullscreen}
          />

          <PageNavigation
            currentPage={currentPage}
            totalPages={totalPages}
            isCompact={isCompact}
            onPageChange={onPageChange}
            onPrevPage={onPrevPage}
            onNextPage={onNextPage}
          />

          <div className="flex items-center gap-0.5 min-w-0">
            {!isCompact && (
              <div
                className="mr-1 flex items-center gap-1 rounded-full border border-border/60 bg-muted/40 px-1.5 py-0.5"
                role="group"
                aria-label="Highlight color"
              >
                {SCHOLARLY_HIGHLIGHT_COLORS.map((swatch) => (
                  <Tooltip key={swatch.value}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        className={cn(
                          "h-3.5 w-3.5 rounded-full border transition-transform hover:scale-110",
                          highlightColor === swatch.value
                            ? "border-foreground ring-1 ring-foreground/30"
                            : "border-black/15",
                        )}
                        style={{ backgroundColor: swatch.value }}
                        onClick={() => onColorChange(swatch.value)}
                        aria-label={`Set highlight color to ${swatch.name}`}
                      />
                    </TooltipTrigger>
                    <TooltipContent>{swatch.name}</TooltipContent>
                  </Tooltip>
                ))}
              </div>
            )}

            {onOpenAnnotationsPanel && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-1.5 font-mono text-[11px] tabular-nums text-muted-foreground hover:text-foreground"
                    onClick={onOpenAnnotationsPanel}
                    aria-label={`Show annotations (${annotationCount})`}
                  >
                    <Highlighter className="h-3.5 w-3.5" />
                    <span>{annotationCount}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Show highlights and notes</TooltipContent>
              </Tooltip>
            )}

            {referenceCount > 0 && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 gap-1 px-1.5 font-mono text-[11px] tabular-nums text-muted-foreground hover:text-foreground"
                    onClick={onJumpToReferences}
                    disabled={!onJumpToReferences}
                    aria-label={`Jump to references (${referenceCount})`}
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>{referenceCount}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {onJumpToReferences
                    ? `Jump to References (${referenceCount})`
                    : `${referenceCount} extracted references`}
                </TooltipContent>
              </Tooltip>
            )}

            <SearchPopover
              onSearch={onSearch}
              onSearchNext={onSearchNext}
              onSearchPrev={onSearchPrev}
              onSearchClear={onSearchClear}
              searchMatchCount={searchMatchCount}
              searchCurrentMatch={searchCurrentMatch}
              toolbarRef={toolbarRef}
            />

            {!isCompact && onPrint && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onPrint}>
                    <Printer className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Print ({"\u2318"}P)</TooltipContent>
              </Tooltip>
            )}

            {!effectiveHideMarkup && onToggleMarkup && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "h-6 gap-1 px-1.5 text-xs font-normal",
                      markupOpen && "bg-accent text-accent-foreground",
                    )}
                    onClick={onToggleMarkup}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    {!isCompact && <span>Markup</span>}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {markupOpen ? "Hide markup tools" : "Show markup tools"}
                </TooltipContent>
              </Tooltip>
            )}

            <div className="mx-1 h-3.5 w-px bg-border" />

            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onToggleInfoPane} aria-label={infoPaneOpen ? "Hide workbench" : "Show workbench"}>
                  {infoPaneOpen ? (
                    <PanelRightClose className={cn("h-3.5 w-3.5", isStackedLayout && "rotate-90")} />
                  ) : (
                    <PanelRight className={cn("h-3.5 w-3.5", isStackedLayout && "rotate-90")} />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {infoPaneOpen ? "Hide workbench" : "Show workbench"}
              </TooltipContent>
            </Tooltip>
          </div>
        </div>

        {!effectiveHideMarkup && markupOpen && (
          <EditToolbar
            toolMode={toolMode}
            onToolModeChange={onToolModeChange}
            areaHighlightColor={areaHighlightColor}
            onAreaColorChange={onAreaColorChange}
            drawingColor={drawingColor}
            onDrawingColorChange={onDrawingColorChange}
            shapeColor={shapeColor}
            onShapeColorChange={onShapeColorChange}
          />
        )}
      </div>
    </TooltipProvider>
  );
}
