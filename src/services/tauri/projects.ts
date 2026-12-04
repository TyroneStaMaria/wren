import { invoke } from "@tauri-apps/api/core";
import type {
  EntryQuestionLink,
  EntryQuestionLinkDetail,
  LinkedArtifactFileContent,
  WriteLinkedArtifactFileResult,
  ProjectArtifact,
  ProjectArtifactKind,
  ProjectBibtexExport,
  ProjectHighlightItem,
  ProjectInfo,
  ProjectQuestion,
  ProjectStatus,
  ProjectWorkspaceData,
} from "@/types/schema";
import type { InlineTable } from "./commands";

export interface UpdateProjectMetadataInput {
  name?: string;
  description?: string;
  status?: ProjectStatus;
  color?: string;
  isProject?: boolean;
}

export interface CreateProjectQuestionInput {
  collectionId: number;
  code?: string;
  text: string;
  notes?: string;
}

export interface UpdateProjectQuestionInput {
  code?: string;
  text?: string;
  notes?: string;
  sortOrder?: number;
}

export interface CreateProjectArtifactInput {
  collectionId: number;
  kind: ProjectArtifactKind;
  title: string;
  contentMd?: string;
  linkedFilePath?: string;
  includeInAiContext?: boolean;
}

export interface UpdateProjectArtifactInput {
  title?: string;
  kind?: ProjectArtifactKind;
  contentMd?: string;
  linkedFilePath?: string;
  includeInAiContext?: boolean;
}

export async function getProjectWorkspace(
  collectionId: number,
): Promise<ProjectWorkspaceData> {
  return invoke("get_project_workspace", { collectionId });
}

export async function updateProjectMetadata(
  collectionId: number,
  input: UpdateProjectMetadataInput,
): Promise<ProjectInfo> {
  return invoke("update_project_metadata", { collectionId, input });
}

export async function listProjectQuestions(
  collectionId: number,
): Promise<ProjectQuestion[]> {
  return invoke("list_project_questions", { collectionId });
}

export async function createProjectQuestion(
  input: CreateProjectQuestionInput,
): Promise<ProjectQuestion> {
  return invoke("create_project_question", { input });
}

export async function updateProjectQuestion(
  id: number,
  input: UpdateProjectQuestionInput,
): Promise<ProjectQuestion> {
  return invoke("update_project_question", { id, input });
}

export async function deleteProjectQuestion(id: number): Promise<void> {
  return invoke("delete_project_question", { id });
}

export async function linkEntryToQuestion(
  entryId: number,
  questionId: number,
  relevanceNote?: string | null,
): Promise<EntryQuestionLink> {
  return invoke("link_entry_to_question", {
    entryId,
    questionId,
    relevanceNote: relevanceNote ?? null,
  });
}

export async function unlinkEntryFromQuestion(
  entryId: number,
  questionId: number,
): Promise<void> {
  return invoke("unlink_entry_from_question", { entryId, questionId });
}

export async function getEntryQuestionLinks(
  entryId: number,
): Promise<EntryQuestionLinkDetail[]> {
  return invoke("get_entry_question_links", { entryId });
}

export async function listProjectArtifacts(
  collectionId: number,
): Promise<ProjectArtifact[]> {
  return invoke("list_project_artifacts", { collectionId });
}

export async function createProjectArtifact(
  input: CreateProjectArtifactInput,
): Promise<ProjectArtifact> {
  return invoke("create_project_artifact", { input });
}

export async function updateProjectArtifact(
  id: number,
  input: UpdateProjectArtifactInput,
): Promise<ProjectArtifact> {
  return invoke("update_project_artifact", { id, input });
}

export async function deleteProjectArtifact(id: number): Promise<void> {
  return invoke("delete_project_artifact", { id });
}

export async function readLinkedArtifactFile(
  id: number,
): Promise<LinkedArtifactFileContent> {
  return invoke("read_linked_artifact_file", { id });
}

export async function writeLinkedArtifactFile(
  id: number,
  content: string,
  expectedHash: string,
): Promise<WriteLinkedArtifactFileResult> {
  return invoke("write_linked_artifact_file", { id, content, expectedHash });
}

export async function getOrCreateProjectMatrix(
  collectionId: number,
): Promise<InlineTable> {
  return invoke("get_or_create_project_matrix", { collectionId });
}

export async function syncProjectMatrixPapers(
  collectionId: number,
): Promise<InlineTable> {
  return invoke("sync_project_matrix_papers", { collectionId });
}

export async function exportProjectBibtex(
  collectionId: number,
  citedOnly: boolean,
): Promise<ProjectBibtexExport> {
  return invoke("export_project_bibtex", { collectionId, citedOnly });
}

export async function getProjectHighlights(
  collectionId: number,
): Promise<ProjectHighlightItem[]> {
  return invoke("get_project_highlights", { collectionId });
}
