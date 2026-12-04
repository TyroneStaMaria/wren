use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;

use crate::rag::retrieval::{LibrarySearch, search_library};
use crate::search::SearchIndex;

use super::{
    Passage, Scope, Source, Target,
    actions::{Paper, Project, Question},
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContextRequest {
    pub attachment_id: Option<i64>,
    pub page: Option<u32>,
    pub paper: bool,
    pub notes: bool,
    pub project_id: Option<i64>,
    pub project_questions: bool,
    pub artifacts: Vec<i64>,
    pub library_search: bool,
    pub organization: bool,
    pub history: bool,
    pub passage: Option<Passage>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ContextOptions {
    projects: Vec<Project>,
    artifacts: Vec<ArtifactOption>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ArtifactOption {
    id: i64,
    collection_id: i64,
    title: String,
    linked: bool,
}

const PROJECTS: &str = "SELECT id, name, description FROM collections WHERE is_project = 1";
const QUESTIONS: &str = "SELECT id, collection_id, code, text, notes FROM project_questions";
const PAPERS: &str = "SELECT e.id, e.title, e.citekey, (
        SELECT ef.value FROM entry_fields ef JOIN fields f ON f.id = ef.field_id
        WHERE ef.entry_id = e.id AND f.name = 'DOI'
    ) AS doi FROM entries e WHERE e.is_deleted = 0";

pub(crate) async fn options(db: &SqlitePool, scope: Scope) -> anyhow::Result<ContextOptions> {
    let projects: Vec<Project> = match scope {
        Scope::Paper { id } => {
            sqlx::query_as(&format!(
            "{PROJECTS} AND id IN (SELECT collection_id FROM collection_entries WHERE entry_id = ?)
             ORDER BY name, id"
        ))
            .bind(id)
            .fetch_all(db)
            .await?
        }
        Scope::Project { id } => {
            sqlx::query_as(&format!("{PROJECTS} AND id = ?"))
                .bind(id)
                .fetch_all(db)
                .await?
        }
    };
    let mut artifacts = Vec::new();
    for project in &projects {
        let included: Vec<ArtifactOption> = sqlx::query_as(
            "SELECT id, collection_id, title, linked_file_path IS NOT NULL AS linked
             FROM project_artifacts WHERE collection_id = ? AND include_in_ai_context = 1
             ORDER BY updated_at DESC, id DESC",
        )
        .bind(project.id)
        .fetch_all(db)
        .await?;
        artifacts.extend(included);
    }
    Ok(ContextOptions {
        projects,
        artifacts,
    })
}

#[derive(Default)]
pub(crate) struct Context {
    pub sources: Vec<Source>,
    pub notices: Vec<String>,
    pub papers: Vec<Paper>,
    pub projects: Vec<Project>,
    pub questions: Vec<Question>,
    prompt: String,
}

impl Context {
    fn add(&mut self, source: Source, text: &str) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        if self.prompt.len() >= 78_000 {
            self.notice("Some sources exceed the context limit.");
            return;
        }
        self.sources.push(source);
        let source = &self.sources[self.sources.len() - 1];
        self.prompt.push_str(&format!(
            "\n\nSource [[{}]] {} — {}\n{}",
            self.sources.len(),
            source.label,
            source.title,
            text,
        ));
    }

    fn excerpt(&mut self, label: &str, title: String, text: &str, limit: usize) {
        let text = excerpt(text, limit);
        self.add(
            Source {
                label: label.into(),
                title,
                target: Target::Excerpt { text: text.clone() },
            },
            &text,
        );
    }

    fn notice(&mut self, text: &str) {
        if !self.notices.iter().any(|notice| notice == text) {
            self.notices.push(text.into());
        }
    }

    pub fn model_context(&self) -> &str {
        &self.prompt
    }

    pub fn action_targets(&self) -> serde_json::Value {
        serde_json::json!({
            "papers": self.papers,
            "projects": self.projects.iter().map(|project| serde_json::json!({
                "id": project.id, "name": project.name
            })).collect::<Vec<_>>(),
            "questions": self.questions.iter().map(|question| serde_json::json!({
                "id": question.id, "collectionId": question.collection_id, "code": question.code
            })).collect::<Vec<_>>()
        })
    }
}

fn excerpt(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

fn paper_source(
    paper: &Paper,
    attachment_id: Option<i64>,
    page: Option<u32>,
    annotation_key: Option<String>,
    label: Option<&str>,
) -> Source {
    Source {
        label: label
            .map(str::to_owned)
            .unwrap_or_else(|| match (&paper.citekey, page) {
                (Some(key), Some(page)) => format!("@{key}, p. {page}"),
                (Some(key), None) => format!("@{key}"),
                (None, Some(page)) => format!("p. {page}"),
                (None, None) => paper.title.clone(),
            }),
        title: paper.title.clone(),
        target: Target::Paper {
            entry_id: paper.id,
            attachment_id,
            page,
            annotation_key,
        },
    }
}

pub(crate) async fn assemble(
    db: &SqlitePool,
    library: &Path,
    search_index: &SearchIndex,
    scope: Scope,
    question: &str,
    request: &ContextRequest,
) -> anyhow::Result<Context> {
    let mut ctx = Context::default();
    let project_id = match scope {
        Scope::Paper { id } => {
            let paper: Paper = sqlx::query_as(&format!("{PAPERS} AND e.id = ?"))
                .bind(id)
                .fetch_one(db)
                .await?;
            append_paper(db, library, &mut ctx, &paper, request).await?;
            if (request.paper
                || request.page.is_some()
                || request.notes
                || request.organization
                || request.passage.is_some())
                && !ctx.sources.is_empty()
            {
                ctx.papers.push(paper);
            }
            if let Some(project) = request.project_id {
                let linked: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM collection_entries WHERE entry_id = ? AND collection_id = ?)",
                ).bind(id).bind(project).fetch_one(db).await?;
                anyhow::ensure!(linked, "This paper is no longer in the selected project.");
            }
            request.project_id
        }
        Scope::Project { id } => {
            anyhow::ensure!(
                request.passage.is_none(),
                "Select a paper to attach a passage."
            );
            Some(id)
        }
    };
    if let Some(id) = project_id {
        let project: Project = sqlx::query_as(&format!("{PROJECTS} AND id = ?"))
            .bind(id)
            .fetch_one(db)
            .await?;
        if request.project_questions {
            append_questions(db, &mut ctx, &project).await?;
            ctx.projects.push(project);
        }
        append_artifacts(db, &mut ctx, id, &request.artifacts).await?;
    }
    if request.organization {
        append_inventory(db, &mut ctx, project_id, scope).await?;
    }
    if request.library_search {
        match tokio::time::timeout(
            std::time::Duration::from_secs(20),
            append_library_matches(db, library, search_index, &mut ctx, question),
        )
        .await
        {
            Ok(Ok(0)) => ctx.notice("No library excerpts were found in the local index."),
            Ok(Ok(_)) => {}
            _ => ctx.notice(
                "Local library search is unavailable.",
            ),
        }
    }
    Ok(ctx)
}

