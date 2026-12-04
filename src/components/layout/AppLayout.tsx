import { useEffect, useRef, useCallback, useState } from 'react';
import {
  FileUp,
  Loader2,
  Monitor,
  Moon,
  PanelLeft,
  PanelLeftClose,
  Search,
  Settings,
  Sun,
} from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { LibrarySidebar } from './Sidebar/LibrarySidebar';
import { TabBar } from './TabBar/TabBar';
import { TabPane } from './TabBar/TabPane';
import { CommandPalette } from '@/components/search/CommandPalette';
import { SettingsDialog } from '@/components/settings/SettingsDialog';
import { DragDropProvider } from '@/components/dnd/DragDropProvider';
import { JobListPanel } from '@/components/jobs/JobListPanel';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable';
import { useUIStore, type LibraryLayout } from '@/stores/uiStore';
import { useTabStore } from '@/stores/tabStore';
import { useSettingsStore, type Theme } from '@/stores/settingsStore';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useLibrarySync } from '@/hooks/useLibrarySync';
import { toast } from '@/stores/toastStore';
import { useJobStore } from '@/stores/jobStore';
import { useLibraryStore } from '@/stores/libraryStore';
import { importPdfs } from '@/services/tauri';
import { cn } from '@/lib/utils';

type ImportDetailProgress = {
  fileName: string;
  step: string;
  method: string | null;
  status: string;
  message: string | null;
};

const themeOrder: Theme[] = ['system', 'light', 'dark'];

