use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::Emitter;
use url::Url;
use uuid::Uuid;

use super::ConnectorState;
use crate::commands::entries::{insert_new_entry, refresh_new_entry};
use crate::commands::import::{CslJsonDate, CslJsonItem};
use crate::db::models::{CreateEntryInput, Creator, CreatorInput};
use crate::pdf::metadata::{
    ParsedPdfMetadata, clean_pdf_title, extract_arxiv_id_from_text, extract_doi_from_text,
    is_valid_pdf, parse_pdf_date, parse_pdf_metadata, unescape_xml,
};
use crate::search::indexer::EntryMetadata;
use crate::sync::writer::sync_entry_json;

type ApiError = (StatusCode, Json<Value>);

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum CaptureKind {
    Paper,
    Webpage,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    kind: CaptureKind,
    title: String,
    url: String,
    #[serde(flatten)]
    citation: Citation,
    collection_id: Option<i64>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CapturePdfHeader {
    title: Option<String>,
    title_edited: Option<bool>,
    url: Option<String>,
    pdf_url: Option<String>,
    filename: Option<String>,
    collection_id: Option<i64>,
    skip_remote_lookup: Option<bool>,
    #[serde(flatten)]
    citation: Citation,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePdfFileRequest {
    file_path: String,
    #[serde(flatten)]
    capture: CapturePdfHeader,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsePdfFileRequest {
    file_path: String,
    source_url: Option<String>,
}

#[derive(Default, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Citation {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) authors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) doi: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) arxiv_id: Option<String>,
    #[serde(rename = "abstract", skip_serializing_if = "Option::is_none")]
    pub(crate) abstract_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) publication_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) volume: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) issue: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) pages: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    key: String,
    title: String,
    already_saved: bool,
    pdf_attached: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_already_saved: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attachment_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page_count: Option<i32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataRequest {
    doi: Option<String>,
    arxiv_id: Option<String>,
    url: Option<String>,
}

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataResult {
    #[serde(skip)]
    pub(crate) item_type: Option<&'static str>,
    #[serde(skip)]
    pub(crate) extra_fields: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) title: Option<String>,
    #[serde(flatten)]
    pub(crate) citation: Citation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) pdf_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) page_count: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) source: Option<String>,
}

#[derive(Deserialize)]
pub struct DoiRequest {
    doi: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DoiResult {
    title: Option<String>,
    #[serde(flatten)]
    citation: Citation,
    #[serde(skip_serializing_if = "Option::is_none")]
    pdf_url: Option<String>,
}

/// POST /api/v1/captures — save a web reference (link + citation metadata).
pub async fn save(
    State(state): State<Arc<ConnectorState>>,
    Json(request): Json<CaptureRequest>,
) -> Result<(StatusCode, Json<CaptureResult>), ApiError> {
    let title = request.title.trim().to_owned();
    if title.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "Enter a title."));
    }
    let url = web_url(&request.url)
        .ok_or_else(|| api_error(StatusCode::BAD_REQUEST, "Use an HTTP or HTTPS page."))?;
    let doi = request
        .citation
        .doi
        .as_deref()
        .map(normalize_doi)
        .transpose()
        .map_err(|()| api_error(StatusCode::BAD_REQUEST, "Use a valid DOI."))?;
    let arxiv_id = request
        .citation
        .arxiv_id
        .as_deref()
        .and_then(normalize_arxiv_id)
        .or_else(|| extract_arxiv_id_from_text(url.as_str()));
    let item_type = match request.kind {
        CaptureKind::Paper if is_preprint_source(&url, arxiv_id.as_deref()) => "preprint",
        CaptureKind::Paper => "journalArticle",
        CaptureKind::Webpage => "webpage",
    };
    let Citation {
        authors,
        date,
        abstract_text,
        publication_title,
        volume,
        issue,
        pages,
        ..
    } = request.citation;

    let mut tx = state
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(save_error)?;

    let existing = find_existing_entry(&mut tx, url.as_str(), request.url.trim(), doi.as_deref())
        .await
        .map_err(save_error)?;

    let already_saved = existing.is_some();
    let authors: Vec<String> = authors
        .into_iter()
        .filter_map(|name| nonempty(&name))
        .collect();
    let (entry_id, key, title) = match existing {
        Some(entry) => entry,
        None => {
            let fields = build_entry_fields(
                doi.as_deref(),
                arxiv_id.as_deref(),
                abstract_text.as_deref(),
                publication_title.as_deref(),
                volume.as_deref(),
                issue.as_deref(),
                pages.as_deref(),
            );
            let input = CreateEntryInput {
                item_type: item_type.into(),
                title: title.clone(),
                date: date.as_deref().and_then(nonempty),
                url: Some(url.into()),
                creators: Some(authors.iter().map(|name| parse_creator_input(name)).collect()),
                fields: Some(fields),
            };
            let (id, key) = insert_new_entry(&mut tx, &input, None)
                .await
                .map_err(save_error)?;
            sqlx::query("UPDATE entries SET access_date = datetime('now') WHERE id = ?")
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(save_error)?;
            (id, key, title)
        }
    };

    let collection_changed = attach_to_collection(&mut tx, entry_id, request.collection_id).await?;
    tx.commit().await.map_err(save_error)?;

    if !already_saved {
        let library_path = state.library_path.read().await;
        refresh_new_entry(&state.db, &library_path, entry_id).await;
        index_capture(
            &state,
            entry_id,
            &key,
            &title,
            item_type,
            authors,
            abstract_text,
        )
        .await;
    } else if collection_changed {
        let library_path = state.library_path.read().await;
        sync_entry_json(&state.db, &library_path, entry_id).await;
    }
    if !already_saved || collection_changed {
        let _ = state.app_handle.emit(
            "connector:item-saved",
            json!({ "id": entry_id, "key": &key, "title": &title, "itemType": item_type }),
        );
    }
    let status = if already_saved {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        status,
        Json(CaptureResult {
            key,
            title,
            already_saved,
            pdf_attached: false,
            pdf_already_saved: None,
            attachment_key: None,
            page_count: None,
        }),
    ))
}

/// POST /api/v1/parse-pdf — extract bibliographic metadata directly from uploaded PDF bytes
/// (Info dict, XMP, first-page text, DOI/arXiv detection, and online registry enrichment).
pub async fn parse_pdf(headers: HeaderMap, body: Bytes) -> Result<Json<MetadataResult>, ApiError> {
    if body.is_empty() || !is_valid_pdf(&body) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Upload a valid PDF file.",
        ));
    }

    let source_url = headers
        .get("x-wren-source-url")
        .and_then(|v| v.to_str().ok())
        .and_then(web_url);

    parse_pdf_bytes(body, source_url).await.map(Json)
}

/// POST /api/v1/parse-pdf-file — parse metadata from a locally downloaded PDF file path.
pub async fn parse_pdf_file(
    Json(request): Json<ParsePdfFileRequest>,
) -> Result<Json<MetadataResult>, ApiError> {
    let (bytes, _) = read_validated_local_pdf(&request.file_path).await?;
    let source_url = request.source_url.as_deref().and_then(web_url);
    parse_pdf_bytes(bytes, source_url).await.map(Json)
}

