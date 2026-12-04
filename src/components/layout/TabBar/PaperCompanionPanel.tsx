import { CompanionChat } from "@/components/companion/CompanionChat";
import type { CompanionPassageRequest } from "@/components/companion/CompanionChat";

export type { CompanionPassageRequest } from "@/components/companion/CompanionChat";

interface Props {
  entryId: number;
  entryTitle: string;
  attachmentId?: number;
  currentPage?: number;
  pendingPassage?: CompanionPassageRequest | null;
  onPassageConsumed?: (requestId: number) => void;
  onJumpToPage?: (page: number, annotationKey?: string) => void;
}

export function PaperCompanionPanel({ entryTitle, currentPage, ...paper }: Props) {
  return <CompanionChat paper={{ ...paper, title: entryTitle, page: currentPage }} />;
}
