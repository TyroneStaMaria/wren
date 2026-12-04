import React, { useState, useEffect, useCallback, useRef } from "react";
import { toast } from "@/stores/toastStore";
import {
  Info,
  FileText,
  Paperclip,
  FolderOpen,
  Tags,
  Link2,
  ExternalLink,
  Users,
  Copy,
  Check,
  X,
  Plus,
  Cpu,
  Network,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
} from "lucide-react";
import { AttachmentIcon } from "@/lib/icons";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InfoSection } from "./InfoSection";
import { useLibraryStore, type EntrySummary } from "@/stores/libraryStore";
import { useTabStore } from "@/stores/tabStore";
import { useUIStore } from "@/stores/uiStore";
import { useSchemaStore } from "@/stores/schemaStore";
import { formatDate, cn } from "@/lib/utils";
import {
  getEntry,
  updateEntry,
  formatCitation,
  addEntryTag,
  removeEntryTag,
  addEntryToCollection,
  removeEntryFromCollection,
  getTags,
  getCollections,
  getEntryBacklinks,
  type Entry as TauriEntry,
  type Creator,
  type BacklinkInfo,
  type CitationFormat,
  type ReadingStatus,
  type UpdateEntryInput,
} from "@/services/tauri";
import {
  openFileWithDefaultApp,
  getLibraryPath,
  parseDocument,
} from "@/services/tauri/commands";
import type { ItemTypeInfo } from "@/types/schema";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { buildEntryLink, buildPdfLink } from "@/lib/wrenLinks";
import { EntryResearchQuestionsSection } from "@/components/projects/EntryResearchQuestionsSection";

interface EntryInfoPanelProps {
  entry: EntrySummary;
  children?: React.ReactNode;
}

const READING_STATUSES: { value: ReadingStatus; label: string }[] = [
  { value: "inbox", label: "Inbox" },
  { value: "reading", label: "Reading" },
  { value: "read", label: "Read" },
  { value: "archived", label: "Archived" },
];

const EXTRA_CITATION_FORMATS: { format: CitationFormat; label: string }[] = [
  { format: "pandoc", label: "Pandoc (@citekey)" },
  { format: "chicago", label: "Chicago" },
  { format: "ieee", label: "IEEE" },
  { format: "nature", label: "Nature" },
];

