import {
  Download,
  FolderOpen,
  FileJson,
  FileCode,
  Copy,
  Trash2,
  Archive,
} from 'lucide-react';
import { useState } from 'react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuSeparator,
} from '@/components/ui/context-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { sidebarIcons } from '@/lib/icons';
import { useUIStore, type ActiveFilter } from '@/stores/uiStore';
import { useLibraryStore } from '@/stores/libraryStore';
import { useTabStore } from '@/stores/tabStore';
import {
  emptyTrash,
  exportAllToBibtex,
  exportAllToCslJson,
  getEntries,
  type ExportOptions,
  exportAllToBiblatexWithFiles,
  exportToBiblatexWithFiles,
  exportLibraryArchive,
} from '@/services/tauri';
import { ExportOptionsDialog } from '@/components/dialogs/ExportOptionsDialog';
import { save } from '@tauri-apps/plugin-dialog';
import { writeTextFile } from '@tauri-apps/plugin-fs';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { toast } from '@/stores/toastStore';
import { DroppableTrash } from '@/components/dnd/DroppableTrash';
import { CollapsibleSection, SidebarItem, getFilterTitle } from './SidebarShared';
import { FilterItemWithExportMenu } from './FilterExportMenu';

function useSelectFilter() {
  const { setActiveFilter } = useUIStore();
  const {
    clearActiveTags,
    setActiveCollection,
    clearSelection,
    setActiveSavedSearch,
  } = useLibraryStore();
  const { tabs, updateTab, setActiveTab } = useTabStore();

  return (filter: ActiveFilter) => {
    setActiveFilter(filter);
    clearActiveTags();
    setActiveCollection(null);
    setActiveSavedSearch(null);
    clearSelection();
    const libraryTab = tabs.find((t) => t.type === 'library');
    if (libraryTab) {
      updateTab(libraryTab.id, { title: getFilterTitle(filter) });
      setActiveTab(libraryTab.id);
    }
  };
}