#[derive(sqlx::FromRow)]
struct Attachment {
    id: i64,
    file_path: Option<String>,
    markdown_path: Option<String>,
    title: Option<String>,
}

async fn append_paper(
    db: &SqlitePool,
    library: &Path,
    ctx: &mut Context,
    paper: &Paper,
    request: &ContextRequest,
) -> anyhow::Result<()> {
    let pdf: Option<Attachment> = sqlx::query_as(
        "SELECT a.id, a.file_path, a.markdown_path, a.title FROM attachments a
         JOIN attachment_types t ON t.id = a.attachment_type_id
         WHERE a.entry_id = ? AND t.name = 'pdf' AND (?2 IS NULL OR a.id = ?2)
         ORDER BY a.id LIMIT 1",
    )
    .bind(paper.id)
    .bind(request.attachment_id)
    .fetch_optional(db)
    .await?;
    if let Some(passage) = &request.passage {
        let attachment: Option<i64> = sqlx::query_scalar(
            "SELECT a.id FROM attachments a JOIN attachment_types t ON t.id = a.attachment_type_id
             WHERE a.entry_id = ? AND a.id = ? AND t.name = 'pdf'",
        )
        .bind(paper.id)
        .bind(passage.attachment_id)
        .fetch_optional(db)
        .await?;
        let attachment = attachment
            .ok_or_else(|| anyhow::anyhow!("The PDF for this selection is unavailable."))?;
        let text = if passage.text.trim().is_empty() {
            "Selected figure image"
        } else {
            &passage.text
        };
        ctx.add(
            paper_source(
                paper,
                Some(attachment),
                Some(passage.page),
                passage.annotation_key.clone(),
                Some(&format!("p. {}", passage.page)),
            ),
            text,
        );
    }
    if request.paper {
        let summary: Option<String> = sqlx::query_scalar(
            "SELECT ef.value FROM entry_fields ef JOIN fields f ON f.id = ef.field_id
             WHERE ef.entry_id = ? AND f.name = 'abstractNote'",
        )
        .bind(paper.id)
        .fetch_optional(db)
        .await?
        .flatten();
        ctx.add(
            paper_source(paper, pdf.as_ref().map(|pdf| pdf.id), None, None, None),
            &format!(
                "Title: {}\nAbstract: {}",
                paper.title,
                excerpt(summary.as_deref().unwrap_or_default(), 3000)
            ),
        );
        if let Some(pdf) = &pdf {
            let parsed = library_file(library, pdf.markdown_path.as_deref(), None, 4100)
                .await
                .filter(|text| !text.trim().is_empty());
            let text = match parsed {
                Some(text) => Some(text),
                None => library_file(library, pdf.file_path.as_deref(), None, 4100).await,
            };
            if let Some(text) = text {
                ctx.add(
                    paper_source(paper, Some(pdf.id), None, None, Some("Paper excerpt")),
                    &text,
                );
            }
        }
    }
    if let Some(page) = request.page.filter(|page| *page > 0) {
        if let Some(pdf) = &pdf {
            let text = library_file(library, pdf.file_path.as_deref(), Some(page), 5200).await;
            if let Some(text) = text.filter(|text| !text.trim().is_empty()) {
                ctx.add(
                    paper_source(
                        paper,
                        Some(pdf.id),
                        Some(page),
                        None,
                        Some(&format!("p. {page}")),
                    ),
                    &text,
                );
            } else {
                ctx.notice("The current page has no extractable text.");
            }
        } else {
            ctx.notice("The current PDF is unavailable.");
        }
    }
    if request.notes {
        let before = ctx.sources.len();
        let notes: Vec<Attachment> = sqlx::query_as(
            "SELECT a.id, a.file_path, a.markdown_path, a.title FROM attachments a
             JOIN attachment_types t ON t.id = a.attachment_type_id
             WHERE a.entry_id = ? AND t.name = 'note'
             ORDER BY (a.key LIKE 'reading-note-%') DESC, a.id DESC LIMIT 4",
        )
        .bind(paper.id)
        .fetch_all(db)
        .await?;
        for note in notes {
            if let Some(text) = library_file(
                library,
                note.markdown_path.as_deref().or(note.file_path.as_deref()),
                None,
                3000,
            )
            .await
            {
                ctx.excerpt(
                    "Reading note",
                    note.title.unwrap_or_else(|| paper.title.clone()),
                    &text,
                    3000,
                );
            }
        }
        let annotations: Vec<(i64, String, u32, String, String)> = sqlx::query_as(
            "SELECT a.id, n.key, n.page_number, COALESCE(n.selected_text, ''), COALESCE(n.comment, '')
             FROM attachment_annotations n JOIN attachments a ON a.id = n.attachment_id
             JOIN annotation_types t ON t.id = n.annotation_type_id
             WHERE a.entry_id = ? AND t.name IN ('highlight', 'text', 'area', 'note')
             AND (length(n.selected_text) > 0 OR length(n.comment) > 0)
             ORDER BY (a.id = ? AND n.page_number = ?) DESC, n.date_modified DESC, n.id DESC LIMIT 12",
        ).bind(paper.id).bind(request.attachment_id).bind(request.page).fetch_all(db).await?;
        for (id, key, page, selected, comment) in annotations {
            ctx.add(
                paper_source(
                    paper,
                    Some(id),
                    Some(page),
                    Some(key),
                    Some(&format!("Highlight, p. {page}")),
                ),
                &excerpt(&format!("{selected}\n{comment}"), 1200),
            );
        }
        if ctx.sources.len() == before {
            ctx.notice("No reading notes or highlights were available.");
        }
    }
    Ok(())
}

