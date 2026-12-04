use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::Client;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, SqlitePool, Transaction};
use tauri::State;
use tokio::sync::RwLock;
use url::Url;
use uuid::Uuid;

use crate::connector::capture::{
    Citation, MetadataResult, build_entry_fields, find_existing_entry, normalize_arxiv_id,
    normalize_doi, parse_creator_input, resolve_best_metadata, web_url,
};
use crate::db::models::{CreateEntryInput, CreatorInput, Entry};
use crate::jobs::{queue::JobQueue, types::JobType};
use crate::pdf::metadata::{is_valid_pdf, parse_pdf_metadata};
use crate::search::SearchIndex;
use crate::search::indexer::EntryMetadata;
use crate::state::AppState;

use super::entries::{insert_new_entry, refresh_new_entry};
use super::import::{entry_type_to_item_type, get_field_string};

const MAX_PDF_BYTES: usize = 100 * 1024 * 1024;
const MAX_HTML_BYTES: usize = 2 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentifierImportResult {
    #[serde(flatten)]
    entry: Entry,
    entry_id: i64,
    attachment_id: Option<i64>,
    already_saved: bool,
    pdf_attached: bool,
    imported: usize,
    warning: Option<String>,
}

pub(crate) struct SavedRecord {
    pub(crate) entry_id: i64,
    pub(crate) attachment_id: Option<i64>,
    pub(crate) already_saved: bool,
    pub(crate) warning: Option<String>,
    pub(crate) job_id: Option<String>,
}

struct Record {
    input: CreateEntryInput,
    citekey: Option<String>,
    pdf_url: Option<Url>,
    pdf: Option<Pdf>,
}

struct Pdf {
    bytes: Vec<u8>,
    page_count: i32,
}

#[tauri::command]
pub async fn import_by_identifier(
    state: State<'_, AppState>,
    identifier: String,
    collection_id: Option<i64>,
) -> Result<IdentifierImportResult, String> {
    let (saved, imported) = import_identifier_records(
        &state.db,
        &state.library_path,
        &state.search_index,
        Some(&state.job_queue),
        &identifier,
        collection_id,
    )
    .await?;
    let entry = super::entries::get_entry(state, saved.entry_id, None).await?;
    Ok(IdentifierImportResult {
        entry,
        entry_id: saved.entry_id,
        attachment_id: saved.attachment_id,
        pdf_attached: saved.attachment_id.is_some(),
        already_saved: saved.already_saved,
        imported,
        warning: saved.warning,
    })
}

