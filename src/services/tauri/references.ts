import { invoke } from "@tauri-apps/api/core";
import type { Entry } from "./commands";

export interface PageTextInput {
  pageNumber: number;
  text: string;
}

export interface EntryReference {
  id: number;
  entryId: number;
  refNumber: number | null;
  citeLabel: string | null;
  rawText: string;
  title: string | null;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  abstract: string | null;
  pdfUrl: string | null;
  pageNumber: number | null;
  matchedEntryId: number | null;
  matchedEntryTitle: string | null;
  matchedEntryCitekey: string | null;
  matchedHasNotes: boolean;
  enrichedAt: string | null;
}

export interface ImportReferenceResult {
  entry: Entry;
  reference: EntryReference;
  alreadySaved: boolean;
  pdfAttached: boolean;
  warning?: string | null;
}

export async function getEntryReferences(entryId: number): Promise<EntryReference[]> {
  return invoke<EntryReference[]>("get_entry_references", { entryId });
}

export async function extractEntryReferences(
  entryId: number,
  pages?: PageTextInput[],
  force?: boolean,
): Promise<EntryReference[]> {
  return invoke<EntryReference[]>("extract_entry_references", {
    entryId,
    pages: pages ?? null,
    force: force ?? false,
  });
}

export async function enrichReference(referenceId: number): Promise<EntryReference> {
  return invoke<EntryReference>("enrich_reference", { referenceId });
}

export async function importReferenceToLibrary(
  referenceId: number,
  collectionId?: number | null,
): Promise<ImportReferenceResult> {
  return invoke<ImportReferenceResult>("import_reference_to_library", {
    referenceId,
    collectionId: collectionId ?? null,
  });
}
