import { useEffect, useRef, useState } from "react";
import { ArrowUp, FileText, MessageCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { askPaperCompanion, type PaperCompanionTurn } from "@/services/tauri/commands";
import type { PdfPassageActionPayload } from "@/components/pdf/SelectionActionPill";

export interface CompanionPassageRequest extends PdfPassageActionPayload {
  requestId: number;
}

interface CompanionMessage extends PaperCompanionTurn {
  id: string;
  passage?: PdfPassageActionPayload;
}

interface PaperCompanionPanelProps {
  entryId: number;
  attachmentId?: number;
  entryTitle: string;
  currentPage?: number;
  pendingPassage?: CompanionPassageRequest | null;
  onPassageConsumed?: (requestId: number) => void;
  onJumpToPage?: (page: number, annotationKey?: string) => void;
}

export function PaperCompanionPanel({
  entryId,
  attachmentId,
  entryTitle,
  currentPage,
  pendingPassage,
  onPassageConsumed,
  onJumpToPage,
}: PaperCompanionPanelProps) {
  const [messages, setMessages] = useState<CompanionMessage[]>([]);
  const [attachedPassage, setAttachedPassage] = useState<PdfPassageActionPayload | null>(null);
  const [input, setInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastPassageIdRef = useRef<number | null>(null);

  // Reset local thread when switching papers
  useEffect(() => {
    setMessages([]);
    setAttachedPassage(null);
    setInput("");
  }, [entryId]);

  // Attach incoming passage from PDF "Ask Companion"
  useEffect(() => {
    if (!pendingPassage) return;
    if (lastPassageIdRef.current === pendingPassage.requestId) return;
    lastPassageIdRef.current = pendingPassage.requestId;

    setAttachedPassage({
      text: pendingPassage.text,
      page: pendingPassage.page,
      annotationKey: pendingPassage.annotationKey,
    });
    onPassageConsumed?.(pendingPassage.requestId);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [pendingPassage, onPassageConsumed]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSubmit = async () => {
    const prompt = input.trim();
    if (!prompt && !attachedPassage) return;
    if (submitting) return;

    const userText = prompt || "Explain this passage in context.";
    const passageSnapshot = attachedPassage ?? undefined;

    const userMessage: CompanionMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: userText,
      passage: passageSnapshot,
    };

    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setAttachedPassage(null);
    setSubmitting(true);
    setError(null);

    try {
      const turns = [...messages, userMessage].slice(-6).map(({ role, content, passage }) => ({
        role,
        content: passage ? `${content}\n\nSelected passage (p. ${passage.page}):\n${passage.text}` : content,
      }));
      const content = await askPaperCompanion(entryId, attachmentId, turns);
      setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", content }]);
    } catch (err) {
      setMessages((prev) => prev.filter(({ id }) => id !== userMessage.id));
      setInput(userText);
      setAttachedPassage((previous) => previous ?? passageSnapshot ?? null);
      setError(typeof err === "string" ? err : "Could not get a reply from the model.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-background">
      <ScrollArea className="flex-1">
        <div className="space-y-4 p-4">
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-full border bg-muted/40 text-muted-foreground">
                <MessageCircle className="h-4 w-4" />
              </div>
              <p className="text-sm font-medium text-foreground">Research Companion</p>
              <p className="mt-1 max-w-[240px] text-xs leading-relaxed text-muted-foreground">
                Ask a question about this paper, or select a passage in the PDF and choose Ask Companion.
              </p>
            </div>
          ) : (
            messages.map((message) => (
              <div
                key={message.id}
                className={
                  message.role === "user"
                    ? "ml-6 rounded-lg border bg-muted/40 px-3 py-2 text-xs text-foreground"
                    : "mr-4 space-y-2 text-xs leading-relaxed text-foreground"
                }
              >
                {message.passage && (
                  <div className="mb-1.5 border-l-2 border-primary/50 pl-2 text-[11px] text-muted-foreground">
                    <p className="line-clamp-3 italic">"{message.passage.text}"</p>
                    <button
                      type="button"
                      onClick={() =>
                        onJumpToPage?.(
                          message.passage!.page,
                          message.passage!.annotationKey,
                        )
                      }
                      className="mt-1 font-mono text-[10px] tabular-nums text-primary hover:underline"
                    >
                      p. {message.passage.page} ↗
                    </button>
                  </div>
                )}

                <p className="whitespace-pre-wrap">{message.content}</p>


              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      </ScrollArea>

      {/* Transparent context bar + composer */}
      <div className="border-t bg-background p-3 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="inline-flex max-w-[180px] items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground"
            title={entryTitle}
          >
            <FileText className="h-3 w-3 shrink-0" />
            <span className="truncate">{entryTitle}</span>
          </span>
          {currentPage && currentPage > 0 && (
            <button
              type="button"
              onClick={() => onJumpToPage?.(currentPage)}
              className="rounded border bg-muted/40 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted-foreground hover:text-foreground"
              title={`Jump to page ${currentPage}`}
            >
              p. {currentPage}
            </button>
          )}
        </div>

        {attachedPassage && (
          <div className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1.5 text-xs">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <button
                  type="button"
                  onClick={() =>
                    onJumpToPage?.(attachedPassage.page, attachedPassage.annotationKey)
                  }
                  className="font-mono tabular-nums text-primary hover:underline"
                >
                  p. {attachedPassage.page} ↗
                </button>
                <span>Selected passage</span>
              </div>
              <p className="mt-0.5 line-clamp-2 text-foreground/90">
                "{attachedPassage.text}"
              </p>
            </div>
            <button
              type="button"
              onClick={() => setAttachedPassage(null)}
              className="mt-0.5 text-muted-foreground hover:text-foreground"
              aria-label="Remove passage"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        <p className="text-[11px] text-muted-foreground">The selected model receives paper excerpts and recent messages.</p>
        <div className="flex items-end gap-1.5 rounded-lg border bg-background px-2.5 py-1.5 focus-within:ring-1 focus-within:ring-ring">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            aria-label="Ask about this paper"
            disabled={submitting}
            rows={2}
            placeholder="Ask about this paper..."
            className="max-h-28 flex-1 resize-none bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <Button
            type="button"
            size="icon"
            className="h-6 w-6 shrink-0"
            disabled={submitting || (!input.trim() && !attachedPassage)}
            onClick={() => void handleSubmit()}
            aria-label="Send message"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </div>
  );
}
