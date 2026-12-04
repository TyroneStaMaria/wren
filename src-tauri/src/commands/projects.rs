use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::Path;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, Row, SqlitePool};
use tauri::State;
use uuid::Uuid;

use crate::commands::export::build_bibtex_for_entry;
use crate::commands::inline_tables::{InlineTable, InlineTableRow};
use crate::state::AppState;
use crate::sync::globals::sync_collections_json;

const VALID_PROJECT_STATUSES: &[&str] = &["active", "writing", "archived"];
const VALID_ARTIFACT_KINDS: &[&str] = &["draft", "rough_note", "protocol", "file"];
const MAX_LINKED_TEXT_FILE_BYTES: u64 = 5 * 1024 * 1024; // 5 MiB
static LINKED_FILE_WRITES: Mutex<()> = Mutex::new(());

// =====================================================
// Models
// =====================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub id: i64,
    pub key: String,
    pub name: String,
    pub description: Option<String>,
    pub color: Option<String>,
    pub icon: Option<String>,
    pub status: String,
    pub is_project: bool,
    pub matrix_table_key: Option<String>,
    pub item_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectQuestion {
    pub id: i64,
    pub collection_id: i64,
    pub code: String,
    pub text: String,
    pub notes: Option<String>,
    pub sort_order: i32,
    pub created_at: String,
    pub paper_count: i64,
    pub note_count: i64,
    pub highlight_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectArtifact {
    pub id: i64,
    pub collection_id: i64,
    pub kind: String,
    pub title: String,
    pub content_md: Option<String>,
    pub linked_file_path: Option<String>,
    pub include_in_ai_context: bool,
    pub updated_at: String,
    pub file_exists: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryQuestionLink {
    pub entry_id: i64,
    pub question_id: i64,
    pub relevance_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryQuestionLinkDetail {
    pub entry_id: i64,
    pub question_id: i64,
    pub collection_id: i64,
    pub code: String,
    pub text: String,
    pub relevance_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspaceData {
    pub project: ProjectInfo,
    pub questions: Vec<ProjectQuestion>,
    pub artifacts: Vec<ProjectArtifact>,
    pub question_links: Vec<EntryQuestionLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedArtifactFileContent {
    pub path: String,
    pub file_name: String,
    pub exists: bool,
    pub is_binary: bool,
    pub file_size: Option<u64>,
    pub content: Option<String>,
    pub extension: Option<String>,
    pub content_hash: Option<String>,
    pub modified_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum WriteLinkedArtifactFileResult {
    Saved { content_hash: String },
    Conflict,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBibtexExport {
    pub bibtex: String,
    pub entry_count: usize,
    pub cited_citekeys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHighlightItem {
    pub annotation_id: i64,
    pub annotation_key: String,
    pub attachment_id: i64,
    pub attachment_key: String,
    pub entry_id: i64,
    pub entry_key: String,
    pub entry_title: String,
    pub citekey: Option<String>,
    pub page_number: i32,
    pub content: Option<String>,
    pub comment: Option<String>,
    pub color: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectMetadataInput {
    pub name: Option<String>,
    pub description: Option<String>,
    pub status: Option<String>,
    pub color: Option<String>,
    pub is_project: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectQuestionInput {
    pub collection_id: i64,
    pub code: Option<String>,
    pub text: String,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectQuestionInput {
    pub code: Option<String>,
    pub text: Option<String>,
    pub notes: Option<String>,
    pub sort_order: Option<i32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectArtifactInput {
    pub collection_id: i64,
    pub kind: String,
    pub title: String,
    pub content_md: Option<String>,
    pub linked_file_path: Option<String>,
    pub include_in_ai_context: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectArtifactInput {
    pub title: Option<String>,
    pub kind: Option<String>,
    pub content_md: Option<String>,
    pub linked_file_path: Option<String>,
    pub include_in_ai_context: Option<bool>,
}

// =====================================================
// Internal Row Types & Helpers
// =====================================================

#[derive(Debug, FromRow)]
struct ProjectInfoRow {
    id: i64,
    key: String,
    name: String,
    description: Option<String>,
    color: Option<String>,
    icon: Option<String>,
    status: String,
    is_project: i64,
    matrix_table_key: Option<String>,
    item_count: i64,
}

#[derive(Debug, FromRow)]
struct ProjectQuestionRow {
    id: i64,
    collection_id: i64,
    code: String,
    text: String,
    notes: Option<String>,
    sort_order: i32,
    created_at: String,
    paper_count: i64,
    note_count: i64,
    highlight_count: i64,
}

#[derive(Debug, FromRow)]
struct ProjectArtifactRow {
    id: i64,
    collection_id: i64,
    kind: String,
    title: String,
    content_md: Option<String>,
    linked_file_path: Option<String>,
    include_in_ai_context: i64,
    updated_at: String,
}

#[derive(Debug, FromRow)]
struct EntryQuestionLinkRow {
    entry_id: i64,
    question_id: i64,
    relevance_note: Option<String>,
}

fn validate_status(status: &str) -> Result<&str, String> {
    if VALID_PROJECT_STATUSES.contains(&status) {
        Ok(status)
    } else {
        Err(format!(
            "Invalid project status '{status}'. Expected one of: active, writing, archived"
        ))
    }
}

fn validate_artifact_kind(kind: &str) -> Result<&str, String> {
    if VALID_ARTIFACT_KINDS.contains(&kind) {
        Ok(kind)
    } else {
        Err(format!(
            "Invalid artifact kind '{kind}'. Expected one of: draft, rough_note, protocol, file"
        ))
    }
}

fn is_text_extension(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "md" | "markdown"
            | "tex"
            | "latex"
            | "typ"
            | "txt"
            | "bib"
            | "qmd"
            | "rmd"
            | "org"
            | "rst"
            | "json"
            | "yaml"
            | "yml"
            | "toml"
            | "csv"
            | "tsv"
    )
}

fn map_artifact_row(r: ProjectArtifactRow) -> ProjectArtifact {
    let file_exists = r
        .linked_file_path
        .as_deref()
        .filter(|p| !p.trim().is_empty())
        .map(|p| Path::new(p).exists());
    ProjectArtifact {
        id: r.id,
        collection_id: r.collection_id,
        kind: r.kind,
        title: r.title,
        content_md: r.content_md,
        linked_file_path: r.linked_file_path,
        include_in_ai_context: r.include_in_ai_context != 0,
        updated_at: r.updated_at,
        file_exists,
    }
}

/// Extract citekeys referenced in Markdown, Pandoc, LaTeX, or Typst text.
/// Supports `@citekey`, `[@a; @b]`, `\cite{a, b}`, `\citep[...]{a}`, `\textcite{a}`, etc.
pub fn extract_citekeys_from_text(text: &str) -> Vec<String> {
    let mut keys = Vec::new();
    let mut seen = HashSet::new();

    // 1. LaTeX citation commands: \cite{...}, \citep{...}, \citet{...}, \parencite{...}, etc.
    let latex_re =
        Regex::new(r"\\[a-zA-Z]*cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]+)\}").expect("valid regex");
    for caps in latex_re.captures_iter(text) {
        if let Some(group) = caps.get(1) {
            for raw in group.as_str().split(',') {
                let key = raw.trim();
                if !key.is_empty() && seen.insert(key.to_ascii_lowercase()) {
                    keys.push(key.to_string());
                }
            }
        }
    }

    // 2. Pandoc / Markdown / Typst @citekey (not preceded by email username chars)
    let pandoc_re = Regex::new(r"(?:^|[^A-Za-z0-9_.%+@\\-])@([A-Za-z0-9][A-Za-z0-9_:\-.]*)")
        .expect("valid regex");
    for caps in pandoc_re.captures_iter(text) {
        if let Some(m) = caps.get(1) {
            let key = m.as_str();
            if seen.insert(key.to_ascii_lowercase()) {
                keys.push(key.to_string());
            }
        }
    }

    keys
}

// =====================================================
// Pool-level Service Functions (Testable)
// =====================================================

pub async fn fetch_project_info(pool: &SqlitePool, collection_id: i64) -> Result<ProjectInfo, String> {
    let row: ProjectInfoRow = sqlx::query_as::<_, ProjectInfoRow>(
        r#"
        SELECT
            c.id,
            c.key,
            c.name,
            c.description,
            c.color,
            c.icon,
            COALESCE(c.status, 'active') AS status,
            COALESCE(c.is_project, 1) AS is_project,
            c.matrix_table_key,
            COALESCE((
                SELECT COUNT(*)
                FROM collection_entries ce
                INNER JOIN entries e ON e.id = ce.entry_id
                WHERE ce.collection_id = c.id AND e.is_deleted = 0
            ), 0) AS item_count
        FROM collections c
        WHERE c.id = ?
        "#,
    )
    .bind(collection_id)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Project not found: {collection_id}"))?;

    Ok(ProjectInfo {
        id: row.id,
        key: row.key,
        name: row.name,
        description: row.description,
        color: row.color,
        icon: row.icon,
        status: row.status,
        is_project: row.is_project != 0,
        matrix_table_key: row.matrix_table_key,
        item_count: row.item_count,
    })
}

pub async fn fetch_project_questions(
    pool: &SqlitePool,
    collection_id: i64,
) -> Result<Vec<ProjectQuestion>, String> {
    let rows: Vec<ProjectQuestionRow> = sqlx::query_as::<_, ProjectQuestionRow>(
        r#"
        SELECT
            pq.id,
            pq.collection_id,
            pq.code,
            pq.text,
            pq.notes,
            pq.sort_order,
            pq.created_at,
            COALESCE((
                SELECT COUNT(DISTINCT eql.entry_id)
                FROM entry_question_links eql
                INNER JOIN entries e ON e.id = eql.entry_id
                WHERE eql.question_id = pq.id AND e.is_deleted = 0
            ), 0) AS paper_count,
            COALESCE((
                SELECT COUNT(*)
                FROM entry_question_links eql
                INNER JOIN entries e ON e.id = eql.entry_id
                INNER JOIN attachments a ON a.entry_id = e.id
                INNER JOIN attachment_types at ON at.id = a.attachment_type_id
                WHERE eql.question_id = pq.id AND e.is_deleted = 0 AND at.name = 'note'
            ), 0) + COALESCE((
                SELECT COUNT(*)
                FROM entry_question_links eql
                INNER JOIN entries e ON e.id = eql.entry_id
                WHERE eql.question_id = pq.id
                  AND e.is_deleted = 0
                  AND eql.relevance_note IS NOT NULL
                  AND TRIM(eql.relevance_note) != ''
            ), 0) AS note_count,
            COALESCE((
                SELECT COUNT(*)
                FROM entry_question_links eql
                INNER JOIN entries e ON e.id = eql.entry_id
                INNER JOIN attachments a ON a.entry_id = e.id
                INNER JOIN attachment_annotations an ON an.attachment_id = a.id
                WHERE eql.question_id = pq.id AND e.is_deleted = 0
            ), 0) AS highlight_count
        FROM project_questions pq
        WHERE pq.collection_id = ?
        ORDER BY pq.sort_order ASC, pq.id ASC
        "#,
    )
    .bind(collection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| ProjectQuestion {
            id: r.id,
            collection_id: r.collection_id,
            code: r.code,
            text: r.text,
            notes: r.notes,
            sort_order: r.sort_order,
            created_at: r.created_at,
            paper_count: r.paper_count,
            note_count: r.note_count,
            highlight_count: r.highlight_count,
        })
        .collect())
}

pub async fn fetch_project_artifacts(
    pool: &SqlitePool,
    collection_id: i64,
) -> Result<Vec<ProjectArtifact>, String> {
    let rows: Vec<ProjectArtifactRow> = sqlx::query_as::<_, ProjectArtifactRow>(
        r#"
        SELECT id, collection_id, kind, title, content_md, linked_file_path, include_in_ai_context, updated_at
        FROM project_artifacts
        WHERE collection_id = ?
        ORDER BY updated_at DESC, id DESC
        "#,
    )
    .bind(collection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows.into_iter().map(map_artifact_row).collect())
}

pub async fn fetch_project_question_links(
    pool: &SqlitePool,
    collection_id: i64,
) -> Result<Vec<EntryQuestionLink>, String> {
    let rows: Vec<EntryQuestionLinkRow> = sqlx::query_as::<_, EntryQuestionLinkRow>(
        r#"
        SELECT eql.entry_id, eql.question_id, eql.relevance_note
        FROM entry_question_links eql
        INNER JOIN project_questions pq ON pq.id = eql.question_id
        INNER JOIN entries e ON e.id = eql.entry_id
        WHERE pq.collection_id = ? AND e.is_deleted = 0
        ORDER BY pq.sort_order ASC, eql.entry_id ASC
        "#,
    )
    .bind(collection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| EntryQuestionLink {
            entry_id: r.entry_id,
            question_id: r.question_id,
            relevance_note: r.relevance_note,
        })
        .collect())
}

pub async fn create_question_in_db(
    pool: &SqlitePool,
    input: CreateProjectQuestionInput,
) -> Result<ProjectQuestion, String> {
    let text = input.text.trim().to_string();
    if text.is_empty() {
        return Err("Question text cannot be empty".to_string());
    }

    let existing_codes: Vec<String> = sqlx::query_scalar(
        "SELECT code FROM project_questions WHERE collection_id = ? ORDER BY sort_order ASC, id ASC",
    )
    .bind(input.collection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let code = match input.code.map(|c| c.trim().to_string()).filter(|c| !c.is_empty()) {
        Some(custom) => custom,
        None => {
            let mut next_num = existing_codes.len() as i32 + 1;
            for existing in &existing_codes {
                if let Some(rest) = existing.strip_prefix("RQ").or_else(|| existing.strip_prefix("rq")) {
                    if let Ok(num) = rest.trim().parse::<i32>() {
                        if num >= next_num {
                            next_num = num + 1;
                        }
                    }
                }
            }
            format!("RQ{next_num}")
        }
    };

    let max_order: Option<i32> = sqlx::query_scalar(
        "SELECT MAX(sort_order) FROM project_questions WHERE collection_id = ?",
    )
    .bind(input.collection_id)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;
    let sort_order = max_order.unwrap_or(-1) + 1;

    let row = sqlx::query(
        r#"
        INSERT INTO project_questions (collection_id, code, text, notes, sort_order)
        VALUES (?, ?, ?, ?, ?)
        RETURNING id, created_at
        "#,
    )
    .bind(input.collection_id)
    .bind(&code)
    .bind(&text)
    .bind(&input.notes)
    .bind(sort_order)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(ProjectQuestion {
        id: row.get("id"),
        collection_id: input.collection_id,
        code,
        text,
        notes: input.notes,
        sort_order,
        created_at: row.get("created_at"),
        paper_count: 0,
        note_count: 0,
        highlight_count: 0,
    })
}

pub async fn link_entry_to_question_in_db(
    pool: &SqlitePool,
    entry_id: i64,
    question_id: i64,
    relevance_note: Option<String>,
) -> Result<EntryQuestionLink, String> {
    let cleaned_note = relevance_note
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    sqlx::query(
        r#"
        INSERT INTO entry_question_links (entry_id, question_id, relevance_note)
        VALUES (?, ?, ?)
        ON CONFLICT(entry_id, question_id) DO UPDATE SET relevance_note = excluded.relevance_note
        "#,
    )
    .bind(entry_id)
    .bind(question_id)
    .bind(&cleaned_note)
    .execute(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(EntryQuestionLink {
        entry_id,
        question_id,
        relevance_note: cleaned_note,
    })
}

pub async fn create_artifact_in_db(
    pool: &SqlitePool,
    input: CreateProjectArtifactInput,
) -> Result<ProjectArtifact, String> {
    let kind = validate_artifact_kind(input.kind.trim())?;
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("Artifact title cannot be empty".to_string());
    }
    let include_in_ai_context = if input.include_in_ai_context.unwrap_or(true) {
        1i64
    } else {
        0i64
    };

    let row: ProjectArtifactRow = sqlx::query_as::<_, ProjectArtifactRow>(
        r#"
        INSERT INTO project_artifacts (collection_id, kind, title, content_md, linked_file_path, include_in_ai_context)
        VALUES (?, ?, ?, ?, ?, ?)
        RETURNING id, collection_id, kind, title, content_md, linked_file_path, include_in_ai_context, updated_at
        "#,
    )
    .bind(input.collection_id)
    .bind(kind)
    .bind(&title)
    .bind(&input.content_md)
    .bind(&input.linked_file_path)
    .bind(include_in_ai_context)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(map_artifact_row(row))
}

pub async fn get_or_create_matrix_in_db(
    pool: &SqlitePool,
    collection_id: i64,
) -> Result<InlineTable, String> {
    let proj_row = sqlx::query("SELECT name, matrix_table_key FROM collections WHERE id = ?")
        .bind(collection_id)
        .fetch_optional(pool)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Project not found: {collection_id}"))?;

    let project_name: String = proj_row.get("name");
    let existing_key: Option<String> = proj_row.get("matrix_table_key");

    if let Some(key) = existing_key {
        if let Ok(table) = load_inline_table_by_key(pool, &key).await {
            return Ok(table);
        }
    }

    let key = Uuid::new_v4().to_string();
    let default_columns = serde_json::json!([
        { "id": "paper", "name": "Paper", "width": 220 },
        { "id": "method", "name": "Method", "width": 180 },
        { "id": "sample", "name": "Sample", "width": 160 },
        { "id": "finding", "name": "Key Finding", "width": 240 },
        { "id": "limitation", "name": "Limitation", "width": 200 }
    ]);
    let columns_json = default_columns.to_string();
    let title = format!("{project_name} — Synthesis Matrix");

    let inserted = sqlx::query(
        r#"
        INSERT INTO inline_tables (key, title, columns_json)
        VALUES (?, ?, ?)
        RETURNING id
        "#,
    )
    .bind(&key)
    .bind(&title)
    .bind(&columns_json)
    .fetch_one(pool)
    .await
    .map_err(|e| e.to_string())?;

    let table_id: i64 = inserted.get("id");

    sqlx::query("UPDATE collections SET matrix_table_key = ?, date_modified = datetime('now') WHERE id = ?")
        .bind(&key)
        .bind(collection_id)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;

    // Seed initial rows from existing project papers
    seed_missing_papers_into_matrix(pool, collection_id, table_id).await?;

    load_inline_table_by_key(pool, &key).await
}

async fn seed_missing_papers_into_matrix(
    pool: &SqlitePool,
    collection_id: i64,
    table_id: i64,
) -> Result<usize, String> {
    let existing_rows = sqlx::query(
        "SELECT data_json, sort_order FROM inline_table_rows WHERE table_id = ? ORDER BY sort_order ASC",
    )
    .bind(table_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut existing_entry_ids = HashSet::new();
    let mut max_order: i64 = -1;
    for row in existing_rows {
        let sort_order: i64 = row.get("sort_order");
        if sort_order > max_order {
            max_order = sort_order;
        }
        let data_json: String = row.get("data_json");
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&data_json) {
            if let Some(eid) = val.get("_entryId").and_then(|v| v.as_i64()) {
                existing_entry_ids.insert(eid);
            }
        }
    }

    let entries = sqlx::query(
        r#"
        SELECT e.id, e.title, e.citekey, e.date
        FROM collection_entries ce
        INNER JOIN entries e ON e.id = ce.entry_id
        WHERE ce.collection_id = ? AND e.is_deleted = 0
        ORDER BY ce.order_index ASC, e.date_added DESC
        "#,
    )
    .bind(collection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let mut added = 0usize;
    for row in entries {
        let entry_id: i64 = row.get("id");
        if existing_entry_ids.contains(&entry_id) {
            continue;
        }
        let title: String = row.get("title");
        let citekey: Option<String> = row.get("citekey");
        let label = match citekey {
            Some(ck) if !ck.is_empty() => format!("{title} (@{ck})"),
            _ => title,
        };
        let data = serde_json::json!({
            "_entryId": entry_id,
            "paper": label,
            "method": "",
            "sample": "",
            "finding": "",
            "limitation": ""
        });
        max_order += 1;
        sqlx::query(
            "INSERT INTO inline_table_rows (table_id, data_json, sort_order) VALUES (?, ?, ?)",
        )
        .bind(table_id)
        .bind(data.to_string())
        .bind(max_order)
        .execute(pool)
        .await
        .map_err(|e| e.to_string())?;
        added += 1;
    }

    if added > 0 {
        let _ = sqlx::query("UPDATE inline_tables SET date_modified = datetime('now') WHERE id = ?")
            .bind(table_id)
            .execute(pool)
            .await;
    }

    Ok(added)
}

async fn load_inline_table_by_key(pool: &SqlitePool, key: &str) -> Result<InlineTable, String> {
    let table_row = sqlx::query(
        "SELECT id, key, title, columns_json, date_added, date_modified FROM inline_tables WHERE key = ?",
    )
    .bind(key)
    .fetch_optional(pool)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Table not found: {key}"))?;

    let table_id: i64 = table_row.get("id");
    let columns_json: String = table_row.get("columns_json");
    let columns: serde_json::Value =
        serde_json::from_str(&columns_json).unwrap_or(serde_json::Value::Array(vec![]));

    let row_rows = sqlx::query(
        "SELECT id, table_id, data_json, sort_order FROM inline_table_rows WHERE table_id = ? ORDER BY sort_order ASC, id ASC",
    )
    .bind(table_id)
    .fetch_all(pool)
    .await
    .map_err(|e| e.to_string())?;

    let rows: Vec<InlineTableRow> = row_rows
        .iter()
        .map(|r| {
            let data_json: String = r.get("data_json");
            InlineTableRow {
                id: r.get("id"),
                table_id: r.get("table_id"),
                data: serde_json::from_str(&data_json)
                    .unwrap_or_else(|_| serde_json::Value::Object(serde_json::Map::new())),
                sort_order: r.get("sort_order"),
            }
        })
        .collect();

    Ok(InlineTable {
        id: table_id,
        key: table_row.get("key"),
        title: table_row.get("title"),
        columns,
        rows,
        date_added: table_row.get("date_added"),
        date_modified: table_row.get("date_modified"),
    })
}

pub async fn export_project_bibtex_in_db(
    pool: &SqlitePool,
    collection_id: i64,
    cited_only: bool,
) -> Result<ProjectBibtexExport, String> {
    let mut cited_citekeys: Vec<String> = Vec::new();
    let entry_ids: Vec<i64>;

    if cited_only {
        // Scan all project artifacts (in-app content_md + readable linked local files)
        let artifacts = fetch_project_artifacts(pool, collection_id).await?;
        let mut seen = HashSet::new();
        for artifact in artifacts {
            if let Some(md) = artifact.content_md.as_deref() {
                for key in extract_citekeys_from_text(md) {
                    if seen.insert(key.to_ascii_lowercase()) {
                        cited_citekeys.push(key);
                    }
                }
            }
            if let Some(path_str) = artifact.linked_file_path.as_deref() {
                let path = Path::new(path_str);
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                if path.exists() && is_text_extension(ext) {
                    if let Ok(meta) = std::fs::metadata(path) {
                        if meta.len() <= MAX_LINKED_TEXT_FILE_BYTES {
                            if let Ok(content) = std::fs::read_to_string(path) {
                                for key in extract_citekeys_from_text(&content) {
                                    if seen.insert(key.to_ascii_lowercase()) {
                                        cited_citekeys.push(key);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if cited_citekeys.is_empty() {
            return Ok(ProjectBibtexExport {
                bibtex: String::new(),
                entry_count: 0,
                cited_citekeys,
            });
        }

        // Match citekeys case-insensitively against non-deleted entries
        let all_entries = sqlx::query(
            "SELECT id, citekey FROM entries WHERE is_deleted = 0 AND citekey IS NOT NULL",
        )
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;

        let mut citekey_to_id: HashMap<String, i64> = HashMap::new();
        for row in all_entries {
            let id: i64 = row.get("id");
            let ck: String = row.get("citekey");
            citekey_to_id.insert(ck.to_ascii_lowercase(), id);
        }

        let mut matched_ids = Vec::new();
        let mut seen_ids = HashSet::new();
        for key in &mut cited_citekeys {
            let lowercase = key.to_ascii_lowercase();
            // Prefer an exact key. If there is no match, try without sentence punctuation.
            let matched = std::iter::successors(Some(lowercase.as_str()), |candidate| {
                candidate.strip_suffix(['.', ':'])
            })
            .find_map(|candidate| citekey_to_id.get(candidate).map(|&id| (candidate, id)));
            if let Some((candidate, id)) = matched {
                key.truncate(candidate.len());
                if seen_ids.insert(id) {
                    matched_ids.push(id);
                }
            } else {
                key.truncate(key.trim_end_matches(['.', ':']).len());
            }
        }
        seen.clear();
        cited_citekeys.retain(|key| seen.insert(key.to_ascii_lowercase()));
        entry_ids = matched_ids;
    } else {
        entry_ids = sqlx::query_scalar(
            r#"
            SELECT ce.entry_id
            FROM collection_entries ce
            INNER JOIN entries e ON e.id = ce.entry_id
            WHERE ce.collection_id = ? AND e.is_deleted = 0
            ORDER BY ce.order_index ASC, e.date_added DESC
            "#,
        )
        .bind(collection_id)
        .fetch_all(pool)
        .await
        .map_err(|e| e.to_string())?;
    }

    let mut bibtex_entries = Vec::new();
    for entry_id in entry_ids {
        if let Some(bib) = build_bibtex_for_entry(pool, entry_id).await? {
            bibtex_entries.push(bib);
        }
    }

    Ok(ProjectBibtexExport {
        entry_count: bibtex_entries.len(),
        bibtex: bibtex_entries.join("\n\n"),
        cited_citekeys,
    })
}

// =====================================================
// Tauri Commands
// =====================================================

#[tauri::command]
pub async fn get_project_workspace(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<ProjectWorkspaceData, String> {
    let project = fetch_project_info(&state.db, collection_id).await?;
    let questions = fetch_project_questions(&state.db, collection_id).await?;
    let artifacts = fetch_project_artifacts(&state.db, collection_id).await?;
    let question_links = fetch_project_question_links(&state.db, collection_id).await?;

    Ok(ProjectWorkspaceData {
        project,
        questions,
        artifacts,
        question_links,
    })
}

#[tauri::command]
pub async fn update_project_metadata(
    state: State<'_, AppState>,
    collection_id: i64,
    input: UpdateProjectMetadataInput,
) -> Result<ProjectInfo, String> {
    if let Some(ref name) = input.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Project name cannot be empty".to_string());
        }
        sqlx::query("UPDATE collections SET name = ?, date_modified = datetime('now') WHERE id = ?")
            .bind(trimmed)
            .bind(collection_id)
            .execute(&state.db)
            .await
            .map_err(|e| e.to_string())?;
    }

    if let Some(ref description) = input.description {
        sqlx::query(
            "UPDATE collections SET description = ?, date_modified = datetime('now') WHERE id = ?",
        )
        .bind(description)
        .bind(collection_id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(ref status) = input.status {
        let validated = validate_status(status.trim())?;
        sqlx::query(
            "UPDATE collections SET status = ?, date_modified = datetime('now') WHERE id = ?",
        )
        .bind(validated)
        .bind(collection_id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(ref color) = input.color {
        sqlx::query(
            "UPDATE collections SET color = ?, date_modified = datetime('now') WHERE id = ?",
        )
        .bind(color)
        .bind(collection_id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(is_project) = input.is_project {
        sqlx::query(
            "UPDATE collections SET is_project = ?, date_modified = datetime('now') WHERE id = ?",
        )
        .bind(if is_project { 1i64 } else { 0i64 })
        .bind(collection_id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    let lib = state.library_path.read().await;
    sync_collections_json(&state.db, &lib).await;

    fetch_project_info(&state.db, collection_id).await
}

#[tauri::command]
pub async fn list_project_questions(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<Vec<ProjectQuestion>, String> {
    fetch_project_questions(&state.db, collection_id).await
}

#[tauri::command]
pub async fn create_project_question(
    state: State<'_, AppState>,
    input: CreateProjectQuestionInput,
) -> Result<ProjectQuestion, String> {
    create_question_in_db(&state.db, input).await
}

#[tauri::command]
pub async fn update_project_question(
    state: State<'_, AppState>,
    id: i64,
    input: UpdateProjectQuestionInput,
) -> Result<ProjectQuestion, String> {
    if let Some(ref code) = input.code {
        let trimmed = code.trim();
        if trimmed.is_empty() {
            return Err("Question code cannot be empty".to_string());
        }
        sqlx::query("UPDATE project_questions SET code = ? WHERE id = ?")
            .bind(trimmed)
            .bind(id)
            .execute(&state.db)
            .await
            .map_err(|e| e.to_string())?;
    }

    if let Some(ref text) = input.text {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Err("Question text cannot be empty".to_string());
        }
        sqlx::query("UPDATE project_questions SET text = ? WHERE id = ?")
            .bind(trimmed)
            .bind(id)
            .execute(&state.db)
            .await
            .map_err(|e| e.to_string())?;
    }

    if let Some(ref notes) = input.notes {
        sqlx::query("UPDATE project_questions SET notes = ? WHERE id = ?")
            .bind(notes)
            .bind(id)
            .execute(&state.db)
            .await
            .map_err(|e| e.to_string())?;
    }

    if let Some(sort_order) = input.sort_order {
        sqlx::query("UPDATE project_questions SET sort_order = ? WHERE id = ?")
            .bind(sort_order)
            .bind(id)
            .execute(&state.db)
            .await
            .map_err(|e| e.to_string())?;
    }

    let collection_id: i64 =
        sqlx::query_scalar("SELECT collection_id FROM project_questions WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.db)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Question not found: {id}"))?;

    fetch_project_questions(&state.db, collection_id)
        .await?
        .into_iter()
        .find(|q| q.id == id)
        .ok_or_else(|| format!("Question not found: {id}"))
}

#[tauri::command]
pub async fn delete_project_question(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    sqlx::query("DELETE FROM project_questions WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn link_entry_to_question(
    state: State<'_, AppState>,
    entry_id: i64,
    question_id: i64,
    relevance_note: Option<String>,
) -> Result<EntryQuestionLink, String> {
    link_entry_to_question_in_db(&state.db, entry_id, question_id, relevance_note).await
}

#[tauri::command]
pub async fn unlink_entry_from_question(
    state: State<'_, AppState>,
    entry_id: i64,
    question_id: i64,
) -> Result<(), String> {
    sqlx::query("DELETE FROM entry_question_links WHERE entry_id = ? AND question_id = ?")
        .bind(entry_id)
        .bind(question_id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn get_entry_question_links(
    state: State<'_, AppState>,
    entry_id: i64,
) -> Result<Vec<EntryQuestionLinkDetail>, String> {
    let rows = sqlx::query(
        r#"
        SELECT
            eql.entry_id,
            eql.question_id,
            pq.collection_id,
            pq.code,
            pq.text,
            eql.relevance_note
        FROM entry_question_links eql
        INNER JOIN project_questions pq ON pq.id = eql.question_id
        WHERE eql.entry_id = ?
        ORDER BY pq.collection_id ASC, pq.sort_order ASC, pq.id ASC
        "#,
    )
    .bind(entry_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| EntryQuestionLinkDetail {
            entry_id: r.get("entry_id"),
            question_id: r.get("question_id"),
            collection_id: r.get("collection_id"),
            code: r.get("code"),
            text: r.get("text"),
            relevance_note: r.get("relevance_note"),
        })
        .collect())
}

#[tauri::command]
pub async fn list_project_artifacts(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<Vec<ProjectArtifact>, String> {
    fetch_project_artifacts(&state.db, collection_id).await
}

#[tauri::command]
pub async fn create_project_artifact(
    state: State<'_, AppState>,
    input: CreateProjectArtifactInput,
) -> Result<ProjectArtifact, String> {
    create_artifact_in_db(&state.db, input).await
}

#[tauri::command]
pub async fn update_project_artifact(
    state: State<'_, AppState>,
    id: i64,
    input: UpdateProjectArtifactInput,
) -> Result<ProjectArtifact, String> {
    if let Some(ref title) = input.title {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err("Artifact title cannot be empty".to_string());
        }
        sqlx::query(
            "UPDATE project_artifacts SET title = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .bind(trimmed)
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(ref kind) = input.kind {
        let validated = validate_artifact_kind(kind.trim())?;
        sqlx::query(
            "UPDATE project_artifacts SET kind = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .bind(validated)
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(ref content_md) = input.content_md {
        sqlx::query(
            "UPDATE project_artifacts SET content_md = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .bind(content_md)
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(ref linked_file_path) = input.linked_file_path {
        sqlx::query(
            "UPDATE project_artifacts SET linked_file_path = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .bind(linked_file_path)
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    if let Some(include) = input.include_in_ai_context {
        sqlx::query(
            "UPDATE project_artifacts SET include_in_ai_context = ?, updated_at = datetime('now') WHERE id = ?",
        )
        .bind(if include { 1i64 } else { 0i64 })
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    }

    let row: ProjectArtifactRow = sqlx::query_as::<_, ProjectArtifactRow>(
        "SELECT id, collection_id, kind, title, content_md, linked_file_path, include_in_ai_context, updated_at FROM project_artifacts WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(&state.db)
    .await
    .map_err(|e| e.to_string())?
    .ok_or_else(|| format!("Artifact not found: {id}"))?;

    Ok(map_artifact_row(row))
}

#[tauri::command]
pub async fn delete_project_artifact(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    sqlx::query("DELETE FROM project_artifacts WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn hash_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn modified_ms_from_meta(meta: &std::fs::Metadata) -> Option<i64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
}

pub async fn read_linked_artifact_file_in_db(
    pool: &SqlitePool,
    id: i64,
) -> Result<LinkedArtifactFileContent, String> {
    let linked_path: Option<String> =
        sqlx::query_scalar("SELECT linked_file_path FROM project_artifacts WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Artifact not found: {id}"))?;

    let path_str = linked_path
        .filter(|p| !p.trim().is_empty())
        .ok_or_else(|| "Artifact has no linked file path".to_string())?;

    let path = Path::new(&path_str);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&path_str)
        .to_string();
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    if !path.exists() {
        return Ok(LinkedArtifactFileContent {
            path: path_str,
            file_name,
            exists: false,
            is_binary: false,
            file_size: None,
            content: None,
            extension,
            content_hash: None,
            modified_ms: None,
        });
    }

    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let file_size = Some(meta.len());
    let modified_ms = modified_ms_from_meta(&meta);

    let ext_str = extension.as_deref().unwrap_or("");
    if !is_text_extension(ext_str) {
        return Ok(LinkedArtifactFileContent {
            path: path_str,
            file_name,
            exists: true,
            is_binary: true,
            file_size,
            content: None,
            extension,
            content_hash: None,
            modified_ms,
        });
    }

    if meta.len() > MAX_LINKED_TEXT_FILE_BYTES {
        return Err(format!(
            "Linked file is too large to read in-app ({} bytes)",
            meta.len()
        ));
    }

    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let content_hash = Some(hash_bytes(&bytes));
    let content = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    Ok(LinkedArtifactFileContent {
        path: path_str,
        file_name,
        exists: true,
        is_binary: false,
        file_size,
        content: Some(content),
        extension,
        content_hash,
        modified_ms,
    })
}

pub async fn write_linked_artifact_file_in_db(
    pool: &SqlitePool,
    id: i64,
    content: String,
    expected_hash: String,
) -> Result<WriteLinkedArtifactFileResult, String> {
    let linked_path: Option<String> =
        sqlx::query_scalar("SELECT linked_file_path FROM project_artifacts WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Artifact not found: {id}"))?;

    let path_str = linked_path
        .filter(|p| !p.trim().is_empty())
        .ok_or_else(|| "Artifact has no linked file path".to_string())?;

    let path = Path::new(&path_str);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    if !is_text_extension(ext) {
        return Err("Only text-based linked files can be edited in-app".to_string());
    }

    let result = save_linked_text(path, content.as_bytes(), &expected_hash)
        .map_err(|e| e.to_string())?;
    if matches!(result, WriteLinkedArtifactFileResult::Saved { .. }) {
        let _ = sqlx::query("UPDATE project_artifacts SET updated_at = datetime('now') WHERE id = ?")
            .bind(id)
            .execute(pool)
            .await;
    }
    Ok(result)
}

fn save_linked_text(
    path: &Path,
    content: &[u8],
    expected_hash: &str,
) -> std::io::Result<WriteLinkedArtifactFileResult> {
    use std::io::{Error, ErrorKind};

    if content.len() as u64 > MAX_LINKED_TEXT_FILE_BYTES {
        return Err(Error::new(ErrorKind::InvalidInput, "Linked text exceeds 5 MiB"));
    }
    let _write = LINKED_FILE_WRITES
        .lock()
        .map_err(|err| Error::other(err.to_string()))?;
    let target = match path.canonicalize() {
        Ok(target) => target,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Ok(WriteLinkedArtifactFileResult::Conflict);
        }
        Err(err) => return Err(err),
    };
    let parent = target.parent().ok_or_else(|| Error::from(ErrorKind::InvalidInput))?;
    let mut replacement = tempfile::NamedTempFile::new_in(parent)?;
    replacement.write_all(content)?;
    let content_hash = hash_bytes(content);

    let current = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Ok(WriteLinkedArtifactFileResult::Conflict);
        }
        Err(err) => return Err(err),
    };
    let metadata = current.metadata()?;
    if !metadata.is_file() || metadata.permissions().readonly() {
        return Err(Error::new(ErrorKind::PermissionDenied, "Linked file is not writable"));
    }
    let mut bytes = Vec::new();
    current.take(MAX_LINKED_TEXT_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_LINKED_TEXT_FILE_BYTES || hash_bytes(&bytes) != expected_hash {
        return Ok(WriteLinkedArtifactFileResult::Conflict);
    }
    replacement.as_file().set_permissions(metadata.permissions())?;
    match path.canonicalize() {
        Ok(current_target) if current_target == target => {}
        Ok(_) => return Ok(WriteLinkedArtifactFileResult::Conflict),
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Ok(WriteLinkedArtifactFileResult::Conflict);
        }
        Err(err) => return Err(err),
    }
    replacement.persist(target)?;
    Ok(WriteLinkedArtifactFileResult::Saved { content_hash })
}

#[tauri::command]
pub async fn read_linked_artifact_file(
    state: State<'_, AppState>,
    id: i64,
) -> Result<LinkedArtifactFileContent, String> {
    read_linked_artifact_file_in_db(&state.db, id).await
}

#[tauri::command]
pub async fn write_linked_artifact_file(
    state: State<'_, AppState>,
    id: i64,
    content: String,
    expected_hash: String,
) -> Result<WriteLinkedArtifactFileResult, String> {
    write_linked_artifact_file_in_db(&state.db, id, content, expected_hash).await
}

#[tauri::command]
pub async fn get_or_create_project_matrix(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<InlineTable, String> {
    get_or_create_matrix_in_db(&state.db, collection_id).await
}

#[tauri::command]
pub async fn sync_project_matrix_papers(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<InlineTable, String> {
    let table = get_or_create_matrix_in_db(&state.db, collection_id).await?;
    seed_missing_papers_into_matrix(&state.db, collection_id, table.id).await?;
    load_inline_table_by_key(&state.db, &table.key).await
}

#[tauri::command]
pub async fn export_project_bibtex(
    state: State<'_, AppState>,
    collection_id: i64,
    cited_only: bool,
) -> Result<ProjectBibtexExport, String> {
    export_project_bibtex_in_db(&state.db, collection_id, cited_only).await
}

#[tauri::command]
pub async fn get_project_highlights(
    state: State<'_, AppState>,
    collection_id: i64,
) -> Result<Vec<ProjectHighlightItem>, String> {
    let rows = sqlx::query(
        r#"
        SELECT
            an.id AS annotation_id,
            an.key AS annotation_key,
            a.id AS attachment_id,
            a.key AS attachment_key,
            e.id AS entry_id,
            e.key AS entry_key,
            e.title AS entry_title,
            e.citekey AS citekey,
            an.page_number AS page_number,
            an.selected_text AS content,
            an.comment AS comment,
            an.color AS color
        FROM collection_entries ce
        INNER JOIN entries e ON e.id = ce.entry_id
        INNER JOIN attachments a ON a.entry_id = e.id
        INNER JOIN attachment_annotations an ON an.attachment_id = a.id
        INNER JOIN annotation_types ant ON ant.id = an.annotation_type_id
        WHERE ce.collection_id = ?
          AND e.is_deleted = 0
          AND ant.name IN ('highlight', 'underline', 'note', 'area', 'comment')
          AND (
              (an.selected_text IS NOT NULL AND TRIM(an.selected_text) != '')
              OR (an.comment IS NOT NULL AND TRIM(an.comment) != '')
          )
        ORDER BY an.date_modified DESC, an.id DESC
        LIMIT 200
        "#,
    )
    .bind(collection_id)
    .fetch_all(&state.db)
    .await
    .map_err(|e| e.to_string())?;

    Ok(rows
        .into_iter()
        .map(|r| ProjectHighlightItem {
            annotation_id: r.get("annotation_id"),
            annotation_key: r.get("annotation_key"),
            attachment_id: r.get("attachment_id"),
            attachment_key: r.get("attachment_key"),
            entry_id: r.get("entry_id"),
            entry_key: r.get("entry_key"),
            entry_title: r.get("entry_title"),
            citekey: r.get("citekey"),
            page_number: r.get("page_number"),
            content: r.get("content"),
            comment: r.get("comment"),
            color: r.get("color"),
        })
        .collect())
}

// =====================================================
// Tests
// =====================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations::run_migrations;
    use sqlx::sqlite::SqlitePoolOptions;

    async fn setup_test_db() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");
        sqlx::query("PRAGMA foreign_keys = ON")
            .execute(&pool)
            .await
            .unwrap();
        run_migrations(&pool).await.expect("migrations");
        // Verify idempotency: running project migration a second time succeeds cleanly
        crate::db::projects::migrate_projects(&pool)
            .await
            .expect("idempotent project migration");
        pool
    }

    async fn insert_collection(pool: &SqlitePool, name: &str) -> i64 {
        let row = sqlx::query(
            "INSERT INTO collections (key, name, description) VALUES (?, ?, ?) RETURNING id",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(name)
        .bind("Initial framing")
        .fetch_one(pool)
        .await
        .unwrap();
        row.get("id")
    }

    async fn insert_entry(pool: &SqlitePool, title: &str, citekey: &str) -> i64 {
        let row = sqlx::query(
            "INSERT INTO entries (key, item_type_id, title, date, citekey) VALUES (?, 1, ?, '2024-05-01', ?) RETURNING id",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(title)
        .bind(citekey)
        .fetch_one(pool)
        .await
        .unwrap();
        row.get("id")
    }

    #[test]
    fn extracts_pandoc_latex_and_typst_citekeys_without_emails() {
        let md = r#"
See @vaswani2017attention and [@devlin2019bert; @brown2020gpt3, p. 4].
Also in LaTeX: \cite{vaswani2017attention, liang2021holistic} and \citep[cf.][]{patel2023study}.
Contact author@university.edu for datasets.
"#;
        let keys = extract_citekeys_from_text(md);
        assert_eq!(
            keys,
            vec![
                "vaswani2017attention",
                "liang2021holistic",
                "patel2023study",
                "devlin2019bert",
                "brown2020gpt3",
            ]
        );
    }

    #[tokio::test]
    async fn project_rqs_links_and_counts_work_end_to_end() {
        let pool = setup_test_db().await;
        let project_id = insert_collection(&pool, "CHI 2026").await;
        let e1 = insert_entry(&pool, "Attention Is All You Need", "vaswani2017attention").await;
        let e2 = insert_entry(&pool, "BERT Pre-training", "devlin2019bert").await;

        sqlx::query("INSERT INTO collection_entries (collection_id, entry_id) VALUES (?, ?), (?, ?)")
            .bind(project_id)
            .bind(e1)
            .bind(project_id)
            .bind(e2)
            .execute(&pool)
            .await
            .unwrap();

        // Add a note attachment to e1
        sqlx::query(
            "INSERT INTO attachments (key, entry_id, attachment_type_id, title) VALUES (?, ?, 2, 'Reading Note')",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(e1)
        .execute(&pool)
        .await
        .unwrap();

        let q1 = create_question_in_db(
            &pool,
            CreateProjectQuestionInput {
                collection_id: project_id,
                code: None,
                text: "How do attention mechanisms scale?".into(),
                notes: None,
            },
        )
        .await
        .unwrap();
        assert_eq!(q1.code, "RQ1");

        let q2 = create_question_in_db(
            &pool,
            CreateProjectQuestionInput {
                collection_id: project_id,
                code: None,
                text: "What are the pre-training trade-offs?".into(),
                notes: Some("Compare encoder vs decoder".into()),
            },
        )
        .await
        .unwrap();
        assert_eq!(q2.code, "RQ2");

        // Link e1 to RQ1 with a relevance note; e2 to RQ1 without a relevance note
        link_entry_to_question_in_db(&pool, e1, q1.id, Some("Core transformer architecture".into()))
            .await
            .unwrap();
        link_entry_to_question_in_db(&pool, e2, q1.id, None)
            .await
            .unwrap();

        let questions = fetch_project_questions(&pool, project_id).await.unwrap();
        assert_eq!(questions.len(), 2);
        assert_eq!(questions[0].paper_count, 2);
        // 1 note attachment on e1 + 1 non-empty relevance_note on e1 = 2
        assert_eq!(questions[0].note_count, 2);
        assert_eq!(questions[1].paper_count, 0);
        assert_eq!(questions[1].note_count, 0);
    }

    #[tokio::test]
    async fn project_artifacts_matrix_and_bibtex_export_work() {
        let pool = setup_test_db().await;
        let project_id = insert_collection(&pool, "Synthesis Study").await;
        let e1 = insert_entry(&pool, "Paper One", "smith2024one").await;
        let e2 = insert_entry(&pool, "Paper Two", "jones2025two").await;

        sqlx::query("INSERT INTO collection_entries (collection_id, entry_id) VALUES (?, ?), (?, ?)")
            .bind(project_id)
            .bind(e1)
            .bind(project_id)
            .bind(e2)
            .execute(&pool)
            .await
            .unwrap();

        // Create an in-app draft citing only Paper One
        let draft = create_artifact_in_db(
            &pool,
            CreateProjectArtifactInput {
                collection_id: project_id,
                kind: "draft".into(),
                title: "Introduction Draft".into(),
                content_md: Some("Prior work by @smith2024one shows strong results.".into()),
                linked_file_path: None,
                include_in_ai_context: Some(true),
            },
        )
        .await
        .unwrap();
        assert!(draft.include_in_ai_context);

        // Export all project papers
        let all_bib = export_project_bibtex_in_db(&pool, project_id, false)
            .await
            .unwrap();
        assert_eq!(all_bib.entry_count, 2);
        assert!(all_bib.bibtex.contains("smith2024one"));
        assert!(all_bib.bibtex.contains("jones2025two"));

        // Export only cited papers
        let cited_bib = export_project_bibtex_in_db(&pool, project_id, true)
            .await
            .unwrap();
        assert_eq!(cited_bib.entry_count, 1);
        assert!(cited_bib.bibtex.contains("smith2024one"));
        assert!(!cited_bib.bibtex.contains("jones2025two"));

        // Matrix auto-creates inline_table and seeds project papers
        let matrix = get_or_create_matrix_in_db(&pool, project_id).await.unwrap();
        assert_eq!(matrix.rows.len(), 2);
        let matrix_again = get_or_create_matrix_in_db(&pool, project_id).await.unwrap();
        assert_eq!(matrix.key, matrix_again.key);
    }

    #[tokio::test]
    async fn linked_draft_saves_check_disk_and_bibtex_uses_live_text() {
        let pool = setup_test_db().await;
        let project_id = insert_collection(&pool, "Linked drafts").await;
        insert_entry(&pool, "Markdown source", "2024source.").await;
        insert_entry(&pool, "LaTeX source", "jones2025two").await;
        insert_entry(&pool, "Uncited source", "unused2026").await;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        std::fs::write(&path, "Initial draft\r\n").unwrap();
        let linked = create_artifact_in_db(
            &pool,
            CreateProjectArtifactInput {
                collection_id: project_id,
                kind: "draft".into(),
                title: "Linked Markdown".into(),
                content_md: None,
                linked_file_path: Some(path.to_str().unwrap().into()),
                include_in_ai_context: None,
            },
        )
        .await
        .unwrap();

        let loaded = read_linked_artifact_file_in_db(&pool, linked.id).await.unwrap();
        assert_eq!(loaded.content.as_deref(), Some("Initial draft\r\n"));
        let original_hash = loaded.content_hash.unwrap();
        let saved = write_linked_artifact_file_in_db(
            &pool, linked.id, "See @2024source..\r\n".into(), original_hash.clone(),
        )
        .await
        .unwrap();
        let WriteLinkedArtifactFileResult::Saved { content_hash } = saved else {
            panic!("Expected the loaded file to save");
        };
        assert_eq!(std::fs::read(&path).unwrap(), b"See @2024source..\r\n");

        let stale = write_linked_artifact_file_in_db(
            &pool, linked.id, "Stale Wren view".into(), original_hash,
        )
        .await
        .unwrap();
        assert!(matches!(stale, WriteLinkedArtifactFileResult::Conflict));

        std::fs::write(&path, b"External revision cites @2024source.\r\n").unwrap();
        let stale = write_linked_artifact_file_in_db(
            &pool, linked.id, "New Wren text".into(), content_hash.clone(),
        )
        .await
        .unwrap();
        assert!(matches!(stale, WriteLinkedArtifactFileResult::Conflict));
        assert_eq!(std::fs::read(&path).unwrap(), b"External revision cites @2024source.\r\n");
        let reloaded = read_linked_artifact_file_in_db(&pool, linked.id).await.unwrap();
        let reloaded_hash = reloaded.content_hash.unwrap();
        assert_ne!(reloaded_hash, content_hash);
        let saved = write_linked_artifact_file_in_db(
            &pool, linked.id, "Merged text cites @2024source..\r\n".into(), reloaded_hash,
        )
        .await
        .unwrap();
        let WriteLinkedArtifactFileResult::Saved { content_hash } = saved else {
            panic!("Expected the reloaded file to save");
        };

        let latex = dir.path().join("draft.tex");
        std::fs::write(&latex, r"External manuscript cites \cite{jones2025two}.").unwrap();
        create_artifact_in_db(
            &pool,
            CreateProjectArtifactInput {
                collection_id: project_id,
                kind: "draft".into(),
                title: "Linked LaTeX".into(),
                content_md: None,
                linked_file_path: Some(latex.to_str().unwrap().into()),
                include_in_ai_context: None,
            },
        )
        .await
        .unwrap();
        let export = export_project_bibtex_in_db(&pool, project_id, true).await.unwrap();
        assert_eq!(export.entry_count, 2);
        assert!(export.bibtex.contains("{2024source.,"));
        assert!(export.bibtex.contains("{jones2025two,"));
        assert!(!export.bibtex.contains("unused2026"));

        std::fs::remove_file(&path).unwrap();
        let stale = write_linked_artifact_file_in_db(
            &pool, linked.id, "Recreated draft".into(), content_hash,
        )
        .await
        .unwrap();
        assert!(matches!(stale, WriteLinkedArtifactFileResult::Conflict));
        assert!(!path.exists());
    }
}
