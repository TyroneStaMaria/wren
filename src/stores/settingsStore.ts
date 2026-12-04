import { create } from "zustand";
import { persist } from "zustand/middleware";
import { getSettings, updateSetting } from "@/services/tauri/commands";
import { toast } from "@/stores/toastStore";

export type Theme = "system" | "light" | "dark";

export interface CodeTheme {
  light: string;
  dark: string;
}

interface SettingsState {
  // Appearance
  theme: Theme;
  codeTheme: CodeTheme;

  // Library
  libraryPath: string;

  // File Handling
  autoRenameFiles: boolean;

  // OCR Settings
  enableOcr: boolean;
  forceOcr: boolean;

  // LLM Settings
  chatgptModel: string;
  llmAutoParseOnImport: boolean;
  aiAutoMetadata: boolean;

  // RAG (Document Search)
  ragAutoIndex: boolean;

  // Code Editor
  showCodeLineNumbers: boolean;

  // Startup
  showWelcomeOnStartup: boolean;

  // Actions
  setTheme: (theme: Theme) => void;
  setCodeTheme: (codeTheme: CodeTheme) => void;
  setShowCodeLineNumbers: (show: boolean) => void;
  setLibraryPath: (path: string) => void;
  setAutoRenameFiles: (enabled: boolean) => void;
  setEnableOcr: (enabled: boolean) => void;
  setForceOcr: (enabled: boolean) => void;
  setChatgptModel: (model: string) => Promise<void>;
  setLlmAutoParseOnImport: (enabled: boolean) => void;
  setAiAutoMetadata: (enabled: boolean) => void;
  setRagAutoIndex: (enabled: boolean) => void;
  setShowWelcomeOnStartup: (show: boolean) => void;
  loadFromBackend: () => Promise<void>;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      theme: "system",
      codeTheme: { light: "github-light", dark: "github-dark" },
      libraryPath: "~/.wren",
      autoRenameFiles: true,
      enableOcr: true,
      forceOcr: false,
      chatgptModel: "",
      llmAutoParseOnImport: false,
      aiAutoMetadata: false,
      ragAutoIndex: false,
      showCodeLineNumbers: false,
      showWelcomeOnStartup: false,

      setTheme: (theme) => set({ theme }),
      setCodeTheme: (codeTheme) => set({ codeTheme }),
      setShowCodeLineNumbers: (show) => set({ showCodeLineNumbers: show }),
      setLibraryPath: (path) => set({ libraryPath: path }),
      setAutoRenameFiles: async (enabled) => {
        const prev = get().autoRenameFiles;
        set({ autoRenameFiles: enabled });
        try {
          await updateSetting("auto_rename_files", enabled ? "true" : "false");
        } catch (err) {
          console.error("Failed to update auto_rename_files setting:", err);
          set({ autoRenameFiles: prev });
          toast.error("Failed to update setting");
        }
      },
      setEnableOcr: async (enabled) => {
        const prev = get().enableOcr;
        set({ enableOcr: enabled });
        try {
          await updateSetting("enable_ocr", enabled ? "true" : "false");
        } catch (err) {
          console.error("Failed to update enable_ocr setting:", err);
          set({ enableOcr: prev });
          toast.error("Failed to update setting");
        }
      },
      setForceOcr: async (enabled) => {
        const prev = get().forceOcr;
        set({ forceOcr: enabled });
        try {
          await updateSetting("force_ocr", enabled ? "true" : "false");
        } catch (err) {
          console.error("Failed to update force_ocr setting:", err);
          set({ forceOcr: prev });
          toast.error("Failed to update setting");
        }
      },
      setChatgptModel: async (model) => {
        await updateSetting("chatgpt_model", model);
        set({ chatgptModel: model });
      },
      setLlmAutoParseOnImport: async (enabled) => {
        const prev = get().llmAutoParseOnImport;
        set({ llmAutoParseOnImport: enabled });
        try {
          await updateSetting("llm_auto_parse", enabled ? "true" : "false");
        } catch (err) {
          console.error("Failed to update llm_auto_parse setting:", err);
          set({ llmAutoParseOnImport: prev });
          toast.error("Failed to update setting");
        }
      },
      setAiAutoMetadata: async (enabled) => {
        try {
          await updateSetting("ai_auto_metadata", enabled ? "true" : "false");
          set({ aiAutoMetadata: enabled });
        } catch {
          toast.error("Failed to update setting");
        }
      },
      setRagAutoIndex: async (enabled) => {
        const prev = get().ragAutoIndex;
        set({ ragAutoIndex: enabled });
        try {
          await updateSetting("rag_auto_index", enabled ? "true" : "false");
        } catch (err) {
          console.error("Failed to update rag_auto_index setting:", err);
          set({ ragAutoIndex: prev });
          toast.error("Failed to update setting");
        }
      },
      setShowWelcomeOnStartup: (show) => set({ showWelcomeOnStartup: show }),
      loadFromBackend: async () => {
        try {
          const settings = await getSettings();
          const settingsMap = new Map(settings.map(s => [s.key, s.value]));

          const autoRename = settingsMap.get("auto_rename_files");
          if (autoRename !== undefined) {
            set({ autoRenameFiles: autoRename === "true" });
          }
          const enableOcr = settingsMap.get("enable_ocr");
          if (enableOcr !== undefined) {
            set({ enableOcr: enableOcr === "true" });
          }
          const forceOcr = settingsMap.get("force_ocr");
          if (forceOcr !== undefined) {
            set({ forceOcr: forceOcr === "true" });
          }
          set({
            chatgptModel: settingsMap.get("chatgpt_model") ?? "",
            llmAutoParseOnImport: settingsMap.get("llm_auto_parse") === "true",
          });
          const aiAutoMeta = settingsMap.get("ai_auto_metadata");
          if (aiAutoMeta !== undefined) set({ aiAutoMetadata: aiAutoMeta === "true" });
          const ragAutoIndex = settingsMap.get("rag_auto_index");
          if (ragAutoIndex !== undefined) set({ ragAutoIndex: ragAutoIndex !== "false" });

        } catch (err) {
          console.error("Failed to load settings from backend:", err);
        }
      },
    }),
    {
      name: "wren-settings",
      version: 1,
      migrate: (state) => {
        if (state === null || typeof state !== "object") return {};
        return {
          ...("theme" in state && (state.theme === "system" || state.theme === "light" || state.theme === "dark")
            ? { theme: state.theme }
            : {}),
          ...("codeTheme" in state && state.codeTheme !== null && typeof state.codeTheme === "object"
            && "light" in state.codeTheme && typeof state.codeTheme.light === "string"
            && "dark" in state.codeTheme && typeof state.codeTheme.dark === "string"
            ? { codeTheme: { light: state.codeTheme.light, dark: state.codeTheme.dark } }
            : {}),
          ...("showCodeLineNumbers" in state && typeof state.showCodeLineNumbers === "boolean"
            ? { showCodeLineNumbers: state.showCodeLineNumbers }
            : {}),
          ...("showWelcomeOnStartup" in state && typeof state.showWelcomeOnStartup === "boolean"
            ? { showWelcomeOnStartup: state.showWelcomeOnStartup }
            : {}),
        };
      },
      partialize: ({ theme, codeTheme, showCodeLineNumbers, showWelcomeOnStartup }) => ({
        theme, codeTheme, showCodeLineNumbers, showWelcomeOnStartup,
      }),
    }
  )
);
