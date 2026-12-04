import { Channel, invoke } from "@tauri-apps/api/core";
import type { PdfPassageActionPayload } from "@/components/pdf/SelectionActionPill";

export type Scope = { kind: "paper" | "project"; id: number };

export type Source = {
  label: string;
  title: string;
  target:
    | {
        kind: "paper";
        entryId: number;
        attachmentId: number | null;
        page: number | null;
        annotationKey: string | null;
      }
    | { kind: "question"; projectId: number; questionId: number; text: string }
    | { kind: "excerpt"; text: string };
};

export interface ActionCard {
  title: string;
  paper: string;
  currentDoi: string | null;
  proposal: { kind: "addToProject" | "tag" | "setDoi" };
  status: "pending" | "applied" | "ignored";
}

export interface Message {
  id: number;
  role: "user" | "assistant";
  content: string;
  passage: PdfPassageActionPayload | null;
  figurePage: number | null;
  sources: Source[];
  notices: string[];
  cards: ActionCard[];
}

export interface ContextOptions {
  projects: { id: number; name: string }[];
  artifacts: { id: number; collectionId: number; title: string; linked: boolean }[];
}

export interface ContextRequest {
  attachmentId?: number;
  page?: number;
  paper: boolean;
  notes: boolean;
  projectId?: number;
  projectQuestions: boolean;
  artifacts: number[];
  librarySearch: boolean;
  organization: boolean;
  history: boolean;
  passage?: PdfPassageActionPayload;
}

type StreamEvent =
  | { kind: "context"; sources: Source[]; notices: string[] }
  | { kind: "text"; delta: string };

export function getHistory(scope: Scope) {
  return invoke<Message[]>("companion_history", { scope });
}

export function getContextOptions(scope: Scope) {
  return invoke<ContextOptions>("companion_context_options", { scope });
}

export function sendMessage(
  request: { scope: Scope; text: string; requestId: string; context: ContextRequest },
  onEvent: (event: StreamEvent) => void,
) {
  const events = new Channel<StreamEvent>(onEvent);
  return invoke<Message[]>("companion_send_message", { ...request, events });
}

export function resolveAction(
  request: { scope: Scope; messageId: number; cardIndex: number; apply: boolean },
) {
  return invoke<Message[]>("companion_resolve_action", request);
}