async fn parse_pdf_bytes(body: Bytes, source_url: Option<Url>) -> Result<MetadataResult, ApiError> {
    let pdf_bytes = body.to_vec();
    let pdf_meta = tokio::task::spawn_blocking(move || parse_pdf_metadata(&pdf_bytes))
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "PDF parsing failed."))?
        .map_err(|e| {
            tracing::warn!(%e, "Failed to parse uploaded PDF");
            api_error(StatusCode::BAD_REQUEST, "Could not read this PDF file.")
        })?;

    let doi = pdf_meta
        .doi
        .as_deref()
        .and_then(|d| normalize_doi(d).ok())
        .or_else(|| {
            source_url
                .as_ref()
                .and_then(|u| extract_doi_from_text(u.as_str()))
                .and_then(|d| normalize_doi(&d).ok())
        });
    let arxiv_id = pdf_meta
        .arxiv_id
        .as_deref()
        .and_then(normalize_arxiv_id)
        .or_else(|| {
            source_url
                .as_ref()
                .and_then(|u| extract_arxiv_id_from_text(u.as_str()))
        })
        .or_else(|| doi.as_deref().and_then(extract_arxiv_id_from_text));

    let remote = resolve_best_metadata(doi.as_deref(), arxiv_id.as_deref()).await;
    Ok(merge_pdf_and_remote(pdf_meta, remote, doi, arxiv_id))
}

/// POST /api/v1/captures/pdf — save a PDF file and automatically parse & store paper metadata.
///
/// Accepts raw `application/pdf` bytes in the body and optional ASCII-escaped JSON metadata
/// in the `X-Wren-Capture` header.
pub async fn save_pdf(
    State(state): State<Arc<ConnectorState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<CaptureResult>), ApiError> {
    if body.is_empty() || !is_valid_pdf(&body) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Upload a valid PDF file.",
        ));
    }

    let meta_header = match headers.get("x-wren-capture") {
        Some(value) => {
            let text = value.to_str().map_err(|_| {
                api_error(StatusCode::BAD_REQUEST, "Invalid X-Wren-Capture header.")
            })?;
            serde_json::from_str::<CapturePdfHeader>(text).map_err(|e| {
                tracing::debug!(%e, "Failed to decode X-Wren-Capture header");
                api_error(StatusCode::BAD_REQUEST, "Invalid capture metadata header.")
            })?
        }
        None => CapturePdfHeader::default(),
    };

    save_pdf_bytes(&state, body, meta_header).await
}

/// POST /api/v1/captures/pdf-file — import a locally downloaded PDF file (e.g. from Chrome's
/// download manager) and automatically parse & store paper metadata.
pub async fn save_pdf_file(
    State(state): State<Arc<ConnectorState>>,
    Json(mut request): Json<CapturePdfFileRequest>,
) -> Result<(StatusCode, Json<CaptureResult>), ApiError> {
    let (bytes, local_filename) = read_validated_local_pdf(&request.file_path).await?;
    if request.capture.filename.is_none() {
        request.capture.filename = local_filename;
    }
    save_pdf_bytes(&state, bytes, request.capture).await
}

async fn read_validated_local_pdf(raw_path: &str) -> Result<(Bytes, Option<String>), ApiError> {
    const MAX_PDF_SIZE: u64 = 500 * 1024 * 1024;
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Provide a downloaded PDF file path.",
        ));
    }
    let canonical = tokio::fs::canonicalize(trimmed).await.map_err(|_| {
        api_error(
            StatusCode::BAD_REQUEST,
            "Downloaded PDF file was not found.",
        )
    })?;
    if !is_allowed_local_pdf_path(&canonical) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "PDF file must be inside your home folder.",
        ));
    }
    let meta = tokio::fs::metadata(&canonical).await.map_err(|_| {
        api_error(
            StatusCode::BAD_REQUEST,
            "Could not read downloaded PDF file.",
        )
    })?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_PDF_SIZE {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Downloaded file is empty or too large.",
        ));
    }
    let bytes = tokio::fs::read(&canonical).await.map_err(|_| {
        api_error(
            StatusCode::BAD_REQUEST,
            "Could not read downloaded PDF file.",
        )
    })?;
    if !is_valid_pdf(&bytes) {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Downloaded file is not a valid PDF. Click the viewer's Download button or use Attach PDF.",
        ));
    }
    let filename = canonical
        .file_name()
        .map(|n| n.to_string_lossy().to_string());
    Ok((Bytes::from(bytes), filename))
}

fn is_allowed_local_pdf_path(canonical: &std::path::Path) -> bool {
    let Some(base_dirs) = directories::BaseDirs::new() else {
        return false;
    };
    let home = std::fs::canonicalize(base_dirs.home_dir())
        .unwrap_or_else(|_| base_dirs.home_dir().to_path_buf());
    let Ok(rel) = canonical.strip_prefix(&home) else {
        return false;
    };
    // Reject hidden directories/files (e.g., ~/.ssh, ~/.gnupg, ~/.aws)
    !rel.components().any(|comp| {
        comp.as_os_str()
            .to_str()
            .is_some_and(|s| s.starts_with('.'))
    })
}

