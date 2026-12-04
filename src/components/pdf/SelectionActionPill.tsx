import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus, Quote, MessageCircle, Check, X } from "lucide-react";
import {
  usePdfHighlighterContext,
  type PdfSelection,
} from "@/components/pdf/pdfjs";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SCHOLARLY_HIGHLIGHT_COLORS } from "./pdfAnnotationUtils";

export interface PdfPassageActionPayload {
  text: string;
  page: number;
  annotationKey?: string;
  imageUrl?: string;
  attachmentId?: number;
}

interface SelectionActionPillProps {
  activeColor: string;
  onSelectColor: (color: string) => void;
  onHighlight: (
    selection: PdfSelection,
    color: string,
    comment?: string,
  ) => void | Promise<unknown>;
  onQuoteToNote?: (selection: PdfSelection, color: string) => void | Promise<void>;
  onAskCompanion?: (payload: PdfPassageActionPayload) => void;
}

export function SelectionActionPill({
  activeColor,
  onSelectColor,
  onHighlight,
  onQuoteToNote,
  onAskCompanion,
}: SelectionActionPillProps) {
  const {
    getCurrentSelection,
    setTip,
    removeGhostHighlight,
    updateTipPosition,
  } = usePdfHighlighterContext();

  const [commentMode, setCommentMode] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [selectedColor, setSelectedColor] = useState(activeColor);
  const savedSelectionRef = useRef<PdfSelection | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setSelectedColor(activeColor);
  }, [activeColor]);

  useEffect(() => {
    if (commentMode) {
      updateTipPosition();
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [commentMode, updateTipPosition]);

  const dismiss = () => {
    removeGhostHighlight();
    setTip(null);
    window.getSelection()?.removeAllRanges();
  };

  const handleSwatchClick = (color: string) => {
    const selection = savedSelectionRef.current ?? getCurrentSelection();
    if (!selection) return;
    onSelectColor(color);
    void onHighlight(selection, color);
    dismiss();
  };

  const handleEnterCommentMode = () => {
    const selection = getCurrentSelection();
    if (!selection) return;
    savedSelectionRef.current = selection;
    selection.makeGhostHighlight();
    setCommentMode(true);
  };

  const handleSaveComment = () => {
    const selection = savedSelectionRef.current ?? getCurrentSelection();
    if (!selection) {
      dismiss();
      return;
    }
    void onHighlight(selection, selectedColor, commentText.trim());
    dismiss();
  };

  const handleQuote = () => {
    const selection = savedSelectionRef.current ?? getCurrentSelection();
    if (!selection) return;
    if (onQuoteToNote) {
      void onQuoteToNote(selection, selectedColor);
    } else {
      void onHighlight(selection, selectedColor);
    }
    dismiss();
  };

  const handleAsk = () => {
    const selection = savedSelectionRef.current ?? getCurrentSelection();
    if (!selection) return;
    const text = (selection.content?.text ?? "").trim();
    const page = selection.position.boundingRect.pageNumber;
    if (text && onAskCompanion) {
      onAskCompanion({ text, page });
    }
    dismiss();
  };

  if (commentMode) {
    return (
      <div
        className="w-72 rounded-lg border bg-popover p-2 text-popover-foreground shadow-md"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-1.5 flex items-center justify-between gap-1">
          <div className="flex items-center gap-1">
            {SCHOLARLY_HIGHLIGHT_COLORS.map((swatch) => (
              <button
                key={swatch.value}
                type="button"
                className={cn(
                  "h-4 w-4 rounded-full border transition-transform hover:scale-110",
                  selectedColor === swatch.value
                    ? "border-foreground ring-1 ring-foreground/40"
                    : "border-black/15",
                )}
                style={{ backgroundColor: swatch.value }}
                onClick={() => {
                  setSelectedColor(swatch.value);
                  onSelectColor(swatch.value);
                }}
                title={`Use ${swatch.name}`}
                aria-label={`Use ${swatch.name}`}
              />
            ))}
          </div>
          <span className="text-[11px] text-muted-foreground">Margin note</span>
        </div>

        <textarea
          ref={inputRef}
          value={commentText}
          onChange={(e) => setCommentText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              handleSaveComment();
            } else if (e.key === "Escape") {
              e.preventDefault();
              dismiss();
            }
          }}
          rows={3}
          placeholder="Add a comment..."
          className="w-full resize-none rounded border bg-background px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
        />

        <div className="mt-1.5 flex items-center justify-end gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={dismiss}
          >
            <X className="mr-1 h-3 w-3" />
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={handleSaveComment}
            aria-label="Save comment"
          >
            <Check className="mr-1 h-3 w-3" />
            Save
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex items-center gap-1 rounded-full border bg-popover px-2 py-1 text-popover-foreground shadow-md"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1 pr-0.5">
        {SCHOLARLY_HIGHLIGHT_COLORS.map((swatch) => (
          <button
            key={swatch.value}
            type="button"
            className={cn(
              "h-4.5 w-4.5 rounded-full border transition-transform hover:scale-110",
              selectedColor === swatch.value
                ? "border-foreground ring-1 ring-foreground/30"
                : "border-black/15",
            )}
            style={{ backgroundColor: swatch.value }}
            onClick={() => handleSwatchClick(swatch.value)}
            title={`Highlight (${swatch.name})`}
            aria-label={`Highlight in ${swatch.name}`}
          />
        ))}
      </div>

      <div className="mx-0.5 h-4 w-px bg-border" />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 rounded-full px-2 text-xs font-normal"
        onClick={handleEnterCommentMode}
        title="Add comment"
      >
        <MessageSquarePlus className="mr-1 h-3.5 w-3.5" />
        Comment
      </Button>

      {onQuoteToNote && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 rounded-full px-2 text-xs font-normal"
          onClick={handleQuote}
          title="Insert quote into note"
        >
          <Quote className="mr-1 h-3.5 w-3.5" />
          Quote → Note
        </Button>
      )}

      {onAskCompanion && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 rounded-full px-2 text-xs font-normal"
          onClick={handleAsk}
          title="Attach passage to Companion"
        >
          <MessageCircle className="mr-1 h-3.5 w-3.5" />
          Ask Companion
        </Button>
      )}
    </div>
  );
}
