import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PdfPassageActionPayload } from "@/components/pdf/SelectionActionPill";
import { getCollections, getTags } from "@/services/tauri/commands";
import { useLibraryStore } from "@/stores/libraryStore";
import type { ProjectWorkspaceData } from "@/types/schema";
import {
  getContextOptions, getHistory, resolveAction, sendMessage,
  type ContextOptions, type ContextRequest, type Message, type Scope, type Source,
} from "./companionApi";
import { CompanionReply, openPaper, type PaperNavigation } from "./CompanionReply";

export interface CompanionPassageRequest extends PdfPassageActionPayload {
  requestId: number;
}

interface PaperProps extends PaperNavigation {
  title: string;
  page?: number;
  pendingPassage?: CompanionPassageRequest | null;
  onPassageConsumed?: (requestId: number) => void;
}

type ProjectContext = Pick<ProjectWorkspaceData, "project" | "artifacts">;

type Props = ({ projectContext: ProjectContext; paper?: never } | { projectContext?: never; paper: PaperProps }) & {
  onOpenQuestion?: (projectId: number, questionId: number) => void;
  onLibraryChange?: () => void;
};

export function CompanionChat(props: Props) {
  const scope: Scope = props.paper
    ? { kind: "paper", id: props.paper.entryId }
    : { kind: "project", id: props.projectContext.project.id };
  return <Chat key={`${scope.kind}:${scope.id}`} {...props} scope={scope} />;
}

const INITIAL_CONTEXT = {
  paper: false,
  page: false,
  notes: false,
  projectQuestions: false,
  librarySearch: false,
  organization: false,
  history: true,
};