async fn save_pdf_bytes(
    state: &ConnectorState,
    body: Bytes,
    meta_header: CapturePdfHeader,
) -> Result<(StatusCode, Json<CaptureResult>), ApiError> {

    let page_url = meta_header.url.as_deref().and_then(web_url);
    let pdf_url = meta_header
        .pdf_url
        .as_deref()
        .and_then(web_url)
        .or_else(|| page_url.clone());

    // Hash PDF bytes for exact duplicate detection
    let file_hash = hex::encode(Sha256::digest(&body));
    let file_size = body.len() as i64;

    // Fast path: check if this exact PDF already exists in Wren
    {
        let mut tx = state
            .db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(save_error)?;
        let existing_pdf: Option<(i64, String, String, String, Option<i32>)> = sqlx::query_as(
            "SELECT e.id, e.key, e.title, a.key, a.page_count
             FROM attachments a
             JOIN entries e ON e.id = a.entry_id
             WHERE a.file_hash = ? AND e.is_deleted = 0
             ORDER BY a.id LIMIT 1",
        )
        .bind(&file_hash)
        .fetch_optional(&mut *tx)
        .await
        .map_err(save_error)?;

        if let Some((entry_id, entry_key, entry_title, att_key, page_count)) = existing_pdf {
            let collection_changed =
                attach_to_collection(&mut tx, entry_id, meta_header.collection_id).await?;
            tx.commit().await.map_err(save_error)?;
            if collection_changed {
                let library_path = state.library_path.read().await;
                sync_entry_json(&state.db, &library_path, entry_id).await;
                let _ = state.app_handle.emit(
                    "connector:item-saved",
                    json!({ "id": entry_id, "key": &entry_key, "title": &entry_title }),
                );
            }
            return Ok((
                StatusCode::OK,
                Json(CaptureResult {
                    key: entry_key,
                    title: entry_title,
                    already_saved: true,
                    pdf_attached: true,
                    pdf_already_saved: Some(true),
                    attachment_key: Some(att_key),
                    page_count,
                }),
            ));
        }
    }

    // Parse embedded PDF metadata + first-pages text
    let pdf_bytes_for_parse = body.to_vec();
    let pdf_meta = tokio::task::spawn_blocking(move || parse_pdf_metadata(&pdf_bytes_for_parse))
        .await
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "PDF parsing failed."))?
        .map_err(|e| {
            tracing::warn!(%e, "Failed to parse uploaded PDF");
            api_error(StatusCode::BAD_REQUEST, "Could not read this PDF file.")
        })?;
    let page_count = pdf_meta.page_count;

    // Collect identifiers from header, URL, and PDF itself
    let header_doi = meta_header
        .citation
        .doi
        .as_deref()
        .and_then(|d| normalize_doi(d).ok());
    let pdf_doi = pdf_meta
        .doi
        .as_deref()
        .and_then(|d| normalize_doi(d).ok());
    let url_doi = page_url
        .as_ref()
        .and_then(|u| extract_doi_from_text(u.as_str()))
        .and_then(|d| normalize_doi(&d).ok());
    let initial_doi = header_doi.or(pdf_doi).or(url_doi);

    let initial_arxiv = meta_header
        .citation
        .arxiv_id
        .as_deref()
        .and_then(normalize_arxiv_id)
        .or_else(|| pdf_meta.arxiv_id.as_deref().and_then(normalize_arxiv_id))
        .or_else(|| {
            page_url
                .as_ref()
                .and_then(|u| extract_arxiv_id_from_text(u.as_str()))
        })
        .or_else(|| {
            pdf_url
                .as_ref()
                .and_then(|u| extract_arxiv_id_from_text(u.as_str()))
        })
        .or_else(|| initial_doi.as_deref().and_then(extract_arxiv_id_from_text));

    // Resolve online metadata unless client explicitly opted out and already supplied rich metadata
    let needs_remote = !meta_header.skip_remote_lookup.unwrap_or(false)
        && (initial_doi.is_some() || initial_arxiv.is_some())
        && (meta_header.citation.authors.is_empty()
            || meta_header.citation.date.is_none()
            || meta_header.citation.abstract_text.is_none()
            || meta_header.citation.publication_title.is_none()
            || meta_header.title.as_deref().and_then(clean_pdf_title).is_none());

    let remote = if needs_remote {
        resolve_best_metadata(initial_doi.as_deref(), initial_arxiv.as_deref()).await
    } else {
        None
    };

    let doi = initial_doi.or_else(|| remote.as_ref().and_then(|r| r.citation.doi.clone()));
    let arxiv_id = initial_arxiv
        .or_else(|| remote.as_ref().and_then(|r| r.citation.arxiv_id.clone()))
        .or_else(|| doi.as_deref().and_then(extract_arxiv_id_from_text));

    // Merge title: user's manual edit wins; otherwise prefer authoritative registry > clean header > PDF > fallback
    let fallback_stem = meta_header
        .filename
        .as_deref()
        .and_then(filename_stem)
        .or_else(|| pdf_url.as_ref().and_then(url_filename_stem));
    let raw_header_title = meta_header.title.as_deref().and_then(nonempty);
    let clean_header_title = raw_header_title.as_deref().and_then(clean_pdf_title);
    let remote_title = remote.as_ref().and_then(|r| r.title.clone());

    let title = if meta_header.title_edited.unwrap_or(false) {
        raw_header_title
            .or(remote_title)
            .or(pdf_meta.title.clone())
            .or(fallback_stem.clone())
            .unwrap_or_else(|| "Untitled".to_owned())
    } else {
        remote_title
            .or(clean_header_title)
            .or(pdf_meta.title.clone())
            .or(raw_header_title)
            .or(fallback_stem.clone())
            .unwrap_or_else(|| "Untitled".to_owned())
    };

    // Merge citation fields: remote > header > PDF
    let header_authors: Vec<String> = meta_header
        .citation
        .authors
        .into_iter()
        .filter_map(|a| nonempty(&a))
        .collect();
    let remote_authors = remote
        .as_ref()
        .map(|r| r.citation.authors.clone())
        .unwrap_or_default();
    let authors = if !remote_authors.is_empty() {
        remote_authors
    } else if !header_authors.is_empty() {
        header_authors
    } else {
        pdf_meta.authors
    };

    let date = remote
        .as_ref()
        .and_then(|r| r.citation.date.clone())
        .or_else(|| meta_header.citation.date.as_deref().and_then(nonempty))
        .or(pdf_meta.date);

    let abstract_text = remote
        .as_ref()
        .and_then(|r| r.citation.abstract_text.clone())
        .or_else(|| {
            meta_header
                .citation
                .abstract_text
                .as_deref()
                .and_then(nonempty)
        })
        .or(pdf_meta.abstract_text);

    let publication_title = remote
        .as_ref()
        .and_then(|r| r.citation.publication_title.clone())
        .or_else(|| {
            meta_header
                .citation
                .publication_title
                .as_deref()
                .and_then(nonempty)
        })
        .or(pdf_meta.publication_title);

    let volume = remote
        .as_ref()
        .and_then(|r| r.citation.volume.clone())
        .or_else(|| meta_header.citation.volume.as_deref().and_then(nonempty))
        .or(pdf_meta.volume);

    let issue = remote
        .as_ref()
        .and_then(|r| r.citation.issue.clone())
        .or_else(|| meta_header.citation.issue.as_deref().and_then(nonempty))
        .or(pdf_meta.issue);

    let pages = remote
        .as_ref()
        .and_then(|r| r.citation.pages.clone())
        .or_else(|| meta_header.citation.pages.as_deref().and_then(nonempty))
        .or(pdf_meta.pages);

    let canonical_entry_url = page_url
        .as_ref()
        .map(|u| u.as_str().to_owned())
        .or_else(|| pdf_url.as_ref().map(|u| u.as_str().to_owned()));

    let item_type = if page_url
        .as_ref()
        .or(pdf_url.as_ref())
        .is_some_and(|u| is_preprint_source(u, arxiv_id.as_deref()))
        || arxiv_id.is_some()
    {
        "preprint"
    } else {
        "journalArticle"
    };

    let auto_rename =
        crate::commands::settings::is_setting_enabled(&state.db, "auto_rename_files").await;
    let library_path = state.library_path.read().await.clone();

    let mut tx = state
        .db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(save_error)?;

    let existing = if let Some(ref entry_url) = canonical_entry_url {
        let raw_url = meta_header.url.as_deref().unwrap_or(entry_url).trim();
        find_existing_entry(&mut tx, entry_url, raw_url, doi.as_deref())
            .await
            .map_err(save_error)?
    } else if doi.is_some() {
        find_existing_entry(&mut tx, "", "", doi.as_deref())
            .await
            .map_err(save_error)?
    } else {
        None
    };

    let already_saved = existing.is_some();
    let fields = build_entry_fields(
        doi.as_deref(),
        arxiv_id.as_deref(),
        abstract_text.as_deref(),
        publication_title.as_deref(),
        volume.as_deref(),
        issue.as_deref(),
        pages.as_deref(),
    );
    let creator_inputs: Vec<CreatorInput> = authors.iter().map(|n| parse_creator_input(n)).collect();

    let (entry_id, entry_key, entry_title) = match existing {
        Some((id, key, existing_title)) => {
            // Backfill any missing metadata on the existing entry without overwriting user data
            backfill_existing_entry(
                &mut tx,
                id,
                date.as_deref(),
                &creator_inputs,
                &fields,
            )
            .await
            .map_err(save_error)?;
            (id, key, existing_title)
        }
        None => {
            let input = CreateEntryInput {
                item_type: item_type.into(),
                title: title.clone(),
                date: date.clone(),
                url: canonical_entry_url.clone(),
                creators: Some(creator_inputs.clone()),
                fields: Some(fields),
            };
            let (id, key) = insert_new_entry(&mut tx, &input, None)
                .await
                .map_err(save_error)?;
            sqlx::query("UPDATE entries SET access_date = datetime('now') WHERE id = ?")
                .bind(id)
                .execute(&mut *tx)
                .await
                .map_err(save_error)?;
            (id, key, title.clone())
        }
    };

    // Write the PDF file into the entry directory
    let entry_dir = library_path
        .join("library")
        .join("entries")
        .join(&entry_key);
    std::fs::create_dir_all(&entry_dir).map_err(save_error)?;

    let desired_filename = choose_pdf_filename(
        auto_rename,
        &entry_title,
        &creator_inputs,
        date.as_deref(),
        meta_header.filename.as_deref(),
        pdf_url.as_ref(),
    );
    let file_path = crate::filename::resolve_conflict(&entry_dir, &desired_filename);
    std::fs::write(&file_path, &body).map_err(save_error)?;

    let attachment_title = file_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| entry_title.clone());
    let rel_path = crate::utils::to_relative_path(&library_path, &file_path);
    let attachment_key = Uuid::new_v4().to_string();

    let att_type_id: i64 = sqlx::query_scalar("SELECT id FROM attachment_types WHERE name = 'pdf'")
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| {
            let _ = std::fs::remove_file(&file_path);
            save_error(e)
        })?;

    let attachment_id: i64 = sqlx::query_scalar(
        "INSERT INTO attachments (key, entry_id, attachment_type_id, title, file_path, file_hash, file_size, url, page_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING id",
    )
    .bind(&attachment_key)
    .bind(entry_id)
    .bind(att_type_id)
    .bind(&attachment_title)
    .bind(&rel_path)
    .bind(&file_hash)
    .bind(file_size)
    .bind(pdf_url.as_ref().map(|u| u.as_str()))
    .bind(page_count)
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| {
        let _ = std::fs::remove_file(&file_path);
        save_error(e)
    })?;

    if let Err(err) = attach_to_collection(&mut tx, entry_id, meta_header.collection_id).await {
        let _ = std::fs::remove_file(&file_path);
        return Err(err);
    }

    if let Err(e) = tx.commit().await {
        let _ = std::fs::remove_file(&file_path);
        return Err(save_error(e));
    }

    // Post-commit refresh, search indexing, and OCR/full-text extraction job
    refresh_new_entry(&state.db, &library_path, entry_id).await;
    index_capture(
        state,
        entry_id,
        &entry_key,
        &entry_title,
        item_type,
        authors,
        abstract_text,
    )
    .await;

    let extract_name = file_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("paper.pdf")
        .to_owned();
    if let Err(e) = state
        .job_queue
        .enqueue(
            crate::jobs::types::JobType::OcrExtract,
            Some(format!("Extract: {}", extract_name)),
            json!({ "attachmentId": attachment_id }),
            0,
        )
        .await
    {
        tracing::warn!(%e, attachment_id, "Failed to enqueue OCR job for browser PDF capture");
    }

    let _ = state.app_handle.emit(
        "connector:item-saved",
        json!({
            "id": entry_id,
            "key": &entry_key,
            "title": &entry_title,
            "itemType": item_type,
            "attachmentKey": &attachment_key,
        }),
    );

    let status = if already_saved {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        status,
        Json(CaptureResult {
            key: entry_key,
            title: entry_title,
            already_saved,
            pdf_attached: true,
            pdf_already_saved: Some(false),
            attachment_key: Some(attachment_key),
            page_count: Some(page_count),
        }),
    ))
}

