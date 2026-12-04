import { useState, useEffect } from 'react';
import { Loader2, Link2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { importByIdentifier } from '@/services/tauri';
import { detectIdentifier } from '@/lib/identifiers';
import { useLibraryStore } from '@/stores/libraryStore';
import { toast } from '@/stores/toastStore';

interface AddByIdentifierDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialValue?: string;
}

export function AddByIdentifierDialog({
  open,
  onOpenChange,
  initialValue = '',
}: AddByIdentifierDialogProps) {
  const { activeCollectionId, refreshLibrary, invalidateAttachments, selectEntry } =
    useLibraryStore();
  const [input, setInput] = useState(initialValue);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setInput(initialValue);
      setError(null);
    }
  }, [open, initialValue]);

  const detected = detectIdentifier(input);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;

    setIsSubmitting(true);
    setError(null);

    try {
      const result = await importByIdentifier(trimmed, activeCollectionId ?? undefined);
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
      invalidateAttachments();
      await refreshLibrary();
      selectEntry(result.entryId || result.id);
      onOpenChange(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message || 'Could not import this identifier.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <Link2 className="h-4 w-4 text-primary" />
            Add Paper by Identifier
          </DialogTitle>
          <DialogDescription>
            Paste a DOI, arXiv ID, ISBN, paper URL, or BibTeX entry.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <textarea
              value={input}
              onChange={(e) => {
                setInput(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSubmit(e);
                }
              }}
              rows={3}
              autoFocus
              placeholder="10.1145/3613904.3642596, 2401.12345, ISBN, URL, or @article{...}"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono placeholder:font-sans placeholder:text-muted-foreground/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring resize-none"
            />
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                {detected ? (
                  <>
                    Detected:{' '}
                    <span className="font-mono text-foreground">{detected.label}</span>
                  </>
                ) : (
                  'Supports DOI, arXiv, ISBN, URL, and BibTeX'
                )}
              </span>
              <span className="font-mono text-[11px]">⌘↵ to add</span>
            </div>
          </div>

          {error && (
            <p className="text-xs text-destructive bg-destructive/10 px-2.5 py-1.5 rounded-md">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!input.trim() || isSubmitting}>
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
              {isSubmitting ? 'Importing…' : 'Add Paper'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