async fn append_questions(
    db: &SqlitePool,
    ctx: &mut Context,
    project: &Project,
) -> anyhow::Result<()> {
    if let Some(description) = &project.description {
        ctx.excerpt(
            "Project description",
            project.name.clone(),
            description,
            2400,
        );
    }
    let questions: Vec<Question> = sqlx::query_as(&format!(
        "{QUESTIONS} WHERE collection_id = ? ORDER BY sort_order, id LIMIT 24"
    ))
    .bind(project.id)
    .fetch_all(db)
    .await?;
    for question in &questions {
        ctx.add(
            Source {
                label: question.code.clone(),
                title: project.name.clone(),
                target: Target::Question {
                    project_id: project.id,
                    question_id: question.id,
                    text: excerpt(&question.text, 1500),
                },
            },
            &excerpt(
                &format!(
                    "{}\n{}",
                    question.text,
                    question.notes.as_deref().unwrap_or_default()
                ),
                2000,
            ),
        );
    }
    if questions.is_empty() {
        ctx.notice("This project has no research questions.");
    }
    ctx.questions.extend(questions);
    Ok(())
}

async fn append_artifacts(
    db: &SqlitePool,
    ctx: &mut Context,
    project_id: i64,
    ids: &[i64],
) -> anyhow::Result<()> {
    anyhow::ensure!(ids.len() <= 12, "Select up to 12 project artifacts.");
    for id in ids {
        let artifact: Option<(String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT title, content_md, linked_file_path FROM project_artifacts
             WHERE id = ? AND collection_id = ? AND include_in_ai_context = 1",
        )
        .bind(id)
        .bind(project_id)
        .fetch_optional(db)
        .await?;
        let Some((title, content, path)) = artifact else {
            ctx.notice("A selected artifact is no longer available for AI context.");
            continue;
        };
        let linked = path.is_some();
        let text = match path {
            Some(path) if Path::new(&path).is_absolute() => {
                read_file(PathBuf::from(path), None, 4800).await
            }
            Some(_) => None,
            None => content,
        };
        if let Some(text) = text.filter(|text| !text.trim().is_empty()) {
            ctx.excerpt(
                if linked {
                    "Linked file"
                } else {
                    "Project artifact"
                },
                title,
                &text,
                4800,
            );
        } else {
            ctx.notice(&format!("{title} has no readable text."));
        }
    }
    Ok(())
}