/// POST /api/v1/resolve-metadata — resolve paper metadata & OA PDF URL from DOI, arXiv ID, or URL.
pub async fn resolve_metadata(
    Json(request): Json<MetadataRequest>,
) -> Result<Json<MetadataResult>, ApiError> {
    let url = request.url.as_deref().and_then(web_url);
    let doi = match request.doi.as_deref().and_then(nonempty) {
        Some(raw) => Some(
            normalize_doi(&raw)
                .map_err(|()| api_error(StatusCode::BAD_REQUEST, "Use a valid DOI."))?,
        ),
        None => url
            .as_ref()
            .and_then(|u| extract_doi_from_text(u.as_str()))
            .and_then(|d| normalize_doi(&d).ok()),
    };
    let arxiv_id = request
        .arxiv_id
        .as_deref()
        .and_then(normalize_arxiv_id)
        .or_else(|| {
            url.as_ref()
                .and_then(|u| extract_arxiv_id_from_text(u.as_str()))
        })
        .or_else(|| doi.as_deref().and_then(extract_arxiv_id_from_text));

    if doi.is_none() && arxiv_id.is_none() {
        return Err(api_error(
            StatusCode::BAD_REQUEST,
            "Provide a DOI, arXiv ID, or supported URL.",
        ));
    }

    resolve_best_metadata(doi.as_deref(), arxiv_id.as_deref())
        .await
        .map(Json)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Citation data is unavailable."))
}

/// POST /api/v1/resolve-doi — legacy DOI lookup endpoint (preserved for compatibility).
pub async fn resolve_doi(Json(request): Json<DoiRequest>) -> Result<Json<DoiResult>, ApiError> {
    let doi = normalize_doi(&request.doi)
        .map_err(|()| api_error(StatusCode::BAD_REQUEST, "Use a valid DOI."))?;
    let arxiv_id = extract_arxiv_id_from_text(&doi);
    let resolved = resolve_best_metadata(Some(&doi), arxiv_id.as_deref())
        .await
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "Citation data is unavailable."))?;
    Ok(Json(DoiResult {
        title: resolved.title,
        citation: resolved.citation,
        pdf_url: resolved.pdf_url,
    }))
}

pub(crate) async fn find_existing_entry(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    normalized_url: &str,
    raw_url: &str,
    doi: Option<&str>,
) -> Result<Option<(i64, String, String)>, sqlx::Error> {
    let has_url = !normalized_url.is_empty();
    if !has_url && doi.is_none() {
        return Ok(None);
    }
    sqlx::query_as(
        "SELECT e.id, e.key, e.title FROM entries e
         WHERE e.is_deleted = 0 AND (
           (?4 = 1 AND e.url IN (?1, ?2)) OR (
             ?3 IS NOT NULL AND EXISTS (
               SELECT 1 FROM entry_fields ef JOIN fields f ON f.id = ef.field_id
               WHERE ef.entry_id = e.id AND f.name = 'DOI' AND
               lower(trim(ef.value)) IN (?3, 'doi:' || ?3, 'https://doi.org/' || ?3,
                                        'http://doi.org/' || ?3, 'https://dx.doi.org/' || ?3,
                                        'http://dx.doi.org/' || ?3)
             )
           )
         )
         ORDER BY e.id LIMIT 1",
    )
    .bind(normalized_url)
    .bind(raw_url)
    .bind(doi)
    .bind(i32::from(has_url))
    .fetch_optional(&mut **tx)
    .await
}

async fn attach_to_collection(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    entry_id: i64,
    collection_id: Option<i64>,
) -> Result<bool, ApiError> {
    let Some(collection_id) = collection_id else {
        return Ok(false);
    };
    let result = sqlx::query(
        "INSERT INTO collection_entries (collection_id, entry_id, order_index)
         SELECT id, ?, (
             SELECT COALESCE(MAX(order_index), 0) + 1
             FROM collection_entries WHERE collection_id = collections.id
         )
         FROM collections WHERE id = ?
         ON CONFLICT(collection_id, entry_id) DO NOTHING",
    )
    .bind(entry_id)
    .bind(collection_id)
    .execute(&mut **tx)
    .await
    .map_err(save_error)?;
    if result.rows_affected() == 0 {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM collections WHERE id = ?)")
                .bind(collection_id)
                .fetch_one(&mut **tx)
                .await
                .map_err(save_error)?;
        if !exists {
            return Err(api_error(
                StatusCode::BAD_REQUEST,
                "Select a collection that exists.",
            ));
        }
    }
    Ok(result.rows_affected() > 0)
}