export function FilterSection() {
  const { activeFilter } = useUIStore();
  const { entryCounts, activeCollectionId, activeTagIds, activeSavedSearchId } = useLibraryStore();
  const handleFilterChange = useSelectFilter();

  const [showExportDialog, setShowExportDialog] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportContext, setExportContext] = useState<{
    type: 'all' | 'filter';
    filterType?: string;
    name?: string;
  } | null>(null);

  const isFilterActive = (filter: ActiveFilter) =>
    activeFilter === filter &&
    !activeCollectionId &&
    activeTagIds.length === 0 &&
    !activeSavedSearchId;

  const handleExportAllCslJson = async () => {
    try {
      const content = await exportAllToCslJson();
      const filePath = await save({
        defaultPath: 'library.json',
        filters: [{ name: 'CSL JSON', extensions: ['json'] }],
      });
      if (filePath) {
        await writeTextFile(filePath, content);
      }
    } catch (err) {
      console.error('Failed to export to CSL JSON:', err);
    }
  };

  const handleExportAllBibtex = async () => {
    try {
      const content = await exportAllToBibtex();
      const filePath = await save({
        defaultPath: 'library.bib',
        filters: [{ name: 'BibTeX', extensions: ['bib'] }],
      });
      if (filePath) {
        await writeTextFile(filePath, content);
      }
    } catch (err) {
      console.error('Failed to export to BibTeX:', err);
    }
  };

  const handleCopyAllCslJson = async () => {
    try {
      const content = await exportAllToCslJson();
      await writeText(content);
      toast.success('Copied CSL JSON');
    } catch (err) {
      console.error('Failed to copy CSL JSON:', err);
    }
  };

  const handleCopyAllBibtex = async () => {
    try {
      const content = await exportAllToBibtex();
      await writeText(content);
      toast.success('Copied BibTeX');
    } catch (err) {
      console.error('Failed to copy BibTeX:', err);
    }
  };

  const openBiblatexExportDialog = (context: typeof exportContext) => {
    setExportContext(context);
    setShowExportDialog(true);
  };

  const fetchFilteredEntryIds = async (filterType: string): Promise<number[]> => {
    const entries = await getEntries({ filterType });
    return entries.map((e) => e.id);
  };

  const handleExportBiblatexWithFiles = async (options: ExportOptions) => {
    if (!exportContext) return;
    try {
      setIsExporting(true);
      const outputDir = await save({
        defaultPath: exportContext.name || 'library',
      });

      if (outputDir) {
        const dirPath = outputDir.replace(/\/[^/]+$/, '');
        let entryIds: number[] = [];

        if (exportContext.type === 'all') {
          const all = await getEntries();
          entryIds = all.map((e) => e.id);
        } else if (exportContext.type === 'filter' && exportContext.filterType) {
          entryIds = await fetchFilteredEntryIds(exportContext.filterType);
        }

        if (entryIds.length === 0) {
          toast.error('No entries to export');
          return;
        }

        const result = await exportToBiblatexWithFiles(entryIds, dirPath, options);
        toast.success(
          `Exported ${result.entriesExported} entries, ${result.filesExported} files, ${result.notesExported} notes`,
        );
        setShowExportDialog(false);
        setExportContext(null);
      }
    } catch (err) {
      console.error('Failed to export to BibLaTeX:', err);
      toast.error('Failed to export to BibLaTeX');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportAllBiblatexWithFiles = async (options: ExportOptions) => {
    try {
      setIsExporting(true);
      const outputDir = await save({
        defaultPath: 'library',
      });

      if (outputDir) {
        const dirPath = outputDir.replace(/\/[^/]+$/, '');
        const result = await exportAllToBiblatexWithFiles(dirPath, options);
        toast.success(
          `Exported ${result.entriesExported} entries, ${result.filesExported} files, ${result.notesExported} notes`,
        );
        setShowExportDialog(false);
        setExportContext(null);
      }
    } catch (err) {
      console.error('Failed to export to BibLaTeX:', err);
      toast.error('Failed to export to BibLaTeX');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportLibraryArchive = async () => {
    try {
      const filePath = await save({
        defaultPath: 'library-backup.wren',
        filters: [{ name: 'Wren Library Backup', extensions: ['wren'] }],
      });
      if (filePath) {
        const loadingId = toast.loading('Exporting library backup...');
        try {
          const result = await exportLibraryArchive(filePath);
          toast.dismiss(loadingId);
          toast.success(
            `Library backup exported (${result.entriesExported} entries, ${result.filesExported} files)`,
          );
        } catch (err) {
          toast.dismiss(loadingId);
          throw err;
        }
      }
    } catch (err) {
      console.error('Failed to export library backup:', err);
      toast.error('Failed to export library backup');
    }
  };

  return (
    <>
      <CollapsibleSection
        title='Reading Desk'
        contextMenuContent={
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <Download className='h-4 w-4 mr-2' />
              Export Library
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className='w-48'>
              <ContextMenuItem onClick={handleExportAllCslJson}>
                <FileJson className='h-4 w-4 mr-2' />
                CSL JSON...
              </ContextMenuItem>
              <ContextMenuItem onClick={handleExportAllBibtex}>
                <FileCode className='h-4 w-4 mr-2' />
                BibTeX...
              </ContextMenuItem>
              <ContextMenuItem onClick={() => openBiblatexExportDialog({ type: 'all', name: 'library' })}>
                <FolderOpen className='h-4 w-4 mr-2' />
                BibLaTeX with Files...
              </ContextMenuItem>
              <ContextMenuItem onClick={handleExportLibraryArchive}>
                <Archive className='h-4 w-4 mr-2' />
                Wren Library Backup (.wren)...
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={handleCopyAllCslJson}>
                <Copy className='h-4 w-4 mr-2' />
                Copy as CSL JSON
              </ContextMenuItem>
              <ContextMenuItem onClick={handleCopyAllBibtex}>
                <Copy className='h-4 w-4 mr-2' />
                Copy as BibTeX
              </ContextMenuItem>
            </ContextMenuSubContent>
          </ContextMenuSub>
        }
      >
        <FilterItemWithExportMenu filterType='inbox' fileName='inbox' label='Export Inbox'>
          <SidebarItem
            icon={<sidebarIcons.inbox className='h-3.5 w-3.5' />}
            label='Inbox'
            count={entryCounts.inbox}
            active={isFilterActive('inbox')}
            onClick={() => handleFilterChange('inbox')}
            allowContextMenu
          />
        </FilterItemWithExportMenu>
        <FilterItemWithExportMenu filterType='reading' fileName='reading' label='Export Reading'>
          <SidebarItem
            icon={<sidebarIcons.reading className='h-3.5 w-3.5' />}
            label='Reading'
            count={entryCounts.reading}
            active={isFilterActive('reading')}
            onClick={() => handleFilterChange('reading')}
            allowContextMenu
          />
        </FilterItemWithExportMenu>
        <FilterItemWithExportMenu filterType='all' fileName='all-papers' label='Export All Papers'>
          <SidebarItem
            icon={<sidebarIcons.allPapers className='h-3.5 w-3.5' />}
            label='All Papers'
            count={entryCounts.total}
            active={isFilterActive('all')}
            onClick={() => handleFilterChange('all')}
            allowContextMenu
          />
        </FilterItemWithExportMenu>
        <FilterItemWithExportMenu filterType='notes' fileName='notebooks' label='Export Notebooks'>
          <SidebarItem
            icon={<sidebarIcons.notebooks className='h-3.5 w-3.5' />}
            label='Notebooks'
            count={entryCounts.note}
            active={isFilterActive('notes')}
            onClick={() => handleFilterChange('notes')}
            allowContextMenu
          />
        </FilterItemWithExportMenu>
      </CollapsibleSection>

      <ExportOptionsDialog
        open={showExportDialog}
        onClose={() => {
          setShowExportDialog(false);
          setExportContext(null);
        }}
        onExport={exportContext?.type === 'all' ? handleExportAllBiblatexWithFiles : handleExportBiblatexWithFiles}
        entryCount={entryCounts.total}
        isExporting={isExporting}
      />
    </>
  );
}

/** Quiet bottom utility strip for Archive and Trash */
export function SidebarFooter() {
  const { activeFilter } = useUIStore();
  const {
    entryCounts,
    trashCount,
    setTrashCount,
    setTrashedEntries,
    activeCollectionId,
    activeTagIds,
    activeSavedSearchId,
  } = useLibraryStore();
  const handleFilterChange = useSelectFilter();
  const [showEmptyTrashDialog, setShowEmptyTrashDialog] = useState(false);

  const isFilterActive = (filter: ActiveFilter) =>
    activeFilter === filter &&
    !activeCollectionId &&
    activeTagIds.length === 0 &&
    !activeSavedSearchId;

  const handleEmptyTrash = async () => {
    setShowEmptyTrashDialog(false);
    try {
      await emptyTrash();
      setTrashedEntries([]);
      setTrashCount(0);
    } catch (err) {
      console.error('Failed to empty trash:', err);
    }
  };

  return (
    <>
      <div className='shrink-0 border-t border-sidebar-border/60 px-2 py-1.5 space-y-0.5'>
        <FilterItemWithExportMenu filterType='archived' fileName='archive' label='Export Archive'>
          <SidebarItem
            icon={<sidebarIcons.archive className='h-3.5 w-3.5' />}
            label='Archive'
            count={entryCounts.archived}
            active={isFilterActive('archived')}
            onClick={() => handleFilterChange('archived')}
            allowContextMenu
          />
        </FilterItemWithExportMenu>

        <DroppableTrash>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div className='w-full overflow-hidden'>
                <SidebarItem
                  icon={<sidebarIcons.trash className='h-3.5 w-3.5' />}
                  label='Trash'
                  count={trashCount}
                  active={isFilterActive('trash')}
                  onClick={() => handleFilterChange('trash')}
                  allowContextMenu
                />
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent className='w-48'>
              <ContextMenuItem
                onClick={() => setShowEmptyTrashDialog(true)}
                disabled={trashCount === 0}
                className='text-destructive focus:text-destructive'
              >
                <Trash2 className='h-4 w-4 mr-2' />
                Empty Trash
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </DroppableTrash>
      </div>

      <Dialog open={showEmptyTrashDialog} onOpenChange={setShowEmptyTrashDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Empty Trash?</DialogTitle>
            <DialogDescription>
              This permanently deletes {trashCount} {trashCount === 1 ? 'item' : 'items'} and
              their files. You cannot undo this action.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant='outline' onClick={() => setShowEmptyTrashDialog(false)}>
              Cancel
            </Button>
            <Button variant='destructive' onClick={handleEmptyTrash}>
              Empty Trash
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
