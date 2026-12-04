import { invoke } from "@tauri-apps/api/core";
import type { LlmModelInfo } from "./commands";

export interface ChatGptSession {
  status: "disconnected" | "connecting" | "connected" | "reauth_required";
  sharing: boolean;
  canOpenBrowser: boolean;
  identity: { name?: string; email?: string } | null;
  error: { message: string } | null;
}

export const chatgpt = {
  session: () => invoke<ChatGptSession>("chatgpt_session"),
  signIn: (reconsent: boolean) => invoke<void>("chatgpt_sign_in", { reconsent }),
  openBrowser: () => invoke<void>("chatgpt_open_browser"),
  completeCallback: (callbackUrl: string) => invoke<void>("chatgpt_complete_callback", { callbackUrl }),
  cancel: () => invoke<void>("chatgpt_cancel_sign_in"),
  disconnect: () => invoke<void>("chatgpt_disconnect"),
  models: () => invoke<LlmModelInfo[]>("chatgpt_list_models"),
  usage: () => invoke<void>("chatgpt_open_usage"),
};
