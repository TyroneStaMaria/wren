import { useCallback, useEffect, useRef, useState } from 'react';
import { useDraggable } from '@dnd-kit/core';
import { Check, Copy, FileText, Highlighter, StickyNote } from 'lucide-react';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { type EntrySummary } from '@/stores/libraryStore';
import { formatCitation } from '@/services/tauri';
import { toast } from '@/stores/toastStore';
import { cn } from '@/lib/utils';
import { EntryContextMenu } from './EntryContextMenu';
import { TrashContextMenu } from './TrashContextMenu';
import type { EntryDragData } from '@/components/dnd/DragDropProvider';

interface EntryEditorialListProps {
  entries: EntrySummary[];
  selectedIds: number[];
  onEntryClick: (id: number, event: React.MouseEvent) => void;
  onEntryDoubleClick: (id: number) => void;
  onKeyboardSelect?: (id: number) => void;
  isTrashView?: boolean;
  onEndReached?: () => void;
  hasMore?: boolean;
  isLoadingMore?: boolean;
}

function getReadingPill(entry: EntrySummary): { label: string; isReading: boolean } | null {
  if (entry.lastReadPage && entry.totalPages && entry.totalPages > 0) {
    return {
      label: `p. ${entry.lastReadPage}/${entry.totalPages}`,
      isReading: entry.readingStatus === 'reading',
    };
  }
  switch (entry.readingStatus) {
    case 'inbox':
      return { label: 'Inbox', isReading: false };
    case 'reading':
      return { label: 'Reading', isReading: true };
    case 'read':
      return { label: 'Read', isReading: false };
    case 'archived':
      return { label: 'Archived', isReading: false };
    default:
      return null;
  }
}

interface EditorialRowProps {
  entry: EntrySummary;
  allEntries: EntrySummary[];
  selectedIds: number[];
  isSelected: boolean;
  isTrashView: boolean;
  onEntryClick: (id: number, event: React.MouseEvent) => void;
  onEntryDoubleClick: (id: number) => void;
}

function EditorialRow({
  entry,
  allEntries,
  selectedIds,
  isSelected,
  isTrashView,
  onEntryClick,
  onEntryDoubleClick,
}: EditorialRowProps) {
  const [copiedCitekey, setCopiedCitekey] = useState(false);

  const dragEntryIds = isSelected && selectedIds.length > 0 ? selectedIds : [entry.id];
  const dragEntries = allEntries.filter((e) => dragEntryIds.includes(e.id));

  const dragData: EntryDragData = {
    type: 'entries',
    entryIds: dragEntryIds,
    entries: dragEntries,
  };

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `editorial-entry-${entry.id}`,
    data: dragData,
    disabled: isTrashView,
  });

  const handleCopyCite = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      let text: string;
      try {
        text = await formatCitation(entry.id, 'latex');
      } catch {
        text = entry.citekey ? `\\cite{${entry.citekey}}` : `@${entry.key}`;
      }
      await writeText(text);
      setCopiedCitekey(true);
      toast.success(`Copied ${text}`);
      window.setTimeout(() => setCopiedCitekey(false), 1500);
    } catch (err) {
      console.error('Failed to copy citation:', err);
      toast.error('Failed to copy citation');
    }
  };

  const pill = getReadingPill(entry);
  const highlightCount = entry.highlightCount ?? 0;
  const noteCount = entry.noteCount ?? (entry.hasNote ? 1 : 0);
  const Wrapper = isTrashView ? TrashContextMenu : EntryContextMenu;

  return (
    <Wrapper entry={entry}>
      <div
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        data-entry-id={entry.id}
        role="option"
        aria-selected={isSelected}
        onClick={(e) => onEntryClick(entry.id, e)}
        onDoubleClick={() => onEntryDoubleClick(entry.id)}
        className={cn(
          'group relative flex flex-col gap-1 px-4 py-2.5 border-b border-border/60 cursor-pointer transition-colors select-none',
          isSelected
            ? 'bg-accent/90'
            : 'hover:bg-accent/40',
          isDragging && 'opacity-40',
        )}
      >
        {/* Active selection hairline indicator */}
        {isSelected && (
          <div className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r bg-primary" />
        )}

        {/* Line 1: Editorial serif paper title + right-aligned tabular Year */}
        <div className="flex items-baseline justify-between gap-3 min-w-0">
          <h3 className="font-serif text-[15px] leading-snug font-medium text-foreground line-clamp-2 min-w-0">
            {entry.title || 'Untitled'}
          </h3>
          {entry.year && (
            <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
              {entry.year}
            </span>
          )}
        </div>

        {/* Line 2: Authors · Venue + quiet reading pill + counts + hover @citekey copy */}
        <div className="flex items-center gap-2 min-w-0 text-xs text-muted-foreground">
          <span className="truncate min-w-0 flex-1">
            {entry.creatorsDisplay || 'Unknown author'}
            {entry.venue ? ` · ${entry.venue}` : ''}
          </span>

          <div className="flex items-center gap-2 shrink-0">
            {entry.citekey && (
              <button
                type="button"
                onClick={handleCopyCite}
                onPointerDown={(e) => e.stopPropagation()}
                title={`Copy \\cite{${entry.citekey}}`}
                className={cn(
                  'inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[11px] border border-border/70 bg-background/80 text-muted-foreground hover:text-primary hover:border-primary/40 transition-opacity',
                  copiedCitekey
                    ? 'opacity-100 text-primary border-primary/40'
                    : 'opacity-0 group-hover:opacity-100 focus:opacity-100',
                )}
              >
                {copiedCitekey ? (
                  <Check className="h-2.5 w-2.5" />
                ) : (
                  <Copy className="h-2.5 w-2.5" />
                )}
                <span>@{entry.citekey}</span>
              </button>
            )}

            {pill && (
              <span
                className={cn(
                  'px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums',
                  pill.isReading
                    ? 'bg-primary/10 text-primary'
                    : 'bg-muted/80 text-muted-foreground',
                )}
              >
                {pill.label}
              </span>
            )}

            {highlightCount > 0 && (
              <span
                className="inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums text-muted-foreground/80"
                title={`${highlightCount} ${highlightCount === 1 ? 'highlight' : 'highlights'}`}
              >
                <Highlighter className="h-3 w-3" />
                {highlightCount}
              </span>
            )}

            {noteCount > 0 && (
              <span
                className="inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums text-muted-foreground/80"
                title={`${noteCount} ${noteCount === 1 ? 'note' : 'notes'}`}
              >
                <StickyNote className="h-3 w-3" />
                {noteCount > 1 ? noteCount : null}
              </span>
            )}

            {entry.hasPdf && (
              <span title="PDF attached" className="text-muted-foreground/70">
                <FileText className="h-3 w-3" />
              </span>
            )}
          </div>
        </div>
      </div>
    </Wrapper>
  );
}

