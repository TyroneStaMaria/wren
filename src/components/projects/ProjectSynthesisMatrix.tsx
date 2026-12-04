import { useCallback, useEffect, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/stores/toastStore";
import {
  addInlineTableRow,
  deleteInlineTableRow,
  getInlineTableAsMarkdown,
  getOrCreateProjectMatrix,
  syncProjectMatrixPapers,
  updateInlineTable,
  updateInlineTableRow,
  type InlineTable,
  type InlineTableColumn,
  type InlineTableRow,
} from "@/services/tauri";

interface ProjectSynthesisMatrixProps {
  collectionId: number;
  onOpenEntry: (entryId: number, title?: string) => void;
}

export function ProjectSynthesisMatrix({
  collectionId,
  onOpenEntry,
}: ProjectSynthesisMatrixProps) {
  const [table, setTable] = useState<InlineTable | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [addingColumn, setAddingColumn] = useState(false);
  const [newColumnName, setNewColumnName] = useState("");
  const [editingCell, setEditingCell] = useState<{
    rowId: number;
    colId: string;
    value: string;
  } | null>(null);

  const loadMatrix = useCallback(async () => {
    setLoading(true);
    try {
      const loaded = await getOrCreateProjectMatrix(collectionId);
      setTable(loaded);
    } catch (err) {
      console.error("Failed to load synthesis matrix:", err);
      toast.error("Failed to load synthesis matrix");
    } finally {
      setLoading(false);
    }
  }, [collectionId]);

  useEffect(() => {
    loadMatrix();
  }, [loadMatrix]);

  const handleSyncPapers = async () => {
    setSyncing(true);
    try {
      const updated = await syncProjectMatrixPapers(collectionId);
      setTable(updated);
      toast.success("Synced project papers into matrix");
    } catch (err) {
      console.error("Failed to sync matrix papers:", err);
      toast.error("Failed to sync project papers");
    } finally {
      setSyncing(false);
    }
  };

  const handleAddRow = async () => {
    if (!table) return;
    const emptyData: Record<string, string> = {};
    for (const col of table.columns) {
      emptyData[col.id] = "";
    }
    try {
      const created = await addInlineTableRow(table.key, JSON.stringify(emptyData));
      setTable((prev) =>
        prev ? { ...prev, rows: [...prev.rows, created] } : prev,
      );
    } catch (err) {
      console.error("Failed to add row:", err);
      toast.error("Failed to add row");
    }
  };

  const handleDeleteRow = async (rowId: number) => {
    try {
      await deleteInlineTableRow(rowId);
      setTable((prev) =>
        prev
          ? { ...prev, rows: prev.rows.filter((r) => r.id !== rowId) }
          : prev,
      );
    } catch (err) {
      console.error("Failed to delete row:", err);
      toast.error("Failed to delete row");
    }
  };

  const handleAddColumn = async () => {
    if (!table || !newColumnName.trim()) return;
    const col: InlineTableColumn = {
      id: `col_${crypto.randomUUID().slice(0, 8)}`,
      name: newColumnName.trim(),
      width: 180,
    };
    const nextCols = [...table.columns, col];
    try {
      const updated = await updateInlineTable(
        table.key,
        undefined,
        JSON.stringify(nextCols),
      );
      setTable(updated);
      setNewColumnName("");
      setAddingColumn(false);
    } catch (err) {
      console.error("Failed to add column:", err);
      toast.error("Failed to add column");
    }
  };

  const handleDeleteColumn = async (colId: string) => {
    if (!table || table.columns.length <= 1) return;
    const nextCols = table.columns.filter((c) => c.id !== colId);
    try {
      const updated = await updateInlineTable(
        table.key,
        undefined,
        JSON.stringify(nextCols),
      );
      setTable(updated);
    } catch (err) {
      console.error("Failed to remove column:", err);
      toast.error("Failed to remove column");
    }
  };

  const commitCellEdit = async (
    row: InlineTableRow,
    colId: string,
    nextValue: string,
  ) => {
    const currentValue =
      typeof row.data[colId] === "string" ? row.data[colId] : "";
    setEditingCell(null);
    if (nextValue === currentValue) return;

    const nextData: Record<string, unknown> = {
      ...row.data,
      [colId]: nextValue,
    };
    // Optimistic update
    setTable((prev) =>
      prev
        ? {
            ...prev,
            rows: prev.rows.map((r) =>
              r.id === row.id
                ? { ...r, data: nextData as Record<string, string> }
                : r,
            ),
          }
        : prev,
    );

    try {
      const updatedRow = await updateInlineTableRow(
        row.id,
        JSON.stringify(nextData),
      );
      setTable((prev) =>
        prev
          ? {
              ...prev,
              rows: prev.rows.map((r) => (r.id === row.id ? updatedRow : r)),
            }
          : prev,
      );
    } catch (err) {
      console.error("Failed to save cell:", err);
      toast.error("Failed to save cell");
      loadMatrix();
    }
  };

  const handleCopyMarkdown = async () => {
    if (!table) return;
    try {
      const md = await getInlineTableAsMarkdown(table.key);
      await writeText(md);
      setCopiedMd(true);
      toast.success("Copied synthesis matrix as Markdown");
      window.setTimeout(() => setCopiedMd(false), 1500);
    } catch (err) {
      console.error("Failed to copy markdown:", err);
      toast.error("Failed to copy Markdown");
    }
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
        Loading synthesis matrix…
      </div>
    );
  }

  if (!table) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <Table2 className="h-5 w-5 opacity-50" />
        <span>Could not load synthesis matrix.</span>
        <Button variant="outline" size="sm" onClick={loadMatrix}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 px-5 py-2.5 border-b border-border/70 bg-background/60 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xs font-medium text-foreground truncate">
            {table.title}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
            {table.rows.length} rows · {table.columns.length} cols
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1.5"
            onClick={handleSyncPapers}
            disabled={syncing}
          >
            <RefreshCw
              className={`h-3 w-3 ${syncing ? "animate-spin" : ""}`}
            />
            Sync Papers
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1"
            onClick={() => setAddingColumn(true)}
          >
            <Plus className="h-3 w-3" />
            Column
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs gap-1"
            onClick={handleAddRow}
          >
            <Plus className="h-3 w-3" />
            Row
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs gap-1 text-muted-foreground"
            onClick={handleCopyMarkdown}
          >
            {copiedMd ? (
              <Check className="h-3 w-3 text-primary" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            Copy MD
          </Button>
        </div>
      </div>

      {/* Add column bar */}
      {addingColumn && (
        <div className="flex items-center gap-2 px-5 py-2 border-b border-border/60 bg-muted/30 shrink-0">
          <Input
            value={newColumnName}
            onChange={(e) => setNewColumnName(e.target.value)}
            placeholder="Column name (e.g., Dataset, Metrics, Relevance)…"
            className="h-7 text-xs max-w-xs"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") handleAddColumn();
              if (e.key === "Escape") {
                setAddingColumn(false);
                setNewColumnName("");
              }
            }}
          />
          <Button size="sm" className="h-7 text-xs" onClick={handleAddColumn}>
            Add
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            onClick={() => {
              setAddingColumn(false);
              setNewColumnName("");
            }}
          >
            Cancel
          </Button>
        </div>
      )}

      {/* Matrix table */}
      <div className="flex-1 overflow-auto">
        {table.rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-6 text-center gap-2">
            <Table2 className="h-6 w-6 text-muted-foreground/40" />
            <p className="text-sm font-medium text-foreground">
              No rows in your synthesis matrix yet
            </p>
            <p className="text-xs text-muted-foreground max-w-sm">
              Compare papers across methods, samples, key findings, and limitations.
            </p>
            <div className="flex items-center gap-2 mt-2">
              <Button size="sm" className="h-7 text-xs" onClick={handleSyncPapers}>
                Sync Project Papers
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={handleAddRow}
              >
                Add Blank Row
              </Button>
            </div>
          </div>
        ) : (
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-muted/80 backdrop-blur-sm border-b border-border">
              <tr>
                {table.columns.map((col) => (
                  <th
                    key={col.id}
                    style={{ minWidth: Math.max(140, col.width || 180) }}
                    className="group text-left font-medium text-muted-foreground px-3 py-2 border-r border-border/60 last:border-r-0 select-none"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate">{col.name}</span>
                      {table.columns.length > 1 && col.id !== "paper" && (
                        <button
                          type="button"
                          onClick={() => handleDeleteColumn(col.id)}
                          title={`Remove ${col.name} column`}
                          className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-destructive transition-opacity"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </th>
                ))}
                <th className="w-9 px-2 py-2" />
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => {
                const rawData = row.data as Record<string, unknown>;
                const linkedEntryId =
                  typeof rawData._entryId === "number"
                    ? rawData._entryId
                    : undefined;

                return (
                  <tr
                    key={row.id}
                    className="group border-b border-border/50 hover:bg-muted/20 align-top"
                  >
                    {table.columns.map((col, colIndex) => {
                      const cellValue =
                        typeof rawData[col.id] === "string"
                          ? (rawData[col.id] as string)
                          : "";
                      const isEditing =
                        editingCell?.rowId === row.id &&
                        editingCell?.colId === col.id;

                      return (
                        <td
                          key={col.id}
                          className="px-3 py-2 border-r border-border/40 last:border-r-0 align-top"
                        >
                          {isEditing ? (
                            <textarea
                              value={editingCell.value}
                              onChange={(e) =>
                                setEditingCell({
                                  rowId: row.id,
                                  colId: col.id,
                                  value: e.target.value,
                                })
                              }
                              onBlur={() =>
                                commitCellEdit(row, col.id, editingCell.value)
                              }
                              onKeyDown={(e) => {
                                if (
                                  (e.metaKey || e.ctrlKey) &&
                                  e.key === "Enter"
                                ) {
                                  e.preventDefault();
                                  commitCellEdit(row, col.id, editingCell.value);
                                }
                                if (e.key === "Escape") {
                                  setEditingCell(null);
                                }
                              }}
                              rows={3}
                              autoFocus
                              className="w-full resize-y rounded border border-primary/50 bg-background px-2 py-1 text-xs leading-relaxed text-foreground focus:outline-none"
                            />
                          ) : (
                            <div
                              onClick={() =>
                                setEditingCell({
                                  rowId: row.id,
                                  colId: col.id,
                                  value: cellValue,
                                })
                              }
                              className="min-h-[24px] cursor-text whitespace-pre-wrap leading-relaxed text-foreground/90"
                            >
                              {colIndex === 0 && linkedEntryId ? (
                                <div className="flex items-start justify-between gap-1.5">
                                  <span className="font-serif text-[13px] font-medium text-foreground">
                                    {cellValue || "Untitled paper"}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onOpenEntry(linkedEntryId, cellValue);
                                    }}
                                    title="Open paper in Wren"
                                    className="shrink-0 p-0.5 rounded text-muted-foreground hover:text-primary hover:bg-muted/60"
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                  </button>
                                </div>
                              ) : cellValue ? (
                                cellValue
                              ) : (
                                <span className="text-muted-foreground/40 italic">
                                  Click to add…
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                      );
                    })}
                    <td className="px-2 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteRow(row.id)}
                        title="Delete row"
                        className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-1 rounded hover:bg-muted text-muted-foreground hover:text-destructive transition-opacity"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
