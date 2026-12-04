use std::collections::HashMap;
use std::path::PathBuf;

use serde::Serialize;
use sqlx::SqlitePool;
use tauri::State;
use tokio::sync::RwLock;

use crate::commands::entries::{insert_new_entry, refresh_new_entry};
use crate::connector::capture::{
    build_entry_fields, normalize_arxiv_id, normalize_doi, parse_creator_input,
};
use crate::db::models::{CreateEntryInput, Entry};
use crate::jobs::queue::JobQueue;
use crate::pdf::metadata::extract_arxiv_id_from_text;
use crate::pdf::references::{
    EntryReference, PageTextInput, enrich_entry_reference, extract_and_store_references,
    get_entry_reference_by_id, list_entry_references, match_references_to_library,
};
use crate::search::SearchIndex;
use crate::search::indexer::EntryMetadata;
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReferenceResult {
    pub entry: Entry,
    pub reference: EntryReference,
    pub already_saved: bool,
    pub pdf_attached: bool,
    pub warning: Option<String>,
}

/// Get all extracted references for an entry (re-checks local library matches).
#[tauri::command]
pub async fn get_entry_references(
    state: State<'_, AppState>,
    entry_id: i64,
) -> Result<Vec<EntryReference>, String> {
    match_references_to_library(&state.db, entry_id)
        .await
        .map_err(|e| e.to_string())?;
    list_entry_references(&state.db, entry_id)
        .await
        .map_err(|e| e.to_string())
}

/// Extract (or re-extract) references from an entry's PDF markdown, provided PDF.js page texts,
/// or fallback PDF text extraction, and match them against the local library.
#[tauri::command]
pub async fn extract_entry_references(
    state: State<'_, AppState>,
    entry_id: i64,
    pages: Option<Vec<PageTextInput>>,
    force: Option<bool>,
) -> Result<Vec<EntryReference>, String> {
    let lib_path = state.library_path.read().await.clone();
    extract_and_store_references(
        &state.db,
        &lib_path,
        entry_id,
        pages,
        force.unwrap_or(false),
    )
    .await
    .map_err(|e| e.to_string())
}

/// Lazily enrich a single reference via OpenAlex + Crossref and cache in SQLite.
#[tauri::command]
pub async fn enrich_reference(
    state: State<'_, AppState>,
    reference_id: i64,
) -> Result<EntryReference, String> {
    enrich_entry_reference(&state.db, reference_id)
        .await
        .map_err(|e| e.to_string())
}

/// One-click import of an external reference into the local Wren library,
/// optionally assigning it to a project/collection.
#[tauri::command]
pub async fn import_reference_to_library(
    state: State<'_, AppState>,
    reference_id: i64,
    collection_id: Option<i64>,
) -> Result<ImportReferenceResult, String> {
    let (entry_id, already_saved, pdf_attached, warning, updated_ref) =
        import_reference_inner(
            &state.db,
            &state.library_path,
            &state.search_index,
            Some(&state.job_queue),
            reference_id,
            collection_id,
        )
        .await?;

    let entry = super::entries::get_entry(state, entry_id, None).await?;
    Ok(ImportReferenceResult {
        entry,
        reference: updated_ref,
        already_saved,
        pdf_attached,
        warning,
    })
}