pub(crate) async fn import_identifier_records(
    db: &SqlitePool,
    library_path: &RwLock<PathBuf>,
    search_index: &SearchIndex,
    job_queue: Option<&JobQueue>,
    identifier: &str,
    collection_id: Option<i64>,
) -> Result<(SavedRecord, usize), String> {
    let identifier = identifier.trim();
    if identifier.is_empty() {
        return Err("Enter a DOI, arXiv ID, ISBN, URL, or BibTeX.".into());
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Wren/0.1 (Academic Reference Manager)")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() < 5 && web_url(attempt.url().as_str()).is_some() {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .build()
        .map_err(|error| error.to_string())?;

    let pasted_bibtex = identifier.starts_with('@');
    let mut records = if pasted_bibtex {
        bibtex_records(identifier)?
    } else {
        vec![resolve_identifier(&client, identifier).await?]
    };

    let mut result = None;
    let mut imported = 0;
    for record in &mut records {
        if pasted_bibtex && record.pdf_url.is_none() {
            let fields = record.input.fields.as_ref();
            let doi = fields
                .and_then(|fields| fields.get("DOI"))
                .and_then(|doi| normalize_doi(doi).ok());
            let arxiv = fields.and_then(|fields| {
                fields
                    .get("archive")
                    .filter(|archive| archive.eq_ignore_ascii_case("arxiv"))?;
                normalize_arxiv_id(fields.get("archiveLocation")?)
            });
            if (doi.is_some() || arxiv.is_some())
                && let Some(metadata) =
                    resolve_best_metadata(doi.as_deref(), arxiv.as_deref()).await
            {
                record.pdf_url = metadata.pdf_url.as_deref().and_then(web_url);
            }
        }
        let warning = if let Some(url) = &record.pdf_url {
            match download_pdf(&client, url).await {
                Ok(pdf) => {
                    record.pdf = Some(pdf);
                    None
                }
                Err(error) => Some(format!("Saved the reference. PDF download failed: {error}")),
            }
        } else {
            None
        };
        let saved = save_record(
            db,
            &*library_path.read().await,
            search_index,
            record,
            collection_id,
            warning,
        )
        .await?;
        if let (Some(queue), Some(id)) = (job_queue, &saved.job_id) {
            queue.notify_enqueued(id).await;
        }
        imported += usize::from(!saved.already_saved);
        if result.is_none() {
            result = Some(saved);
        }
    }
    let saved = result.ok_or_else(|| "BibTeX contains no entries.".to_string())?;
    Ok((saved, imported))
}

async fn resolve_identifier(client: &Client, raw: &str) -> Result<Record, String> {
    let url = web_url(raw);
    let doi = normalize_doi(raw).ok();
    let arxiv = normalize_arxiv_id(raw)
        .or_else(|| {
            let doi = doi.as_deref()?.strip_prefix("10.48550/arxiv.")?;
            normalize_arxiv_id(doi)
        })
        .or_else(|| {
            let url = url.as_ref()?;
            if !matches!(
                url.host_str(),
                Some("arxiv.org" | "www.arxiv.org" | "export.arxiv.org")
            ) {
                return None;
            }
            let (kind, id) = url.path().trim_start_matches('/').split_once('/')?;
            matches!(kind, "abs" | "pdf" | "html")
                .then(|| normalize_arxiv_id(id))
                .flatten()
        });
    if doi.is_some() || arxiv.is_some() {
        let resolved = resolve_best_metadata(doi.as_deref(), arxiv.as_deref())
            .await
            .ok_or_else(|| "Citation metadata is unavailable.".to_string())?;
        let source = if let Some(id) = arxiv.as_deref() {
            format!("https://arxiv.org/abs/{id}")
        } else {
            let mut url = Url::parse("https://doi.org").expect("valid DOI resolver URL");
            if let Some(doi) = &doi {
                url.path_segments_mut()
                    .expect("DOI resolver has a host")
                    .extend(doi.split('/'));
            }
            url.into()
        };
        return record_from_metadata(resolved, source);
    }

    let isbn = normalize_isbn(
        url.as_ref()
            .and_then(|url| {
                if matches!(
                    url.host_str(),
                    Some("openlibrary.org" | "www.openlibrary.org")
                ) {
                    url.path().strip_prefix("/isbn/")
                } else {
                    None
                }
            })
            .unwrap_or(raw),
    );
    if let Some(isbn) = isbn {
        return fetch_book(client, &isbn).await;
    }
    if let Some(url) = url {
        return fetch_web_record(client, url).await;
    }
    Err("Enter a valid DOI, arXiv ID, ISBN, URL, or BibTeX.".into())
}

fn record_from_metadata(metadata: MetadataResult, url: String) -> Result<Record, String> {
    let title = metadata
        .title
        .ok_or_else(|| "Citation metadata has no title.".to_string())?;
    let citation = metadata.citation;
    let arxiv_pdf = citation
        .arxiv_id
        .as_deref()
        .and_then(|id| web_url(&format!("https://arxiv.org/pdf/{id}")));
    let kind = if citation.arxiv_id.is_some() {
        "preprint"
    } else {
        metadata.item_type.unwrap_or("journalArticle")
    };
    let mut record = record_from_citation(title, citation, url, kind);
    for (name, value) in metadata.extra_fields {
        record
            .input
            .fields
            .get_or_insert_with(HashMap::new)
            .insert(name, value);
    }
    record.pdf_url = arxiv_pdf.or_else(|| metadata.pdf_url.as_deref().and_then(web_url));
    Ok(record)
}

fn record_from_citation(title: String, citation: Citation, url: String, kind: &str) -> Record {
    let fields = build_entry_fields(
        citation.doi.as_deref(),
        citation.arxiv_id.as_deref(),
        citation.abstract_text.as_deref(),
        citation.publication_title.as_deref(),
        citation.volume.as_deref(),
        citation.issue.as_deref(),
        citation.pages.as_deref(),
    );
    Record {
        input: CreateEntryInput {
            item_type: kind.into(),
            title,
            date: citation.date,
            url: Some(url),
            creators: Some(
                citation
                    .authors
                    .iter()
                    .map(|name| parse_creator_input(name))
                    .collect(),
            ),
            fields: Some(fields),
        },
        citekey: None,
        pdf_url: None,
        pdf: None,
    }
}

fn normalize_isbn(raw: &str) -> Option<String> {
    let uppercase = raw.trim().to_ascii_uppercase();
    let isbn: String = uppercase
        .strip_prefix("ISBN:")
        .unwrap_or(&uppercase)
        .chars()
        .filter(|ch| !ch.is_ascii_whitespace() && *ch != '-')
        .collect();
    let valid = match isbn.len() {
        10 => isbn
            .chars()
            .enumerate()
            .try_fold(0, |sum, (i, ch)| {
                let digit = if i == 9 && ch == 'X' {
                    Some(10)
                } else {
                    ch.to_digit(10)
                }?;
                Some(sum + digit * (10 - i as u32))
            })
            .is_some_and(|sum| sum % 11 == 0),
        13 => {
            (isbn.starts_with("978") || isbn.starts_with("979"))
                && isbn
                    .chars()
                    .enumerate()
                    .try_fold(0, |sum, (i, ch)| {
                        Some(sum + ch.to_digit(10)? * if i % 2 == 0 { 1 } else { 3 })
                    })
                    .is_some_and(|sum| sum % 10 == 0)
        }
        _ => false,
    };
    valid.then_some(isbn)
}

async fn fetch_book(client: &Client, isbn: &str) -> Result<Record, String> {
    let key = format!("ISBN:{isbn}");
    let books: Value = client
        .get("https://openlibrary.org/api/books")
        .query(&[
            ("bibkeys", key.as_str()),
            ("format", "json"),
            ("jscmd", "data"),
        ])
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?
        .json()
        .await
        .map_err(|error| error.to_string())?;
    let book = &books[&key];
    let title = book["title"]
        .as_str()
        .ok_or_else(|| "No book found for this ISBN.".to_string())?;
    let authors = book["authors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|author| author["name"].as_str().map(str::to_owned))
        .collect();
    let url = book["url"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("https://openlibrary.org/isbn/{isbn}"));
    let citation = Citation {
        authors,
        date: book["publish_date"]
            .as_str()
            .and_then(crate::filename::extract_year),
        ..Default::default()
    };
    let mut record = record_from_citation(title.into(), citation, url, "book");
    let fields = record.input.fields.get_or_insert_with(HashMap::new);
    fields.insert("ISBN".into(), isbn.into());
    if let Some(publisher) = book.pointer("/publishers/0/name").and_then(Value::as_str) {
        fields.insert("publisher".into(), publisher.into());
    }
    if let Some(pages) = book["number_of_pages"].as_i64() {
        fields.insert("numPages".into(), pages.to_string());
    }
    Ok(record)
}

async fn fetch_web_record(client: &Client, url: Url) -> Result<Record, String> {
    let response = client
        .get(url.clone())
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let final_url = response.url().clone();
    let pdf_response = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("application/pdf"))
        || final_url.path().to_ascii_lowercase().ends_with(".pdf");
    let bytes = read_bounded(
        response,
        if pdf_response {
            MAX_PDF_BYTES
        } else {
            MAX_HTML_BYTES
        },
    )
    .await?;
    if is_valid_pdf(&bytes) {
        let (pdf, metadata) = parse_downloaded_pdf(bytes).await?;
        let citation = Citation {
            authors: metadata.authors,
            date: metadata.date,
            doi: metadata.doi,
            arxiv_id: metadata.arxiv_id,
            abstract_text: metadata.abstract_text,
            publication_title: metadata.publication_title,
            volume: metadata.volume,
            issue: metadata.issue,
            pages: metadata.pages,
        };
        let fallback = final_url
            .path_segments()
            .and_then(|segments| segments.last())
            .filter(|name| !name.is_empty())
            .unwrap_or("Imported PDF")
            .trim_end_matches(".pdf");
        let mut record = record_from_citation(
            metadata.title.unwrap_or_else(|| fallback.into()),
            citation,
            final_url.to_string(),
            "journalArticle",
        );
        record.pdf = Some(pdf);
        return Ok(record);
    }

    let mut record = parse_web_metadata(&String::from_utf8_lossy(&bytes), &final_url);
    let doi = record
        .input
        .fields
        .as_ref()
        .and_then(|fields| fields.get("DOI"));
    if let Some(doi) = doi
        && let Some(metadata) = resolve_best_metadata(Some(doi), None).await
        && let Ok(mut canonical) = record_from_metadata(metadata, final_url.to_string())
    {
        canonical.pdf_url = canonical.pdf_url.or(record.pdf_url.take());
        record = canonical;
    }
    Ok(record)
}

fn parse_web_metadata(html: &str, url: &Url) -> Record {
    let document = scraper::Html::parse_document(html);
    let selector =
        scraper::Selector::parse("meta[name], meta[property]").expect("valid meta selector");
    let mut metadata: HashMap<String, Vec<String>> = HashMap::new();
    for element in document.select(&selector) {
        if let (Some(name), Some(content)) = (
            element.attr("name").or_else(|| element.attr("property")),
            element
                .attr("content")
                .map(str::trim)
                .filter(|value| !value.is_empty()),
        ) {
            metadata
                .entry(name.to_ascii_lowercase())
                .or_default()
                .push(content.into());
        }
    }
    let first = |names: &[&str]| {
        names
            .iter()
            .find_map(|name| metadata.get(*name)?.first().cloned())
    };
    let title = first(&["citation_title", "dc.title", "og:title"])
        .or_else(|| {
            let selector = scraper::Selector::parse("title").expect("valid title selector");
            document
                .select(&selector)
                .next()
                .map(|title| title.text().collect::<String>())
                .map(|title| title.trim().to_owned())
                .filter(|title| !title.is_empty())
        })
        .unwrap_or_else(|| url.host_str().unwrap_or(url.as_str()).into());
    let doi =
        first(&["citation_doi", "dc.identifier"]).and_then(|value| normalize_doi(&value).ok());
    let venue = first(&["citation_journal_title", "citation_conference_title"]);
    let kind = if doi.is_some() || venue.is_some() {
        "journalArticle"
    } else {
        "webpage"
    };
    let citation = Citation {
        authors: ["citation_author", "dc.creator", "author"]
            .into_iter()
            .find_map(|name| metadata.get(name).cloned())
            .unwrap_or_default(),
        date: first(&["citation_publication_date", "citation_date", "dc.date"])
            .map(|date| date.replace('/', "-")),
        doi,
        abstract_text: first(&["description", "og:description"]),
        publication_title: venue,
        volume: first(&["citation_volume"]),
        issue: first(&["citation_issue"]),
        pages: first(&["citation_firstpage"]).map(|start| {
            first(&["citation_lastpage"])
                .map_or_else(|| start.clone(), |end| format!("{start}-{end}"))
        }),
        ..Default::default()
    };
    let mut record = record_from_citation(title, citation, url.to_string(), kind);
    record.pdf_url = first(&["citation_pdf_url"])
        .and_then(|raw| url.join(&raw).ok())
        .and_then(|url| web_url(url.as_str()));
    record
}

fn bibtex_records(raw: &str) -> Result<Vec<Record>, String> {
    let bibliography =
        biblatex::Bibliography::parse(raw).map_err(|error| format!("Invalid BibTeX: {error}"))?;
    bibliography
        .iter()
        .map(|entry| {
            let fields = [
                (&["journaltitle", "journal"][..], "publicationTitle"),
                (&["booktitle"], "bookTitle"),
                (&["publisher"], "publisher"),
                (&["volume"], "volume"),
                (&["number", "issue"], "issue"),
                (&["pages"], "pages"),
                (&["doi"], "DOI"),
                (&["isbn"], "ISBN"),
                (&["issn"], "ISSN"),
                (&["abstract"], "abstractNote"),
                (&["edition"], "edition"),
                (&["location", "address"], "place"),
                (&["eprint"], "archiveLocation"),
                (&["eprinttype", "archiveprefix"], "archive"),
            ]
            .into_iter()
            .filter_map(|(keys, field)| {
                Some((
                    field.into(),
                    keys.iter().find_map(|key| get_field_string(entry, key))?,
                ))
            })
            .collect();
            let mut creators = Vec::new();
            let authors = entry.author().unwrap_or_default();
            let editors: Vec<_> = entry
                .editors()
                .unwrap_or_default()
                .into_iter()
                .flat_map(|(people, _)| people)
                .collect();
            for (role, people) in [("author", authors), ("editor", editors)] {
                creators.extend(people.into_iter().map(|person| CreatorInput {
                    creator_type: role.into(),
                    first_name: (!person.given_name.is_empty()).then_some(person.given_name),
                    last_name: Some(person.name),
                    name: None,
                }));
            }
            let url = entry.url().ok().and_then(|url| web_url(&url));
            let pdf_url = url
                .as_ref()
                .filter(|url| url.path().to_ascii_lowercase().ends_with(".pdf"))
                .cloned();
            Ok(Record {
                input: CreateEntryInput {
                    item_type: entry_type_to_item_type(entry).into(),
                    title: get_field_string(entry, "title").unwrap_or_else(|| entry.key.clone()),
                    date: get_field_string(entry, "date")
                        .or_else(|| get_field_string(entry, "year")),
                    url: url.map(Into::into),
                    creators: Some(creators),
                    fields: Some(fields),
                },
                citekey: Some(entry.key.clone()),
                pdf_url,
                pdf: None,
            })
        })
        .collect()
}

async fn read_bounded(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err("The response is too large.".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|error| error.to_string())? {
        if bytes.len() + chunk.len() > limit {
            return Err("The response is too large.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn parse_downloaded_pdf(
    bytes: Vec<u8>,
) -> Result<(Pdf, crate::pdf::metadata::ParsedPdfMetadata), String> {
    tokio::task::spawn_blocking(move || {
        let metadata = parse_pdf_metadata(&bytes).map_err(|error| error.to_string())?;
        Ok((
            Pdf {
                bytes,
                page_count: metadata.page_count,
            },
            metadata,
        ))
    })
    .await
    .map_err(|error| error.to_string())?
}

async fn download_pdf(client: &Client, url: &Url) -> Result<Pdf, String> {
    let response = client
        .get(url.clone())
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    let bytes = read_bounded(response, MAX_PDF_BYTES).await?;
    parse_downloaded_pdf(bytes).await.map(|(pdf, _)| pdf)
}

async fn save_record(
    db: &SqlitePool,
    library_path: &Path,
    search_index: &SearchIndex,
    record: &Record,
    collection_id: Option<i64>,
    warning: Option<String>,
) -> Result<SavedRecord, String> {
    let mut tx = db
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|error| error.to_string())?;
    let fields = record.input.fields.as_ref();
    let doi = fields
        .and_then(|fields| fields.get("DOI"))
        .and_then(|doi| normalize_doi(doi).ok());
    let url = record.input.url.as_deref().unwrap_or_default();
    let mut existing = find_existing_entry(&mut tx, url, url, doi.as_deref())
        .await
        .map_err(|error| error.to_string())?;
    if existing.is_none()
        && let Some(isbn) = fields
            .and_then(|fields| fields.get("ISBN"))
            .and_then(|value| normalize_isbn(value))
    {
        existing = sqlx::query_as(
            "SELECT e.id, e.key, e.title FROM entries e
             JOIN entry_fields ef ON ef.entry_id = e.id JOIN fields f ON f.id = ef.field_id
             WHERE e.is_deleted = 0 AND f.name = 'ISBN'
               AND upper(replace(replace(trim(ef.value), '-', ''), ' ', '')) = ?
             ORDER BY e.id LIMIT 1",
        )
        .bind(isbn)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|error| error.to_string())?;
    }
    if existing.is_none()
        && let Some(citekey) = &record.citekey
    {
        existing = sqlx::query_as(
            "SELECT id, key, title FROM entries WHERE is_deleted = 0
             AND citekey = ? COLLATE NOCASE AND title = ? AND date IS ?",
        )
        .bind(citekey)
        .bind(&record.input.title)
        .bind(&record.input.date)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|error| error.to_string())?;
    }
    if existing.is_none()
        && let Some(pdf) = &record.pdf
    {
        existing = sqlx::query_as(
            "SELECT e.id, e.key, e.title FROM entries e JOIN attachments a ON a.entry_id = e.id
             WHERE e.is_deleted = 0 AND a.file_hash = ? ORDER BY e.id LIMIT 1",
        )
        .bind(hex::encode(Sha256::digest(&pdf.bytes)))
        .fetch_optional(&mut *tx)
        .await
        .map_err(|error| error.to_string())?;
    }
    let already_saved = existing.is_some();
    let (entry_id, key, title) = if let Some(entry) = existing {
        entry
    } else {
        let (id, key) = insert_new_entry(&mut tx, &record.input, record.citekey.as_deref()).await?;
        (id, key, record.input.title.clone())
    };
    add_to_collection(&mut tx, entry_id, collection_id).await?;

    let existing_pdf: Option<i64> = sqlx::query_scalar(
        "SELECT a.id FROM attachments a JOIN attachment_types at ON at.id = a.attachment_type_id
         WHERE a.entry_id = ? AND at.name = 'pdf' AND a.file_path IS NOT NULL ORDER BY a.id LIMIT 1",
    ).bind(entry_id).fetch_optional(&mut *tx).await.map_err(|error| error.to_string())?;
    let mut staged = None;
    let mut attachment_id = existing_pdf;
    if attachment_id.is_none()
        && let Some(pdf) = &record.pdf
    {
        if key.is_empty() || key == "." || key == ".." || key.contains(['/', '\\']) {
            return Err("Invalid entry key".into());
        }
        let dir = library_path.join("library").join("entries").join(&key);
        std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        crate::utils::validate_library_path(library_path, &dir)?;
        let mut file = tempfile::Builder::new()
            .prefix("paper-")
            .suffix(".pdf")
            .tempfile_in(&dir)
            .map_err(|error| error.to_string())?;
        file.write_all(&pdf.bytes)
            .map_err(|error| error.to_string())?;
        let relative = crate::utils::to_relative_path(library_path, file.path());
        attachment_id = Some(sqlx::query_scalar(
            "INSERT INTO attachments (key, entry_id, attachment_type_id, title, file_path, file_hash, file_size, page_count)
             SELECT ?, ?, id, ?, ?, ?, ?, ? FROM attachment_types WHERE name = 'pdf' RETURNING id",
        ).bind(Uuid::new_v4().to_string()).bind(entry_id).bind(&title).bind(relative)
            .bind(hex::encode(Sha256::digest(&pdf.bytes))).bind(pdf.bytes.len() as i64).bind(pdf.page_count)
            .fetch_one(&mut *tx).await.map_err(|error| error.to_string())?);
        sqlx::query("UPDATE entries SET total_pages = COALESCE(total_pages, ?) WHERE id = ?")
            .bind(pdf.page_count)
            .bind(entry_id)
            .execute(&mut *tx)
            .await
            .map_err(|error| error.to_string())?;
        staged = Some(file);
    }

    let job_id = if let Some(id) = attachment_id.filter(|_| existing_pdf.is_none()) {
        Some(
            JobQueue::insert_pending_job(
                &mut *tx,
                JobType::OcrExtract,
                Some(format!("Extract: {title}")),
                serde_json::json!({ "attachmentId": id }),
                0,
            )
            .await?,
        )
    } else {
        None
    };

    tx.commit().await.map_err(|error| error.to_string())?;
    if let Some(file) = staged {
        file.keep().map_err(|error| error.to_string())?;
    }
    refresh_new_entry(db, library_path, entry_id).await;
    if !already_saved {
        let metadata = EntryMetadata {
            entry_id,
            entry_key: key.clone(),
            title: Some(title.clone()),
            creators: record.input.creators.as_ref().map(|authors| {
                authors
                    .iter()
                    .map(|author| {
                        [
                            author.first_name.as_deref(),
                            author.last_name.as_deref(),
                            author.name.as_deref(),
                        ]
                        .into_iter()
                        .flatten()
                        .collect::<Vec<_>>()
                        .join(" ")
                    })
                    .collect::<Vec<_>>()
                    .join("; ")
            }),
            abstract_text: fields
                .and_then(|fields| fields.get("abstractNote"))
                .cloned(),
            item_type: record.input.item_type.clone(),
        };
        match search_index.index_entry_metadata(&metadata).await {
            Ok(()) => {
                if let Err(error) = search_index.commit().await {
                    tracing::warn!(%error, entry_id, "Could not commit import index");
                }
            }
            Err(error) => tracing::warn!(%error, entry_id, "Could not index imported reference"),
        }
    }
    Ok(SavedRecord {
        entry_id,
        attachment_id,
        already_saved,
        warning: warning.filter(|_| attachment_id.is_none()),
        job_id,
    })
}

pub(crate) async fn add_to_collection(
    tx: &mut Transaction<'_, Sqlite>,
    entry_id: i64,
    collection_id: Option<i64>,
) -> Result<(), String> {
    if let Some(id) = collection_id {
        sqlx::query(
            "INSERT INTO collection_entries (collection_id, entry_id, order_index)
             VALUES (?, ?, (SELECT COALESCE(MAX(order_index), 0) + 1 FROM collection_entries WHERE collection_id = ?))
             ON CONFLICT(collection_id, entry_id) DO NOTHING",
        ).bind(id).bind(entry_id).bind(id).execute(&mut **tx).await.map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context;

    #[tokio::test]
    #[ignore = "requires live DOI, arXiv, PDF, and Open Library endpoints"]
    async fn imports_public_identifiers_into_temporary_library() -> anyhow::Result<()> {
        let library = tempfile::tempdir()?;
        let library_path = RwLock::new(library.path().to_owned());
        let db_path = library.path().join("wren.db");
        let db = crate::db::connection::create_pool(&db_path).await?;
        crate::db::migrations::run_migrations(&db).await?;
        let index_path = library.path().join("tantivy");
        let index = SearchIndex::open_or_create(&index_path)?;
        let project: i64 = sqlx::query_scalar(
            "INSERT INTO collections (key, name) VALUES ('ml-project', 'Machine Learning') RETURNING id",
        )
        .fetch_one(&db)
        .await?;

        let import = async |identifier: &str| {
            import_identifier_records(&db, &library_path, &index, None, identifier, Some(project))
                .await
                .map_err(anyhow::Error::msg)
                .with_context(|| format!("Import {identifier}"))
        };

        let (doi, doi_count) = import(" DOI: 10.1038/NATURE14539 ").await?;
        let (arxiv, arxiv_count) = import("arXiv:1706.03762").await?;
        let (isbn, isbn_count) = import(" isbn: 978-0-262-03384-8 ").await?;
        let (bibtex, bibtex_count) = import(
            "@article{Turing1950, author={Alan M. Turing}, title={Computing Machinery and Intelligence}, journal={Mind}, year={1950}}",
        )
        .await?;
        assert_eq!([doi_count, arxiv_count, isbn_count, bibtex_count], [1; 4]);
        let attachment_id = arxiv.attachment_id.with_context(|| {
            format!(
                "arXiv PDF must be attached. Import warning: {:?}",
                arxiv.warning
            )
        })?;
        let (repeat, repeat_count) = import("https://doi.org/10.48550/ARXIV.1706.03762").await?;
        assert!(repeat.already_saved);
        assert_eq!(repeat_count, 0);
        assert_eq!(repeat.entry_id, arxiv.entry_id);
        assert_eq!(repeat.attachment_id, Some(attachment_id));
        drop(index);
        db.close().await;

        let db = crate::db::connection::create_pool(&db_path).await?;
        let index = SearchIndex::open_or_create(&index_path)?;
        for (id, item_type, title, citekey, search_term) in [
            (
                doi.entry_id,
                "journalArticle",
                "Deep learning",
                "lecun2015deep",
                "lecun",
            ),
            (
                arxiv.entry_id,
                "preprint",
                "Attention Is All You Need",
                "vaswani2017attention",
                "vaswani",
            ),
            (
                isbn.entry_id,
                "book",
                "Introduction to Algorithms",
                "cormen2009introduction",
                "cormen",
            ),
            (
                bibtex.entry_id,
                "journalArticle",
                "Computing Machinery and Intelligence",
                "Turing1950",
                "turing",
            ),
        ] {
            let (kind, saved_title, saved_key, reading_status, entry_key): (
                String,
                String,
                String,
                String,
                String,
            ) = sqlx::query_as(
                "SELECT it.name, e.title, e.citekey, e.reading_status, e.key FROM entries e
                     JOIN item_types it ON it.id = e.item_type_id
                     JOIN collection_entries ce ON ce.entry_id = e.id
                     WHERE e.id = ? AND ce.collection_id = ?",
            )
            .bind(id)
            .bind(project)
            .fetch_one(&db)
            .await?;
            assert_eq!(
                (
                    kind.as_str(),
                    saved_title.as_str(),
                    saved_key.as_str(),
                    reading_status.as_str()
                ),
                (item_type, title, citekey, "inbox")
            );
            let entry_json = library
                .path()
                .join("library/entries")
                .join(entry_key)
                .join("entry.json");
            let persisted: crate::sync::entry_json::EntryJson =
                serde_json::from_slice(&std::fs::read(entry_json)?)?;
            assert_eq!(persisted.citekey.context("Saved citekey")?.v, citekey);
            assert!(persisted.collections["ml-project"].removed.is_none());
            assert!(
                index
                    .search(search_term, 10, 0)?
                    .iter()
                    .any(|hit| hit.entry_id == id)
            );
        }
        for (id, field, value) in [
            (doi.entry_id, "DOI", "10.1038/nature14539"),
            (arxiv.entry_id, "archiveLocation", "1706.03762"),
            (isbn.entry_id, "ISBN", "9780262033848"),
        ] {
            let saved_field: String = sqlx::query_scalar(
                "SELECT ef.value FROM entry_fields ef JOIN fields f ON f.id = ef.field_id
                 WHERE ef.entry_id = ? AND f.name = ?",
            )
            .bind(id)
            .bind(field)
            .fetch_one(&db)
            .await?;
            assert_eq!(saved_field, value);
        }

        let (file_path, file_size, hash, pages, total_pages): (String, i64, String, i32, i32) =
            sqlx::query_as(
                "SELECT a.file_path, a.file_size, a.file_hash, a.page_count, e.total_pages
                 FROM attachments a JOIN entries e ON e.id = a.entry_id WHERE a.id = ? AND e.id = ?",
            )
            .bind(attachment_id)
            .bind(arxiv.entry_id)
            .fetch_one(&db)
            .await?;
        assert!(file_path.starts_with("library/entries/"));
        let bytes = std::fs::read(library.path().join(file_path))?;
        assert!(bytes.starts_with(b"%PDF-"));
        assert_eq!(bytes.len() as i64, file_size);
        assert_eq!(hex::encode(Sha256::digest(&bytes)), hash);
        assert!(pages >= 10);
        assert_eq!(total_pages, pages);
        let jobs: Vec<(String, String)> = sqlx::query_as(
            "SELECT job_type, status FROM jobs WHERE json_extract(payload_json, '$.attachmentId') = ?",
        )
        .bind(attachment_id)
        .fetch_all(&db)
        .await?;
        assert_eq!(jobs, [("ocr_extract".to_owned(), "pending".to_owned())]);
        db.close().await;
        Ok(())
    }

    #[test]
    fn accepts_arxiv_prefix_and_pdf_suffix_without_case_sensitivity() {
        assert_eq!(
            normalize_arxiv_id(" ARXIV:1706.03762V2.PDF ").as_deref(),
            Some("1706.03762v2")
        );
        assert_eq!(normalize_arxiv_id("1706.03762v"), None);
        assert_eq!(
            normalize_arxiv_id("solv-int/9901001v2").as_deref(),
            Some("solv-int/9901001v2")
        );
    }
}