async fn backfill_existing_entry(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    entry_id: i64,
    date: Option<&str>,
    creators: &[CreatorInput],
    fields: &HashMap<String, String>,
) -> Result<(), sqlx::Error> {
    if let Some(date) = date {
        sqlx::query(
            "UPDATE entries SET date = ?, date_modified = datetime('now')
             WHERE id = ? AND (date IS NULL OR trim(date) = '')",
        )
        .bind(date)
        .bind(entry_id)
        .execute(&mut **tx)
        .await?;
    }

    if !creators.is_empty() {
        let existing_creators: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM entry_creators WHERE entry_id = ?")
                .bind(entry_id)
                .fetch_one(&mut **tx)
                .await?;
        if existing_creators == 0 {
            let author_type_id: i64 =
                sqlx::query_scalar("SELECT id FROM creator_types WHERE name = 'author'")
                    .fetch_optional(&mut **tx)
                    .await?
                    .unwrap_or(1);
            for (idx, creator) in creators.iter().enumerate() {
                sqlx::query(
                    "INSERT INTO entry_creators (entry_id, creator_type_id, first_name, last_name, name, sort_order)
                     VALUES (?, ?, ?, ?, ?, ?)",
                )
                .bind(entry_id)
                .bind(author_type_id)
                .bind(&creator.first_name)
                .bind(&creator.last_name)
                .bind(&creator.name)
                .bind(idx as i32)
                .execute(&mut **tx)
                .await?;
            }
        }
    }

    for (field_name, value) in fields {
        if let Some(field_id) =
            sqlx::query_scalar::<_, i64>("SELECT id FROM fields WHERE name = ?")
                .bind(field_name)
                .fetch_optional(&mut **tx)
                .await?
        {
            sqlx::query(
                "INSERT INTO entry_fields (entry_id, field_id, value) VALUES (?, ?, ?)
                 ON CONFLICT(entry_id, field_id) DO NOTHING",
            )
            .bind(entry_id)
            .bind(field_id)
            .bind(value)
            .execute(&mut **tx)
            .await?;
        }
    }

    Ok(())
}

pub(crate) fn build_entry_fields(
    doi: Option<&str>,
    arxiv_id: Option<&str>,
    abstract_text: Option<&str>,
    publication_title: Option<&str>,
    volume: Option<&str>,
    issue: Option<&str>,
    pages: Option<&str>,
) -> HashMap<String, String> {
    let mut pairs: Vec<(&str, Option<&str>)> = vec![
        ("DOI", doi),
        ("abstractNote", abstract_text),
        ("publicationTitle", publication_title),
        ("volume", volume),
        ("issue", issue),
        ("pages", pages),
    ];
    if let Some(id) = arxiv_id {
        pairs.push(("archive", Some("arXiv")));
        pairs.push(("archiveLocation", Some(id)));
    }
    pairs
        .into_iter()
        .filter_map(|(name, value)| Some((name.to_owned(), nonempty(value?)?)))
        .collect()
}

fn choose_pdf_filename(
    auto_rename: bool,
    title: &str,
    creators: &[CreatorInput],
    date: Option<&str>,
    suggested_filename: Option<&str>,
    pdf_url: Option<&Url>,
) -> String {
    if auto_rename {
        let model_creators: Vec<Creator> = creators
            .iter()
            .enumerate()
            .map(|(i, c)| Creator {
                id: None,
                creator_type: c.creator_type.clone(),
                creator_type_display: None,
                first_name: c.first_name.clone(),
                last_name: c.last_name.clone(),
                name: c.name.clone(),
                sort_order: i as i32,
            })
            .collect();
        let year = date.and_then(|d| d.get(..4)).filter(|y| y.bytes().all(|b| b.is_ascii_digit()));
        let generated = crate::filename::generate_filename(title, &model_creators, year, "pdf");
        if !generated.is_empty() {
            return generated;
        }
    }

    let raw_stem = suggested_filename
        .and_then(filename_stem)
        .or_else(|| clean_pdf_title(title))
        .or_else(|| pdf_url.and_then(url_filename_stem))
        .unwrap_or_else(|| "paper".to_owned());
    let sanitized = crate::filename::sanitize_filename(&raw_stem);
    let trimmed: String = sanitized.chars().take(120).collect();
    let trimmed = trimmed.trim().trim_matches('.');
    if trimmed.is_empty() {
        "paper.pdf".to_owned()
    } else {
        format!("{trimmed}.pdf")
    }
}

fn filename_stem(name: &str) -> Option<String> {
    let base = PathBuf::from(name)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())?;
    let stem = base
        .strip_suffix(".pdf")
        .or_else(|| base.strip_suffix(".PDF"))
        .unwrap_or(&base);
    nonempty(stem)
}

fn url_filename_stem(url: &Url) -> Option<String> {
    let last = url.path_segments()?.next_back()?;
    let decoded = percent_decode_lossy(last);
    filename_stem(&decoded)
}

fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Split an author display name into structured `CreatorInput` (`first_name`, `last_name`, or `name`).
pub(crate) fn parse_creator_input(raw: &str) -> CreatorInput {
    let trimmed = raw.trim();
    if let Some((last, first)) = trimmed.split_once(',') {
        let last = last.trim();
        let first = first.trim();
        if !last.is_empty() && !first.is_empty() {
            return CreatorInput {
                creator_type: "author".into(),
                first_name: Some(first.to_owned()),
                last_name: Some(last.to_owned()),
                name: None,
            };
        }
    }
    if let Some((first, last)) = trimmed.rsplit_once(' ') {
        let first = first.trim();
        let last = last.trim();
        if !first.is_empty() && !last.is_empty() {
            return CreatorInput {
                creator_type: "author".into(),
                first_name: Some(first.to_owned()),
                last_name: Some(last.to_owned()),
                name: None,
            };
        }
    }
    CreatorInput {
        creator_type: "author".into(),
        first_name: None,
        last_name: None,
        name: Some(trimmed.to_owned()),
    }
}

fn is_preprint_source(url: &Url, arxiv_id: Option<&str>) -> bool {
    arxiv_id.is_some()
        || matches!(
            url.host_str(),
            Some(
                "arxiv.org"
                    | "www.arxiv.org"
                    | "biorxiv.org"
                    | "www.biorxiv.org"
                    | "medrxiv.org"
                    | "www.medrxiv.org"
            )
        )
}

