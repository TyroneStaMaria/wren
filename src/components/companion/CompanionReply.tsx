import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { useTabStore } from "@/stores/tabStore";
import type { ActionCard, Message, Source } from "./companionApi";

export interface PaperNavigation {
  entryId: number;
  attachmentId?: number;
  onJumpToPage?: (page: number, annotationKey?: string) => void;
}

export function openPaper(source: Source, current?: PaperNavigation) {
  const target = source.target;
  if (target.kind !== "paper") return;
  if (
    target.page && current?.entryId === target.entryId &&
    target.attachmentId === current.attachmentId && current.onJumpToPage
  ) {
    current.onJumpToPage(target.page, target.annotationKey ?? undefined);
    return;
  }
  useTabStore.getState().openTab({
    type: "entry",
    title: source.title,
    entryId: String(target.entryId),
    attachmentId: target.attachmentId ? String(target.attachmentId) : undefined,
    data: target.page ? {
      pdfPage: target.page,
      pdfPageRequestId: Date.now(),
      pdfAnnotationKey: target.annotationKey ?? undefined,
    } : undefined,
  });
}

interface ReplyProps {
  message: Pick<Message, "content" | "sources" | "notices" | "cards">;
  paper?: PaperNavigation;
  working?: boolean;
  onResolve?: (index: number, apply: boolean) => void;
  onOpenQuestion?: (projectId: number, questionId: number) => void;
}

export function CompanionReply({ message, paper, working, onResolve, onOpenQuestion }: ReplyProps) {
  const [selectedSource, setSelectedSource] = useState<Source | null>(null);
  const openSource = (source: Source) => {
    if (source.target.kind === "paper") {
      openPaper(source, paper);
    } else if (source.target.kind === "question" && onOpenQuestion) {
      onOpenQuestion(source.target.projectId, source.target.questionId);
    } else {
      setSelectedSource((selected) => selected === source ? null : source);
    }
  };
  const content = message.content.replace(/\[\[(\d+)\]\]/g, (token, id: string) =>
    message.sources[Number(id) - 1] ? `[Source](#wren-source-${id})` : token
  );
  return (
    <div className="space-y-2">
      <div className="prose prose-sm dark:prose-invert max-w-none break-words text-sm leading-relaxed">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          disallowedElements={["img"]}
          components={{
            a: ({ href, children }) => {
              const match = /^#wren-source-(\d+)$/.exec(href ?? "");
              const source = match && message.sources[Number(match[1]) - 1];
              return source ? (
                <button type="button" onClick={() => openSource(source)}
                  title={source.title} className="text-primary underline underline-offset-2">
                  [{source.label}]
                </button>
              ) : <span>{children}</span>;
            },
          }}
        >{content}</ReactMarkdown>
      </div>
      {selectedSource && selectedSource.target.kind !== "paper" && (
        <aside className="rounded border bg-muted/30 p-2 text-xs">
          <p className="font-medium">{selectedSource.label} · {selectedSource.title}</p>
          <p className="mt-1 max-h-36 overflow-y-auto whitespace-pre-wrap">{selectedSource.target.text}</p>
        </aside>
      )}
      {(message.sources.length > 0 || message.notices.length > 0) && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Turn context ({message.sources.length} sources)</summary>
          <ul className="mt-1 space-y-1">
            {message.sources.map((source, index) => (
              <li key={index}>
                <button type="button" className="text-left hover:underline" onClick={() => openSource(source)}>
                  {source.label} · {source.title}
                </button>
              </li>
            ))}
            {message.notices.map((notice) => <li key={notice}>{notice}</li>)}
          </ul>
        </details>
      )}
      {message.cards.map((card, index) => (
        <Card key={index} card={card} working={working} onResolve={(apply) => onResolve?.(index, apply)} />
      ))}
    </div>
  );
}

function Card({
  card, working, onResolve,
}: { card: ActionCard; working?: boolean; onResolve: (apply: boolean) => void }) {
  return (
    <div className="rounded-md border bg-muted/30 p-2.5 text-xs">
      <p className="font-medium">{card.title}</p>
      <p className="mt-0.5 text-muted-foreground">{card.paper}</p>
      {card.proposal.kind === "setDoi" && <p>Current DOI · {card.currentDoi ?? "Missing"}</p>}
      {card.status === "pending" ? (
        <div className="mt-2 flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={working}
            className="h-7" onClick={() => onResolve(true)}>Apply</Button>
          <Button type="button" size="sm" variant="ghost" disabled={working}
            className="h-7" onClick={() => onResolve(false)}>Ignore</Button>
        </div>
      ) : (
        <p className="mt-1 text-muted-foreground">{card.status === "applied" ? "Applied" : "Ignored"}</p>
      )}
    </div>
  );
}
