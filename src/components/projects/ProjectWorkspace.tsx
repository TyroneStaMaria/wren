import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  Download,
  FileCode,
  FilePlus2,
  FileText,
  FolderOpen,
  Highlighter,
  Link2,
  MessageSquare,
  Pencil,
  Plus,
  Search,
  StickyNote,
  Table2,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  createProjectArtifact,
  createProjectQuestion,
  deleteProjectArtifact,
  deleteProjectQuestion,
  exportProjectBibtex,
  getCollections,
  getEntries,
  getProjectWorkspace,
  linkEntryToQuestion,
  unlinkEntryFromQuestion,
  updateProjectArtifact,
  updateProjectMetadata,
  updateProjectQuestion,
} from "@/services/tauri";
import type {
  EntryQuestionLink,
  EntrySummary,
  ProjectArtifact,
  ProjectQuestion,
  ProjectStatus,
  ProjectWorkspaceData,
  ReadingStatus,
} from "@/types/schema";
import { useLibraryStore } from "@/stores/libraryStore";
import { useTabStore } from "@/stores/tabStore";
import { toast } from "@/stores/toastStore";
import { cn } from "@/lib/utils";
import { AddByIdentifierDialog } from "@/components/dialogs/AddByIdentifierDialog";
import { CompanionChat } from "@/components/companion/CompanionChat";
import { ProjectSynthesisMatrix } from "./ProjectSynthesisMatrix";
import { waitForMarkdownSave } from "@/components/editor/RichMarkdownEditor";
import { ProjectDraftsView, type ProjectDraftsViewRef } from "./ProjectDraftsView";

type CanvasTab = "papers" | "matrix" | "drafts" | "companion";

const PROJECT_STATUSES: { value: ProjectStatus; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "writing", label: "Writing" },
  { value: "archived", label: "Archived" },
];

const READING_STATUS_FILTERS: { value: "all" | ReadingStatus; label: string }[] = [
  { value: "all", label: "All" },
  { value: "inbox", label: "Inbox" },
  { value: "reading", label: "Reading" },
  { value: "read", label: "Read" },
  { value: "archived", label: "Archived" },
];

interface ProjectWorkspaceProps {
  collectionId: number;
}