fn merge_pdf_and_remote(
    pdf_meta: ParsedPdfMetadata,
    remote: Option<MetadataResult>,
    doi: Option<String>,
    arxiv_id: Option<String>,
) -> MetadataResult {
    let source = if let Some(ref r) = remote {
        r.source.clone().or_else(|| Some("registry".to_owned()))
    } else if pdf_meta.title.is_some() || !pdf_meta.authors.is_empty() {
        Some("pdf".to_owned())
    } else {
        None
    };

    let title = remote
        .as_ref()
        .and_then(|r| r.title.clone())
        .or(pdf_meta.title);
    let authors = remote
        .as_ref()
        .map(|r| r.citation.authors.clone())
        .filter(|a| !a.is_empty())
        .unwrap_or(pdf_meta.authors);
    let date = remote
        .as_ref()
        .and_then(|r| r.citation.date.clone())
        .or(pdf_meta.date);
    let abstract_text = remote
        .as_ref()
        .and_then(|r| r.citation.abstract_text.clone())
        .or(pdf_meta.abstract_text);
    let publication_title = remote
        .as_ref()
        .and_then(|r| r.citation.publication_title.clone())
        .or(pdf_meta.publication_title);
    let volume = remote
        .as_ref()
        .and_then(|r| r.citation.volume.clone())
        .or(pdf_meta.volume);
    let issue = remote
        .as_ref()
        .and_then(|r| r.citation.issue.clone())
        .or(pdf_meta.issue);
    let pages = remote
        .as_ref()
        .and_then(|r| r.citation.pages.clone())
        .or(pdf_meta.pages);
    let pdf_url = remote.as_ref().and_then(|r| r.pdf_url.clone());
    let final_doi = doi.or_else(|| remote.as_ref().and_then(|r| r.citation.doi.clone()));
    let final_arxiv = arxiv_id.or_else(|| remote.as_ref().and_then(|r| r.citation.arxiv_id.clone()));

    MetadataResult {
        item_type: None,
        extra_fields: HashMap::new(),
        title,
        citation: Citation {
            authors,
            date,
            doi: final_doi,
            arxiv_id: final_arxiv,
            abstract_text,
            publication_title,
            volume,
            issue,
            pages,
        },
        pdf_url,
        page_count: Some(pdf_meta.page_count),
        source,
    }
}

pub(crate) async fn resolve_best_metadata(
    doi: Option<&str>,
    arxiv_id: Option<&str>,
) -> Option<MetadataResult> {
    // Prefer arXiv API for arXiv preprints (gives clean abstract + PDF URL + journal_ref + DOI)
    let mut arxiv_result = if let Some(id) = arxiv_id {
        fetch_arxiv_metadata(id).await.ok()
    } else {
        None
    };

    let effective_doi = doi
        .filter(|d| !d.starts_with("10.48550/arxiv."))
        .map(ToOwned::to_owned)
        .or_else(|| {
            arxiv_result
                .as_ref()
                .and_then(|r| r.citation.doi.clone())
                .filter(|d| !d.starts_with("10.48550/arxiv."))
        })
        .or_else(|| doi.map(ToOwned::to_owned));

    // Look up DOI via doi.org CSL JSON + OpenAlex (in parallel when applicable)
    let doi_result = if let Some(ref d) = effective_doi {
        if d.starts_with("10.48550/arxiv.") && arxiv_result.is_some() {
            None
        } else {
            fetch_doi_and_openalex(d).await
        }
    } else {
        None
    };

    match (doi_result, arxiv_result.take()) {
        (Some(mut d), Some(a)) => {
            // Merge: prefer published DOI venue/volume/issue/pages, keep arXiv abstract & PDF URL if missing
            d.title = d.title.or(a.title);
            if d.citation.authors.is_empty() {
                d.citation.authors = a.citation.authors;
            }
            d.citation.date = d.citation.date.or(a.citation.date);
            d.citation.doi = d.citation.doi.or(a.citation.doi);
            d.citation.arxiv_id = a.citation.arxiv_id.or(d.citation.arxiv_id);
            d.citation.abstract_text = d.citation.abstract_text.or(a.citation.abstract_text);
            d.citation.publication_title = d
                .citation
                .publication_title
                .or(a.citation.publication_title);
            d.pdf_url = d.pdf_url.or(a.pdf_url);
            Some(d)
        }
        (Some(d), None) => Some(d),
        (None, Some(a)) => Some(a),
        (None, None) => None,
    }
}

async fn fetch_doi_and_openalex(doi: &str) -> Option<MetadataResult> {
    let (csl, openalex) = tokio::join!(fetch_doi_csl(doi), fetch_openalex_by_doi(doi));
    match (csl.ok(), openalex.ok()) {
        (Some(mut primary), Some(oa)) => {
            primary.title = primary.title.or(oa.title);
            if primary.citation.authors.is_empty() {
                primary.citation.authors = oa.citation.authors;
            }
            primary.citation.date = primary.citation.date.or(oa.citation.date);
            primary.citation.abstract_text = primary
                .citation
                .abstract_text
                .or(oa.citation.abstract_text);
            primary.citation.publication_title = primary
                .citation
                .publication_title
                .or(oa.citation.publication_title);
            primary.citation.volume = primary.citation.volume.or(oa.citation.volume);
            primary.citation.issue = primary.citation.issue.or(oa.citation.issue);
            primary.citation.pages = primary.citation.pages.or(oa.citation.pages);
            primary.pdf_url = primary.pdf_url.or(oa.pdf_url);
            Some(primary)
        }
        (Some(primary), None) => Some(primary),
        (None, Some(oa)) => Some(oa),
        (None, None) => None,
    }
}

async fn fetch_doi_csl(doi: &str) -> Result<MetadataResult, ()> {
    let mut url = Url::parse("https://doi.org").expect("static DOI resolver URL");
    url.path_segments_mut()
        .expect("DOI resolver has a host")
        .extend(doi.split('/'));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .user_agent("Wren/0.1 (Academic Reference Manager)")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            let is_registry = url.scheme() == "https"
                && url.port_or_known_default() == Some(443)
                && matches!(
                    url.host_str(),
                    Some(
                        "doi.org" | "api.crossref.org" | "data.crosscite.org" | "api.datacite.org"
                    )
                );
            if is_registry && attempt.previous().len() < 5 {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| ())?;

    let response = client
        .get(url)
        .header("accept", "application/vnd.citationstyles.csl+json")
        .send()
        .await
        .map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }
    let item = response.json::<CslJsonItem>().await.map_err(|_| ())?;
    let item_type = item.item_type.as_deref().map(|kind| {
        crate::commands::import::csl_type_to_item_type_with_item(kind, Some(&item))
    });
    let extra_fields = [
        ("publisher", item.publisher.as_deref()),
        ("ISBN", item.isbn.as_deref()),
        ("ISSN", item.issn.as_deref()),
    ].into_iter().filter_map(|(key, value)| Some((key.into(), nonempty(value?)?))).collect();
    let authors = item
        .author
        .unwrap_or_default()
        .into_iter()
        .filter_map(|author| {
            author.literal.or_else(|| {
                nonempty(
                    &[author.given, author.family]
                        .into_iter()
                        .flatten()
                        .collect::<Vec<_>>()
                        .join(" "),
                )
            })
        })
        .collect();
    let abstract_text = item
        .abstract_text
        .as_deref()
        .map(clean_jats_text)
        .and_then(|s| nonempty(&s));

    Ok(MetadataResult {
        title: item.title.as_deref().map(clean_jats_text).and_then(|s| nonempty(&s)),
        citation: Citation {
            authors,
            date: item.issued.as_ref().and_then(CslJsonDate::display_value),
            doi: Some(doi.to_owned()),
            arxiv_id: extract_arxiv_id_from_text(doi),
            abstract_text,
            publication_title: item.container_title.as_deref().and_then(nonempty),
            volume: item.volume.map(|v| v.to_string()),
            issue: item.issue.map(|v| v.to_string()),
            pages: item.page.as_deref().and_then(nonempty),
        },
        pdf_url: None,
        page_count: None,
        source: Some("doi".to_owned()),
        item_type,
        extra_fields,
    })
}

