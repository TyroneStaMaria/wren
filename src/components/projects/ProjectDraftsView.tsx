import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import {
  AlertTriangle,
  AtSign,
  Columns2,
  ExternalLink,
  FileCode,
  FileText,
  HelpCircle,
  Highlighter,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  RichMarkdownEditor,
  type RichMarkdownEditorRef,
  waitForMarkdownSave,
} from "@/components/editor/RichMarkdownEditor";
import {
  draftCompletion,
  highlightMarkdown,
  highlightQuote,
} from "./draftCompletion";
import {
  getProjectHighlights,
  openFileWithDefaultApp,
  readLinkedArtifactFile,
  updateProjectArtifact,
  writeLinkedArtifactFile,
} from "@/services/tauri";
import type {
  EntrySummary,
  LinkedArtifactFileContent,
  ProjectArtifact,
  ProjectHighlightItem,
  ProjectQuestion,
} from "@/types/schema";
import { toast } from "@/stores/toastStore";
import { cn } from "@/lib/utils";

export interface ProjectDraftsViewRef {
  flushMarkdown: () => Promise<void>;
}

interface ProjectDraftsViewProps {
  ref?: Ref<ProjectDraftsViewRef>;
  collectionId: number;
  artifacts: ProjectArtifact[];
  activeArtifactId: number | null;
  onSelectArtifact: (id: number | null) => void;
  onArtifactUpdated: (artifact: ProjectArtifact) => void;
  onArtifactDeleted: (id: number) => void;
  onCreateDraft: (kind: "draft" | "rough_note") => void;
  onLinkLocalFile: () => void;
  papers: EntrySummary[];
  questions: ProjectQuestion[];
}

interface ArtifactEditorPaneProps {
  editorRef: RefObject<RichMarkdownEditorRef | null>;
  artifact: ProjectArtifact;
  papers: EntrySummary[];
  questions: ProjectQuestion[];
  highlights: ProjectHighlightItem[];
  onArtifactUpdated: (artifact: ProjectArtifact) => void;
  onArtifactDeleted: (id: number) => void;
  onClosePane?: () => void;
}

interface LinkedFileSession {
  file: LinkedArtifactFileContent;
  hash: string | null;
  crlf: boolean;
  active: boolean;
  conflicted: boolean;
}

const linkedConflictMessage = "The linked file changed on disk. Copy your edits before you reload the file.";