function Chat({ scope, paper, projectContext, onOpenQuestion, onLibraryChange }: Props & { scope: Scope }) {
  const { id, kind } = scope;
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [options, setOptions] = useState<ContextOptions>();
  const [contextError, setContextError] = useState<string>();
  const [project, setProject] = useState<number>();
  const [artifacts, setArtifacts] = useState<number[]>([]);
  const [selection, setSelection] = useState(INITIAL_CONTEXT);
  const [passage, setPassage] = useState<PdfPassageActionPayload>();
  const [input, setInput] = useState("");
  const [error, setError] = useState<string>();
  const [actionBusy, setActionBusy] = useState(false);
  const [stream, setStream] = useState<{
    question: string; passage?: PdfPassageActionPayload;
    content: string; sources: Source[]; notices: string[];
  }>();
  const [loadVersion, setLoadVersion] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const busy = useRef(false);

  const loadOptions = useCallback(() => {
    if (kind !== "paper") return;
    setContextError(undefined);
    void getContextOptions({ kind, id }).then(setOptions).catch((err: unknown) => {
      setContextError(String(err));
    });
  }, [kind, id]);
  useEffect(loadOptions, [loadOptions]);
  useEffect(() => {
    let active = true;
    void getHistory({ kind, id }).then((history) => {
      if (active) setMessages(history);
    }).catch((err: unknown) => {
      if (active) setError(String(err));
    });
    return () => { active = false; };
  }, [id, kind, loadVersion]);

  const pending = paper?.pendingPassage;
  const consume = paper?.onPassageConsumed;
  useEffect(() => {
    if (!pending) return;
    const { requestId, ...payload } = pending;
    setPassage(payload);
    consume?.(requestId);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [pending, consume]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, stream?.content]);

  const activeProject = projectContext?.project.isProject
    ? projectContext.project
    : options?.projects.find(({ id: projectId }) => projectId === project);
  const workspaceArtifacts = projectContext?.artifacts;
  const activeProjectId = activeProject?.id;
  const projectArtifacts = useMemo(() => {
    if (activeProjectId === undefined) return [];
    if (workspaceArtifacts) {
      return workspaceArtifacts.filter((artifact) => artifact.includeInAiContext).map((artifact) => ({
        id: artifact.id,
        title: artifact.title,
        linked: Boolean(artifact.linkedFilePath),
      }));
    }
    return options?.artifacts.filter((artifact) => artifact.collectionId === activeProjectId) ?? [];
  }, [activeProjectId, options, workspaceArtifacts]);

  useEffect(() => {
    setArtifacts((current) => {
      const selected = current.filter((id) => projectArtifacts.some((artifact) => artifact.id === id));
      return selected.length === current.length ? current : selected;
    });
  }, [projectArtifacts]);

  const activeArtifacts = projectArtifacts.filter(({ id: artifactId }) => artifacts.includes(artifactId));
  const busyNow = Boolean(stream || actionBusy);
  const canSend = Boolean(messages && !busyNow && (input.trim() || passage));

  async function submit() {
    if (!canSend || busy.current) return;
    busy.current = true;
    const text = input.trim() || (passage?.imageUrl
      ? "Explain this figure in context."
      : "Explain this passage in context.");
    const attached = passage;
    const context: ContextRequest = {
      paper: Boolean(paper && selection.paper),
      notes: Boolean(paper && selection.notes),
      attachmentId: paper?.attachmentId,
      page: selection.page ? paper?.page : undefined,
      projectId: paper ? activeProject?.id : undefined,
      projectQuestions: Boolean(activeProject && selection.projectQuestions),
      artifacts: activeArtifacts.map(({ id: artifactId }) => artifactId),
      librarySearch: selection.librarySearch,
      organization: selection.organization,
      history: selection.history,
      passage: attached,
    };
    setError(undefined);
    setInput("");
    setPassage(undefined);
    setStream({ question: text, passage: attached, content: "", sources: [], notices: [] });
    try {
      const history = await sendMessage(
        { scope, text, requestId: crypto.randomUUID(), context },
        (event) => {
          setStream((current) => {
            if (!current) return current;
            switch (event.kind) {
              case "context":
                return { ...current, sources: event.sources, notices: event.notices };
              case "text":
                return { ...current, content: current.content + event.delta };
            }
          });
        },
      );
      setMessages(history);
    } catch (err) {
      setError(String(err));
      setInput(text);
      setPassage((current) => current ?? attached);
      setLoadVersion((version) => version + 1);
    } finally {
      busy.current = false;
      setStream(undefined);
    }
  }

  async function review(messageId: number, cardIndex: number, apply: boolean) {
    if (busy.current) return;
    busy.current = true;
    setActionBusy(true);
    setError(undefined);
    try {
      setMessages(await resolveAction({ scope, messageId, cardIndex, apply }));
      if (apply) {
        const library = useLibraryStore.getState();
        library.invalidateEntry();
        onLibraryChange?.();
        const results = await Promise.allSettled([getTags(), getCollections()]);
        if (results[0].status === "fulfilled") library.setTags(results[0].value);
        if (results[1].status === "fulfilled") library.setCollections(results[1].value);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      busy.current = false;
      setActionBusy(false);
    }
  }

  const toggle = (key: keyof typeof INITIAL_CONTEXT, label: string) => (
    <label className="flex items-center gap-1.5">
      <input type="checkbox" checked={selection[key]} onChange={(event) =>
        setSelection((previous) => ({ ...previous, [key]: event.target.checked }))} />
      {label}
    </label>
  );
  const activeContext = [
    selection.paper && paper && "Paper",
    selection.page && paper?.page && `p. ${paper.page}`,
    selection.notes && paper && "Notes",
    selection.projectQuestions && activeProject && "Questions",
    ...activeArtifacts.map((artifact) => artifact.title),
    selection.librarySearch && "Local search",
    selection.organization && "Library organization",
    selection.history && messages?.length && "Recent chat",
  ].filter(Boolean);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-4 px-4 py-4">
          {messages?.length === 0 && !stream && (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {paper ? "Ask a question about this paper." : "Ask a question about this project."}
            </p>
          )}
          {messages?.map((message) => (
            <div key={message.id}>
              {message.role === "user" ? (
                <UserTurn text={message.content} passage={message.passage} figurePage={message.figurePage} paper={paper} />
              ) : (
                <CompanionReply message={message} paper={paper} onOpenQuestion={onOpenQuestion}
                  working={busyNow} onResolve={(index, apply) => void review(message.id, index, apply)} />
              )}
            </div>
          ))}
          {stream && (
            <>
              <UserTurn text={stream.question} passage={stream.passage}
                figurePage={stream.passage?.imageUrl ? stream.passage.page : undefined} paper={paper} />
              <CompanionReply message={{ ...stream, cards: [] }} paper={paper} onOpenQuestion={onOpenQuestion} />
              <p role="status" className="text-xs text-muted-foreground">
                {stream.content ? "Receiving reply…" : "Waiting for reply…"}
              </p>
            </>
          )}
          <div ref={endRef} />
        </div>
      </div>
      <form className="space-y-2 border-t p-3" onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}>
        <details className="text-xs" onToggle={(event) => {
          if (event.currentTarget.open) loadOptions();
        }}>
          <summary className="cursor-pointer text-muted-foreground">
            Context{activeContext.length > 0 ? ` · ${activeContext.join(" · ")}` : " · No sources selected"}
          </summary>
          <fieldset disabled={busyNow} className="mt-2 max-h-52 space-y-2 overflow-y-auto rounded border p-2">
            {paper && (
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {toggle("paper", `Paper text · ${paper.title}`)}
                {paper.page !== undefined && toggle("page", `Current page (p. ${paper.page})`)}
                {toggle("notes", "Reading notes and highlights")}
              </div>
            )}
            {paper && Boolean(options?.projects.length) && (
              <label className="flex flex-wrap items-center gap-2">
                Project
                <select value={activeProject ? String(activeProject.id) : ""} className="rounded border bg-background p-1"
                  onChange={(event) => {
                    setProject(event.target.value ? Number(event.target.value) : undefined);
                    setArtifacts([]);
                    setSelection((previous) => ({ ...previous, projectQuestions: false }));
                  }}>
                  <option value="">None</option>
                  {options?.projects.map(({ id: projectId, name }) => <option key={projectId} value={projectId}>{name}</option>)}
                </select>
              </label>
            )}
            {activeProject && (
              <div className="space-y-1">
                {toggle("projectQuestions", "Project description and research questions")}
                {projectArtifacts.map((artifact) => (
                  <label key={artifact.id} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={artifacts.includes(artifact.id)}
                      disabled={artifacts.length >= 12 && !artifacts.includes(artifact.id)}
                      onChange={(event) => setArtifacts((current) => event.target.checked
                        ? [...current, artifact.id]
                        : current.filter((artifactId) => artifactId !== artifact.id))} />
                    {artifact.title}{artifact.linked ? " (linked file)" : ""}
                  </label>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {toggle("librarySearch", "Local library search")}
              {toggle("organization", "Library inventory and action proposals")}
              {toggle("history", "Recent messages")}
            </div>
            {contextError && <p role="alert" className="text-destructive">{contextError}</p>}
          </fieldset>
        </details>
        {passage && (
          <div className="flex items-start justify-between gap-2 rounded border p-2 text-xs">
            <div className="min-w-0">
              <p className="text-muted-foreground">{passage.imageUrl ? "Figure" : "Selected passage"} · p. {passage.page}</p>
              {passage.imageUrl && <img src={passage.imageUrl} alt="Selected figure" className="mt-1 max-h-24 rounded" />}
              {passage.text && <p className="mt-1 line-clamp-2">{passage.text}</p>}
            </div>
            <button type="button" onClick={() => setPassage(undefined)} aria-label="Remove selection">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {messages === null && error && (
          <Button type="button" variant="outline" size="sm" onClick={() => {
            setError(undefined);
            setLoadVersion((version) => version + 1);
          }}>Reload chat</Button>
        )}
        <p className="text-[11px] text-muted-foreground">ChatGPT receives your message and the selected context.</p>
        <div className="flex items-end gap-2 rounded-md border px-2.5 py-1.5 focus-within:ring-1 focus-within:ring-ring">
          <textarea ref={inputRef} aria-label="Message Companion" rows={2} maxLength={3000}
            value={input} disabled={Boolean(stream)} onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
            placeholder="Message Companion" className="min-w-0 flex-1 resize-none bg-transparent text-sm focus:outline-none" />
          <Button type="submit" size="icon" className="h-7 w-7 shrink-0" disabled={!canSend} aria-label="Send message">
            <ArrowUp className="h-4 w-4" />
          </Button>
        </div>
      </form>
    </div>
  );
}

function UserTurn({ text, passage, figurePage, paper }: {
  text: string;
  passage?: PdfPassageActionPayload | null;
  figurePage?: number | null;
  paper?: PaperProps;
}) {
  const page = passage?.page ?? figurePage;
  const label = `${figurePage ? "Figure" : "Selected passage"} · p. ${page}`;
  return (
    <div className="ml-6 rounded-md border bg-muted/40 px-3 py-2 text-sm">
      {page && (
        <blockquote className="mb-2 border-l-2 pl-2 text-xs text-muted-foreground">
          {paper ? (
            <button type="button" className="text-primary hover:underline" onClick={() => openPaper({
              label,
              title: paper.title,
              target: {
                kind: "paper",
                entryId: paper.entryId,
                attachmentId: passage?.attachmentId ?? paper.attachmentId ?? null,
                page,
                annotationKey: passage?.annotationKey ?? null,
              },
            }, paper)}>{label}</button>
          ) : <p>{label}</p>}
          {passage?.text && <p className="line-clamp-4">{passage.text}</p>}
        </blockquote>
      )}
      <p className="whitespace-pre-wrap break-words">{text}</p>
    </div>
  );
}