export function AppLayout() {
  const {
    setLibraryLayout,
    settingsOpen,
    setSettingsOpen,
    commandPaletteMode,
    sidebarCollapsed,
    setSidebarCollapsed,
    toggleSidebar,
    toggleCommandPalette,
  } = useUIStore();
  const { tabs, openTab, updateTab, closeTab, splitEnabled } = useTabStore();
  const { theme, setTheme } = useSettingsStore();
  const activeJobCount = useJobStore((s) => s.activeCount());
  const activeCollectionId = useLibraryStore((s) => s.activeCollectionId);
  const collections = useLibraryStore((s) => s.collections);
  const [isPdfDragOver, setIsPdfDragOver] = useState(false);
  const hasInitialized = useRef(false);

  const activeProjectName = activeCollectionId
    ? collections.find((c) => c.id === activeCollectionId)?.name ?? null
    : null;

  // Ref for expand collections callback (set by LibrarySidebar)
  const expandCollectionsRef = useRef<(() => void) | null>(null);

  const handleExpandCollections = useCallback(() => {
    expandCollectionsRef.current?.();
  }, []);

  useKeyboardShortcuts();
  useLibrarySync();

  const cycleTheme = useCallback(() => {
    const currentIndex = themeOrder.indexOf(theme);
    const nextIndex = (currentIndex + 1) % themeOrder.length;
    setTheme(themeOrder[nextIndex]);
  }, [theme, setTheme]);

  const handleTopBarMouseDown = useCallback(async (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (
      target.closest('button') ||
      target.closest('a') ||
      target.closest('input') ||
      target.closest('[data-no-drag]')
    ) {
      return;
    }
    e.preventDefault();
    try {
      await getCurrentWindow().startDragging();
    } catch {
      // Ignore outside Tauri window context
    }
  }, []);

  // Shared DnD for tab reordering (within pane) and cross-pane moves
  const tabSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleTabDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const { tabs: allTabs, reorderTabs, moveTabToPane } = useTabStore.getState();
    const activeTab = allTabs.find((t) => t.id === active.id);
    if (!activeTab) return;

    const overId = String(over.id);

    // Check if dropped on a pane drop zone (cross-pane move)
    if (overId === 'pane-drop-left' || overId === 'pane-drop-right') {
      const targetPane = overId === 'pane-drop-left' ? 'left' : 'right';
      const activePane = activeTab.pane ?? 'left';
      if (activePane !== targetPane) {
        moveTabToPane(String(active.id), targetPane);
      }
      return;
    }

    // Dropped on a specific tab
    const overTab = allTabs.find((t) => t.id === over.id);
    if (!overTab) return;

    const activePane = activeTab.pane ?? 'left';
    const overPane = overTab.pane ?? 'left';

    if (activePane === overPane) {
      const oldIndex = allTabs.findIndex((t) => t.id === active.id);
      const newIndex = allTabs.findIndex((t) => t.id === over.id);
      if (oldIndex !== -1 && newIndex !== -1) {
        reorderTabs(oldIndex, newIndex);
      }
    } else {
      moveTabToPane(String(active.id), overPane as 'left' | 'right');
    }
  }, []);

  // Listen for menu events from native menu bar
  useEffect(() => {
    const unlistenLayout = listen<string>('menu:set-library-layout', (event) => {
      setLibraryLayout(event.payload as LibraryLayout);
    });

    const unlistenSettings = listen('menu:open-settings', () => {
      setSettingsOpen(true);
    });

    return () => {
      unlistenLayout.then((fn) => fn());
      unlistenSettings.then((fn) => fn());
    };
  }, [setLibraryLayout, setSettingsOpen]);

  // Listen for import:detail events to show toast notifications for individual file extractions
  useEffect(() => {
    const unlisten = listen<ImportDetailProgress>('import:detail', (event) => {
      const { fileName, step, method, status, message } = event.payload;

      if (step === 'indexing') {
        const shortName = fileName.length > 40 ? fileName.slice(0, 37) + '...' : fileName;

        if (status === 'success') {
          const methodInfo = method ? ` (${method})` : '';
          toast.success(`Indexed: ${shortName}${methodInfo}`);
        } else if (status === 'failed') {
          const errorInfo = message ? `: ${message}` : '';
          toast.error(`Failed to index: ${shortName}${errorInfo}`);
        } else if (status === 'skipped' && message) {
          toast.info(`Skipped: ${shortName} - ${message}`);
        }
      }
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Listen for connector:item-saved events from the browser extension
  useEffect(() => {
    const unlisten = listen<{ id: number; key: string; title: string; itemType: string }>(
      'connector:item-saved',
      (event) => {
        const { title } = event.payload;
        const label = title ?? 'item';
        const shortTitle = label.length > 50 ? label.slice(0, 47) + '...' : label;
        toast.success(`Saved from browser: ${shortTitle}`);
        useLibraryStore.getState().invalidateEntry();
        useLibraryStore.getState().invalidateAttachments();
        useLibraryStore.getState().refreshLibrary();
      },
    );
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Window-wide drag-and-drop PDF import
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let mounted = true;

    const setupDropListener = async () => {
      try {
        const fn = await getCurrentWindow().onDragDropEvent(async (event) => {
          if (!mounted) return;
          const payload = event.payload;
          if (payload.type === 'enter') {
            const hasPdf = payload.paths.some((p) => p.toLowerCase().endsWith('.pdf'));
            setIsPdfDragOver(hasPdf);
          } else if (payload.type === 'leave') {
            setIsPdfDragOver(false);
          } else if (payload.type === 'drop') {
            setIsPdfDragOver(false);
            const pdfPaths = payload.paths.filter((p) => p.toLowerCase().endsWith('.pdf'));
            if (pdfPaths.length === 0) return;

            const {
              activeCollectionId: targetCollectionId,
              collections: currentCollections,
              invalidateAttachments,
              refreshLibrary,
              setLoading,
            } = useLibraryStore.getState();

            setLoading(true);
            try {
              const results = await importPdfs(pdfPaths, targetCollectionId);
              const successes = results.filter((r) => r.success);
              const duplicates = results.filter(
                (r) => !r.success && r.error === 'File already exists in library',
              );
              const errors = results.filter(
                (r) => !r.success && r.error !== 'File already exists in library',
              );

              if (errors.length > 0) {
                toast.warning(`${errors.length} PDF file(s) failed to import`);
              }

              const projectName = targetCollectionId
                ? currentCollections.find((c) => c.id === targetCollectionId)?.name
                : null;

              if (successes.length > 0) {
                toast.success(
                  projectName
                    ? `Imported ${successes.length} PDF${successes.length === 1 ? '' : 's'} into "${projectName}"`
                    : `Imported ${successes.length} PDF${successes.length === 1 ? '' : 's'}`,
                );
              } else if (duplicates.length > 0 && errors.length === 0) {
                toast.info(
                  projectName
                    ? `Added ${duplicates.length} existing PDF${duplicates.length === 1 ? '' : 's'} to "${projectName}"`
                    : `${duplicates.length === 1 ? 'PDF is' : `${duplicates.length} PDFs are`} already in library`,
                );
              }

              invalidateAttachments();
              await refreshLibrary();
            } catch (err) {
              console.error('Failed to import dropped PDFs:', err);
              toast.error('Failed to import dropped PDF files');
            } finally {
              setLoading(false);
            }
          }
        });
        if (mounted) {
          unlisten = fn;
        } else {
          fn();
        }
      } catch {
        // Ignore outside Tauri window context
      }
    };

    void setupDropListener();
    return () => {
      mounted = false;
      unlisten?.();
    };
  }, []);

  // Initialize job queue listener
  useEffect(() => {
    useJobStore.getState().startListening();
    return () => useJobStore.getState().stopListening();
  }, []);

  // Auto-hide sidebar when window is narrow
  useEffect(() => {
    const checkWidth = () => {
      const { sidebarCollapsed: collapsed } = useUIStore.getState();
      if (window.innerWidth < 900 && !collapsed) {
        setSidebarCollapsed(true);
      }
    };
    window.addEventListener('resize', checkWidth);
    checkWidth();
    return () => window.removeEventListener('resize', checkWidth);
  }, [setSidebarCollapsed]);

  // Initialize tabs on startup: launch straight into the Reading Desk (no WelcomeTab)
  useEffect(() => {
    if (hasInitialized.current) return;
    hasInitialized.current = true;

    // Close any stale Welcome tabs from earlier sessions
    tabs
      .filter((t) => t.type === 'welcome')
      .forEach((t) => closeTab(t.id));

    const libraryTab = tabs.find((t) => t.type === 'library');
    if (!libraryTab) {
      openTab({
        type: 'library',
        title: 'All Papers',
      });
    } else if (libraryTab.title !== 'All Papers') {
      updateTab(libraryTab.id, { title: 'All Papers' });
    }
  }, [tabs, openTab, updateTab, closeTab]);

  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex flex-col h-screen w-screen overflow-hidden bg-background">
        <DndContext
          sensors={tabSensors}
          collisionDetection={closestCenter}
          onDragEnd={handleTabDragEnd}
        >
          {/* Unified 36px macOS top bar */}
          <header
            onMouseDown={handleTopBarMouseDown}
            className="flex items-center h-9 shrink-0 bg-sidebar border-b border-border pr-2 select-none"
          >
            {/* macOS traffic lights drag spacer */}
            <div className="w-[74px] h-full shrink-0" />

            {/* Sidebar toggle */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleSidebar}
                  aria-label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
                  className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground mr-1"
                >
                  {sidebarCollapsed ? (
                    <PanelLeft className="h-3.5 w-3.5" />
                  ) : (
                    <PanelLeftClose className="h-3.5 w-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <p>{sidebarCollapsed ? 'Show sidebar (⌘B)' : 'Hide sidebar (⌘B)'}</p>
              </TooltipContent>
            </Tooltip>

            {/* Open tabs (left / primary pane) */}
            <div className="flex-1 min-w-0 flex items-center h-full overflow-hidden">
              <TabBar pane="left" />
            </div>

            {/* Right controls: compact search/DOI trigger, active jobs, theme, settings */}
            <div className="flex items-center gap-1 shrink-0 pl-2">
              <button
                onClick={toggleCommandPalette}
                className="flex items-center gap-1.5 h-6 px-2 rounded-md bg-background/80 border border-border/80 text-xs text-muted-foreground hover:bg-background hover:text-foreground transition-colors"
              >
                <Search className="h-3 w-3 shrink-0" />
                <span className="hidden sm:inline">Search or add DOI…</span>
                <kbd className="text-[10px] font-mono text-muted-foreground/80 bg-muted/80 px-1 py-0.25 rounded">
                  ⌘K
                </kbd>
              </button>

              {activeJobCount > 0 && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`${activeJobCount} active background jobs`}
                      className="h-6 px-1.5 gap-1 text-xs font-mono tabular-nums text-primary"
                    >
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{activeJobCount}</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent side="bottom" align="end" className="w-80 p-0" sideOffset={6}>
                    <JobListPanel />
                  </PopoverContent>
                </Popover>
              )}

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={cycleTheme}
                    aria-label={`Theme: ${theme}`}
                    className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  >
                    <ThemeIcon className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>Theme: {theme}</p>
                </TooltipContent>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setSettingsOpen(true)}
                    aria-label="Open settings"
                    className="h-6 w-6 text-muted-foreground hover:text-foreground"
                  >
                    <Settings className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <p>Settings (⌘,)</p>
                </TooltipContent>
              </Tooltip>
            </div>
          </header>

          {/* Main workspace below unified top bar */}
          <div className="flex-1 flex min-h-0">
            <DragDropProvider onExpandCollections={handleExpandCollections}>
              <div className="flex flex-1 min-h-0 min-w-0">
                {/* Library sidebar - collapsible */}
                <div
                  className={cn(
                    'shrink-0 bg-sidebar border-r border-border transition-all duration-200 overflow-hidden',
                    sidebarCollapsed ? 'w-0 border-r-0 opacity-0' : 'w-[208px] opacity-100',
                  )}
                >
                  <LibrarySidebar expandCollectionsRef={expandCollectionsRef} />
                </div>

                {/* Main content area (with optional split) */}
                {!splitEnabled ? (
                  <TabPane pane="left" hideTabBar />
                ) : (
                  <ResizablePanelGroup direction="horizontal" className="flex-1 min-w-0">
                    <ResizablePanel defaultSize={50} minSize={25}>
                      <TabPane pane="left" hideTabBar />
                    </ResizablePanel>
                    <ResizableHandle className="w-px bg-border hover:bg-primary/50 transition-colors" />
                    <ResizablePanel defaultSize={50} minSize={25}>
                      <TabPane pane="right" />
                    </ResizablePanel>
                  </ResizablePanelGroup>
                )}
              </div>
            </DragDropProvider>
          </div>
        </DndContext>

        {/* Command Palette */}
        <CommandPalette
          openMode={
            commandPaletteMode === 'advanced'
              ? 'advanced'
              : commandPaletteMode === 'full'
                ? 'full'
                : commandPaletteMode === 'ai'
                  ? 'ai'
                  : undefined
          }
        />

        {/* Settings Dialog */}
        <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />

        {/* Window-wide PDF drag-and-drop overlay */}
        {isPdfDragOver && (
          <div className="fixed inset-0 z-50 pointer-events-none flex items-center justify-center bg-background/80 backdrop-blur-xs">
            <div className="flex flex-col items-center gap-2 px-8 py-6 rounded-xl border border-dashed border-primary/60 bg-card shadow-sm">
              <FileUp className="h-7 w-7 text-primary" />
              <p className="font-serif text-base font-medium text-foreground">
                {activeProjectName
                  ? `Drop PDF files to add to ${activeProjectName}`
                  : 'Drop PDF files to import into Inbox'}
              </p>
              <p className="text-xs text-muted-foreground">
                Wren extracts metadata and indexes text automatically.
              </p>
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
