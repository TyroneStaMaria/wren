import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Loader2,
  Plus,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { toast } from "@/stores/toastStore";
import { formatCitation } from "@/services/tauri/commands";
import type { EntryReference, ImportReferenceResult } from "@/services/tauri/references";
import {
  formatReferenceBibtex,
  formatReferenceCiteKey,
} from "./citationParser";
import type { ActiveCitationCluster } from "./usePDFCitations";

interface CitationPopoverProps {
  cluster: ActiveCitationCluster;
  enrichingIds: Set<number>;
  referencesStartPage: number | null;
  activeCollectionId?: number | null;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
  onOpenInWren: (entryId: number, title: string, openInSplit?: boolean) => void;
  onImportReference: (
    referenceId: number,
    collectionId?: number | null,
  ) => Promise<ImportReferenceResult>;
  onSeeInReferences: (targetPage: number, sourcePage: number) => void;
}

const POPOVER_WIDTH = 408;

function formatAuthorsLine(authors: string[]): string {
  if (authors.length === 0) return "";
  if (authors.length <= 3) return authors.join(", ");
  return `${authors.slice(0, 3).join(", ")} et al.`;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    document.body.removeChild(textarea);
  }
}

export function CitationPopover({
  cluster,
  enrichingIds,
  referencesStartPage,
  activeCollectionId,
  onSelectIndex,
  onClose,
  onOpenInWren,
  onImportReference,
  onSeeInReferences,
}: CitationPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [abstractExpanded, setAbstractExpanded] = useState(false);
  const [importing, setImporting] = useState(false);
  const [copiedKind, setCopiedKind] = useState<"bibtex" | "cite" | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number }>({
    left: cluster.anchorRect.left,
    top: cluster.anchorRect.bottom + 8,
  });

  const activeItem = cluster.items[cluster.activeIndex] ?? cluster.items[0];
  const ref: EntryReference | null = activeItem?.reference ?? null;
  const isEnriching = ref ? enrichingIds.has(ref.id) : false;

  // Reset expand/copy states when switching active citation in cluster
  useEffect(() => {
    setAbstractExpanded(false);
    setCopiedKind(null);
  }, [cluster.activeIndex, ref?.id]);

  // Smart viewport-clamped positioning (prefer below anchor, flip above if needed)
  useLayoutEffect(() => {
    const el = popoverRef.current;
    const width = el?.offsetWidth || POPOVER_WIDTH;
    const height = el?.offsetHeight || 280;
    const margin = 12;

    let left = cluster.anchorRect.left + cluster.anchorRect.width / 2 - width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));

    let top = cluster.anchorRect.bottom + 8;
    if (top + height > window.innerHeight - margin) {
      const aboveTop = cluster.anchorRect.top - height - 8;
      if (aboveTop >= margin) {
        top = aboveTop;
      } else {
        top = Math.max(margin, window.innerHeight - height - margin);
      }
    }

    setPosition({ left, top });
  }, [cluster.anchorRect, cluster.activeIndex, abstractExpanded, ref?.abstract, isEnriching]);

  // Dismiss on Escape or outside click; step cluster with Left/Right arrows
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft" && cluster.items.length > 1) {
        e.preventDefault();
        onSelectIndex((cluster.activeIndex - 1 + cluster.items.length) % cluster.items.length);
      } else if (e.key === "ArrowRight" && cluster.items.length > 1) {
        e.preventDefault();
        onSelectIndex((cluster.activeIndex + 1) % cluster.items.length);
      }
    };

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest(".wren-citation-hit")) return;
      onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, [cluster.activeIndex, cluster.items.length, onClose, onSelectIndex]);

  const handleCopyBibtex = async () => {
    if (!ref) return;
    try {
      const bibtex = ref.matchedEntryId
        ? await formatCitation(ref.matchedEntryId, "bibtex")
        : formatReferenceBibtex(ref);
      await copyText(bibtex);
      setCopiedKind("bibtex");
      toast.success("Copied BibTeX");
      setTimeout(() => setCopiedKind((prev) => (prev === "bibtex" ? null : prev)), 1800);
    } catch {
      const fallback = formatReferenceBibtex(ref);
      await copyText(fallback);
      setCopiedKind("bibtex");
      toast.success("Copied BibTeX");
    }
  };

  const handleCopyCite = async () => {
    if (!ref) return;
    try {
      const cite = ref.matchedEntryId
        ? await formatCitation(ref.matchedEntryId, "latex")
        : `\\cite{${formatReferenceCiteKey(ref)}}`;
      await copyText(cite);
      setCopiedKind("cite");
      toast.success(`Copied ${cite}`);
      setTimeout(() => setCopiedKind((prev) => (prev === "cite" ? null : prev)), 1800);
    } catch {
      const fallback = `\\cite{${formatReferenceCiteKey(ref)}}`;
      await copyText(fallback);
      setCopiedKind("cite");
      toast.success(`Copied ${fallback}`);
    }
  };

  const handleAddToLibrary = async () => {
    if (!ref || importing) return;
    setImporting(true);
    try {
      const result = await onImportReference(ref.id, activeCollectionId);
      if (result.warning) {
        toast.info(result.warning);
      } else if (result.alreadySaved) {
        toast.info("Already in your library");
      } else {
        toast.success(
          result.pdfAttached
            ? "Added to library with PDF"
            : "Added reference to library",
        );
      }
    } catch (err) {
      toast.error(`Could not add reference: ${err}`);
    } finally {
      setImporting(false);
    }
  };

  const targetRefPage = ref?.pageNumber ?? referencesStartPage;
  const authorsText = ref ? formatAuthorsLine(ref.authors) : "";
  const metaParts = [authorsText, ref?.venue, ref?.year ? String(ref.year) : null].filter(
    Boolean,
  );

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Citation reference preview"
      className="fixed z-50 w-[408px] max-w-[calc(100vw-24px)] rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
    >
      {/* Cluster header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0">
          {cluster.items.map((item, idx) => {
            const isActive = idx === cluster.activeIndex;
            const label = item.refNumber ? `${item.refNumber}` : item.label;
            return (
              <button
                key={`${item.label}-${idx}`}
                type="button"
                onClick={() => onSelectIndex(idx)}
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-colors",
                  isActive
                    ? "bg-primary text-primary-foreground font-medium"
                    : item.reference
                      ? "bg-muted/70 text-foreground/80 hover:bg-muted"
                      : "bg-muted/30 text-muted-foreground/60 hover:bg-muted/50",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {cluster.items.length > 1 && (
            <>
              <span className="mr-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                {cluster.activeIndex + 1} / {cluster.items.length}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                aria-label="Previous reference in cluster"
                onClick={() =>
                  onSelectIndex(
                    (cluster.activeIndex - 1 + cluster.items.length) % cluster.items.length,
                  )
                }
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                aria-label="Next reference in cluster"
                onClick={() => onSelectIndex((cluster.activeIndex + 1) % cluster.items.length)}
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground hover:text-foreground"
            aria-label="Close citation popover"
            onClick={onClose}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Card body */}
      {ref ? (
        <>
          <div className="space-y-2 px-3.5 py-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              {ref.matchedEntryId ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-medium text-primary">
                  In Library
                </span>
              ) : (
                <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  External
                </span>
              )}
              {ref.matchedEntryId && ref.matchedHasNotes && (
                <span className="inline-flex items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-[11px] text-muted-foreground">
                  <FileText className="h-3 w-3" />
                  Has notes
                </span>
              )}
              {ref.doi && (
                <span className="ml-auto font-mono text-[10px] text-muted-foreground/80 truncate max-w-[180px]">
                  {ref.doi}
                </span>
              )}
            </div>

            <h4 className="font-serif text-[15px] font-medium leading-snug text-foreground">
              {ref.title || ref.matchedEntryTitle || ref.rawText}
            </h4>

            {metaParts.length > 0 && (
              <p className="text-xs leading-relaxed text-muted-foreground">
                {metaParts.join(" · ")}
              </p>
            )}

            {/* Abstract preview or lazy enrichment indicator */}
            {ref.abstract ? (
              <div className="pt-0.5">
                <p
                  className={cn(
                    "text-xs leading-relaxed text-foreground/80",
                    !abstractExpanded && "line-clamp-3",
                  )}
                >
                  {ref.abstract}
                </p>
                {ref.abstract.length > 210 && (
                  <button
                    type="button"
                    onClick={() => setAbstractExpanded((v) => !v)}
                    className="mt-1 text-[11px] font-medium text-primary hover:underline"
                  >
                    {abstractExpanded ? "Show less" : "Show more"}
                  </button>
                )}
              </div>
            ) : isEnriching ? (
              <div className="flex items-center gap-1.5 pt-0.5 text-xs text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Looking up abstract & metadata…</span>
              </div>
            ) : null}
          </div>

          {/* Actions footer */}
          <div className="flex items-center justify-between gap-1.5 border-t border-border/70 bg-muted/25 px-3 py-2 rounded-b-lg flex-wrap">
            <div className="flex items-center gap-1.5">
              {ref.matchedEntryId ? (
                <Button
                  size="sm"
                  className="h-7 gap-1 px-2.5 text-xs"
                  onClick={(e) =>
                    onOpenInWren(
                      ref.matchedEntryId!,
                      ref.matchedEntryTitle || ref.title || "Reference",
                      e.metaKey || e.ctrlKey || e.shiftKey,
                    )
                  }
                  title="Open in Wren (Cmd/Shift+Click to open in split pane)"
                >
                  <span>Open in Wren</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-7 gap-1 px-2.5 text-xs"
                  disabled={importing}
                  onClick={handleAddToLibrary}
                >
                  {importing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  <span>{importing ? "Adding…" : "Add to Library"}</span>
                </Button>
              )}

              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={handleCopyBibtex}
              >
                {copiedKind === "bibtex" ? (
                  <Check className="h-3 w-3 text-primary" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                <span>BibTeX</span>
              </Button>

              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={handleCopyCite}
              >
                {copiedKind === "cite" ? "Copied" : "Copy Cite"}
              </Button>
            </div>

            {targetRefPage && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs text-primary hover:text-primary"
                onClick={() => onSeeInReferences(targetRefPage, cluster.sourcePage)}
              >
                <BookOpen className="h-3 w-3" />
                <span>See in References</span>
              </Button>
            )}
          </div>
        </>
      ) : (
        <div className="px-3.5 py-4 text-xs text-muted-foreground space-y-2">
          <p>
            Reference <span className="font-mono text-foreground">{activeItem?.label}</span> was
            not found in the extracted bibliography.
          </p>
          {referencesStartPage && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 text-xs"
              onClick={() => onSeeInReferences(referencesStartPage, cluster.sourcePage)}
            >
              <BookOpen className="h-3 w-3" />
              <span>See in References (p. {referencesStartPage})</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