export function EntryInfoPanel({ entry, children }: EntryInfoPanelProps) {
  const {
    collections,
    setTags,
    setCollections,
    entryVersion,
    invalidateEntry,
    invalidateAttachments,
    refreshLibrary,
  } = useLibraryStore();
  const { tabs, activeTabId, updateTab } = useTabStore();
  const { activeFilter } = useUIStore();
  const { getItemTypeInfo, loadSchema, isLoaded, itemTypes } = useSchemaStore();
  const isTrashView = activeFilter === "trash";

  const [fullEntry, setFullEntry] = useState<TauriEntry | null>(null);
  const [itemTypeInfo, setItemTypeInfo] = useState<ItemTypeInfo | null>(null);
  const [backlinks, setBacklinks] = useState<BacklinkInfo[]>([]);
  const [showAllFields, setShowAllFields] = useState(false);

  // Quick copy state
  const [copiedFormat, setCopiedFormat] = useState<CitationFormat | null>(null);

  // Inline citekey edit state
  const [editingCitekey, setEditingCitekey] = useState(false);
  const [citekeyDraft, setCitekeyDraft] = useState("");

  // Inline creator adding state
  const [isAddingCreator, setIsAddingCreator] = useState(false);
  const [newCreatorFirst, setNewCreatorFirst] = useState("");
  const [newCreatorLast, setNewCreatorLast] = useState("");

  // Tag / Project adding state
  const [isAddingTag, setIsAddingTag] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [isAddingCollection, setIsAddingCollection] = useState(false);

  const currentEntryIdRef = useRef(entry.id);
  useEffect(() => {
    currentEntryIdRef.current = entry.id;
    setEditingCitekey(false);
    setIsAddingCreator(false);
    setShowAllFields(false);
  }, [entry.id]);

  useEffect(() => {
    if (!isLoaded) {
      loadSchema();
    }
  }, [isLoaded, loadSchema]);

  useEffect(() => {
    let cancelled = false;
    getEntry(entry.id, isTrashView)
      .then((data) => {
        if (!cancelled) setFullEntry(data);
      })
      .catch((err) => {
        if (!cancelled) console.error(err);
      });
    return () => {
      cancelled = true;
    };
  }, [entry.id, entryVersion, isTrashView]);

  useEffect(() => {
    let cancelled = false;
    let revision = 0;
    const load = () => {
      const current = ++revision;
      void getEntryBacklinks(entry.id).then((data) => {
        if (!cancelled && current === revision) setBacklinks(data);
      }).catch(() => {
        if (!cancelled && current === revision) setBacklinks([]);
      });
    };
    load();
    window.addEventListener("wren:note-saved", load);
    return () => {
      cancelled = true;
      window.removeEventListener("wren:note-saved", load);
    };
  }, [entry.id, entryVersion]);

  useEffect(() => {
    let cancelled = false;
    const typeToFetch = fullEntry?.itemType || entry.itemType;
    if (typeToFetch) {
      getItemTypeInfo(typeToFetch).then((info) => {
        if (!cancelled) setItemTypeInfo(info);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [fullEntry?.itemType, entry.itemType, getItemTypeInfo]);

  const persistUpdate = useCallback(
    async (patch: UpdateEntryInput, successMessage?: string) => {
      if (!fullEntry || isTrashView) return;
      const targetId = fullEntry.id;
      try {
        const updated = await updateEntry(targetId, patch);
        if (currentEntryIdRef.current === targetId) {
          setFullEntry(updated);
        }
        if (patch.title) {
          tabs
            .filter((t) => t.type === "entry" && t.entryId === String(targetId) && !t.attachmentId)
            .forEach((t) => updateTab(t.id, { title: patch.title! }));
        }
        invalidateEntry();
        invalidateAttachments();
        await refreshLibrary();
        if (successMessage) toast.success(successMessage);
      } catch (err) {
        console.error("Failed to update entry:", err);
        const message =
          err instanceof Error
            ? err.message
            : typeof err === "string" && err
              ? err
              : "Failed to save change";
        toast.error(message);
      }
    },
    [fullEntry, isTrashView, tabs, updateTab, invalidateEntry, invalidateAttachments, refreshLibrary],
  );

  const handleCopyCitation = async (format: CitationFormat) => {
    try {
      let text: string;
      try {
        text = await formatCitation(entry.id, format);
      } catch {
        const key = fullEntry?.citekey || entry.citekey || entry.key;
        if (format === "latex") text = `\\cite{${key}}`;
        else if (format === "pandoc") text = `@${key}`;
        else throw new Error("Citation formatter unavailable");
      }
      await writeText(text);
      setCopiedFormat(format);
      toast.success(`Copied ${format.toUpperCase()} citation`);
      window.setTimeout(() => setCopiedFormat(null), 1500);
    } catch (err) {
      console.error("Failed to copy citation:", err);
      toast.error("Failed to copy citation");
    }
  };

  const handleSaveCitekey = async () => {
    const trimmed = citekeyDraft.trim().replace(/^@+/, "");
    setEditingCitekey(false);
    if (!fullEntry || !trimmed || trimmed === fullEntry.citekey) return;
    await persistUpdate({ citekey: trimmed }, "Citekey updated");
  };

  const handleReadingStatusChange = async (status: ReadingStatus) => {
    if (!fullEntry || isTrashView) return;
    if ((fullEntry.readingStatus ?? "inbox") === status) return;
    await persistUpdate({ readingStatus: status });
  };

  const handleSaveField = async (fieldName: string, value: string) => {
    const trimmed = value.trim();
    if (fieldName === "title") {
      if (!trimmed || trimmed === fullEntry?.title) return;
      await persistUpdate({ title: trimmed });
    } else if (fieldName === "date") {
      if (trimmed === (fullEntry?.date ?? "")) return;
      await persistUpdate({ date: trimmed || "" });
    } else if (fieldName === "url") {
      if (trimmed === (fullEntry?.url ?? "")) return;
      await persistUpdate({ url: trimmed || "" });
    } else {
      const currentVal = fullEntry?.fields?.[fieldName] ?? "";
      if (trimmed === currentVal) return;
      await persistUpdate({ fieldPatch: { [fieldName]: trimmed || null } });
    }
  };

  const handleAddCreator = async () => {
    if (!fullEntry) return;
    const first = newCreatorFirst.trim();
    const last = newCreatorLast.trim();
    if (!first && !last) {
      setIsAddingCreator(false);
      return;
    }
    const primaryType = itemTypeInfo?.creatorTypes.find((ct) => ct.isPrimary)?.name || "author";
    const nextCreators = [
      ...fullEntry.creators.map((c) => ({
        creatorType: c.creatorType,
        firstName: c.firstName,
        lastName: c.lastName,
        name: c.name,
      })),
      {
        creatorType: primaryType,
        firstName: first || undefined,
        lastName: last || undefined,
      },
    ];
    setNewCreatorFirst("");
    setNewCreatorLast("");
    setIsAddingCreator(false);
    await persistUpdate({ creators: nextCreators });
  };

  const handleRemoveCreator = async (index: number) => {
    if (!fullEntry) return;
    const nextCreators = fullEntry.creators
      .filter((_, i) => i !== index)
      .map((c) => ({
        creatorType: c.creatorType,
        firstName: c.firstName,
        lastName: c.lastName,
        name: c.name,
      }));
    await persistUpdate({ creators: nextCreators });
  };

  const handleAddTag = async () => {
    const trimmed = newTagName.trim();
    if (!trimmed || !fullEntry) return;
    try {
      await addEntryTag(fullEntry.id, trimmed);
      const [updated, allTags] = await Promise.all([getEntry(fullEntry.id, isTrashView), getTags()]);
      if (currentEntryIdRef.current === fullEntry.id) setFullEntry(updated);
      setTags(allTags);
      setNewTagName("");
      setIsAddingTag(false);
      invalidateEntry();
      await refreshLibrary();
    } catch (err) {
      console.error("Failed to add tag:", err);
      toast.error("Failed to add tag");
    }
  };

  const handleRemoveTag = async (tagId: number) => {
    if (!fullEntry) return;
    try {
      await removeEntryTag(fullEntry.id, tagId);
      const [updated, allTags] = await Promise.all([getEntry(fullEntry.id, isTrashView), getTags()]);
      if (currentEntryIdRef.current === fullEntry.id) setFullEntry(updated);
      setTags(allTags);
      invalidateEntry();
      await refreshLibrary();
    } catch (err) {
      console.error("Failed to remove tag:", err);
      toast.error("Failed to remove tag");
    }
  };

  const handleAddToCollection = async (collectionId: number) => {
    if (!fullEntry) return;
    try {
      await addEntryToCollection(fullEntry.id, collectionId);
      const [updated, allCollections] = await Promise.all([
        getEntry(fullEntry.id, isTrashView),
        getCollections(),
      ]);
      if (currentEntryIdRef.current === fullEntry.id) setFullEntry(updated);
      setCollections(allCollections);
      setIsAddingCollection(false);
      invalidateEntry();
      await refreshLibrary();
    } catch (err) {
      console.error("Failed to add to project:", err);
      toast.error("Failed to add to project");
    }
  };

  const handleRemoveFromCollection = async (collectionId: number) => {
    if (!fullEntry) return;
    try {
      await removeEntryFromCollection(fullEntry.id, collectionId);
      const [updated, allCollections] = await Promise.all([
        getEntry(fullEntry.id, isTrashView),
        getCollections(),
      ]);
      if (currentEntryIdRef.current === fullEntry.id) setFullEntry(updated);
      setCollections(allCollections);
      invalidateEntry();
      await refreshLibrary();
    } catch (err) {
      console.error("Failed to remove from project:", err);
      toast.error("Failed to remove from project");
    }
  };

  const currentReadingStatus: ReadingStatus =
    fullEntry?.readingStatus ?? entry.readingStatus ?? "inbox";
  const currentCitekey = fullEntry?.citekey ?? entry.citekey ?? entry.key;

  const entryCollections = fullEntry?.collections
    ? collections.filter((c) => fullEntry.collections.includes(c.id))
    : [];

  const availableCollections = collections.filter(
    (c) => !entryCollections.some((ec) => ec.id === c.id),
  );

  const getFieldValue = (fieldName: string): string => {
    if (!fullEntry) return "";
    if (fieldName === "title") return fullEntry.title || "";
    if (fieldName === "date") return fullEntry.date || "";
    if (fieldName === "url") return fullEntry.url || "";
    if (fieldName === "accessDate") return fullEntry.accessDate || "";
    return fullEntry.fields?.[fieldName] || "";
  };

  const metadataFields = (itemTypeInfo?.fields ?? []).filter((field) => {
    if (field.name === "title" || field.name === "abstractNote") return false;
    if (showAllFields) return true;
    return Boolean(getFieldValue(field.name).trim());
  });

  return (
    <div className="flex flex-col h-full bg-background">
      <ScrollArea className="flex-1">
        {/* Top Citekey & Quick Copy Card */}
        <div className="p-3 border-b border-border/70 space-y-2.5">
          {/* Editable Serif Title */}
          <InlineTitleField
            key={entry.id}
            value={fullEntry?.title ?? entry.title}
            disabled={isTrashView}
            onSave={(val) => handleSaveField("title", val)}
          />

          {/* Citekey + Quick Copy Actions */}
          <div className="rounded-lg border border-border/70 bg-card/60 p-2 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">
                Citekey
              </span>
              {editingCitekey ? (
                <Input
                  value={citekeyDraft}
                  onChange={(e) => setCitekeyDraft(e.target.value)}
                  onBlur={() => void handleSaveCitekey()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveCitekey();
                    if (e.key === "Escape") setEditingCitekey(false);
                  }}
                  autoFocus
                  className="h-6 text-xs font-mono px-1.5 py-0 flex-1 max-w-[180px]"
                />
              ) : (
                <button
                  type="button"
                  disabled={isTrashView}
                  onClick={() => {
                    setCitekeyDraft(currentCitekey);
                    setEditingCitekey(true);
                  }}
                  title="Click to edit citekey"
                  className="font-mono text-xs text-foreground hover:text-primary truncate transition-colors"
                >
                  @{currentCitekey}
                </button>
              )}
            </div>

            <div className="flex items-center gap-1">
              {(
                [
                  { format: "latex" as CitationFormat, label: "Copy \\cite" },
                  { format: "bibtex" as CitationFormat, label: "BibTeX" },
                  { format: "apa" as CitationFormat, label: "APA" },
                ] as const
              ).map(({ format, label }) => (
                <Button
                  key={format}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopyCitation(format)}
                  className="h-6 px-2 text-[11px] font-medium flex-1 gap-1"
                >
                  {copiedFormat === format ? (
                    <Check className="h-3 w-3 text-primary" />
                  ) : (
                    <Copy className="h-3 w-3 text-muted-foreground" />
                  )}
                  <span>{label}</span>
                </Button>
              ))}

              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label="More citation formats"
                    title="More citation formats"
                    className="h-6 w-6 shrink-0"
                  >
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  {EXTRA_CITATION_FORMATS.map(({ format, label }) => (
                    <DropdownMenuItem
                      key={format}
                      onClick={() => void handleCopyCitation(format)}
                    >
                      <Copy className="h-3.5 w-3.5 mr-2 text-muted-foreground" />
                      {label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {/* Segmented Reading Status Bar */}
          <div className="space-y-1">
            <div className="grid grid-cols-4 rounded-md border border-border/80 bg-muted/40 p-0.5 gap-0.5">
              {READING_STATUSES.map(({ value, label }) => {
                const active = currentReadingStatus === value;
                return (
                  <button
                    key={value}
                    type="button"
                    disabled={isTrashView}
                    onClick={() => void handleReadingStatusChange(value)}
                    className={cn(
                      "py-1 rounded text-[11px] font-medium transition-colors",
                      active
                        ? "bg-background text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            {(fullEntry?.lastReadPage || entry.lastReadPage) &&
              (fullEntry?.totalPages || entry.totalPages) && (
                <p className="text-[11px] font-mono tabular-nums text-muted-foreground text-right">
                  Page {fullEntry?.lastReadPage ?? entry.lastReadPage} of{" "}
                  {fullEntry?.totalPages ?? entry.totalPages}
                </p>
              )}
          </div>
        </div>

        {/* Metadata Section (Direct Inline Editing) */}
        <InfoSection
          title="Metadata"
          icon={<Info className="h-3.5 w-3.5" />}
        >
          <div className="divide-y divide-border/50">
            {/* Item Type via Radix Select */}
            <div className="flex items-center py-1.5 gap-2">
              <span className="text-xs text-muted-foreground w-24 shrink-0">Type</span>
              <div className="flex-1 min-w-0">
                <Select
                  value={fullEntry?.itemType || entry.itemType}
                  disabled={isTrashView}
                  onValueChange={(value) => void persistUpdate({ itemType: value })}
                >
                  <SelectTrigger className="h-7 text-xs border-transparent hover:border-border bg-transparent px-1.5">
                    <SelectValue>{formatItemType(fullEntry?.itemType || entry.itemType)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {itemTypes.map((t) => (
                      <SelectItem key={t.name} value={t.name}>
                        {t.displayName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Dynamic schema fields */}
            {metadataFields.map((field) => {
              const value = getFieldValue(field.name);
              const isMono =
                field.fieldType === "date" ||
                field.fieldType === "number" ||
                field.fieldType === "identifier" ||
                field.name === "DOI" ||
                field.name === "ISBN" ||
                field.name === "ISSN" ||
                field.name === "pages";
              return (
                <InlineFieldRow
                  key={`${entry.id}-${field.name}`}
                  label={field.displayName}
                  value={value}
                  disabled={isTrashView}
                  mono={isMono}
                  copyable={field.fieldType === "identifier" || field.name === "DOI"}
                  link={field.fieldType === "url"}
                  onSave={(nextVal) => handleSaveField(field.name, nextVal)}
                />
              );
            })}

            {/* Date Added (read-only) */}
            <div className="flex items-center py-1.5 gap-2">
              <span className="text-xs text-muted-foreground w-24 shrink-0">Added</span>
              <span className="text-xs font-mono tabular-nums text-muted-foreground px-1.5">
                {formatDate(entry.dateAdded)}
              </span>
            </div>
          </div>

          {!isTrashView && (
            <button
              type="button"
              onClick={() => setShowAllFields((v) => !v)}
              className="mt-2 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
            >
              {showAllFields ? "Hide empty fields" : "Show all fields"}
            </button>
          )}
        </InfoSection>

        {/* Authors / Creators */}
        <InfoSection
          title="Authors"
          icon={<Users className="h-3.5 w-3.5" />}
          count={fullEntry?.creators?.length || 0}
          onAdd={!isTrashView ? () => setIsAddingCreator(true) : undefined}
        >
          {isAddingCreator && (
            <div className="mb-2 flex items-center gap-1">
              <Input
                value={newCreatorFirst}
                onChange={(e) => setNewCreatorFirst(e.target.value)}
                placeholder="First"
                className="h-7 text-xs flex-1"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddCreator();
                  if (e.key === "Escape") setIsAddingCreator(false);
                }}
              />
              <Input
                value={newCreatorLast}
                onChange={(e) => setNewCreatorLast(e.target.value)}
                placeholder="Last"
                className="h-7 text-xs flex-1"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddCreator();
                  if (e.key === "Escape") setIsAddingCreator(false);
                }}
              />
              <Button size="sm" className="h-7 px-2 text-xs" onClick={() => void handleAddCreator()}>
                Add
              </Button>
            </div>
          )}

          {fullEntry?.creators && fullEntry.creators.length > 0 ? (
            <div className="space-y-1">
              {fullEntry.creators.map((creator, idx) => (
                <div
                  key={`${creator.creatorType}-${idx}`}
                  className="group flex items-center justify-between gap-2 py-0.5 text-xs"
                >
                  <span className="truncate text-foreground">{formatCreator(creator)}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="text-[11px] text-muted-foreground capitalize">
                      {creator.creatorType}
                    </span>
                    {!isTrashView && (
                      <button
                        type="button"
                        onClick={() => void handleRemoveCreator(idx)}
                        title="Remove author"
                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-opacity"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No authors listed</p>
          )}
        </InfoSection>

        {/* Abstract (Direct Inline Editable) */}
        <InfoSection
          title="Abstract"
          icon={<FileText className="h-3.5 w-3.5" />}
          defaultOpen={Boolean(fullEntry?.fields?.abstractNote)}
        >
          <InlineAbstractField
            key={entry.id}
            value={fullEntry?.fields?.abstractNote || ""}
            disabled={isTrashView}
            onSave={(val) => handleSaveField("abstractNote", val)}
          />
        </InfoSection>

        {/* Attachments */}
        <InfoSection
          title="Attachments"
          icon={<Paperclip className="h-3.5 w-3.5" />}
          count={fullEntry?.attachments?.length ?? entry.attachmentCount}
        >
          {fullEntry?.attachments && fullEntry.attachments.length > 0 ? (
            <div className="space-y-1">
              {fullEntry.attachments.map((attachment) => (
                <div
                  key={attachment.id}
                  className="group flex items-center gap-2 py-1 px-1.5 rounded hover:bg-muted/50 cursor-pointer"
                  onClick={() => {
                    const { openTab } = useTabStore.getState();
                    openTab({
                      type: "entry",
                      title: attachment.title || getAttachmentTitle(attachment),
                      entryId: String(entry.id),
                      attachmentId: String(attachment.id),
                    });
                  }}
                >
                  <AttachmentIcon type={attachment.attachmentType} className="h-3.5 w-3.5" />
                  <span className="text-xs flex-1 truncate">
                    {attachment.title || getAttachmentTitle(attachment)}
                  </span>
                  {attachment.markdownPath && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Parse structured text"
                      onClick={(e) => {
                        e.stopPropagation();
                        parseDocument(attachment.id, entry.id)
                          .then(() => toast.info("Parsing started"))
                          .catch((err) => toast.error(`Failed to start parsing: ${err}`));
                      }}
                    >
                      <Cpu className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No attachments</p>
          )}
        </InfoSection>

        {/* Research Projects (Collections) */}
        <InfoSection
          title="Research Projects"
          icon={<FolderOpen className="h-3.5 w-3.5" />}
          count={entryCollections.length}
          onAdd={!isTrashView && availableCollections.length > 0 ? () => setIsAddingCollection(true) : undefined}
        >
          {isAddingCollection && (
            <div className="mb-2">
              <Select
                onValueChange={(value) => {
                  if (value) void handleAddToCollection(Number(value));
                }}
              >
                <SelectTrigger className="h-7 text-xs">
                  <SelectValue placeholder="Select project…" />
                </SelectTrigger>
                <SelectContent>
                  {availableCollections.map((c) => (
                    <SelectItem key={c.id} value={String(c.id)}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {entryCollections.length > 0 ? (
            <div className="space-y-1">
              {entryCollections.map((collection) => (
                <div
                  key={collection.id}
                  className="flex items-center gap-2 py-1 px-1.5 rounded hover:bg-muted/50 group cursor-pointer"
                  onClick={() => {
                    useUIStore.getState().setActiveFilter("all");
                    const { setActiveCollection } = useLibraryStore.getState();
                    setActiveCollection(collection.id);
                    const { openTab } = useTabStore.getState();
                    openTab({
                      type: "collection",
                      title: collection.name,
                      data: { collectionId: collection.id },
                    });
                  }}
                >
                  <span
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{
                      backgroundColor: collection.color || "hsl(var(--muted-foreground))",
                    }}
                  />
                  <span className="text-xs flex-1 truncate">{collection.name}</span>
                  {!isTrashView && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveFromCollection(collection.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 hover:bg-destructive/10 rounded"
                      title="Remove from project"
                    >
                      <X className="h-3 w-3 text-destructive" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Not in any project</p>
          )}
          <EntryResearchQuestionsSection
            entryId={entry.id}
            collectionIds={entryCollections.map((c) => c.id)}
            disabled={isTrashView}
          />
        </InfoSection>

        {/* Tags */}
        <InfoSection
          title="Tags"
          icon={<Tags className="h-3.5 w-3.5" />}
          count={fullEntry?.tags?.length || 0}
          onAdd={!isTrashView ? () => setIsAddingTag(true) : undefined}
        >
          {isAddingTag && (
            <div className="mb-2 flex gap-1">
              <Input
                value={newTagName}
                onChange={(e) => setNewTagName(e.target.value)}
                placeholder="Tag name…"
                className="h-7 text-xs flex-1"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddTag();
                  if (e.key === "Escape") {
                    setIsAddingTag(false);
                    setNewTagName("");
                  }
                }}
                autoFocus
              />
              <Button size="sm" className="h-7 px-2 text-xs" onClick={() => void handleAddTag()}>
                <Plus className="h-3 w-3" />
              </Button>
            </div>
          )}
          {(fullEntry?.tags?.length || 0) > 0 ? (
            <div className="flex flex-wrap gap-1">
              {fullEntry?.tags?.map((tag) => (
                <span
                  key={tag.id}
                  className="px-2 py-0.5 text-xs bg-muted rounded-full flex items-center gap-1 group cursor-pointer hover:bg-muted/80"
                  onClick={() => {
                    useUIStore.getState().setActiveFilter("all");
                    useLibraryStore.getState().setFilter({ type: "tag", ids: [tag.id] });
                    const { openTab } = useTabStore.getState();
                    openTab({ type: "library", title: tag.name });
                  }}
                >
                  {tag.name}
                  {!isTrashView && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveTag(tag.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 hover:text-destructive"
                      title="Remove tag"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No tags</p>
          )}
        </InfoSection>

        {children}

        {/* Backlinks */}
        <InfoSection
          title="Backlinks"
          icon={<Link2 className="h-3.5 w-3.5" />}
          count={backlinks.length}
          defaultOpen={backlinks.length > 0}
        >
          {backlinks.length > 0 ? (
            <div className="space-y-1">
              {backlinks.map((bl) => (
                <div
                  key={bl.id}
                  className="flex items-center gap-2 py-1 px-1.5 rounded hover:bg-muted/50 cursor-pointer"
                  onClick={() => {
                    const { openTab } = useTabStore.getState();
                    openTab({
                      type: "entry",
                      title: bl.sourceEntryTitle,
                      entryId: String(bl.sourceEntryId),
                      attachmentId: bl.noteAttachmentId ? String(bl.noteAttachmentId) : undefined,
                    });
                  }}
                >
                  <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                  <span className="text-xs flex-1 truncate">
                    {bl.sourceEntryTitle}{bl.noteTitle && ` · ${bl.noteTitle}`}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">No notes reference this paper</p>
          )}
        </InfoSection>

        {/* Diagnostics: Semantic Index & Wren Links (quiet, collapsed by default) */}
        <InfoSection
          title="Diagnostics & Links"
          icon={<Network className="h-3.5 w-3.5" />}
          defaultOpen={false}
        >
          <div className="space-y-3">
            {entry.ragIndexed ? (
              <SemanticIndexContent entry={entry} />
            ) : entry.hasExtractedText ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Not indexed for semantic search
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full h-7 text-xs gap-1.5"
                  onClick={async () => {
                    try {
                      const { ragIndexEntry } = await import("@/services/tauri/commands");
                      await ragIndexEntry(entry.id);
                      toast.info("Indexing started");
                    } catch (err) {
                      toast.error(`Failed: ${err}`);
                    }
                  }}
                >
                  <Network className="h-3.5 w-3.5" />
                  Build Index
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">No extracted text yet</p>
            )}

            {fullEntry && (
              <div className="space-y-1 pt-2 border-t border-border/50">
                <CopyLinkButton label="Copy Item Key" value={entry.key} />
                <CopyLinkButton label="Copy Wren Link" value={buildEntryLink(fullEntry.key)} />
                {fullEntry.attachments
                  ?.filter((a) => a.attachmentType === "pdf" && a.filePath)
                  .map((a) => (
                    <CopyLinkButton
                      key={a.id}
                      label="Copy PDF Link"
                      subtitle={a.filePath?.split("/").pop()}
                      value={buildPdfLink(fullEntry.key, a.key)}
                    />
                  ))}
              </div>
            )}
          </div>
        </InfoSection>

        {/* External App Action */}
        {(() => {
          const activeTab = tabs.find((t) => t.id === activeTabId);
          const currentAttachment = activeTab?.attachmentId
            ? fullEntry?.attachments?.find(
                (a) => String(a.id) === activeTab.attachmentId && (a.filePath || a.markdownPath),
              )
            : fullEntry?.attachments?.find((a) => a.filePath || a.markdownPath);
          const openPath = currentAttachment?.filePath || currentAttachment?.markdownPath;
          if (!openPath) return null;
          return (
            <div className="p-3">
              <Button
                variant="outline"
                size="sm"
                className="w-full h-7 text-xs justify-start overflow-hidden"
                onClick={async () => {
                  try {
                    let resolvedPath = openPath;
                    if (!currentAttachment?.filePath && currentAttachment?.markdownPath) {
                      const libPath = await getLibraryPath();
                      resolvedPath = `${libPath}/${currentAttachment.markdownPath}`;
                    }
                    await openFileWithDefaultApp(resolvedPath);
                  } catch (err) {
                    toast.error(`Failed to open file: ${err}`);
                  }
                }}
              >
                <ExternalLink className="h-3.5 w-3.5 mr-2 shrink-0" />
                <span className="truncate">Open in External App</span>
              </Button>
            </div>
          );
        })()}
      </ScrollArea>
    </div>
  );
}

// =====================================================
// Inline Editing Helper Components
// =====================================================

function InlineTitleField({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled?: boolean;
  onSave: (nextValue: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
    setEditing(false);
  }, [value]);

  const commit = async () => {
    setEditing(false);
    await onSave(draft);
  };

  if (editing) {
    return (
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void commit();
          }
          if (e.key === "Escape") {
            setDraft(value);
            setEditing(false);
          }
        }}
        rows={2}
        autoFocus
        className="w-full font-serif text-[15px] leading-snug font-medium bg-background border border-ring rounded px-2 py-1 resize-none focus:outline-none"
      />
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setEditing(true)}
      title={disabled ? undefined : "Click to edit title"}
      className="w-full text-left font-serif text-[15px] leading-snug font-medium text-foreground hover:text-primary transition-colors"
    >
      {value || "Untitled"}
    </button>
  );
}

const InlineFieldRow = React.memo(function InlineFieldRow({
  label,
  value,
  disabled,
  mono,
  copyable,
  link,
  onSave,
}: {
  label: string;
  value: string;
  disabled?: boolean;
  mono?: boolean;
  copyable?: boolean;
  link?: boolean;
  onSave: (nextValue: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setDraft(value);
    setEditing(false);
  }, [value]);

  const commit = async () => {
    setEditing(false);
    await onSave(draft);
  };

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!value) return;
    try {
      await writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  return (
    <div className="flex items-start py-1.5 gap-2">
      <span className="text-xs text-muted-foreground w-24 shrink-0 pt-0.5">{label}</span>
      <div className="flex-1 min-w-0 flex items-start gap-1">
        {editing ? (
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit();
              if (e.key === "Escape") {
                setDraft(value);
                setEditing(false);
              }
            }}
            autoFocus
            className={cn("h-6 text-xs px-1.5 py-0", mono && "font-mono")}
          />
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => setEditing(true)}
            className={cn(
              "flex-1 min-w-0 text-left text-xs px-1.5 py-0.5 rounded hover:bg-muted/60 transition-colors break-words",
              mono && "font-mono tabular-nums",
              !value && "text-muted-foreground/50 italic",
              link && value && "text-primary hover:underline",
            )}
          >
            {value || "Add…"}
          </button>
        )}

        {copyable && value && !editing && (
          <button
            type="button"
            onClick={handleCopy}
            className="p-1 rounded hover:bg-muted shrink-0"
            title={`Copy ${label}`}
          >
            {copied ? (
              <Check className="h-3 w-3 text-primary" />
            ) : (
              <Copy className="h-3 w-3 text-muted-foreground" />
            )}
          </button>
        )}
      </div>
    </div>
  );
});

function InlineAbstractField({
  value,
  disabled,
  onSave,
}: {
  value: string;
  disabled?: boolean;
  onSave: (nextValue: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
    setEditing(false);
  }, [value]);

  const commit = async () => {
    setEditing(false);
    await onSave(draft);
  };

  if (editing) {
    return (
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void commit();
          }
          if (e.key === "Escape") {
            setDraft(value);
            setEditing(false);
          }
        }}
        rows={5}
        autoFocus
        placeholder="Add abstract…"
        className="w-full text-xs leading-relaxed bg-background border border-ring rounded px-2 py-1.5 resize-y focus:outline-none"
      />
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setEditing(true)}
      className={cn(
        "w-full text-left text-xs leading-relaxed rounded p-1 -m-1 hover:bg-muted/50 transition-colors",
        value ? "text-muted-foreground" : "text-muted-foreground/50 italic",
      )}
    >
      {value || "Click to add abstract…"}
    </button>
  );
}

function CopyLinkButton({
  label,
  subtitle,
  value,
}: {
  label: string;
  subtitle?: string;
  value: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await writeText(value);
      setCopied(true);
      toast.success("Link copied");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Failed to copy link");
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="flex items-center gap-2 w-full px-2 py-1 rounded text-left hover:bg-muted/50 transition-colors"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-primary shrink-0" />
      ) : (
        <Link2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
      )}
      <div className="flex-1 min-w-0">
        <span className="text-xs font-medium">{label}</span>
        {subtitle && (
          <span className="block text-[10px] text-muted-foreground truncate">{subtitle}</span>
        )}
      </div>
      <Copy className="h-3 w-3 text-muted-foreground shrink-0" />
    </button>
  );
}

function SemanticIndexContent({ entry }: { entry: EntrySummary }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
        Indexed for semantic search
      </div>
      {entry.ragIndexedAt && (
        <p className="text-[11px] font-mono tabular-nums text-muted-foreground/70">
          Indexed {formatRelativeDate(entry.ragIndexedAt)}
        </p>
      )}
      <Button
        variant="outline"
        size="sm"
        className="w-full h-7 text-xs gap-1.5"
        onClick={async () => {
          try {
            const { ragIndexEntry } = await import("@/services/tauri/commands");
            await ragIndexEntry(entry.id);
            toast.info("Re-indexing started");
          } catch (err) {
            toast.error(`Failed: ${err}`);
          }
        }}
      >
        <Network className="h-3.5 w-3.5" />
        Re-index
      </Button>
    </div>
  );
}

function formatCreator(creator: Creator): string {
  if (creator.name) return creator.name;
  if (creator.firstName && creator.lastName) {
    return `${creator.firstName} ${creator.lastName}`;
  }
  return creator.lastName || creator.firstName || "Unknown";
}

function formatRelativeDate(dateStr: string): string {
  try {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  } catch {
    return dateStr;
  }
}

function getAttachmentTitle(attachment: {
  filePath?: string;
  url?: string;
  attachmentType: string;
}): string {
  if (attachment.filePath) {
    const parts = attachment.filePath.split("/");
    return parts[parts.length - 1];
  }
  if (attachment.url) {
    return attachment.url;
  }
  return `${attachment.attachmentType} attachment`;
}

function formatItemType(type: string): string {
  const typeMap: Record<string, string> = {
    journalArticle: "Journal Article",
    book: "Book",
    bookSection: "Book Section",
    conferencePaper: "Conference Paper",
    thesis: "Thesis",
    report: "Report",
    preprint: "Preprint",
    webpage: "Web Page",
    blogPost: "Blog Post",
    magazineArticle: "Magazine Article",
    newspaperArticle: "Newspaper Article",
    computerProgram: "Software",
    document: "Document",
    dataset: "Dataset",
    patent: "Patent",
    artwork: "Artwork",
    film: "Film",
    podcast: "Podcast",
    note: "Note",
    attachment: "Attachment",
  };
  return typeMap[type] || type.replace(/([A-Z])/g, " $1").trim();
}