export function ProjectWorkspace({ collectionId }: ProjectWorkspaceProps) {
  const draftsRef = useRef<ProjectDraftsViewRef | null>(null);
  const {
    setCollections,
    setActiveCollection,
    entryVersion,
  } = useLibraryStore();
  const { openTab, tabs, updateTab } = useTabStore();

  const [workspace, setWorkspace] = useState<ProjectWorkspaceData | null>(null);
  const [papers, setPapers] = useState<EntrySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [canvasTab, setCanvasTab] = useState<CanvasTab>("papers");

  // Filters on Papers tab
  const [activeQuestionId, setActiveQuestionId] = useState<number | null>(null);
  const [readingFilter, setReadingFilter] = useState<"all" | ReadingStatus>("all");
  const [paperSearch, setPaperSearch] = useState("");
  const [showAddIdentifier, setShowAddIdentifier] = useState(false);

  // Active draft in Drafts tab
  const [activeArtifactId, setActiveArtifactId] = useState<number | null>(null);

  // Inline project metadata editing
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");

  // Inline RQ creation & editing
  const [addingQuestion, setAddingQuestion] = useState(false);
  const [newQuestionCode, setNewQuestionCode] = useState("");
  const [newQuestionText, setNewQuestionText] = useState("");
  const [editingQuestionId, setEditingQuestionId] = useState<number | null>(null);
  const [editQuestionCode, setEditQuestionCode] = useState("");
  const [editQuestionText, setEditQuestionText] = useState("");
  const [editQuestionNotes, setEditQuestionNotes] = useState("");

  // Relevance note editing inside RQ link menu
  const [relevanceDrafts, setRelevanceDrafts] = useState<Record<string, string>>({});

  const loadWorkspace = useCallback(async () => {
    try {
      const [ws, entryList] = await Promise.all([
        getProjectWorkspace(collectionId),
        getEntries({ collectionId }),
      ]);
      setWorkspace(ws);
      setPapers(entryList);
      setTitleDraft(ws.project.name);
      setDescDraft(ws.project.description ?? "");
      setActiveArtifactId((prev) => {
        if (prev && ws.artifacts.some((a) => a.id === prev)) return prev;
        return ws.artifacts[0]?.id ?? null;
      });
    } catch (err) {
      console.error("Failed to load project workspace:", err);
      toast.error("Failed to load project workspace");
    } finally {
      setLoading(false);
    }
  }, [collectionId]);

  useEffect(() => {
    setLoading(true);
    setActiveQuestionId(null);
    setReadingFilter("all");
    setPaperSearch("");
    loadWorkspace();
  }, [collectionId, loadWorkspace]);

  // Reload papers when library entries change (e.g. after DOI import or reading status edit)
  useEffect(() => {
    if (entryVersion === 0) return;
    getEntries({ collectionId })
      .then(setPapers)
      .catch(() => {});
  }, [collectionId, entryVersion]);

  const syncSidebarCollections = useCallback(async () => {
    try {
      const cols = await getCollections();
      setCollections(cols);
    } catch {
      // non-fatal
    }
  }, [setCollections]);

  const handleSaveProjectTitle = async () => {
    setEditingTitle(false);
    if (!workspace) return;
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === workspace.project.name) {
      setTitleDraft(workspace.project.name);
      return;
    }
    try {
      const updated = await updateProjectMetadata(collectionId, { name: trimmed });
      setWorkspace((prev) => (prev ? { ...prev, project: updated } : prev));
      const projectTab = tabs.find(
        (t) => t.type === "collection" && t.data?.collectionId === collectionId,
      );
      if (projectTab) {
        updateTab(projectTab.id, { title: updated.name });
      }
      await syncSidebarCollections();
    } catch (err) {
      console.error("Failed to rename project:", err);
      toast.error("Failed to rename project");
      setTitleDraft(workspace.project.name);
    }
  };

  const handleSaveProjectDescription = async () => {
    setEditingDesc(false);
    if (!workspace) return;
    const next = descDraft.trim();
    if (next === (workspace.project.description ?? "")) return;
    try {
      const updated = await updateProjectMetadata(collectionId, {
        description: next,
      });
      setWorkspace((prev) => (prev ? { ...prev, project: updated } : prev));
    } catch (err) {
      console.error("Failed to update framing:", err);
      toast.error("Failed to save project framing");
    }
  };

  const handleStatusChange = async (status: ProjectStatus) => {
    if (!workspace || workspace.project.status === status) return;
    try {
      const updated = await updateProjectMetadata(collectionId, { status });
      setWorkspace((prev) => (prev ? { ...prev, project: updated } : prev));
      await syncSidebarCollections();
    } catch (err) {
      console.error("Failed to update project status:", err);
      toast.error("Failed to update project status");
    }
  };

  // --- Research Questions ---

  const handleCreateQuestion = async () => {
    const text = newQuestionText.trim();
    if (!text) return;
    try {
      await createProjectQuestion({
        collectionId,
        code: newQuestionCode.trim() || undefined,
        text,
      });
      setNewQuestionCode("");
      setNewQuestionText("");
      setAddingQuestion(false);
      await loadWorkspace();
    } catch (err) {
      console.error("Failed to create RQ:", err);
      toast.error("Failed to add research question");
    }
  };

  const startEditingQuestion = (q: ProjectQuestion) => {
    setEditingQuestionId(q.id);
    setEditQuestionCode(q.code);
    setEditQuestionText(q.text);
    setEditQuestionNotes(q.notes ?? "");
  };

  const handleSaveQuestion = async (id: number) => {
    if (!editQuestionText.trim()) return;
    try {
      await updateProjectQuestion(id, {
        code: editQuestionCode.trim() || undefined,
        text: editQuestionText.trim(),
        notes: editQuestionNotes,
      });
      setEditingQuestionId(null);
      await loadWorkspace();
    } catch (err) {
      console.error("Failed to update RQ:", err);
      toast.error("Failed to update research question");
    }
  };

  const handleDeleteQuestion = async (id: number) => {
    try {
      await deleteProjectQuestion(id);
      if (activeQuestionId === id) setActiveQuestionId(null);
      await loadWorkspace();
    } catch (err) {
      console.error("Failed to delete RQ:", err);
      toast.error("Failed to delete research question");
    }
  };

  const handleToggleEntryQuestion = async (
    entryId: number,
    questionId: number,
    isLinked: boolean,
  ) => {
    try {
      if (isLinked) {
        await unlinkEntryFromQuestion(entryId, questionId);
      } else {
        const draftKey = `${entryId}:${questionId}`;
        await linkEntryToQuestion(
          entryId,
          questionId,
          relevanceDrafts[draftKey] ?? null,
        );
      }
      await loadWorkspace();
    } catch (err) {
      console.error("Failed to update RQ link:", err);
      toast.error("Failed to update RQ link");
    }
  };

  const handleSaveRelevanceNote = async (entryId: number, questionId: number) => {
    const draftKey = `${entryId}:${questionId}`;
    const note = relevanceDrafts[draftKey] ?? "";
    try {
      await linkEntryToQuestion(entryId, questionId, note);
      await loadWorkspace();
      toast.success("Saved relevance note");
    } catch (err) {
      console.error("Failed to save relevance note:", err);
      toast.error("Failed to save relevance note");
    }
  };

  // --- Artifacts (Drafts, Rough Notes, Linked Local Files) ---

  const handleCreateInAppArtifact = async (kind: "draft" | "rough_note") => {
    const defaultTitle =
      kind === "draft" ? "Untitled Draft" : "Rough Notes";
    try {
      const created = await createProjectArtifact({
        collectionId,
        kind,
        title: defaultTitle,
        contentMd: `# ${defaultTitle}\n\n`,
        includeInAiContext: true,
      });
      setWorkspace((prev) =>
        prev ? { ...prev, artifacts: [created, ...prev.artifacts] } : prev,
      );
      setActiveArtifactId(created.id);
      setCanvasTab("drafts");
    } catch (err) {
      console.error("Failed to create artifact:", err);
      toast.error("Failed to create document");
    }
  };

  const handleLinkLocalFile = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Link local draft, protocol, or study document",
        filters: [
          {
            name: "Research Documents",
            extensions: [
              "md",
              "markdown",
              "tex",
              "typ",
              "txt",
              "pdf",
              "qmd",
              "rmd",
              "bib",
              "org",
            ],
          },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      if (!selected || typeof selected !== "string") return;

      const fileName = selected.split(/[\\/]/).pop() || selected;
      const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
      const kind =
        ext === "pdf"
          ? "protocol"
          : ["md", "markdown", "tex", "typ"].includes(ext)
            ? "draft"
            : "file";

      const created = await createProjectArtifact({
        collectionId,
        kind,
        title: fileName,
        linkedFilePath: selected,
        includeInAiContext: true,
      });
      setWorkspace((prev) =>
        prev ? { ...prev, artifacts: [created, ...prev.artifacts] } : prev,
      );
      setActiveArtifactId(created.id);
      setCanvasTab("drafts");
      toast.success(`Linked ${fileName}`);
    } catch (err) {
      console.error("Failed to link local file:", err);
      toast.error("Failed to link local file");
    }
  };

  const handleToggleArtifactAiContext = async (
    artifact: ProjectArtifact,
    e: React.MouseEvent,
  ) => {
    e.stopPropagation();
    try {
      const updated = await updateProjectArtifact(artifact.id, {
        includeInAiContext: !artifact.includeInAiContext,
      });
      setWorkspace((prev) =>
        prev
          ? {
              ...prev,
              artifacts: prev.artifacts.map((a) =>
                a.id === updated.id ? updated : a,
              ),
            }
          : prev,
      );
    } catch (err) {
      console.error("Failed to toggle AI context:", err);
      toast.error("Failed to update AI context toggle");
    }
  };

  const handleArtifactUpdated = useCallback((updated: ProjectArtifact) => {
    setWorkspace((prev) =>
      prev
        ? {
            ...prev,
            artifacts: prev.artifacts.map((a) =>
              a.id === updated.id ? updated : a,
            ),
          }
        : prev,
    );
  }, []);

  const handleArtifactDeleted = useCallback(
    async (id: number) => {
      try {
        await deleteProjectArtifact(id);
        setWorkspace((prev) => {
          if (!prev) return prev;
          const remaining = prev.artifacts.filter((a) => a.id !== id);
          if (activeArtifactId === id) {
            setActiveArtifactId(remaining[0]?.id ?? null);
          }
          return { ...prev, artifacts: remaining };
        });
        toast.success("Removed document from project");
      } catch (err) {
        console.error("Failed to delete artifact:", err);
        toast.error("Failed to remove document");
      }
    },
    [activeArtifactId],
  );

  // --- Export Project .bib ---

  const handleExportBibtex = async (
    citedOnly: boolean,
    mode: "save" | "copy",
  ) => {
    if (!workspace) return;
    try {
      if (citedOnly) {
        await Promise.all([
          draftsRef.current?.flushMarkdown(),
          ...workspace.artifacts.map(({ id }) => waitForMarkdownSave(-id)),
        ]);
      }
      const result = await exportProjectBibtex(collectionId, citedOnly);
      if (result.entryCount === 0) {
        toast.info(
          citedOnly
            ? "No cited library papers found in this project's drafts"
            : "No papers in this project to export",
        );
        return;
      }

      if (mode === "copy") {
        await writeText(result.bibtex);
        toast.success(
          `Copied ${result.entryCount} BibTeX ${result.entryCount === 1 ? "entry" : "entries"}`,
        );
        return;
      }

      const safeName = workspace.project.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const suffix = citedOnly ? "-cited" : "";
      const filePath = await save({
        defaultPath: `${safeName || "project"}${suffix}.bib`,
        filters: [{ name: "BibTeX", extensions: ["bib"] }],
      });
      if (!filePath) return;

      await writeTextFile(filePath, result.bibtex);
      toast.success(
        `Exported ${result.entryCount} ${result.entryCount === 1 ? "entry" : "entries"} to .bib`,
      );
    } catch (err) {
      console.error("Failed to export project BibTeX:", err);
      toast.error("Failed to export project .bib");
    }
  };

  // --- Paper Filtering & Linking Maps ---

  const linksByEntryId = useMemo(() => {
    const map = new Map<number, EntryQuestionLink[]>();
    for (const link of workspace?.questionLinks ?? []) {
      const list = map.get(link.entryId) ?? [];
      list.push(link);
      map.set(link.entryId, list);
    }
    return map;
  }, [workspace?.questionLinks]);

  const questionsById = useMemo(() => {
    const map = new Map<number, ProjectQuestion>();
    for (const q of workspace?.questions ?? []) {
      map.set(q.id, q);
    }
    return map;
  }, [workspace?.questions]);

  const filteredPapers = useMemo(() => {
    let list = papers;

    if (activeQuestionId !== null) {
      const linkedIds = new Set(
        (workspace?.questionLinks ?? [])
          .filter((l) => l.questionId === activeQuestionId)
          .map((l) => l.entryId),
      );
      list = list.filter((p) => linkedIds.has(p.id));
    }

    if (readingFilter !== "all") {
      list = list.filter((p) => (p.readingStatus ?? "inbox") === readingFilter);
    }

    const q = paperSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (p) =>
          p.title.toLowerCase().includes(q) ||
          p.creatorsDisplay.toLowerCase().includes(q) ||
          (p.venue ?? "").toLowerCase().includes(q) ||
          (p.citekey ?? "").toLowerCase().includes(q) ||
          (p.year ?? "").includes(q),
      );
    }

    return list;
  }, [papers, workspace?.questionLinks, activeQuestionId, readingFilter, paperSearch]);

  const activeQuestion = activeQuestionId
    ? questionsById.get(activeQuestionId) ?? null
    : null;

  const handleOpenEntry = useCallback(
    (entryId: number, title?: string) => {
      const paper = papers.find((p) => p.id === entryId);
      openTab({
        type: "entry",
        title: title || paper?.title || `Entry ${entryId}`,
        entryId: String(entryId),
      });
    },
    [papers, openTab],
  );

  if (loading && !workspace) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
        Loading project workspace…
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <FolderOpen className="h-6 w-6 opacity-40" />
        <span>Project not found.</span>
      </div>
    );
  }

  const { project, questions, artifacts } = workspace;

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden bg-background">
      {/* =================================================
          LEFT CONTEXT RAIL
         ================================================= */}
      <aside className="w-[310px] shrink-0 border-r border-border/80 bg-[hsl(var(--sidebar))] flex flex-col min-h-0">
        <ScrollArea className="flex-1">
          <div className="p-4 space-y-5">
            {/* Project Title, Status & Framing */}
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span
                    className="h-2.5 w-2.5 rounded-full shrink-0"
                    style={{
                      backgroundColor:
                        project.color || "hsl(var(--primary))",
                    }}
                  />
                  {editingTitle ? (
                    <Input
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onBlur={handleSaveProjectTitle}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleSaveProjectTitle();
                        if (e.key === "Escape") {
                          setTitleDraft(project.name);
                          setEditingTitle(false);
                        }
                      }}
                      className="h-7 font-serif text-base font-medium"
                      autoFocus
                    />
                  ) : (
                    <h1
                      onClick={() => setEditingTitle(true)}
                      title="Click to rename project"
                      className="font-serif text-[18px] font-medium leading-snug text-foreground truncate cursor-text hover:underline"
                    >
                      {project.name}
                    </h1>
                  )}
                </div>
              </div>

              {/* Status segmented pill */}
              <div className="flex items-center gap-1 pt-0.5">
                {PROJECT_STATUSES.map((st) => (
                  <button
                    key={st.value}
                    type="button"
                    onClick={() => handleStatusChange(st.value)}
                    className={cn(
                      "px-2 py-0.5 rounded text-[11px] font-medium transition-colors",
                      project.status === st.value
                        ? "bg-primary/12 text-primary"
                        : "text-muted-foreground hover:text-foreground hover:bg-muted/70",
                    )}
                  >
                    {st.label}
                  </button>
                ))}
                <span className="ml-auto text-[11px] font-mono tabular-nums text-muted-foreground">
                  {papers.length} {papers.length === 1 ? "paper" : "papers"}
                </span>
              </div>

              {/* Concise research framing */}
              {editingDesc ? (
                <textarea
                  value={descDraft}
                  onChange={(e) => setDescDraft(e.target.value)}
                  onBlur={handleSaveProjectDescription}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      handleSaveProjectDescription();
                    }
                    if (e.key === "Escape") {
                      setDescDraft(project.description ?? "");
                      setEditingDesc(false);
                    }
                  }}
                  rows={3}
                  placeholder="Describe your research framing, scope, or hypothesis…"
                  autoFocus
                  className="w-full resize-none rounded-md border border-primary/50 bg-background px-2.5 py-1.5 text-xs leading-relaxed text-foreground focus:outline-none"
                />
              ) : (
                <p
                  onClick={() => setEditingDesc(true)}
                  className={cn(
                    "text-xs leading-relaxed rounded-md px-2 py-1.5 -mx-2 cursor-text transition-colors hover:bg-muted/60",
                    project.description
                      ? "text-muted-foreground"
                      : "text-muted-foreground/50 italic",
                  )}
                >
                  {project.description || "Add concise research framing…"}
                </p>
              )}
            </div>

            <div className="border-t border-border/60" />

            {/* Research Questions */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Research Questions
                </h2>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="h-5 w-5 text-muted-foreground hover:text-foreground"
                  onClick={() => setAddingQuestion(true)}
                  title="Add Research Question"
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>

              {addingQuestion && (
                <div className="rounded-md border border-border bg-background p-2.5 space-y-2">
                  <div className="flex items-center gap-1.5">
                    <Input
                      value={newQuestionCode}
                      onChange={(e) => setNewQuestionCode(e.target.value)}
                      placeholder={`RQ${questions.length + 1}`}
                      className="h-6 w-16 font-mono text-xs"
                    />
                    <span className="text-[11px] text-muted-foreground">
                      Code (optional)
                    </span>
                  </div>
                  <textarea
                    value={newQuestionText}
                    onChange={(e) => setNewQuestionText(e.target.value)}
                    placeholder="What are you investigating?"
                    rows={2}
                    autoFocus
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        handleCreateQuestion();
                      }
                      if (e.key === "Escape") {
                        setAddingQuestion(false);
                        setNewQuestionText("");
                        setNewQuestionCode("");
                      }
                    }}
                    className="w-full resize-none rounded border border-border bg-background px-2 py-1 text-xs text-foreground focus:border-primary/60 focus:outline-none"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 text-xs"
                      onClick={() => {
                        setAddingQuestion(false);
                        setNewQuestionText("");
                        setNewQuestionCode("");
                      }}
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      className="h-6 text-xs"
                      onClick={handleCreateQuestion}
                      disabled={!newQuestionText.trim()}
                    >
                      Add RQ
                    </Button>
                  </div>
                </div>
              )}

              {questions.length === 0 && !addingQuestion ? (
                <button
                  type="button"
                  onClick={() => setAddingQuestion(true)}
                  className="w-full rounded-md border border-dashed border-border/80 px-3 py-2.5 text-left text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground transition-colors"
                >
                  + Add RQ1 to frame this project and link papers
                </button>
              ) : (
                <div className="space-y-1.5">
                  {questions.map((q) => {
                    const isSelected = activeQuestionId === q.id;
                    const isEditing = editingQuestionId === q.id;

                    if (isEditing) {
                      return (
                        <div
                          key={q.id}
                          className="rounded-md border border-primary/50 bg-background p-2.5 space-y-2"
                        >
                          <Input
                            value={editQuestionCode}
                            onChange={(e) => setEditQuestionCode(e.target.value)}
                            className="h-6 w-20 font-mono text-xs"
                          />
                          <textarea
                            value={editQuestionText}
                            onChange={(e) => setEditQuestionText(e.target.value)}
                            rows={2}
                            className="w-full resize-none rounded border border-border bg-background px-2 py-1 text-xs focus:border-primary/60 focus:outline-none"
                          />
                          <textarea
                            value={editQuestionNotes}
                            onChange={(e) => setEditQuestionNotes(e.target.value)}
                            rows={2}
                            placeholder="Optional notes on this RQ…"
                            className="w-full resize-none rounded border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground focus:border-primary/60 focus:outline-none"
                          />
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-6 text-xs"
                              onClick={() => setEditingQuestionId(null)}
                            >
                              Cancel
                            </Button>
                            <Button
                              size="sm"
                              className="h-6 text-xs"
                              onClick={() => handleSaveQuestion(q.id)}
                            >
                              Save
                            </Button>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={q.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setActiveQuestionId(isSelected ? null : q.id);
                          setCanvasTab("papers");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setActiveQuestionId(isSelected ? null : q.id);
                            setCanvasTab("papers");
                          }
                        }}
                        className={cn(
                          "group rounded-md border px-2.5 py-2 transition-colors cursor-pointer",
                          isSelected
                            ? "border-primary/50 bg-primary/8"
                            : "border-border/60 bg-background/70 hover:border-border hover:bg-background",
                        )}
                      >
                        <div className="flex items-start justify-between gap-1.5">
                          <span className="font-mono text-[11px] font-semibold text-primary">
                            {q.code}
                          </span>
                          <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                startEditingQuestion(q);
                              }}
                              title={`Edit ${q.code}`}
                              className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteQuestion(q.id);
                              }}
                              title={`Delete ${q.code}`}
                              className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                        <p className="text-xs leading-snug text-foreground mt-0.5">
                          {q.text}
                        </p>
                        {q.notes && (
                          <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">
                            {q.notes}
                          </p>
                        )}
                        <div className="flex items-center gap-2.5 mt-1.5 text-[11px] font-mono tabular-nums text-muted-foreground">
                          <span>
                            {q.paperCount}{" "}
                            {q.paperCount === 1 ? "paper" : "papers"}
                          </span>
                          <span>·</span>
                          <span>
                            {q.noteCount} {q.noteCount === 1 ? "note" : "notes"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <div className="border-t border-border/60" />

            {/* Attached Drafts & Rough Notes */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Drafts & Rough Notes
                </h2>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="h-5 w-5 text-muted-foreground hover:text-foreground"
                      title="Add draft, rough note, or link local file"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    <DropdownMenuItem
                      onClick={() => handleCreateInAppArtifact("draft")}
                      className="text-xs cursor-pointer"
                    >
                      <FilePlus2 className="h-3.5 w-3.5 mr-2" />
                      New Markdown Draft
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => handleCreateInAppArtifact("rough_note")}
                      className="text-xs cursor-pointer"
                    >
                      <StickyNote className="h-3.5 w-3.5 mr-2" />
                      New Rough Note
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={handleLinkLocalFile}
                      className="text-xs cursor-pointer"
                    >
                      <Link2 className="h-3.5 w-3.5 mr-2" />
                      Link Local File…
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {artifacts.length === 0 ? (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => handleCreateInAppArtifact("draft")}
                    className="w-full rounded-md border border-dashed border-border/80 px-3 py-2 text-left text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground transition-colors"
                  >
                    + New Draft or Rough Note
                  </button>
                  <button
                    type="button"
                    onClick={handleLinkLocalFile}
                    className="w-full rounded-md border border-dashed border-border/80 px-3 py-2 text-left text-xs text-muted-foreground hover:border-primary/40 hover:text-foreground transition-colors"
                  >
                    + Link local .md / .tex / .typ / .pdf…
                  </button>
                </div>
              ) : (
                <div className="space-y-1">
                  {artifacts.map((artifact) => {
                    const isSelected =
                      canvasTab === "drafts" && activeArtifactId === artifact.id;
                    const isLinked = Boolean(artifact.linkedFilePath);

                    return (
                      <div
                        key={artifact.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setActiveArtifactId(artifact.id);
                          setCanvasTab("drafts");
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setActiveArtifactId(artifact.id);
                            setCanvasTab("drafts");
                          }
                        }}
                        className={cn(
                          "group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs transition-colors cursor-pointer",
                          isSelected
                            ? "bg-primary/10 text-foreground font-medium"
                            : "text-foreground/85 hover:bg-muted/70",
                        )}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {isLinked ? (
                            <FileCode className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          ) : artifact.kind === "rough_note" ? (
                            <StickyNote className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <span className="truncate" title={artifact.linkedFilePath ?? artifact.title}>
                            {artifact.title}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={(e) =>
                            handleToggleArtifactAiContext(artifact, e)
                          }
                          title={
                            artifact.includeInAiContext
                              ? "Included in Companion AI context"
                              : "Excluded from Companion AI context"
                          }
                          className={cn(
                            "shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors",
                            artifact.includeInAiContext
                              ? "border-primary/40 bg-primary/10 text-primary"
                              : "border-border/80 text-muted-foreground/60 hover:text-foreground",
                          )}
                        >
                          AI ctx
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </ScrollArea>
      </aside>

      {/* =================================================
          RIGHT PROJECT CANVAS
         ================================================= */}
      <main className="flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Top sub-tab header bar */}
        <header className="flex items-center justify-between gap-4 px-5 border-b border-border/80 h-10 shrink-0 bg-background">
          <nav className="flex items-center gap-5 h-full" aria-label="Project workspace views">
            {(
              [
                {
                  id: "papers",
                  label: "Papers",
                  icon: BookOpen,
                  count: filteredPapers.length,
                },
                {
                  id: "matrix",
                  label: "Synthesis Matrix",
                  icon: Table2,
                },
                {
                  id: "drafts",
                  label: "Drafts",
                  icon: FileText,
                  count: artifacts.length,
                },
                {
                  id: "companion",
                  label: "Companion",
                  icon: MessageSquare,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = canvasTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCanvasTab(tab.id)}
                  className={cn(
                    "relative flex items-center gap-1.5 h-full text-xs font-medium transition-colors",
                    active
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                  {"count" in tab && tab.count !== undefined && (
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {tab.count}
                    </span>
                  )}
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-[2px] bg-primary rounded-full" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* One-click Export Project .bib */}
          <div className="flex items-center gap-2 shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs gap-1.5"
                >
                  <Download className="h-3 w-3" />
                  Export .bib
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel className="text-[11px]">
                  Project Bibliography
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => handleExportBibtex(false, "save")}
                  className="text-xs cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5 mr-2" />
                  Save all project papers (.bib)…
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => handleExportBibtex(true, "save")}
                  className="text-xs cursor-pointer"
                >
                  <FileCode className="h-3.5 w-3.5 mr-2" />
                  Save only cited in drafts (.bib)…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => handleExportBibtex(false, "copy")}
                  className="text-xs cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5 mr-2" />
                  Copy all project BibTeX
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => handleExportBibtex(true, "copy")}
                  className="text-xs cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5 mr-2" />
                  Copy cited BibTeX
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        {/* Sub-tab content */}
        {canvasTab === "papers" && (
          <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
            {/* Papers filter toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 border-b border-border/60 shrink-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                {activeQuestion && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/12 text-primary text-xs font-medium">
                    <span className="font-mono font-semibold">
                      {activeQuestion.code}
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveQuestionId(null)}
                      aria-label="Clear RQ filter"
                      className="hover:opacity-70"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )}

                <div className="flex items-center gap-0.5 rounded-md bg-muted/50 p-0.5">
                  {READING_STATUS_FILTERS.map((rf) => (
                    <button
                      key={rf.value}
                      type="button"
                      onClick={() => setReadingFilter(rf.value)}
                      className={cn(
                        "px-2 py-0.5 rounded text-[11px] font-medium transition-colors",
                        readingFilter === rf.value
                          ? "bg-background text-foreground shadow-[0_1px_1px_rgba(0,0,0,0.04)]"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {rf.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    value={paperSearch}
                    onChange={(e) => setPaperSearch(e.target.value)}
                    placeholder="Filter papers…"
                    className="h-7 w-48 pl-7 text-xs"
                  />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs gap-1"
                  onClick={() => {
                    setActiveCollection(collectionId);
                    setShowAddIdentifier(true);
                  }}
                >
                  <Plus className="h-3 w-3" />
                  Add DOI / arXiv
                </Button>
              </div>
            </div>

            {/* Paper list */}
            <ScrollArea className="flex-1">
              {filteredPapers.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-2">
                  <BookOpen className="h-6 w-6 text-muted-foreground/40" />
                  <p className="text-sm font-medium text-foreground">
                    {activeQuestion
                      ? `No papers linked to ${activeQuestion.code} yet`
                      : papers.length === 0
                        ? "No papers in this project yet"
                        : "No papers match the current filters"}
                  </p>
                  <p className="text-xs text-muted-foreground max-w-sm">
                    {activeQuestion
                      ? "Clear the RQ filter to link papers in this project to this question."
                      : "Drag papers onto this project in the sidebar, or add one by DOI / arXiv ID."}
                  </p>
                  {activeQuestion && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs mt-1"
                      onClick={() => setActiveQuestionId(null)}
                    >
                      Show all project papers
                    </Button>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-border/50">
                  {filteredPapers.map((paper) => {
                    const paperLinks = linksByEntryId.get(paper.id) ?? [];
                    const linkedQuestionIds = new Set(
                      paperLinks.map((l) => l.questionId),
                    );
                    const readingLabel =
                      paper.lastReadPage && paper.totalPages
                        ? `p. ${paper.lastReadPage}/${paper.totalPages}`
                        : paper.readingStatus ?? "inbox";

                    return (
                      <div
                        key={paper.id}
                        onClick={() => handleOpenEntry(paper.id, paper.title)}
                        className="group px-5 py-3 hover:bg-muted/35 transition-colors cursor-pointer"
                      >
                        <div className="flex items-baseline justify-between gap-4">
                          <h3 className="font-serif text-[15px] font-medium leading-snug text-foreground group-hover:text-primary transition-colors">
                            {paper.title}
                          </h3>
                          {paper.year && (
                            <span className="font-mono text-xs tabular-nums text-muted-foreground shrink-0">
                              {paper.year}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 mt-1">
                          <div className="flex items-center gap-2 text-xs text-muted-foreground min-w-0">
                            <span className="truncate">
                              {[paper.creatorsDisplay, paper.venue]
                                .filter(Boolean)
                                .join(" · ") || "Unknown author"}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-muted/70 text-[10px] font-mono uppercase tracking-wide shrink-0">
                              {readingLabel}
                            </span>
                            {(paper.highlightCount ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums">
                                <Highlighter className="h-3 w-3" />
                                {paper.highlightCount}
                              </span>
                            )}
                            {(paper.noteCount ?? 0) > 0 && (
                              <span className="inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums">
                                <StickyNote className="h-3 w-3" />
                                {paper.noteCount}
                              </span>
                            )}
                            {paper.citekey && (
                              <span className="font-mono text-[11px] text-muted-foreground/70">
                                @{paper.citekey}
                              </span>
                            )}
                          </div>

                          {/* Linked RQ badges & RQ assignment menu */}
                          <div
                            className="flex items-center gap-1 flex-wrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {paperLinks.map((link) => {
                              const q = questionsById.get(link.questionId);
                              if (!q) return null;
                              return (
                                <button
                                  key={link.questionId}
                                  type="button"
                                  title={
                                    link.relevanceNote
                                      ? `${q.code}: ${link.relevanceNote}`
                                      : `${q.code}: ${q.text}`
                                  }
                                  onClick={() =>
                                    setActiveQuestionId(
                                      activeQuestionId === q.id ? null : q.id,
                                    )
                                  }
                                  className="px-1.5 py-0.5 rounded bg-primary/10 text-primary font-mono text-[10px] font-medium hover:bg-primary/20 transition-colors"
                                >
                                  {q.code}
                                </button>
                              );
                            })}

                            {questions.length > 0 && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <button
                                    type="button"
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-border/70 text-[10px] font-mono text-muted-foreground hover:text-foreground hover:border-border transition-colors"
                                    title="Link paper to Research Questions"
                                  >
                                    <Tag className="h-2.5 w-2.5" />
                                    RQ
                                  </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-72 p-2 space-y-1">
                                  <DropdownMenuLabel className="text-[11px] px-1 py-0.5">
                                    Link to Research Questions
                                  </DropdownMenuLabel>
                                  <DropdownMenuSeparator />
                                  {questions.map((q) => {
                                    const isLinked = linkedQuestionIds.has(q.id);
                                    const existingLink = paperLinks.find(
                                      (l) => l.questionId === q.id,
                                    );
                                    const draftKey = `${paper.id}:${q.id}`;
                                    const draftVal =
                                      relevanceDrafts[draftKey] ??
                                      existingLink?.relevanceNote ??
                                      "";

                                    return (
                                      <div
                                        key={q.id}
                                        className="rounded p-1.5 hover:bg-muted/50 space-y-1"
                                      >
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleToggleEntryQuestion(
                                              paper.id,
                                              q.id,
                                              isLinked,
                                            )
                                          }
                                          className="flex items-start gap-2 w-full text-left"
                                        >
                                          <span
                                            className={cn(
                                              "mt-0.5 h-3.5 w-3.5 rounded border flex items-center justify-center shrink-0",
                                              isLinked
                                                ? "border-primary bg-primary text-primary-foreground"
                                                : "border-border",
                                            )}
                                          >
                                            {isLinked && (
                                              <Check className="h-2.5 w-2.5" />
                                            )}
                                          </span>
                                          <div className="min-w-0">
                                            <span className="font-mono text-[11px] font-semibold text-primary mr-1.5">
                                              {q.code}
                                            </span>
                                            <span className="text-xs text-foreground line-clamp-2">
                                              {q.text}
                                            </span>
                                          </div>
                                        </button>
                                        {isLinked && (
                                          <div className="flex items-center gap-1 pl-5">
                                            <Input
                                              value={draftVal}
                                              onChange={(e) =>
                                                setRelevanceDrafts((prev) => ({
                                                  ...prev,
                                                  [draftKey]: e.target.value,
                                                }))
                                              }
                                              onKeyDown={(e) => {
                                                e.stopPropagation();
                                                if (e.key === "Enter") {
                                                  handleSaveRelevanceNote(
                                                    paper.id,
                                                    q.id,
                                                  );
                                                }
                                              }}
                                              placeholder="Relevance note…"
                                              className="h-6 text-[11px]"
                                            />
                                            <Button
                                              variant="ghost"
                                              size="sm"
                                              className="h-6 px-1.5 text-[10px]"
                                              onClick={() =>
                                                handleSaveRelevanceNote(
                                                  paper.id,
                                                  q.id,
                                                )
                                              }
                                            >
                                              Save
                                            </Button>
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </div>
        )}

        {canvasTab === "matrix" && (
          <ProjectSynthesisMatrix
            collectionId={collectionId}
            onOpenEntry={handleOpenEntry}
          />
        )}

        {canvasTab === "drafts" && (
          <ProjectDraftsView
            ref={draftsRef}
            collectionId={collectionId}
            artifacts={artifacts}
            activeArtifactId={activeArtifactId}
            onSelectArtifact={setActiveArtifactId}
            onArtifactUpdated={handleArtifactUpdated}
            onArtifactDeleted={handleArtifactDeleted}
            onCreateDraft={handleCreateInAppArtifact}
            onLinkLocalFile={handleLinkLocalFile}
            papers={papers}
            questions={questions}
          />
        )}

        {canvasTab === "companion" && (
          <div className="flex flex-1 min-h-0 overflow-hidden">
            <CompanionChat
              projectContext={workspace}
              onLibraryChange={() => void loadWorkspace()}
              onOpenQuestion={(projectId, questionId) => {
                if (projectId === collectionId && questions.some(({ id }) => id === questionId)) {
                  setActiveQuestionId(questionId);
                  setCanvasTab("papers");
                }
              }}
            />
          </div>
        )}
      </main>

      <AddByIdentifierDialog
        open={showAddIdentifier}
        onOpenChange={(isOpen) => {
          setShowAddIdentifier(isOpen);
          if (!isOpen) {
            loadWorkspace();
          }
        }}
      />
    </div>
  );
}