export function EntryEditorialList({
  entries,
  selectedIds,
  onEntryClick,
  onEntryDoubleClick,
  onKeyboardSelect,
  isTrashView = false,
  onEndReached,
  hasMore = false,
  isLoadingMore = false,
}: EntryEditorialListProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // Keyboard navigation (ArrowUp / ArrowDown / Enter)
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (entries.length === 0) return;

      const currentId = selectedIds[selectedIds.length - 1];
      const currentIndex = currentId != null
        ? entries.findIndex((entry) => entry.id === currentId)
        : -1;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIndex = currentIndex < entries.length - 1 ? currentIndex + 1 : 0;
        const nextId = entries[nextIndex].id;
        onKeyboardSelect?.(nextId);
        containerRef.current
          ?.querySelector<HTMLElement>(`[data-entry-id="${nextId}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : entries.length - 1;
        const prevId = entries[prevIndex].id;
        onKeyboardSelect?.(prevId);
        containerRef.current
          ?.querySelector<HTMLElement>(`[data-entry-id="${prevId}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && currentId != null) {
        if ((e.target as HTMLElement | null)?.closest('button, input, textarea')) {
          return;
        }
        e.preventDefault();
        onEntryDoubleClick(currentId);
      }
    },
    [entries, selectedIds, onKeyboardSelect, onEntryDoubleClick],
  );

  // Infinite scroll sentinel
  useEffect(() => {
    if (!onEndReached || !hasMore || isLoadingMore) return;
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (obsEntries) => {
        if (obsEntries[0]?.isIntersecting && hasMore && !isLoadingMore) {
          onEndReached();
        }
      },
      { root: containerRef.current, rootMargin: '200px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [onEndReached, hasMore, isLoadingMore, entries.length]);

  return (
    <div
      ref={containerRef}
      role="listbox"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="h-full overflow-y-auto outline-none"
    >
      {entries.map((entry) => (
        <EditorialRow
          key={entry.id}
          entry={entry}
          allEntries={entries}
          selectedIds={selectedIds}
          isSelected={selectedIds.includes(entry.id)}
          isTrashView={isTrashView}
          onEntryClick={onEntryClick}
          onEntryDoubleClick={onEntryDoubleClick}
        />
      ))}

      {onEndReached && (
        <div
          ref={sentinelRef}
          className="py-3 text-center text-xs text-muted-foreground"
        >
          {isLoadingMore ? 'Loading more…' : hasMore ? '' : null}
        </div>
      )}
    </div>
  );
}
