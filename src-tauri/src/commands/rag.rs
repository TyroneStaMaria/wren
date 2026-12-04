//! Tauri commands for the RAG system.
//!
//! Local vector indexing and retrieval.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::rag::embeddings;
use crate::rag::retrieval::{LibrarySearch, search_library};
use crate::search::searcher::FullSearchResult;
use crate::state::AppState;

// ── Types ────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagSearchResult {
    pub chunk_id: String,
    pub document_id: String,
    pub filename: String,
    pub chunk_index: usize,
    pub page_number: Option<usize>,
    pub section_name: Option<String>,
    pub content: String,
    pub relevance_score: f32,
    pub level: usize,
    pub entry_id: Option<i64>,
    pub entry_title: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RagSearchResponse {
    Semantic {
        results: Vec<RagSearchResult>,
        query_time_ms: u64,
    },
    FullText {
        reason: &'static str,
        results: Vec<FullSearchResult>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagStatus {
    pub entries_indexed: i64,
    pub total_parseable: i64,
    pub total_chunks: i64,
    pub semantic_available: bool,
}

/// Search the local index using vector similarity.
#[tauri::command]
pub async fn rag_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<RagSearchResponse, String> {
    let start = std::time::Instant::now();
    let limit = limit.unwrap_or(10).min(50);
    let db = &state.db;

    let lib_path = state.library_path.read().await;
    let results = match search_library(&lib_path, &state.search_index, &query, limit).await? {
        LibrarySearch::Semantic(results) => results,
        LibrarySearch::FullText { reason, results } => {
            return Ok(RagSearchResponse::FullText { reason, results });
        }
    };

    let mut out = Vec::with_capacity(results.len());
    for r in results {
        let entry_info: Option<(i64, Option<String>)> = sqlx::query_as(
            "SELECT e.id, e.title FROM entries e \
             JOIN attachments a ON a.entry_id = e.id \
             WHERE a.id = ? AND e.is_deleted = 0 LIMIT 1",
        )
        .bind(r.document_id.parse::<i64>().unwrap_or(-1))
        .fetch_optional(db)
        .await
        .ok()
        .flatten();

        let Some((entry_id, entry_title)) = entry_info else {
            continue;
        };
        out.push(RagSearchResult {
            chunk_id: r.chunk_id,
            document_id: r.document_id,
            filename: r.filename,
            chunk_index: r.chunk_index,
            page_number: r.page_number,
            section_name: r.section_name,
            content: r.content,
            relevance_score: r.relevance_score,
            level: r.level,
            entry_id: Some(entry_id),
            entry_title,
        });
    }

    Ok(RagSearchResponse::Semantic {
        results: out,
        query_time_ms: start.elapsed().as_millis() as u64,
    })
}

/// Get RAG indexing status.
#[tauri::command]
pub async fn rag_status(state: State<'_, AppState>) -> Result<RagStatus, String> {
    let db = &state.db;

    let entries_indexed: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM entries WHERE rag_indexed = 1 AND is_deleted = 0")
            .fetch_one(db)
            .await
            .unwrap_or(0);

    let total_parseable: i64 = sqlx::query_scalar(
        "SELECT COUNT(DISTINCT a.entry_id) FROM attachments a JOIN entries e ON a.entry_id = e.id WHERE a.markdown_path IS NOT NULL AND e.is_deleted = 0",
    )
    .fetch_one(db)
    .await
    .unwrap_or(0);

    let total_chunks = 0i64;

    Ok(RagStatus {
        entries_indexed,
        total_parseable,
        total_chunks,
        semantic_available: embeddings::check_available().await.is_ok(),
    })
}

/// Index a single entry into the RAG vector store (via job queue).
#[tauri::command]
pub async fn rag_index_entry(state: State<'_, AppState>, entry_id: i64) -> Result<String, String> {
    embeddings::check_available().await?;
    let title: String = sqlx::query_scalar("SELECT title FROM entries WHERE id = ?")
        .bind(entry_id)
        .fetch_optional(&state.db)
        .await
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|| format!("Entry {}", entry_id));

    let short_title = if title.len() > 50 {
        format!("{}...", title.chars().take(47).collect::<String>())
    } else {
        title.clone()
    };

    state
        .job_queue
        .enqueue(
            crate::jobs::types::JobType::RagIndex,
            Some(format!("Semantic Index: {}", short_title)),
            serde_json::json!({ "entryId": entry_id }),
            0,
        )
        .await
        .map_err(|e| format!("Failed to enqueue RAG index job: {}", e))?;

    Ok(format!("Queued semantic indexing for {}", title))
}

/// Enqueue one RAG index job per unindexed entry.
#[tauri::command]
pub async fn rag_index_all(state: State<'_, AppState>) -> Result<String, String> {
    let db = &state.db;

    let entries: Vec<(i64, Option<String>)> = sqlx::query_as(
        r#"SELECT DISTINCT a.entry_id, e.title
           FROM attachments a
           JOIN entries e ON e.id = a.entry_id
           WHERE a.markdown_path IS NOT NULL
             AND e.is_deleted = 0
             AND (e.rag_indexed IS NULL OR e.rag_indexed = 0)"#,
    )
    .fetch_all(db)
    .await
    .map_err(|e| e.to_string())?;

    let count = entries.len();
    if count > 0 {
        embeddings::check_available().await?;
    }
    for (entry_id, title) in &entries {
        let title = title.as_deref().unwrap_or("Untitled");
        let payload = serde_json::json!({ "entryId": entry_id });
        state
            .job_queue
            .enqueue(
                crate::jobs::types::JobType::RagIndex,
                Some(format!("Semantic Index: {}", title)),
                payload,
                0,
            )
            .await
            .map_err(|error| error.to_string())?;
    }

    Ok(format!("Enqueued {} entries for semantic indexing", count))
}

/// Rebuild the entire RAG index (drop and re-create).
#[tauri::command]
pub async fn rag_rebuild(state: State<'_, AppState>) -> Result<(), String> {
    embeddings::check_available().await?;
    let lib_path = state.library_path.write().await;
    let lance_path = embeddings::index_path(&lib_path);

    // Drop the vector store
    if lance_path.exists() {
        std::fs::remove_dir_all(&lance_path)
            .map_err(|e| format!("Failed to delete RAG vectors: {}", e))?;
    }

    // Reset rag_indexed flags
    sqlx::query("UPDATE entries SET rag_indexed = 0, rag_indexed_at = NULL")
        .execute(&state.db)
        .await
        .map_err(|e| format!("Failed to reset RAG index flags: {}", e))?;

    tracing::info!("RAG index rebuilt (dropped and reset)");
    Ok(())
}
