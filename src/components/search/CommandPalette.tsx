import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Command } from "cmdk";
import { Link2, Loader2 } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { useUIStore } from "@/stores/uiStore";
import { useTabStore } from "@/stores/tabStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { useSchemaStore } from "@/stores/schemaStore";
import { ExportOptionsDialog } from "@/components/dialogs/ExportOptionsDialog";
import { ImportPreviewDialog } from "@/components/dialogs/ImportPreviewDialog";
import { BackupImportModeDialog } from "@/components/dialogs/BackupImportModeDialog";
import { AddByIdentifierDialog } from "@/components/dialogs/AddByIdentifierDialog";
import { detectIdentifier } from "@/lib/identifiers";
import { toast } from "@/stores/toastStore";
import {
  importBiblatexWithFiles,
  importByIdentifier,
  exportToBiblatexWithFiles,
  exportAllToBiblatexWithFiles,
  getEntries,
  ragIndexAll, ragRebuild, reindexAttachment,
  showEntryInFinder, getEntry,
  type ExportOptions, type BiblatexPreviewResult, type Attachment, type EntrySummary,
} from "@/services/tauri";
import {
  useSearchState, useSearchEffects, SearchInput, SearchResults, hasSearchResults,
} from "./CommandPaletteSearch";
import {
  SubMenuRenderer, CommandGroups, type SubMenu, type CommandsProps,
} from "./CommandPaletteCommands";
import { useCommandPaletteActions } from "./useCommandPaletteActions";
import { useTabTypeLabels, useViewerContext } from "./useViewerContext";