pub(crate) async fn import_reference_inner(
    db: &SqlitePool,
    library_path: &RwLock<PathBuf>,
    search_index: &SearchIndex,
    job_queue: Option<&JobQueue>,
    reference_id: i64,
    collection_id: Option<i64>,
) -> Result<(i64, bool, bool, Option<String>, EntryReference), String> {
    let reference = get_entry_reference_by_id(db, reference_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Reference not found".to_string())?;

    // If already matched to an existing library entry, ensure collection membership if requested
    if let Some(existing_id) = reference.matched_entry_id {
        if let Some(cid) = collection_id {
            let _ = sqlx::query(
                "INSERT OR IGNORE INTO collection_entries (collection_id, entry_id) VALUES (?, ?)",
            )
            .bind(cid)
            .bind(existing_id)
            .execute(db)
            .await;
        }
        let refreshed = get_entry_reference_by_id(db, reference_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Reference not found".to_string())?;
        return Ok((existing_id, true, false, None, refreshed));
    }

    // Prefer canonical identifier ingest (DOI or arXiv) when available
    let identifier = reference
        .doi
        .as_deref()
        .and_then(|d| normalize_doi(d).ok())
        .or_else(|| {
            extract_arxiv_id_from_text(&reference.raw_text)
                .and_then(|id| normalize_arxiv_id(&id))
                .map(|id| format!("arXiv:{id}"))
        });

    if let Some(id_str) = identifier {
        match super::identifier::import_identifier_records(
            db,
            library_path,
            search_index,
            job_queue,
            &id_str,
            collection_id,
        )
        .await
        {
            Ok((saved, _)) => {
                sqlx::query("UPDATE entry_references SET matched_entry_id = ? WHERE id = ?")
                    .bind(saved.entry_id)
                    .bind(reference_id)
                    .execute(db)
                    .await
                    .map_err(|e| e.to_string())?;
                let _ = match_references_to_library(db, reference.entry_id).await;
                let updated = get_entry_reference_by_id(db, reference_id)
                    .await
                    .map_err(|e| e.to_string())?
                    .ok_or_else(|| "Reference not found".to_string())?;
                return Ok((
                    saved.entry_id,
                    saved.already_saved,
                    saved.attachment_id.is_some(),
                    saved.warning,
                    updated,
                ));
            }
            Err(err) => {
                tracing::warn!(
                    "Identifier import failed for reference {} ({}), falling back to local metadata: {}",
                    reference_id,
                    id_str,
                    err
                );
            }
        }
    }

    // Fallback: create entry directly from parsed/enriched reference metadata
    let title = reference
        .title
        .clone()
        .filter(|t| !t.trim().is_empty())
        .unwrap_or_else(|| {
            let trimmed = reference.raw_text.trim();
            if trimmed.len() > 140 {
                format!("{}…", &trimmed[..140])
            } else {
                trimmed.to_string()
            }
        });

    let fields: HashMap<String, String> = build_entry_fields(
        reference.doi.as_deref(),
        extract_arxiv_id_from_text(&reference.raw_text).as_deref(),
        reference.abstract_text.as_deref(),
        reference.venue.as_deref(),
        None,
        None,
        None,
    );

    let creators = if reference.authors.is_empty() {
        None
    } else {
        Some(
            reference
                .authors
                .iter()
                .map(|a| parse_creator_input(a))
                .collect(),
        )
    };

    let input = CreateEntryInput {
        item_type: "journalArticle".to_string(),
        title: title.clone(),
        date: reference.year.map(|y| y.to_string()),
        url: reference.pdf_url.clone().or_else(|| {
            reference
                .doi
                .as_deref()
                .map(|d| format!("https://doi.org/{d}"))
        }),
        creators,
        fields: if fields.is_empty() { None } else { Some(fields) },
    };

    let mut tx = db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| e.to_string())?;
    let (new_entry_id, new_entry_key) = insert_new_entry(&mut tx, &input, None)
        .await
        .map_err(|e| e.to_string())?;

    if let Some(cid) = collection_id {
        sqlx::query(
            "INSERT OR IGNORE INTO collection_entries (collection_id, entry_id) VALUES (?, ?)",
        )
        .bind(cid)
        .bind(new_entry_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    }

    sqlx::query("UPDATE entry_references SET matched_entry_id = ? WHERE id = ?")
        .bind(new_entry_id)
        .bind(reference_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;

    tx.commit().await.map_err(|e| e.to_string())?;

    let lib_path = library_path.read().await;
    refresh_new_entry(db, &lib_path, new_entry_id).await;
    drop(lib_path);

    let metadata = EntryMetadata {
        entry_id: new_entry_id,
        entry_key: new_entry_key,
        title: Some(title),
        creators: if reference.authors.is_empty() {
            None
        } else {
            Some(reference.authors.join("; "))
        },
        abstract_text: reference.abstract_text.clone(),
        item_type: "journalArticle".to_string(),
    };
    let _ = search_index.index_entry_metadata(&metadata).await;
    let _ = search_index.commit().await;

    let _ = match_references_to_library(db, reference.entry_id).await;
    let updated = get_entry_reference_by_id(db, reference_id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Reference not found".to_string())?;

    Ok((new_entry_id, false, false, None, updated))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::references::{PageTextInput, extract_and_store_references};

    #[tokio::test]
    async fn imports_external_reference_and_updates_library_match() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let db = crate::db::connection::create_pool(&dir.path().join("wren.db")).await?;
        crate::db::migrations::run_migrations(&db).await?;
        let search_index = SearchIndex::open_or_create(&dir.path().join("search_index"))?;
        let library_path = RwLock::new(dir.path().to_path_buf());

        let collection_id: i64 = sqlx::query_scalar(
            "INSERT INTO collections (key, name) VALUES ('proj-1', 'CHI 2026') RETURNING id",
        )
        .fetch_one(&db)
        .await?;

        let source_id: i64 = sqlx::query_scalar(
            "INSERT INTO entries (key, item_type_id, title, date)
             SELECT 'source-1', id, 'Source Paper', '2025' FROM item_types WHERE name = 'journalArticle'
             RETURNING id",
        )
        .fetch_one(&db)
        .await?;

        let pages = vec![PageTextInput {
            page_number: 9,
            text: "References\n\n[1] Alice Researcher, Bob Scholar. \"Interactive Citation Graphs in PDF Readers.\" Proceedings of CHI, 2024.\n".into(),
        }];

        let refs = extract_and_store_references(&db, dir.path(), source_id, Some(pages), true).await?;
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].matched_entry_id, None);

        let (new_entry_id, already_saved, _, _, updated_ref) = import_reference_inner(
            &db,
            &library_path,
            &search_index,
            None,
            refs[0].id,
            Some(collection_id),
        )
        .await
        .map_err(anyhow::Error::msg)?;

        assert!(!already_saved);
        assert_eq!(updated_ref.matched_entry_id, Some(new_entry_id));
        assert!(updated_ref.matched_entry_citekey.is_some());

        // Verify collection membership persisted
        let in_collection: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM collection_entries WHERE entry_id = ? AND collection_id = ?",
        )
        .bind(new_entry_id)
        .bind(collection_id)
        .fetch_one(&db)
        .await?;
        assert_eq!(in_collection, 1);

        Ok(())
    }
}
