import { useEffect, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { chatgpt, type ChatGptSession } from "@/services/tauri/chatgpt";
import { ragIndexAll, ragRebuild, ragStatus, type LlmModelInfo, type RagStatus } from "@/services/tauri/commands";
import { useJobStore } from "@/stores/jobStore";
import { useSettingsStore } from "@/stores/settingsStore";

function ChatGptAccount() {
  const {
    chatgptModel, setChatgptModel, loadFromBackend,
    aiAutoMetadata, setAiAutoMetadata, llmAutoParseOnImport, setLlmAutoParseOnImport,
  } = useSettingsStore();
  const [session, setSession] = useState<ChatGptSession>();
  const [models, setModels] = useState<LlmModelInfo[]>();
  const [modelError, setModelError] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const connecting = session?.status === "connecting";
  const connected = session?.status === "connected";
  const canUsePlan = connected && session.sharing;
  const reauthorize = session?.status === "reauth_required";
  const selectedModel = models?.some((model) => model.id === chatgptModel) ? chatgptModel : "";

  useEffect(() => {
    let active = true;
    const refresh = () => chatgpt.session().then((next) => {
      if (active) setSession(next);
    }, (cause: unknown) => {
      if (active) setError(String(cause));
    });
    void refresh();
    const interval = connecting ? window.setInterval(refresh, 1000) : undefined;
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [connecting]);

  useEffect(() => {
    if (!canUsePlan) {
      setModels(undefined);
      setModelError("");
      return;
    }
    let active = true;
    setLoadingModels(true);
    chatgpt.models().then((catalog) => {
      if (active) setModels(catalog);
    }, (cause: unknown) => {
      if (active) setModelError(String(cause));
    }).finally(() => {
      if (active) setLoadingModels(false);
    });
    return () => { active = false; };
  }, [canUsePlan]);

  async function run(action: () => Promise<void>, refresh = true) {
    setBusy(true);
    setError("");
    try {
      await action();
      if (refresh) setSession(await chatgpt.session());
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-4" aria-labelledby="chatgpt-account-title">
      <div>
        <h3 id="chatgpt-account-title" className="text-sm font-semibold">ChatGPT Account</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Connect your ChatGPT plan to use Companion and optional document processing.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm" aria-live="polite">
          {connecting ? "Waiting for sign-in" : connected ? (
            <>
              <p>{session.identity?.email ?? session.identity?.name ?? "Connected"}</p>
              <p className="text-xs text-muted-foreground">{canUsePlan ? "Plan sharing enabled" : "Plan sharing disabled"}</p>
            </>
          ) : reauthorize ? "Sign in again" : session ? "Signed out" : error ? "Connection unavailable" : "Checking connection…"}
        </div>
        <Button size="sm" variant="ghost" onClick={() => void run(chatgpt.usage, false)} disabled={busy}>
          Usage <ArrowUpRight className="size-3.5" />
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {!connecting && !canUsePlan && (
          <Button size="sm" disabled={busy || !session} onClick={() => void run(() => chatgpt.signIn(connected))}>
            {connected ? "Enable plan sharing" : "Sign in with ChatGPT"}
          </Button>
        )}
        {connecting && (
          <>
            <Button size="sm" disabled={busy || !session.canOpenBrowser} onClick={() => void run(chatgpt.openBrowser)}>
              Continue in ChatGPT <ArrowUpRight className="size-3.5" />
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
              await chatgpt.cancel();
              setCallbackUrl("");
            })}>Cancel</Button>
          </>
        )}
        {(connected || reauthorize) && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
            await chatgpt.disconnect();
            await loadFromBackend();
          })}>Disconnect</Button>
        )}
        {!session && error && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {})}>Retry</Button>
        )}
      </div>

      {connecting && session.canOpenBrowser && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Complete sign-in with a return URL</summary>
          <form className="mt-2 flex gap-2" onSubmit={(event) => {
            event.preventDefault();
            const submitted = callbackUrl.trim();
            setCallbackUrl("");
            void run(() => chatgpt.completeCallback(submitted));
          }}>
            <Input
              type="password"
              aria-label="ChatGPT return URL"
              autoComplete="off"
              spellCheck={false}
              value={callbackUrl}
              onChange={(event) => setCallbackUrl(event.target.value)}
              placeholder="Paste the full return URL"
              maxLength={8192}
            />
            <Button size="sm" variant="outline" type="submit" disabled={busy || !callbackUrl.trim()}>Submit</Button>
          </form>
        </details>
      )}

      {canUsePlan && (
        <div className="space-y-3">
          <label className="block space-y-1.5 text-sm">
            <span>ChatGPT model</span>
            <select
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              disabled={busy || loadingModels || !models?.length}
              value={selectedModel}
              onChange={(event) => {
                const model = event.target.value;
                void run(() => setChatgptModel(model), false);
              }}
            >
              <option value="" disabled>{loadingModels ? "Loading models…" : models?.length ? "Select a model" : "No models available"}</option>
              {models?.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
            </select>
          </label>
          {modelError && (
            <div className="flex items-center gap-2">
              <p className="text-xs text-destructive" role="alert">{modelError}</p>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
                setModels(await chatgpt.models());
                setModelError("");
              }, false)}>Retry</Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">These options send extracted text from imported papers to ChatGPT.</p>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={aiAutoMetadata} disabled={busy || (!selectedModel && !aiAutoMetadata)}
              onCheckedChange={(checked) => setAiAutoMetadata(checked === true)} />
            Fill in missing metadata on import
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={llmAutoParseOnImport} disabled={busy || (!selectedModel && !llmAutoParseOnImport)}
              onCheckedChange={(checked) => setLlmAutoParseOnImport(checked === true)} />
            Parse documents with ChatGPT on import
          </label>
        </div>
      )}

      {(error || (!connecting && session?.error)) && (
        <p className="text-xs text-destructive" role="alert">{error || session?.error?.message}</p>
      )}
    </section>
  );
}