async fn fetch_openalex_by_doi(doi: &str) -> Result<MetadataResult, ()> {
    let mut url = Url::parse("https://api.openalex.org/works").expect("static OpenAlex URL");
    {
        let mut segs = url.path_segments_mut().expect("OpenAlex has a host");
        segs.push(&format!("https://doi.org/{doi}"));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .user_agent("Wren/0.1 (Academic Reference Manager)")
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| ())?;

    let response = client.get(url).send().await.map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }
    let json: Value = response.json().await.map_err(|_| ())?;

    let title = json
        .get("title")
        .and_then(Value::as_str)
        .map(clean_jats_text)
        .and_then(|s| nonempty(&s));

    let authors: Vec<String> = json
        .get("authorships")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.get("author")
                        .and_then(|a| a.get("display_name"))
                        .and_then(Value::as_str)
                        .and_then(nonempty)
                })
                .collect()
        })
        .unwrap_or_default();

    let date = json
        .get("publication_date")
        .and_then(Value::as_str)
        .and_then(parse_pdf_date)
        .or_else(|| {
            json.get("publication_year")
                .and_then(Value::as_i64)
                .map(|y| y.to_string())
        });

    let publication_title = json
        .pointer("/primary_location/source/display_name")
        .and_then(Value::as_str)
        .and_then(nonempty);

    let biblio = json.get("biblio");
    let volume = biblio
        .and_then(|b| b.get("volume"))
        .and_then(Value::as_str)
        .and_then(nonempty);
    let issue = biblio
        .and_then(|b| b.get("issue"))
        .and_then(Value::as_str)
        .and_then(nonempty);
    let first_page = biblio
        .and_then(|b| b.get("first_page"))
        .and_then(Value::as_str)
        .and_then(nonempty);
    let last_page = biblio
        .and_then(|b| b.get("last_page"))
        .and_then(Value::as_str)
        .and_then(nonempty);
    let pages = match (first_page, last_page) {
        (Some(f), Some(l)) if f != l => Some(format!("{f}–{l}")),
        (Some(f), _) => Some(f),
        (None, Some(l)) => Some(l),
        (None, None) => None,
    };

    let abstract_text = json
        .get("abstract_inverted_index")
        .and_then(reconstruct_openalex_abstract);

    let pdf_url = [
        json.pointer("/best_oa_location/pdf_url"),
        json.pointer("/primary_location/pdf_url"),
        json.pointer("/open_access/oa_url"),
    ]
    .into_iter()
    .flatten()
    .filter_map(Value::as_str)
    .find_map(web_url)
    .map(|u| u.into());

    Ok(MetadataResult {
        title,
        citation: Citation {
            authors,
            date,
            doi: Some(doi.to_owned()),
            arxiv_id: extract_arxiv_id_from_text(doi),
            abstract_text,
            publication_title,
            volume,
            issue,
            pages,
        },
        pdf_url,
        page_count: None,
        source: Some("openalex".to_owned()),
        item_type: None,
        extra_fields: HashMap::new(),
    })
}

fn reconstruct_openalex_abstract(inverted: &Value) -> Option<String> {
    let map = inverted.as_object()?;
    let mut positioned: Vec<(usize, &str)> = Vec::new();
    for (word, indices) in map {
        if let Some(arr) = indices.as_array() {
            for idx in arr {
                if let Some(pos) = idx.as_u64() {
                    positioned.push((pos as usize, word.as_str()));
                }
            }
        }
    }
    if positioned.is_empty() || positioned.len() > 4000 {
        return None;
    }
    positioned.sort_by_key(|(pos, _)| *pos);
    let text = positioned
        .into_iter()
        .map(|(_, w)| w)
        .collect::<Vec<_>>()
        .join(" ");
    nonempty(&clean_jats_text(&text))
}

async fn fetch_arxiv_metadata(arxiv_id: &str) -> Result<MetadataResult, ()> {
    let normalized = normalize_arxiv_id(arxiv_id).ok_or(())?;
    let mut url = Url::parse("https://export.arxiv.org/api/query").expect("static arXiv URL");
    url.query_pairs_mut().append_pair("id_list", &normalized);

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .user_agent("Wren/0.1 (Academic Reference Manager)")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let u = attempt.url();
            let allowed = u.scheme() == "https"
                && matches!(u.host_str(), Some("export.arxiv.org" | "arxiv.org"));
            if allowed && attempt.previous().len() < 3 {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|_| ())?;

    let response = client.get(url).send().await.map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }
    let xml = response.text().await.map_err(|_| ())?;
    parse_arxiv_atom_xml(&xml, &normalized).ok_or(())
}

pub(crate) fn parse_arxiv_atom_xml(xml: &str, arxiv_id: &str) -> Option<MetadataResult> {
    let entry_start = xml.find("<entry>")?;
    let entry_end = xml[entry_start..].find("</entry>")?;
    let entry = &xml[entry_start..entry_start + entry_end];

    let title = extract_xml_tag(entry, "title").map(|t| collapse_whitespace(&t))?;
    // arXiv returns "Error" as title when an ID does not exist
    if title.eq_ignore_ascii_case("error") {
        return None;
    }

    let mut authors = Vec::new();
    let mut rest = entry;
    while let Some(a_start) = rest.find("<author>") {
        let after = &rest[a_start + 8..];
        let Some(a_end) = after.find("</author>") else {
            break;
        };
        if let Some(name) = extract_xml_tag(&after[..a_end], "name") {
            let cleaned = collapse_whitespace(&name);
            if !cleaned.is_empty() {
                authors.push(cleaned);
            }
        }
        rest = &after[a_end + 9..];
    }

    let date = extract_xml_tag(entry, "published").and_then(|d| parse_pdf_date(&d));
    let abstract_text = extract_xml_tag(entry, "summary")
        .map(|s| collapse_whitespace(&s))
        .and_then(|s| nonempty(&s));
    let doi = extract_xml_tag(entry, "arxiv:doi")
        .and_then(|d| normalize_doi(&d).ok())
        .or_else(|| {
            let base_id = arxiv_id
                .rsplit_once('v')
                .filter(|(_, version)| {
                    !version.is_empty() && version.bytes().all(|b| b.is_ascii_digit())
                })
                .map_or(arxiv_id, |(base, _)| base);
            Some(format!("10.48550/arxiv.{}", base_id.to_ascii_lowercase()))
        });
    let publication_title = extract_xml_tag(entry, "arxiv:journal_ref")
        .map(|s| collapse_whitespace(&s))
        .and_then(|s| nonempty(&s))
        .or_else(|| Some("arXiv".to_owned()));

    Some(MetadataResult {
        title: Some(title),
        citation: Citation {
            authors,
            date,
            doi,
            arxiv_id: Some(arxiv_id.to_owned()),
            abstract_text,
            publication_title,
            volume: None,
            issue: None,
            pages: None,
        },
        pdf_url: Some(format!("https://arxiv.org/pdf/{arxiv_id}.pdf")),
        page_count: None,
        source: Some("arxiv".to_owned()),
        item_type: None,
        extra_fields: HashMap::new(),
    })
}

fn extract_xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open_prefix = format!("<{tag}");
    let close = format!("</{tag}>");
    let start = xml.find(&open_prefix)?;
    let after = &xml[start + open_prefix.len()..];
    let next = after.as_bytes().first().copied();
    if !matches!(next, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n')) {
        return None;
    }
    let gt = after.find('>')?;
    let body = &after[gt + 1..];
    let end = body.find(&close)?;
    let raw = &body[..end];
    nonempty(&unescape_xml(raw))
}

