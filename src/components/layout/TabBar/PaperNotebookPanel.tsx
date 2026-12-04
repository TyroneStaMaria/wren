import { useEffect, useRef, useState } from "react";
import { BookOpen } from "lucide-react";
import {
  getMarkdownContent,
  getOrCreateReadingNote,
  type Attachment,
} from "@/services/tauri/commands";
import {
  RichMarkdownEditor,
  waitForMarkdownSave,
  type RichMarkdownEditorRef,
} from "@/components/editor/RichMarkdownEditor";
import { toast } from "@/stores/toastStore";

export type NotebookAction =
  | { kind: "append"; markdown: string }
  | { kind: "jump"; code: string };

interface PaperNotebookPanelProps {
  entryId: number;
  visible: boolean;
  pendingActions: NotebookAction[];
  onActionsConsumed: (count: number) => void;
  onContentChange: (markdown: string) => void;
}

export function PaperNotebookPanel({
  entryId,
  visible,
  pendingActions,
  onActionsConsumed,
  onContentChange,
}: PaperNotebookPanelProps) {
  const [noteAttachment, setNoteAttachment] = useState<Attachment | null>(null);
  const [initialContent, setInitialContent] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const editorRef = useRef<RichMarkdownEditorRef | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadReadingNote() {
      setLoading(true);
      setError(null);
      try {
        const note = await getOrCreateReadingNote(entryId);
        await waitForMarkdownSave(note.id);
        if (cancelled) return;
        const markdown = await getMarkdownContent(note.id);
        if (cancelled) return;
        setNoteAttachment(note);
        setInitialContent(markdown ?? "");
        onContentChange(markdown ?? "");
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Could not open reading note.";
        setError(message);
        toast.error("Could not open reading note.");
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadReadingNote();
    return () => {
      cancelled = true;
    };
  }, [entryId, onContentChange]);

  useEffect(() => {
    if (!visible || loading || !noteAttachment || !pendingActions.length) return;
    const frame = requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      let consumed = 0;
      for (const action of pendingActions) {
        if (action.kind === "jump") {
          editor.jumpToReadingQuestion(action.code);
        } else if (!editor.appendMarkdown(action.markdown)) {
          break;
        }
        consumed += 1;
      }
      if (consumed) onActionsConsumed(consumed);
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, loading, noteAttachment, pendingActions, onActionsConsumed]);

  if (loading) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        <span>Opening reading note...</span>
      </div>
    );
  }

  if (error || !noteAttachment) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
        <BookOpen className="h-6 w-6 opacity-40" />
        <p className="text-xs font-medium text-foreground">Reading note unavailable</p>
        <p className="text-xs">{error ?? "Could not load the reading note for this paper."}</p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <RichMarkdownEditor
        ref={editorRef}
        key={noteAttachment.id}
        content={initialContent}
        onContentChange={onContentChange}
        attachmentId={noteAttachment.id}
        showToolbar={true}
        showReindex={true}
      />
    </div>
  );
}