function ArtifactEditorPane({
  editorRef,
  artifact,
  papers,
  questions,
  highlights,
  onArtifactUpdated,
  onArtifactDeleted,
  onClosePane,
}: ArtifactEditorPaneProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(artifact.title);
  const [inAppMarkdown, setInAppMarkdown] = useState(artifact.contentMd ?? "");
  const inAppDirty = useRef(false);
  useEffect(() => {
    if (!inAppDirty.current) setInAppMarkdown(artifact.contentMd ?? "");
  }, [artifact.contentMd]);

  // Linked file state
  const [linkedSession, setLinkedSession] = useState<LinkedFileSession | null>(null);
  const linkedFile = linkedSession?.file;
  const [linkedLoading, setLinkedLoading] = useState(false);
  const [linkedTextDraft, setLinkedTextDraft] = useState("");
  const [savedLinkedText, setSavedLinkedText] = useState("");
  const [linkedMarkdownDirty, setLinkedMarkdownDirty] = useState(false);
  const linkedDirty = linkedMarkdownDirty || linkedTextDraft !== savedLinkedText;
  const [linkedConflict, setLinkedConflict] = useState(false);
  const [savingLinked, setSavingLinked] = useState(false);
  const plainSavePending = useRef(false);
  const [citeSearch, setCiteSearch] = useState("");
  const [highlightSearch, setHighlightSearch] = useState("");
  const editorId = -artifact.id;
  const projectCompletion = useMemo(() => draftCompletion(papers, highlights), [papers, highlights]);

  useEffect(() => {
    setTitleDraft(artifact.title);
    setEditingTitle(false);
  }, [artifact.id, artifact.title]);

  const loadLinkedFile = useCallback(async () => {
    if (!artifact.linkedFilePath) return;
    setLinkedLoading(true);
    try {
      await waitForMarkdownSave(editorId);
      const data = await readLinkedArtifactFile(artifact.id);
      const content = data.content ?? "";
      const normalized = content.replace(/\r\n/g, "\n");
      setLinkedSession({
        file: data,
        hash: data.contentHash,
        crlf: normalized !== content && !content.replace(/\r\n/g, "").includes("\n"),
        active: true,
        conflicted: false,
      });
      setLinkedTextDraft(normalized);
      setSavedLinkedText(normalized);
      setLinkedConflict(false);
      setLinkedMarkdownDirty(false);
    } catch (err) {
      console.error("Failed to read linked file:", err);
      setLinkedSession(null);
      toast.error("Failed to read linked file from disk");
    } finally {
      setLinkedLoading(false);
    }
  }, [artifact.id, artifact.linkedFilePath, editorId]);

  useEffect(() => {
    loadLinkedFile();
  }, [loadLinkedFile]);

  const reloadLinkedFile = () => {
    if (linkedLoading || plainSavePending.current) return;
    if (linkedDirty && !window.confirm("Discard your edits in Wren and reload the file from disk?")) return;
    if (linkedSession) linkedSession.active = false;
    void loadLinkedFile();
  };

  const handleSaveTitle = async () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === artifact.title) {
      setTitleDraft(artifact.title);
      return;
    }
    try {
      const updated = await updateProjectArtifact(artifact.id, {
        title: trimmed,
      });
      onArtifactUpdated(updated);
    } catch (err) {
      console.error("Failed to rename artifact:", err);
      toast.error("Failed to rename artifact");
      setTitleDraft(artifact.title);
    }
  };

  const handleToggleAiContext = async () => {
    try {
      const updated = await updateProjectArtifact(artifact.id, {
        includeInAiContext: !artifact.includeInAiContext,
      });
      onArtifactUpdated(updated);
    } catch (err) {
      console.error("Failed to update AI context flag:", err);
      toast.error("Failed to update AI context toggle");
    }
  };

  const handleSaveInAppMarkdown = useCallback(
    async (_attachmentId: number, content: string) => {
      const updated = await updateProjectArtifact(artifact.id, {
        contentMd: content,
      });
      onArtifactUpdated(updated);
    },
    [artifact.id, onArtifactUpdated],
  );

  const saveLinkedText = async (content: string) => {
    if (!linkedSession?.active) return;
    if (linkedSession.conflicted) throw new Error(linkedConflictMessage);
    if (!linkedSession.hash) throw new Error("Read the linked file before you save.");
    const bytes = linkedSession.crlf ? content.replace(/\n/g, "\r\n") : content;
    const result = await writeLinkedArtifactFile(artifact.id, bytes, linkedSession.hash);
    if (result.kind === "conflict") {
      linkedSession.conflicted = true;
      if (linkedSession.active) setLinkedConflict(true);
      throw new Error(linkedConflictMessage);
    }
    linkedSession.hash = result.contentHash;
  };

  const handleSaveLinkedPlainText = async () => {
    if (!linkedDirty || linkedConflict || plainSavePending.current) return;
    plainSavePending.current = true;
    setSavingLinked(true);
    try {
      await saveLinkedText(linkedTextDraft);
      setSavedLinkedText(linkedTextDraft);
      toast.success("Saved linked file to disk");
    } catch (err) {
      console.error("Failed to save linked file:", err);
      toast.error(err instanceof Error ? err.message : "Could not save the linked file.");
    } finally {
      plainSavePending.current = false;
      setSavingLinked(false);
    }
  };

  const insertSnippet = (snippet: string) => {
    if (editorRef.current) {
      editorRef.current.appendMarkdown(snippet);
      return;
    }
    if (textareaRef.current) {
      const el = textareaRef.current;
      const start = el.selectionStart ?? linkedTextDraft.length;
      const end = el.selectionEnd ?? linkedTextDraft.length;
      const next =
        linkedTextDraft.slice(0, start) + snippet + linkedTextDraft.slice(end);
      setLinkedTextDraft(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + snippet.length, start + snippet.length);
      });
    }
  };

  const filteredPapers = useMemo(() => {
    const q = citeSearch.trim().toLowerCase();
    if (!q) return papers.slice(0, 20);
    return papers
      .filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          (p.citekey ?? "").toLowerCase().includes(q) ||
          p.creatorsDisplay.toLowerCase().includes(q),
      )
      .slice(0, 20);
  }, [papers, citeSearch]);

  const filteredHighlights = useMemo(() => {
    const q = highlightSearch.trim().toLowerCase();
    if (!q) return highlights.slice(0, 20);
    return highlights
      .filter(
        (h) =>
          (h.content ?? "").toLowerCase().includes(q) ||
          (h.comment ?? "").toLowerCase().includes(q) ||
          h.entryTitle.toLowerCase().includes(q),
      )
      .slice(0, 20);
  }, [highlights, highlightSearch]);

  const isLinked = Boolean(artifact.linkedFilePath);
  const isLinkedMarkdown =
    isLinked &&
    linkedFile?.exists &&
    !linkedFile.isBinary &&
    (linkedFile.extension === "md" || linkedFile.extension === "markdown");
  const isLinkedText =
    isLinked && linkedFile?.exists && !linkedFile.isBinary && !isLinkedMarkdown;

  const isLatex = linkedFile?.extension === "tex" || linkedFile?.extension === "latex";

  return (
    <div className="flex flex-1 flex-col min-w-0 min-h-0 bg-background">
      {/* Artifact header bar */}
      <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-border/70 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {isLinked ? (
            <FileCode className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          ) : (
            <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          )}
          {editingTitle ? (
            <Input
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={handleSaveTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSaveTitle();
                if (e.key === "Escape") {
                  setTitleDraft(artifact.title);
                  setEditingTitle(false);
                }
              }}
              className="h-6 text-xs font-medium max-w-[240px]"
              autoFocus
            />
          ) : (
            <button
              type="button"
              onClick={() => setEditingTitle(true)}
              className="text-xs font-medium text-foreground truncate hover:underline text-left"
              title="Click to rename"
            >
              {artifact.title}
            </button>
          )}
          <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
            {artifact.kind.replace("_", " ")}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {/* Insert @citekey */}
          {(!isLinked || (linkedFile?.exists && !linkedFile.isBinary)) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                  title="Insert citation from project papers"
                >
                  <AtSign className="h-3 w-3" />
                  Cite
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72 p-2">
                <Input
                  value={citeSearch}
                  onChange={(e) => setCiteSearch(e.target.value)}
                  placeholder="Filter papers by title or @citekey…"
                  className="h-7 text-xs mb-1.5"
                  onKeyDown={(e) => e.stopPropagation()}
                />
                <div className="max-h-56 overflow-y-auto">
                  {filteredPapers.length === 0 ? (
                    <p className="text-xs text-muted-foreground px-2 py-3 text-center">
                      No matching papers in project
                    </p>
                  ) : (
                    filteredPapers.map((p) => {
                      const key = p.citekey || p.key;
                      const snippet = isLatex ? `\\cite{${key}}` : `@${key}`;
                      return (
                        <DropdownMenuItem
                          key={p.id}
                          onClick={() => insertSnippet(snippet)}
                          className="flex flex-col items-start gap-0.5 py-1.5 cursor-pointer"
                        >
                          <span className="text-xs font-medium line-clamp-1">
                            {p.title}
                          </span>
                          <span className="text-[11px] font-mono text-primary">
                            {snippet}
                          </span>
                        </DropdownMenuItem>
                      );
                    })
                  )}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Embed [[highlight]] */}
          {(!isLinked || isLinkedMarkdown) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                  title="Embed a highlight quote from project papers"
                >
                  <Highlighter className="h-3 w-3" />
                  Highlight
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-80 p-2">
                <Input
                  value={highlightSearch}
                  onChange={(e) => setHighlightSearch(e.target.value)}
                  placeholder="Search project highlights…"
                  className="h-7 text-xs mb-1.5"
                  onKeyDown={(e) => e.stopPropagation()}
                />
                <div className="max-h-60 overflow-y-auto">
                  {filteredHighlights.length === 0 ? (
                    <p className="text-xs text-muted-foreground px-2 py-3 text-center">
                      No highlights in project papers yet
                    </p>
                  ) : (
                    filteredHighlights.map((h) => {
                      const quote = highlightQuote(h);
                      const cite = h.citekey ? `@${h.citekey}` : h.entryTitle;
                      return (
                        <DropdownMenuItem
                          key={h.annotationId}
                          onClick={() => insertSnippet(highlightMarkdown(h))}
                          className="flex flex-col items-start gap-0.5 py-1.5 cursor-pointer"
                        >
                          <span className="text-xs line-clamp-2 text-foreground">
                            “{quote}”
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {cite} · p. {h.pageNumber}
                          </span>
                        </DropdownMenuItem>
                      );
                    })
                  )}
                </div>
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* Insert [[RQ]] */}
          {questions.length > 0 &&
            (!isLinked || (linkedFile?.exists && !linkedFile.isBinary)) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                    title="Insert Research Question reference"
                  >
                    <HelpCircle className="h-3 w-3" />
                    RQ
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel className="text-[11px]">
                    Research Questions
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  {questions.map((q) => (
                    <DropdownMenuItem
                      key={q.id}
                      onClick={() => insertSnippet(`[[${q.code}]]`)}
                      className="flex items-start gap-2 cursor-pointer"
                    >
                      <span className="font-mono text-[11px] font-semibold text-primary shrink-0">
                        {q.code}
                      </span>
                      <span className="text-xs line-clamp-2">{q.text}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}

          {/* In AI ctx toggle */}
          <button
            type="button"
            onClick={handleToggleAiContext}
            title={
              artifact.includeInAiContext
                ? "Included in Companion AI context (click to exclude)"
                : "Excluded from Companion AI context (click to include)"
            }
            className={cn(
              "h-6 px-2 rounded text-[11px] font-medium border transition-colors",
              artifact.includeInAiContext
                ? "border-primary/40 bg-primary/10 text-primary"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            In AI ctx
          </button>

          {isLinked && (
            <>
              <Button
                variant="ghost"
                size="icon-xs"
                className="h-6 w-6"
                onClick={reloadLinkedFile}
                disabled={linkedLoading || savingLinked}
                title="Reload from disk"
              >
                <RefreshCw className="h-3 w-3" />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                className="h-6 w-6"
                onClick={() => {
                  if (artifact.linkedFilePath) {
                    openFileWithDefaultApp(artifact.linkedFilePath).catch(() =>
                      toast.error("Failed to open file"),
                    );
                  }
                }}
                title="Open in default app"
              >
                <ExternalLink className="h-3 w-3" />
              </Button>
            </>
          )}

          <Button
            variant="ghost"
            size="icon-xs"
            className="h-6 w-6 text-muted-foreground hover:text-destructive"
            onClick={() => onArtifactDeleted(artifact.id)}
            title="Remove from project"
          >
            <Trash2 className="h-3 w-3" />
          </Button>

          {onClosePane && (
            <Button
              variant="ghost"
              size="icon-xs"
              className="h-6 w-6 text-muted-foreground"
              onClick={onClosePane}
              title="Close split pane"
            >
              <X className="h-3 w-3" />
            </Button>
          )}
        </div>
      </div>

      {/* Linked file path sub-strip */}
      {isLinked && (
        <div className="flex items-center justify-between gap-2 px-4 py-1 border-b border-border/50 bg-muted/25 text-[11px] text-muted-foreground shrink-0">
          <span className="font-mono truncate" title={artifact.linkedFilePath ?? ""}>
            {artifact.linkedFilePath}
          </span>
          {isLinkedText && linkedDirty && (
            <Button
              size="sm"
              className="h-5 px-2 text-[11px] gap-1 shrink-0"
              onClick={handleSaveLinkedPlainText}
              disabled={savingLinked || linkedConflict}
            >
              <Save className="h-3 w-3" />
              Save to disk
            </Button>
          )}
        </div>
      )}
      {linkedConflict && (
        <p role="alert" className="shrink-0 px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
          {linkedConflictMessage}
        </p>
      )}

      {/* Body */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {!isLinked ? (
          <RichMarkdownEditor
            key={`artifact-${artifact.id}`}
            ref={editorRef}
            content={inAppMarkdown}
            attachmentId={editorId}
            showToolbar={true}
            showReindex={false}
            reindexOnUnmount={false}
            onSave={handleSaveInAppMarkdown}
            onDirtyChange={(dirty) => { inAppDirty.current = dirty; }}
            projectCompletion={projectCompletion}
            className="flex-1 min-h-0"
          />
        ) : linkedLoading ? (
          <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
            Reading live file from disk…
          </div>
        ) : !linkedFile?.exists ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
            <AlertTriangle className="h-5 w-5 text-amber-500" />
            <p className="text-sm font-medium text-foreground">
              Linked file not found on disk
            </p>
            <p className="text-xs font-mono text-muted-foreground max-w-md break-all">
              {artifact.linkedFilePath}
            </p>
            <Button variant="outline" size="sm" onClick={loadLinkedFile}>
              Retry
            </Button>
          </div>
        ) : linkedFile.isBinary ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <FileText className="h-8 w-8 text-muted-foreground/50" />
            <div>
              <p className="text-sm font-medium text-foreground">
                {linkedFile.fileName}
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Linked local file (not duplicated in Wren)
                {linkedFile.fileSize != null
                  ? ` · ${(linkedFile.fileSize / 1024).toFixed(1)} KB`
                  : ""}
              </p>
            </div>
            <Button
              size="sm"
              className="gap-1.5"
              onClick={() => {
                if (artifact.linkedFilePath) {
                  openFileWithDefaultApp(artifact.linkedFilePath).catch(() =>
                    toast.error("Failed to open file"),
                  );
                }
              }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open with Default App
            </Button>
          </div>
        ) : isLinkedMarkdown ? (
          <RichMarkdownEditor
            key={`linked-md-${artifact.id}`}
            ref={editorRef}
            content={linkedTextDraft}
            attachmentId={editorId}
            showToolbar={true}
            showReindex={false}
            reindexOnUnmount={false}
            onSave={(_, content) => saveLinkedText(content)}
            onDirtyChange={setLinkedMarkdownDirty}
            projectCompletion={projectCompletion}
            className="flex-1 min-h-0"
          />
        ) : (
          <textarea
            ref={textareaRef}
            value={linkedTextDraft}
            onChange={(e) => {
              setLinkedTextDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                handleSaveLinkedPlainText();
              }
            }}
            spellCheck={false}
            className="flex-1 w-full resize-none bg-background p-5 font-mono text-[13px] leading-relaxed text-foreground focus:outline-none"
          />
        )}
      </div>
    </div>
  );
}

export function ProjectDraftsView({
  ref,
  collectionId,
  artifacts,
  activeArtifactId,
  onSelectArtifact,
  onArtifactUpdated,
  onArtifactDeleted,
  onCreateDraft,
  onLinkLocalFile,
  papers,
  questions,
}: ProjectDraftsViewProps) {
  const primaryEditorRef = useRef<RichMarkdownEditorRef | null>(null);
  const secondaryEditorRef = useRef<RichMarkdownEditorRef | null>(null);
  const [secondaryArtifactId, setSecondaryArtifactId] = useState<number | null>(
    null,
  );
  const [highlights, setHighlights] = useState<ProjectHighlightItem[]>([]);

  useImperativeHandle(ref, () => ({
    async flushMarkdown() {
      await Promise.all([
        primaryEditorRef.current?.flush(),
        secondaryEditorRef.current?.flush(),
      ]);
    },
  }), []);

  useEffect(() => {
    let cancelled = false;
    getProjectHighlights(collectionId)
      .then((items) => {
        if (!cancelled) setHighlights(items);
      })
      .catch(() => {
        if (!cancelled) setHighlights([]);
      });
    return () => {
      cancelled = true;
    };
  }, [collectionId]);

  const activeArtifact =
    artifacts.find((a) => a.id === activeArtifactId) ?? artifacts[0] ?? null;
  const secondaryArtifact = secondaryArtifactId
    ? artifacts.find((a) => a.id === secondaryArtifactId) ?? null
    : null;

  const otherArtifacts = artifacts.filter((a) => a.id !== activeArtifact?.id);

  if (!activeArtifact) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <FileText className="h-7 w-7 text-muted-foreground/40" />
        <div>
          <p className="text-sm font-medium text-foreground">
            No drafts or rough notes attached yet
          </p>
          <p className="text-xs text-muted-foreground mt-1 max-w-md">
            Write Markdown drafts and rough notes directly in Wren, or link live
            local files (.md, .tex, .typ, .pdf) from your manuscript repository.
          </p>
        </div>
        <div className="flex items-center gap-2 mt-1">
          <Button
            size="sm"
            className="h-7 text-xs"
            onClick={() => onCreateDraft("draft")}
          >
            New Draft
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => onCreateDraft("rough_note")}
          >
            New Rough Note
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={onLinkLocalFile}
          >
            Link Local File…
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      {/* Drafts switcher / side-by-side bar */}
      <div className="flex items-center justify-between gap-2 px-4 py-1.5 border-b border-border/60 bg-muted/20 shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto min-w-0">
          {artifacts.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onSelectArtifact(a.id)}
              className={cn(
                "px-2.5 py-1 rounded text-xs truncate max-w-[180px] transition-colors",
                a.id === activeArtifact.id
                  ? "bg-background text-foreground font-medium border border-border/80 shadow-[0_1px_1px_rgba(0,0,0,0.03)]"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/60",
              )}
            >
              {a.title}
            </button>
          ))}
        </div>

        {otherArtifacts.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant={secondaryArtifact ? "secondary" : "ghost"}
                size="sm"
                className="h-6 px-2 text-[11px] gap-1 shrink-0"
              >
                <Columns2 className="h-3 w-3" />
                {secondaryArtifact ? "Split Active" : "Side-by-Side"}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="text-[11px]">
                Open in second pane
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {otherArtifacts.map((a) => (
                <DropdownMenuItem
                  key={a.id}
                  onClick={() => setSecondaryArtifactId(a.id)}
                  className="text-xs cursor-pointer"
                >
                  {a.title}
                </DropdownMenuItem>
              ))}
              {secondaryArtifact && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setSecondaryArtifactId(null)}
                    className="text-xs text-muted-foreground cursor-pointer"
                  >
                    Close side-by-side
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      {/* Single or side-by-side panes */}
      <div className="flex flex-1 min-h-0 divide-x divide-border/70 overflow-hidden">
        <ArtifactEditorPane
          key={activeArtifact.id}
          editorRef={primaryEditorRef}
          artifact={activeArtifact}
          papers={papers}
          questions={questions}
          highlights={highlights}
          onArtifactUpdated={onArtifactUpdated}
          onArtifactDeleted={onArtifactDeleted}
        />
        {secondaryArtifact && secondaryArtifact.id !== activeArtifact.id && (
          <ArtifactEditorPane
            key={secondaryArtifact.id}
            editorRef={secondaryEditorRef}
            artifact={secondaryArtifact}
            papers={papers}
            questions={questions}
            highlights={highlights}
            onArtifactUpdated={onArtifactUpdated}
            onArtifactDeleted={(id) => {
              if (secondaryArtifactId === id) setSecondaryArtifactId(null);
              onArtifactDeleted(id);
            }}
            onClosePane={() => setSecondaryArtifactId(null)}
          />
        )}
      </div>
    </div>
  );
}