async fn library_file(
    library: &Path,
    path: Option<&str>,
    page: Option<u32>,
    limit: usize,
) -> Option<String> {
    let path = library.join(path?);
    let path = crate::utils::validate_library_path(library, &path).ok()?;
    read_file(path, page, limit).await
}

async fn read_file(path: PathBuf, page: Option<u32>, limit: usize) -> Option<String> {
    tokio::task::spawn_blocking(move || {
        let extension = path.extension()?.to_str()?.to_ascii_lowercase();
        if !std::fs::metadata(&path).ok()?.is_file() {
            return None;
        }
        let file = std::fs::File::open(path).ok()?;
        let text = if extension == "pdf" {
            const PDF_LIMIT: u64 = 50 * 1024 * 1024;
            let mut bytes = Vec::new();
            file.take(PDF_LIMIT + 1).read_to_end(&mut bytes).ok()?;
            if bytes.len() as u64 > PDF_LIMIT {
                return None;
            }
            match page {
                Some(page) => lopdf::Document::load_mem(&bytes)
                    .ok()?
                    .extract_text(&[page])
                    .ok()?,
                None => crate::docparse::pdf::extract_pdf_text_preview(&bytes, 4).ok()?,
            }
        } else if matches!(
            extension.as_str(),
            "md" | "markdown" | "txt" | "tex" | "typ"
        ) {
            let mut bytes = Vec::new();
            file.take((limit * 4) as u64).read_to_end(&mut bytes).ok()?;
            String::from_utf8_lossy(&bytes).into_owned()
        } else {
            return None;
        };
        Some(excerpt(&text, limit))
    })
    .await
    .ok()
    .flatten()
}

