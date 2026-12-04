import { useEffect, useRef } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { PDFPrintView } from "@/components/pdf/PDFPrintView";
import { Toaster } from "@/components/ui/Toaster";
import { DeleteConfirmationDialog } from "@/components/dialogs/DeleteConfirmationDialog";
import { AdvancedSearchDialog } from "@/components/search/AdvancedSearchDialog";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { listen } from "@tauri-apps/api/event";
import { useSettingsStore } from "@/stores/settingsStore";
import { useTabStore } from "@/stores/tabStore";
import { useUIStore } from "@/stores/uiStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { toast } from "@/stores/toastStore";
import { getEntries, getEntry, getAttachment } from "@/services/tauri";
import type { ParsedPdfLink } from "@/lib/wrenLinks";

function openLinkedPdf(entryId: number, title: string, attachmentId: number, page?: number, annotationKey?: string) {
  useTabStore.getState().openTab({
    type: "entry",
    title,
    entryId: String(entryId),
    attachmentId: String(attachmentId),
    data: { pdfPage: page, pdfAnnotationKey: annotationKey, pdfPageRequestId: Date.now() },
  });
}

function AppShell() {
  const { theme, showWelcomeOnStartup } = useSettingsStore();
  const { openTab, tabs } = useTabStore();
  const { setAdvancedSearchOpen } = useUIStore();
  const hasInitialized = useRef(false);

  // Open welcome tab on startup if enabled
  useEffect(() => {
    if (!hasInitialized.current && showWelcomeOnStartup && tabs.length === 0) {
      openTab({ type: "welcome", title: "Welcome" });
      hasInitialized.current = true;
    }
  }, [showWelcomeOnStartup, openTab, tabs.length]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd+Shift+F: Advanced Search
      if (e.metaKey && e.shiftKey && e.key === "f") {
        e.preventDefault();
        setAdvancedSearchOpen(true);
      }
      // Prevent native WebView find bar — each viewer toolbar handles its own Cmd+F search
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === "f") {
        e.preventDefault();
      }
    };
    // Use capture phase to intercept before native WebView handlers
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [setAdvancedSearchOpen]);

  // Apply theme on mount and when it changes
  useEffect(() => {
    const root = document.documentElement;

    if (theme === "system") {
      const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      root.classList.toggle("dark", isDark);

      // Listen for system theme changes
      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      const handleChange = (e: MediaQueryListEvent) => {
        root.classList.toggle("dark", e.matches);
      };
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    } else {
      root.classList.toggle("dark", theme === "dark");
    }
  }, [theme]);

  // Disable native context menu globally
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };
    document.addEventListener("contextmenu", handleContextMenu);
    return () => document.removeEventListener("contextmenu", handleContextMenu);
  }, []);

  // Global navigation event listeners for internal links (wren-entry:, wren-tag:, etc.)
  useEffect(() => {
    const handleOpenEntry = async (e: Event) => {
      const { entryId } = (e as CustomEvent).detail;
      // Navigate to library and select the entry
      useTabStore.getState().openTab({ type: 'library', title: 'Library' });
      useLibraryStore.getState().selectEntries([entryId]);
    };

    const handleOpenAttachment = async (e: Event) => {
      const { attachmentId } = (e as CustomEvent).detail;
      try {
        // Look up which entry owns this attachment
        const attachment = await getAttachment(attachmentId);
        const entry = await getEntry(attachment.entryId);
        useTabStore.getState().openTab({
          type: 'entry',
          title: entry.title,
          entryId: String(attachment.entryId),
          attachmentId: String(attachmentId),
        });
      } catch {
        console.error('Failed to open attachment', attachmentId);
      }
    };

    const handleNavigateTag = (e: Event) => {
      const { tagId } = (e as CustomEvent).detail;
      // Switch to library tab and apply tag filter
      useTabStore.getState().openTab({ type: 'library', title: 'Library' });
      useLibraryStore.getState().setFilter({ type: 'tag', ids: [tagId] });
    };

    const handleNavigateCollection = (e: Event) => {
      const { collectionId } = (e as CustomEvent).detail;
      // Switch to library tab and apply collection filter
      useTabStore.getState().openTab({ type: 'library', title: 'Library' });
      useLibraryStore.getState().setActiveCollection(collectionId);
    };

    const handleOpenEntryKey = async (e: Event) => {
      try {
        const { entryKey } = (e as CustomEvent<{ entryKey: string }>).detail;
        const entry = (await getEntries()).find((item) => item.key === entryKey);
        if (!entry) throw new Error("Paper not found.");
        openTab({ type: "entry", title: entry.title, entryId: String(entry.id) });
      } catch {
        toast.error("Could not open linked paper.");
      }
    };

    const handleJumpAnchor = async (e: Event) => {
      if (e.defaultPrevented) return;
      try {
        const { entryKey, attachmentKey, page, annotationKey } = (e as CustomEvent<ParsedPdfLink>).detail;
        const match = (await getEntries()).find((item) => item.key === entryKey);
        if (!match) throw new Error("Paper not found.");
        const entry = await getEntry(match.id);
        const attachment = entry.attachments.find((item) => item.key === attachmentKey && item.attachmentType === "pdf");
        if (!attachment) throw new Error("PDF not found.");
        openLinkedPdf(entry.id, entry.title, attachment.id, page, annotationKey);
      } catch {
        toast.error("Could not open linked PDF.");
      }
    };

    window.addEventListener("wren:open-entry", handleOpenEntry);
    window.addEventListener("wren:open-attachment", handleOpenAttachment);
    window.addEventListener("wren:navigate-tag", handleNavigateTag);
    window.addEventListener("wren:navigate-collection", handleNavigateCollection);
    window.addEventListener("wren:open-entry-key", handleOpenEntryKey);
    // Run after the active reader has had a chance to handle a same-PDF link.
    const onJumpAnchor = (event: Event) => queueMicrotask(() => void handleJumpAnchor(event));
    window.addEventListener("wren:jump-to-pdf-anchor", onJumpAnchor);
    return () => {
      window.removeEventListener("wren:open-entry", handleOpenEntry);
      window.removeEventListener("wren:open-attachment", handleOpenAttachment);
      window.removeEventListener("wren:navigate-tag", handleNavigateTag);
      window.removeEventListener("wren:navigate-collection", handleNavigateCollection);
      window.removeEventListener("wren:open-entry-key", handleOpenEntryKey);
      window.removeEventListener("wren:jump-to-pdf-anchor", onJumpAnchor);
    };
  }, [openTab]);

  // Deep link event listeners (wren:// URL scheme)
  useEffect(() => {
    const unlistenSelect = listen<{
      entryId: number;
      entryKey: string;
      title: string;
    }>("deep-link:select-item", (event) => {
      const { entryId } = event.payload;
      // Navigate to library and highlight the entry (don't open it)
      useTabStore.getState().openTab({ type: "library", title: "Library" });
      useLibraryStore.getState().selectEntries([entryId]);
    });

    const unlistenOpenPdf = listen<{
      entryId: number;
      entryKey: string;
      title: string;
      attachmentId: number;
      attachmentKey: string;
      page: number | null;
      annotationKey: string | null;
    }>("deep-link:open-pdf", (event) => {
      const { entryId, title, attachmentId, page, annotationKey } = event.payload;
      openLinkedPdf(entryId, title, attachmentId, page ?? undefined, annotationKey ?? undefined);
    });

    const unlistenError = listen<{ message: string }>(
      "deep-link:error",
      (event) => {
        toast.error(event.payload.message);
      }
    );

    return () => {
      unlistenSelect.then((fn) => fn());
      unlistenOpenPdf.then((fn) => fn());
      unlistenError.then((fn) => fn());
    };
  }, []);

  return (
    <>
      <AppLayout />
      <Toaster />
      <DeleteConfirmationDialog />
      <AdvancedSearchDialog />
    </>
  );
}

function App() {
  const searchParams = new URLSearchParams(window.location.search);
  const isPrintView = searchParams.get("print") === "1";

  if (isPrintView) {
    return <PDFPrintView />;
  }

  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}

export default App;