export function CommandPalette({ openMode }: { openMode?: "full" | "advanced" | "ai" } = {}) {
  const {
    commandPaletteOpen, setCommandPaletteOpen, setSettingsOpen, toggleInfoPane,
    libraryInfoPaneEnabled, toggleLibraryInfoPane, setNewCollectionDialogOpen,
    setTagManagementDialogOpen, setCollectionManagementDialogOpen,
    setCommandPaletteMode, setAdvancedSearchOpen, toggleSidebar,
    viewModeByFilter, setViewMode, activeFilter, setActiveFilter,
    sortField, sortDirection, setSort, libraryLayout, setLibraryLayout,
    columns, toggleColumnVisibility, resetColumns,
    togglePdfLeftPanel, toggleHtmlLeftPanel, toggleEpubLeftPanel,
  } = useUIStore();

  const {
    openTab, tabs, activeTabId, setActiveTab, closeTab, closeOtherTabs,
    closeAllTabs, pinTab, unpinTab, duplicateTab, closeTabsToRight,
    splitEnabled, moveTabToPane, disableSplit, focusedPane,
    activeRightTabId, setFocusedPane,
  } = useTabStore();

  const {
    entries, selectedEntryIds, collections, tags, refreshLibrary,
    trashCount, activeCollectionId, activeTagIds, savedSearches,
  } = useLibraryStore();

  const { theme, setTheme } = useSettingsStore();
  const { itemTypes } = useSchemaStore();
  const searchState = useSearchState();
  useSearchEffects(searchState);

  const [subMenu, setSubMenu] = useState<SubMenu>(null);
  const [entryAttachments, setEntryAttachments] = useState<Attachment[]>([]);
  const [newTagName, setNewTagName] = useState("");
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportMode, setExportMode] = useState<"selected" | "all">("all");
  const [exportContext, setExportContext] = useState<{ type: "collection" | "tag"; id: number; name: string } | null>(null);
  const [renameInput, setRenameInput] = useState("");
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);
  const [showImportPreview, setShowImportPreview] = useState(false);
  const [importPreviewData, setImportPreviewData] = useState<BiblatexPreviewResult | null>(null);
  const [importFolderPath, setImportFolderPath] = useState<string | null>(null);
  const [pendingArchiveImportPath, setPendingArchiveImportPath] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isLoadingMoreResults, setIsLoadingMoreResults] = useState(false);
  const [showAddIdentifier, setShowAddIdentifier] = useState(false);
  const [isImportingIdentifier, setIsImportingIdentifier] = useState(false);

  const detectedIdentifier = useMemo(
    () => detectIdentifier(searchState.search),
    [searchState.search],
  );

  const handleQuickImportIdentifier = useCallback(async () => {
    const raw = searchState.search.trim();
    if (!raw || isImportingIdentifier) return;
    setIsImportingIdentifier(true);
    try {
      const result = await importByIdentifier(raw, activeCollectionId ?? undefined);
      if (result.alreadySaved) {
        toast.info(`Already in library: "${result.title}"`);
      } else if (result.imported > 1) {
        toast.success(`Imported ${result.imported} papers`);
      } else {
        toast.success(
          result.pdfAttached
            ? `Added "${result.title}" with PDF`
            : `Added "${result.title}"`,
        );
      }
      if (result.warning) {
        toast.warning(result.warning);
      }
      useLibraryStore.getState().invalidateAttachments();
      await refreshLibrary();
      useLibraryStore.getState().selectEntry(result.entryId || result.id);
      searchState.setSearch("");
      setCommandPaletteOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg || "Failed to import identifier");
    } finally {
      setIsImportingIdentifier(false);
    }
  }, [searchState, detectedIdentifier, activeCollectionId, isImportingIdentifier, refreshLibrary, setCommandPaletteOpen]);

  const activeTab = useMemo(() => tabs.find(t => t.id === activeTabId), [tabs, activeTabId]);
  const tabTypeLabels = useTabTypeLabels(tabs);
  const { viewerContext, contextAttachmentId } = useViewerContext(activeTab);
  const resultsContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    if (openMode === "advanced") { setAdvancedSearchOpen(true); setCommandPaletteOpen(false); return; }
    if (openMode === "full") searchState.setSearchMode("full");
    else if (openMode === "ai") searchState.setSearchMode("semantic");
  }, [commandPaletteOpen, openMode, setAdvancedSearchOpen, setCommandPaletteOpen]);

  useEffect(() => { if (!commandPaletteOpen) setCommandPaletteMode("default"); }, [commandPaletteOpen, setCommandPaletteMode]);

  const handleLoadMoreResults = useCallback(async () => {
    if (isLoadingMoreResults || !searchState.hasMoreResults) return;
    setIsLoadingMoreResults(true);
    try {
      const { getEntriesPaged } = await import("@/services/tauri");
      const result = await getEntriesPaged({ searchQuery: searchState.search.trim(), searchScope: searchState.quickScope, limit: 20, offset: searchState.searchOffset });
      searchState.setSearchResults((prev: EntrySummary[]) => [...prev, ...result.entries]);
      const nextOffset = searchState.searchOffset + result.entries.length;
      searchState.setSearchOffset(nextOffset); searchState.setSearchTotal(result.total);
      searchState.setHasMoreResults(nextOffset < result.total);
    } catch (err) { console.error("Load more search results failed:", err); }
    finally { setIsLoadingMoreResults(false); }
  }, [searchState.search, searchState.quickScope, searchState.searchOffset, searchState.hasMoreResults, isLoadingMoreResults]);

  const handleResultsScroll = useCallback(() => {
    const el = resultsContainerRef.current;
    if (!el || isLoadingMoreResults || !searchState.hasMoreResults) return;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) handleLoadMoreResults();
  }, [isLoadingMoreResults, searchState.hasMoreResults, handleLoadMoreResults]);

  const handlers = useCommandPaletteActions({
    searchState, setSubMenu: setSubMenu as (menu: null) => void,
    entryAttachments, setEntryAttachments, newTagName, setNewTagName,
    renameInput, setRenameInput, selectedItemId, setSelectedItemId,
    exportMode, setExportMode, setShowExportDialog, setIsExporting,
    setExportContext, setShowImportPreview, setImportPreviewData, setImportFolderPath, setPendingArchiveImportPath,
  });

  const handleConfirmBiblatexImport = async (options: import('@/components/dialogs/ImportPreviewDialog').ImportOptions) => {
    if (!importFolderPath) return;
    const { selectedKeys, importTags, excludedFiles, collectionId } = options;
    setIsImporting(true);
    try {
      const result = await importBiblatexWithFiles(importFolderPath, importFolderPath, selectedKeys, importTags, excludedFiles, collectionId);
      let message = `Imported ${result.imported} ${result.imported !== 1 ? "entries" : "entry"}`;
      if (result.filesImported > 0) message += ` with ${result.filesImported} file${result.filesImported !== 1 ? "s" : ""}`;
      if (result.tagsCreated > 0) message += ` and ${result.tagsCreated} tag${result.tagsCreated !== 1 ? "s" : ""}`;
      toast.success(message);
      if (result.skipped > 0) toast.info(`${result.skipped} entries skipped`);
      const { invalidateAttachments, refreshLibrary } = useLibraryStore.getState();
      invalidateAttachments(); await refreshLibrary();
      setShowImportPreview(false); setImportPreviewData(null); setImportFolderPath(null);
    } catch (err) { console.error("Failed to import BibLaTeX:", err); toast.error("Failed to import BibLaTeX entries"); }
    finally { setIsImporting(false); }
  };

  const handleExportBiblatexWithFiles = async (options: ExportOptions) => {
    try {
      setIsExporting(true);
      const outputDir = await open({ directory: true, title: "Select Export Folder" });
      if (outputDir) {
        const result = exportMode === "selected"
          ? await exportToBiblatexWithFiles(selectedEntryIds, outputDir, options)
          : await exportAllToBiblatexWithFiles(outputDir, options);
        toast.success(`Exported ${result.entriesExported} entries, ${result.filesExported} files, ${result.notesExported} notes`);
        setShowExportDialog(false);
      }
    } catch (err) { console.error("Export BibLaTeX error:", err); toast.error("Failed to export to BibLaTeX"); }
    finally { setIsExporting(false); }
    setCommandPaletteOpen(false);
  };

  const handleExportWithContext = async (options: ExportOptions) => {
    if (!exportContext) { await handleExportBiblatexWithFiles(options); return; }
    try {
      setIsExporting(true);
      const outputDir = await open({ directory: true, title: "Select Export Folder" });
      if (outputDir) {
        let entryIds: number[] = [];
        if (exportContext.type === "collection") entryIds = (await getEntries({ collectionId: exportContext.id })).map(e => e.id);
        else if (exportContext.type === "tag") entryIds = (await getEntries({ tagIds: [exportContext.id] })).map(e => e.id);
        if (entryIds.length === 0) { toast.warning("No entries to export"); return; }
        const result = await exportToBiblatexWithFiles(entryIds, outputDir, options);
        toast.success(`Exported ${result.entriesExported} entries, ${result.filesExported} files, ${result.notesExported} notes`);
        setShowExportDialog(false); setExportContext(null);
      }
    } catch (err) { console.error("Export error:", err); toast.error("Failed to export"); }
    finally { setIsExporting(false); }
    setCommandPaletteOpen(false);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && commandPaletteOpen) {
        if (subMenu) setSubMenu(null); else setCommandPaletteOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [commandPaletteOpen, setCommandPaletteOpen, subMenu]);

  const commandsProps: CommandsProps = {
    handlers, viewerContext, contextAttachmentId,
    subMenu, setSubMenu, setCommandPaletteOpen,
    tabs, activeTabId, activeRightTabId, activeTab, tabTypeLabels,
    splitEnabled, focusedPane, collections, tags, selectedEntryIds,
    activeFilter, activeCollectionId, activeTagIds, trashCount,
    viewModeByFilter, sortField, sortDirection, libraryLayout, columns,
    theme, itemTypes, entryAttachments, newTagName, setNewTagName,
    renameInput, setRenameInput, selectedItemId, setSelectedItemId,
    setEntryAttachments, savedSearches, libraryInfoPaneEnabled,
    tabActions: { setActiveTab, closeTab, closeOtherTabs, closeAllTabs, closeTabsToRight, pinTab, unpinTab, duplicateTab, moveTabToPane, disableSplit, setFocusedPane, openTab },
    uiActions: { toggleSidebar, toggleInfoPane, toggleLibraryInfoPane, togglePdfLeftPanel, toggleHtmlLeftPanel, toggleEpubLeftPanel, setSettingsOpen, setNewCollectionDialogOpen, setTagManagementDialogOpen, setCollectionManagementDialogOpen, setAdvancedSearchOpen, setViewMode, setSort, setLibraryLayout, toggleColumnVisibility, resetColumns, setTheme, refreshLibrary, setActiveSavedSearch: useLibraryStore.getState().setActiveSavedSearch, setActiveFilter, reindexAttachment, ragIndexAll, ragRebuild, showEntryInFinder, getEntry },
  };

  const exportDialogProps = {
    open: showExportDialog,
    onClose: () => { setShowExportDialog(false); setExportContext(null); },
    onExport: exportContext ? handleExportWithContext : handleExportBiblatexWithFiles,
    entryCount: exportMode === "selected" ? selectedEntryIds.length : entries.length,
    isExporting,
  };

  const importDialogProps = {
    open: showImportPreview,
    onOpenChange: setShowImportPreview,
    previewData: importPreviewData,
    onImport: handleConfirmBiblatexImport,
    isImporting,
  };

  const backupModeDialogProps = {
    open: pendingArchiveImportPath !== null,
    onOpenChange: (open: boolean) => { if (!open) setPendingArchiveImportPath(null); },
    onConfirm: async (mode: "merge" | "replace") => {
      const path = pendingArchiveImportPath!;
      setPendingArchiveImportPath(null);
      await handlers.doArchiveImport(path, true, mode);
    },
  };

  if (!commandPaletteOpen) {
    return (
      <>
        <ExportOptionsDialog {...exportDialogProps} />
        <ImportPreviewDialog {...importDialogProps} />
        <BackupImportModeDialog {...backupModeDialogProps} />
        <AddByIdentifierDialog open={showAddIdentifier} onOpenChange={setShowAddIdentifier} />
      </>
    );
  }

  if (subMenu) {
    const subMenuContent = <SubMenuRenderer props={commandsProps} />;
    if (subMenuContent) return subMenuContent;
  }

  return (
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-background/80 backdrop-blur-xs" onClick={() => { if (!searchState.isSearching) setCommandPaletteOpen(false); }} />
      <div className="absolute left-1/2 top-[15%] -translate-x-1/2 w-full max-w-xl px-4">
        <Command
          shouldFilter={!hasSearchResults(searchState)}
          filter={(value, search) => {
            if (!search) return 1;
            const sl = search.toLowerCase(), vl = value.toLowerCase();
            const words = sl.split(/\s+/).filter(Boolean);
            if (words.every(w => vl.includes(w))) return 1;
            if (vl.includes(sl)) return 1;
            return 0;
          }}
          className="rounded-xl border border-border/50 shadow-2xl bg-popover/95 backdrop-blur-xl overflow-hidden"
        >
          <SearchInput state={searchState} />
          <Command.List ref={resultsContainerRef} onScroll={handleResultsScroll} className="max-h-[400px] overflow-y-auto p-2 scrollbar-hidden">
            {detectedIdentifier && (
              <Command.Group>
                <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground/70 uppercase tracking-wider">
                  Add to Library
                </div>
                <Command.Item
                  value={`add paper identifier ${searchState.search}`}
                  onSelect={handleQuickImportIdentifier}
                  disabled={isImportingIdentifier}
                  className="flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer transition-colors aria-selected:bg-accent/50 hover:bg-accent/30"
                >
                  <div className="flex items-center justify-center h-8 w-8 rounded-lg bg-primary/10 shrink-0">
                    {isImportingIdentifier ? (
                      <Loader2 className="h-4 w-4 text-primary animate-spin" />
                    ) : (
                      <Link2 className="h-4 w-4 text-primary" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="block text-sm font-medium truncate">
                      {isImportingIdentifier
                        ? `Importing ${detectedIdentifier.label}…`
                        : `Add ${detectedIdentifier.label}: ${detectedIdentifier.value}`}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      Fetch metadata and add paper to Inbox
                    </span>
                  </div>
                </Command.Item>
              </Command.Group>
            )}
            <SearchResults state={searchState} isLoadingMoreResults={isLoadingMoreResults} onSelect={handlers.handleSelect} onOpenTab={openTab} />
            {!hasSearchResults(searchState) && (
              <>
                {!detectedIdentifier && (
                  <Command.Group>
                    <Command.Item
                      value="add paper by doi arxiv isbn url bibtex identifier import"
                      onSelect={() => {
                        setCommandPaletteOpen(false);
                        setShowAddIdentifier(true);
                      }}
                      className="flex items-center gap-3 px-3 py-2.5 rounded-lg cursor-pointer transition-colors aria-selected:bg-accent/50 hover:bg-accent/30"
                    >
                      <div className="flex items-center justify-center h-8 w-8 rounded-lg bg-primary/10 shrink-0">
                        <Link2 className="h-4 w-4 text-primary" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="block text-sm font-medium">Add Paper by DOI, arXiv, or ISBN…</span>
                        <span className="block text-xs text-muted-foreground">Import paper metadata and open-access PDF</span>
                      </div>
                    </Command.Item>
                  </Command.Group>
                )}
                <CommandGroups props={commandsProps} />
              </>
            )}
          </Command.List>
          <div className="flex items-center justify-between px-4 py-2 border-t border-border/50 bg-muted/30 text-xs text-muted-foreground">
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1"><kbd className="px-1.5 py-0.5 rounded bg-muted font-mono text-[10px]">↑↓</kbd> navigate</span>
              <span className="flex items-center gap-1"><kbd className="px-1.5 py-0.5 rounded bg-muted font-mono text-[10px]">↵</kbd> select</span>
              <span className="flex items-center gap-1"><kbd className="px-1.5 py-0.5 rounded bg-muted font-mono text-[10px]">esc</kbd> close</span>
            </div>
          </div>
        </Command>
      </div>
      <ExportOptionsDialog {...exportDialogProps} />
      <ImportPreviewDialog {...importDialogProps} />
      <BackupImportModeDialog {...backupModeDialogProps} />
      <AddByIdentifierDialog open={showAddIdentifier} onOpenChange={setShowAddIdentifier} />
    </div>
  );
}