async fn append_inventory(
    db: &SqlitePool,
    ctx: &mut Context,
    project_id: Option<i64>,
    scope: Scope,
) -> anyhow::Result<()> {
    let active_entry = match scope {
        Scope::Paper { id } => Some(id),
        Scope::Project { .. } => None,
    };
    let papers: Vec<Paper> = sqlx::query_as(&format!(
        "{PAPERS} AND (e.id = ?1 OR e.reading_status = 'inbox' OR e.id IN (
             SELECT entry_id FROM collection_entries WHERE collection_id = ?2
         )) ORDER BY (e.id = ?1) DESC, (e.id IN (
             SELECT entry_id FROM collection_entries WHERE collection_id = ?2
         )) DESC, e.id DESC LIMIT 36"
    ))
    .bind(active_entry)
    .bind(project_id)
    .fetch_all(db)
    .await?;
    let projects: Vec<Project> = sqlx::query_as(&format!("{PROJECTS} ORDER BY name, id LIMIT 36"))
        .fetch_all(db)
        .await?;
    for paper in papers {
        let status: String = sqlx::query_scalar("SELECT reading_status FROM entries WHERE id = ?")
            .bind(paper.id)
            .fetch_one(db)
            .await?;
        let memberships: Vec<String> = sqlx::query_scalar(
            "SELECT c.name FROM collection_entries ce JOIN collections c ON ce.collection_id = c.id
             WHERE ce.entry_id = ? ORDER BY c.name LIMIT 10",
        )
        .bind(paper.id)
        .fetch_all(db)
        .await?;
        let links: Vec<String> = sqlx::query_scalar(
            "SELECT q.code FROM entry_question_links l JOIN project_questions q ON l.question_id = q.id
             WHERE l.entry_id = ? AND q.collection_id = ? ORDER BY q.sort_order LIMIT 12",
        ).bind(paper.id).bind(project_id).fetch_all(db).await?;
        ctx.add(
            paper_source(&paper, None, None, None, None),
            &format!(
                "Paper ID: {}\nReading status: {status}\nDOI: {}\nProjects: {}\nQuestions in active project: {}",
                paper.id, paper.doi.as_deref().unwrap_or("missing"), memberships.join(", "), links.join(", "),
            ),
        );
        if !ctx.papers.iter().any(|known| known.id == paper.id) {
            ctx.papers.push(paper);
        }
    }
    for project in projects {
        let questions: Vec<Question> = sqlx::query_as(
            "SELECT id, collection_id, code, '' AS text, NULL AS notes FROM project_questions
             WHERE collection_id = ? ORDER BY sort_order, id LIMIT 24",
        )
        .bind(project.id)
        .fetch_all(db)
        .await?;
        for question in questions {
            if !ctx.questions.iter().any(|known| known.id == question.id) {
                ctx.questions.push(question);
            }
        }
        if !ctx.projects.iter().any(|known| known.id == project.id) {
            ctx.projects.push(project);
        }
    }
    ctx.notice("Library organization uses up to 36 Inbox or project papers and 36 project names.");
    Ok(())
}

async fn append_library_matches(
    db: &SqlitePool,
    library: &Path,
    search_index: &SearchIndex,
    ctx: &mut Context,
    question: &str,
) -> anyhow::Result<usize> {
    let matches = search_library(library, search_index, question, 6)
        .await
        .map_err(anyhow::Error::msg)?;
    let before = ctx.sources.len();

    match matches {
        LibrarySearch::Semantic(results) => {
            for result in results {
                let Ok(attachment_id) = result.document_id.parse::<i64>() else {
                    continue;
                };
                let paper = sqlx::query_as(&format!(
                    "{PAPERS} AND e.id = (SELECT entry_id FROM attachments WHERE id = ?)"
                ))
                .bind(attachment_id)
                .fetch_optional(db)
                .await?;
                if let Some(paper) = paper {
                    let page = result.page_number
                        .and_then(|page| u32::try_from(page).ok())
                        .filter(|page| *page > 0);
                    append_library_excerpt(ctx, paper, Some(attachment_id), page, &result.content);
                }
            }
        }
        LibrarySearch::FullText { reason, results } => {
            ctx.notice(&format!("{reason} Wren used full-text search."));
            for result in results {
                let paper: Option<Paper> = sqlx::query_as(&format!("{PAPERS} AND e.id = ?"))
                    .bind(result.entry_id)
                    .fetch_optional(db)
                    .await?;
                if let Some(paper) = paper {
                    let text = match result.snippet {
                        Some(snippet) => scraper::Html::parse_fragment(&snippet)
                            .root_element()
                            .text()
                            .collect::<String>(),
                        None => paper.title.clone(),
                    };
                    append_library_excerpt(ctx, paper, result.attachment_id, None, &text);
                }
            }
        }
    }

    Ok(ctx.sources.len() - before)
}

fn append_library_excerpt(
    ctx: &mut Context,
    paper: Paper,
    attachment_id: Option<i64>,
    page: Option<u32>,
    content: &str,
) {
    ctx.add(
        paper_source(&paper, attachment_id, page, None, None),
        &excerpt(content, 1800),
    );
    if !ctx.papers.iter().any(|known| known.id == paper.id) {
        ctx.papers.push(paper);
    }
}