function LocalSemanticIndex() {
  const { ragAutoIndex, setRagAutoIndex } = useSettingsStore();
  const indexing = useJobStore((state) => state.jobs.some((job) =>
    (job.jobType === "rag_index" || job.jobType === "rag_cleanup_vectors") &&
    (job.status === "pending" || job.status === "running")
  ));
  const [status, setStatus] = useState<RagStatus>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    ragStatus().then((value) => {
      if (active) setStatus(value);
    }, (cause: unknown) => {
      if (active) setError(String(cause));
    });
    return () => { active = false; };
  }, [indexing]);

  async function index(rebuild: boolean) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (rebuild) await ragRebuild();
      setMessage(await ragIndexAll());
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 border-t pt-5" aria-labelledby="semantic-index-title">
      <div>
        <h3 id="semantic-index-title" className="text-sm font-semibold">Local Semantic Index</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Wren uses the macOS English sentence model to search for related text on this Mac.
          Semantic search works while you are signed out of ChatGPT.
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={ragAutoIndex} disabled={!status?.semanticAvailable && !ragAutoIndex} onCheckedChange={(checked) => setRagAutoIndex(checked === true)} />
        Index imported documents automatically
      </label>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {status && !status.semanticAvailable
          ? "The sentence model is unavailable. Wren uses full-text search."
          : indexing ? "Indexing documents…" : status && `${status.entriesIndexed} of ${status.totalParseable} documents indexed`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || indexing || !status?.semanticAvailable} onClick={() => void index(false)}>Index documents</Button>
        <Button size="sm" variant="outline" disabled={busy || indexing || !status?.semanticAvailable || !status.entriesIndexed} onClick={() => void index(true)}>Rebuild index</Button>
      </div>
      {message && <p role="status" className="text-xs text-muted-foreground">{message}</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}

export function AISearchSection() {
  return (
    <div className="space-y-5">
      <ChatGptAccount />
      <LocalSemanticIndex />
    </div>
  );
}
