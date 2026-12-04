import { useCallback, useEffect, useState } from "react";
import { Check, HelpCircle } from "lucide-react";
import {
  getEntryQuestionLinks,
  linkEntryToQuestion,
  listProjectQuestions,
  unlinkEntryFromQuestion,
} from "@/services/tauri";
import type { EntryQuestionLinkDetail, ProjectQuestion } from "@/types/schema";
import { toast } from "@/stores/toastStore";
import { cn } from "@/lib/utils";

interface EntryResearchQuestionsSectionProps {
  entryId: number;
  collectionIds: number[];
  disabled?: boolean;
}

export function EntryResearchQuestionsSection({
  entryId,
  collectionIds,
  disabled = false,
}: EntryResearchQuestionsSectionProps) {
  const [links, setLinks] = useState<EntryQuestionLinkDetail[]>([]);
  const [availableQuestions, setAvailableQuestions] = useState<ProjectQuestion[]>([]);

  const collectionKey = collectionIds.join(",");

  const load = useCallback(async () => {
    try {
      const [entryLinks, questionLists] = await Promise.all([
        getEntryQuestionLinks(entryId),
        Promise.all(
          collectionIds.map((cid) =>
            listProjectQuestions(cid).catch(() => [] as ProjectQuestion[]),
          ),
        ),
      ]);
      setLinks(entryLinks);
      setAvailableQuestions(questionLists.flat());
    } catch {
      // non-fatal
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryId, collectionKey]);

  useEffect(() => {
    load();
  }, [load]);

  if (availableQuestions.length === 0 && links.length === 0) {
    return null;
  }

  const linkedIds = new Set(links.map((l) => l.questionId));

  const toggleQuestion = async (questionId: number) => {
    if (disabled) return;
    try {
      if (linkedIds.has(questionId)) {
        await unlinkEntryFromQuestion(entryId, questionId);
      } else {
        await linkEntryToQuestion(entryId, questionId, null);
      }
      await load();
    } catch (err) {
      console.error("Failed to toggle RQ link:", err);
      toast.error("Failed to update RQ link");
    }
  };

  return (
    <div className="mt-2.5 pt-2 border-t border-border/50 space-y-1.5">
      <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
        <HelpCircle className="h-3 w-3" />
        <span>Research Questions</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {availableQuestions.map((q) => {
          const isLinked = linkedIds.has(q.id);
          return (
            <button
              key={q.id}
              type="button"
              disabled={disabled}
              onClick={() => toggleQuestion(q.id)}
              title={`${q.code}: ${q.text}`}
              className={cn(
                "inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-mono border transition-colors",
                isLinked
                  ? "border-primary/40 bg-primary/10 text-primary"
                  : "border-border/70 text-muted-foreground hover:text-foreground hover:border-border",
                disabled && "opacity-60 cursor-default",
              )}
            >
              {isLinked && <Check className="h-2.5 w-2.5" />}
              <span>{q.code}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