/// Strip JATS / XML / HTML tags (common in Crossref abstracts) and normalize whitespace.
pub(crate) fn clean_jats_text(input: &str) -> String {
    let mut stripped = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
                stripped.push(' ');
            }
            '>' => in_tag = false,
            _ if !in_tag => stripped.push(ch),
            _ => {}
        }
    }
    let unescaped = unescape_xml(&stripped);
    let collapsed = collapse_whitespace(&unescaped);
    collapsed
        .strip_prefix("Abstract ")
        .or_else(|| collapsed.strip_prefix("ABSTRACT "))
        .unwrap_or(&collapsed)
        .trim()
        .to_owned()
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

async fn index_capture(
    state: &ConnectorState,
    entry_id: i64,
    key: &str,
    title: &str,
    item_type: &str,
    authors: Vec<String>,
    abstract_text: Option<String>,
) {
    let metadata = EntryMetadata {
        entry_id,
        entry_key: key.to_owned(),
        title: Some(title.to_owned()),
        creators: nonempty(&authors.join("; ")),
        abstract_text,
        item_type: item_type.into(),
    };
    if let Err(error) = state.search_index.index_entry_metadata(&metadata).await {
        tracing::warn!(%error, entry_id, "Failed to index browser capture");
    } else if let Err(error) = state.search_index.commit().await {
        tracing::warn!(%error, entry_id, "Failed to commit browser capture index");
    }
}

fn nonempty(value: &str) -> Option<String> {
    let trimmed = value.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

pub(crate) fn web_url(raw: &str) -> Option<Url> {
    let mut url = Url::parse(raw.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    url.set_fragment(None);
    Some(url)
}

pub(crate) fn normalize_arxiv_id(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let id = raw
        .split_once(':')
        .filter(|(prefix, _)| prefix.eq_ignore_ascii_case("arxiv"))
        .map_or(raw, |(_, id)| id.trim());
    let id = id
        .rsplit_once('.')
        .filter(|(_, extension)| extension.eq_ignore_ascii_case("pdf"))
        .map_or(id, |(stem, _)| stem);
    if id.is_empty() || id.len() > 64 {
        return None;
    }
    let (prefix, number, separator, number_length) =
        if let Some((archive, number)) = id.split_once('/') {
            if archive.is_empty()
                || !archive
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            {
                return None;
            }
            (archive, number, '/', 7..=7)
        } else {
            let (year_month, number) = id.split_once('.')?;
            if year_month.len() != 4 || !year_month.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (year_month, number, '.', 4..=5)
        };
    let (sequence, version) = number
        .split_once(['v', 'V'])
        .map_or((number, None), |(sequence, version)| (sequence, Some(version)));
    if !number_length.contains(&sequence.len()) || !sequence.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if let Some(version) = version {
        if version.is_empty() || !version.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        return Some(format!("{prefix}{separator}{sequence}v{version}"));
    }
    Some(id.to_owned())
}

pub(crate) fn normalize_doi(raw: &str) -> Result<String, ()> {
    let value = raw.trim().to_ascii_lowercase();
    let doi = [
        "https://doi.org/",
        "http://doi.org/",
        "https://dx.doi.org/",
        "http://dx.doi.org/",
        "doi:",
    ]
    .iter()
    .find_map(|prefix| value.strip_prefix(prefix))
    .unwrap_or(&value)
    .trim();
    let (registrant, suffix) = doi.split_once('/').ok_or(())?;
    let registration_code = registrant.strip_prefix("10.").ok_or(())?;
    if registration_code.is_empty()
        || !registration_code
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()))
        || doi.len() > 2048
        || doi.chars().any(|ch| ch.is_whitespace() || ch.is_control())
        || suffix
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(());
    }
    Ok(doi.to_owned())
}

fn api_error(status: StatusCode, error: &'static str) -> ApiError {
    (status, Json(json!({ "error": error })))
}

fn save_error(error: impl std::fmt::Display) -> ApiError {
    tracing::error!(%error, "Failed to save browser capture");
    api_error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Wren could not save this item.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_creator_names() {
        let first_last = parse_creator_input("Ashish Vaswani");
        assert_eq!(first_last.first_name.as_deref(), Some("Ashish"));
        assert_eq!(first_last.last_name.as_deref(), Some("Vaswani"));
        assert_eq!(first_last.name, None);

        let last_first = parse_creator_input("Vaswani, Ashish");
        assert_eq!(last_first.first_name.as_deref(), Some("Ashish"));
        assert_eq!(last_first.last_name.as_deref(), Some("Vaswani"));

        let org = parse_creator_input("OpenAI");
        assert_eq!(org.first_name, None);
        assert_eq!(org.last_name, None);
        assert_eq!(org.name.as_deref(), Some("OpenAI"));
    }

    #[test]
    fn cleans_jats_abstracts() {
        let raw = "<jats:title>Abstract</jats:title><jats:p>We propose <jats:italic>Transformers</jats:italic> &amp; attention.</jats:p>";
        assert_eq!(clean_jats_text(raw), "We propose Transformers & attention.");
    }

    #[test]
    fn parses_arxiv_atom_feed() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <entry>
    <title>Attention Is All
      You Need</title>
    <published>2017-06-12T17:57:34Z</published>
    <summary>  The dominant sequence transduction models are based on complex recurrent networks. </summary>
    <author><name>Ashish Vaswani</name></author>
    <author><name>Noam Shazeer</name></author>
    <arxiv:doi>10.48550/arXiv.1706.03762</arxiv:doi>
    <arxiv:journal_ref>NeurIPS 2017</arxiv:journal_ref>
  </entry>
</feed>"#;
        let parsed = parse_arxiv_atom_xml(xml, "1706.03762").expect("valid arXiv entry");
        assert_eq!(parsed.title.as_deref(), Some("Attention Is All You Need"));
        assert_eq!(
            parsed.citation.authors,
            vec!["Ashish Vaswani", "Noam Shazeer"]
        );
        assert_eq!(parsed.citation.date.as_deref(), Some("2017-06-12"));
        assert_eq!(
            parsed.citation.publication_title.as_deref(),
            Some("NeurIPS 2017")
        );
        assert_eq!(
            parsed.pdf_url.as_deref(),
            Some("https://arxiv.org/pdf/1706.03762.pdf")
        );
    }

    #[test]
    fn validates_arxiv_ids() {
        assert_eq!(normalize_arxiv_id("arXiv:2401.12345v2"), Some("2401.12345v2".to_owned()));
        assert_eq!(normalize_arxiv_id("hep-th/9901001"), Some("hep-th/9901001".to_owned()));
        assert_eq!(normalize_arxiv_id("../etc/passwd"), None);
    }

    #[test]
    fn reconstructs_openalex_abstract() {
        let inverted = json!({
            "Attention": [0],
            "is": [1],
            "all": [2],
            "you": [3],
            "need.": [4]
        });
        assert_eq!(
            reconstruct_openalex_abstract(&inverted).as_deref(),
            Some("Attention is all you need.")
        );
    }

    #[test]
    fn validates_local_pdf_paths() {
        assert!(!is_allowed_local_pdf_path(std::path::Path::new("/etc/passwd")));
        if let Some(base) = directories::BaseDirs::new() {
            let home = std::fs::canonicalize(base.home_dir())
                .unwrap_or_else(|_| base.home_dir().to_path_buf());
            assert!(is_allowed_local_pdf_path(&home.join("Downloads").join("paper.pdf")));
            assert!(!is_allowed_local_pdf_path(&home.join(".ssh").join("id_rsa")));
        }
    }
}
