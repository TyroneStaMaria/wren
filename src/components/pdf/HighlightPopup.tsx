import { useEffect, useRef, useState } from "react";
import {
  Trash2,
  MessageSquareText,
  Quote,
  MessageCircle,
  Check,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SCHOLARLY_HIGHLIGHT_COLORS } from "./pdfAnnotationUtils";

interface HighlightPopupProps {
  currentColor?: string;
  colors?: { name: string; value: string }[];
  comment?: string;
  canComment?: boolean;
  onColorChange: (color: string) => void;
  onCommentChange?: (comment: string) => void;
  onQuoteToNote?: () => void;
  onAskCompanion?: () => void;
  onDelete: () => void;
}

export function HighlightPopup({
  currentColor,
  colors,
  comment,
  canComment = false,
  onColorChange,
  onCommentChange,
  onQuoteToNote,
  onAskCompanion,
  onDelete,
}: HighlightPopupProps) {
  const palette = colors && colors.length > 0 ? colors : SCHOLARLY_HIGHLIGHT_COLORS;
  const [editingComment, setEditingComment] = useState(false);
  const [draftComment, setDraftComment] = useState(comment ?? "");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraftComment(comment ?? "");
  }, [comment]);

  useEffect(() => {
    if (editingComment) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [editingComment]);

  const handleSaveComment = () => {
    onCommentChange?.(draftComment.trim());
    setEditingComment(false);
  };

  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-md"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1">
        {palette.map((color) => (
          <button
            key={color.value}
            type="button"
            className={cn(
              "h-5 w-5 rounded-full border transition-transform hover:scale-110",
              currentColor === color.value
                ? "border-foreground ring-1 ring-foreground/30"
                : "border-black/15",
            )}
            style={{ backgroundColor: color.value }}
            onClick={() => onColorChange(color.value)}
            title={color.name}
            aria-label={`Change color to ${color.name}`}
          />
        ))}

        {(canComment || onQuoteToNote || onAskCompanion) && (
          <div className="mx-0.5 h-4 w-px bg-border" />
        )}

        {canComment && onCommentChange && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn("h-6 w-6", (editingComment || comment) && "text-primary")}
            onClick={() => setEditingComment((prev) => !prev)}
            title={comment ? "Edit comment" : "Add comment"}
          >
            <MessageSquareText className="h-3.5 w-3.5" />
          </Button>
        )}

        {onQuoteToNote && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={onQuoteToNote}
            title="Insert quote into note"
          >
            <Quote className="h-3.5 w-3.5" />
          </Button>
        )}

        {onAskCompanion && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            onClick={onAskCompanion}
            title="Attach selection to Companion"
          >
            <MessageCircle className="h-3.5 w-3.5" />
          </Button>
        )}

        <div className="mx-0.5 h-4 w-px bg-border" />

        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={onDelete}
          title="Delete highlight"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>

      {canComment && !editingComment && comment && (
        <button
          type="button"
          onClick={() => setEditingComment(true)}
          className="max-w-64 rounded bg-muted/60 px-2 py-1 text-left text-xs text-foreground hover:bg-muted"
          title="Edit comment"
        >
          {comment}
        </button>
      )}

      {canComment && editingComment && (
        <div className="w-64 space-y-1.5 pt-0.5">
          <textarea
            ref={inputRef}
            value={draftComment}
            onChange={(e) => setDraftComment(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                handleSaveComment();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDraftComment(comment ?? "");
                setEditingComment(false);
              }
            }}
            rows={3}
            placeholder="Add a comment..."
            className="w-full resize-none rounded border bg-background px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          />
          <div className="flex items-center justify-end gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => {
                setDraftComment(comment ?? "");
                setEditingComment(false);
              }}
            >
              <X className="mr-1 h-3 w-3" />
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={handleSaveComment}
            >
              <Check className="mr-1 h-3 w-3" />
              Save
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
