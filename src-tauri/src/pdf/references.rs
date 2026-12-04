use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::Result;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, SqlitePool};
use url::Url;

use crate::connector::capture::{normalize_arxiv_id, normalize_doi, resolve_best_metadata, web_url};
use crate::pdf::metadata::{extract_arxiv_id_from_text, extract_doi_from_text};

/// Phase 4 idempotent schema setup for `entry_references`.
pub async fn migrate_entry_references(pool: &SqlitePool) -> Result<()> {
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS entry_references (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
            ref_number INTEGER,
            cite_label TEXT,
            raw_text TEXT NOT NULL,
            title TEXT,
            authors_json TEXT,
            year INTEGER,
            venue TEXT,
            doi TEXT,
            abstract TEXT,
            pdf_url TEXT,
            page_number INTEGER,
            matched_entry_id INTEGER REFERENCES entries(id) ON DELETE SET NULL,
            enriched_at TEXT
        )
        "#,
    )
    .execute(pool)
    .await?;

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_entry_references_entry_id ON entry_references(entry_id)",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_entry_references_entry_ref_num ON entry_references(entry_id, ref_number)",
    )
    .execute(pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS idx_entry_references_doi ON entry_references(doi)")
        .execute(pool)
        .await?;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS idx_entry_references_matched ON entry_references(matched_entry_id)",
    )
    .execute(pool)
    .await?;

    Ok(())
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageTextInput {
    pub page_number: i32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedReference {
    pub ref_number: Option<i32>,
    pub cite_label: Option<String>,
    pub raw_text: String,
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub year: Option<i32>,
    pub venue: Option<String>,
    pub doi: Option<String>,
    pub arxiv_id: Option<String>,
    pub pdf_url: Option<String>,
    pub page_number: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryReference {
    pub id: i64,
    pub entry_id: i64,
    pub ref_number: Option<i32>,
    pub cite_label: Option<String>,
    pub raw_text: String,
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub year: Option<i32>,
    pub venue: Option<String>,
    pub doi: Option<String>,
    #[serde(rename = "abstract")]
    pub abstract_text: Option<String>,
    pub pdf_url: Option<String>,
    pub page_number: Option<i32>,
    pub matched_entry_id: Option<i64>,
    pub matched_entry_title: Option<String>,
    pub matched_entry_citekey: Option<String>,
    pub matched_has_notes: bool,
    pub enriched_at: Option<String>,
}

#[derive(Debug, FromRow)]
struct EntryReferenceRow {
    id: i64,
    entry_id: i64,
    ref_number: Option<i32>,
    cite_label: Option<String>,
    raw_text: String,
    title: Option<String>,
    authors_json: Option<String>,
    year: Option<i32>,
    venue: Option<String>,
    doi: Option<String>,
    #[sqlx(rename = "abstract")]
    abstract_text: Option<String>,
    pdf_url: Option<String>,
    page_number: Option<i32>,
    matched_entry_id: Option<i64>,
    matched_entry_title: Option<String>,
    matched_entry_citekey: Option<String>,
    matched_has_notes: i64,
    enriched_at: Option<String>,
}

impl From<EntryReferenceRow> for EntryReference {
    fn from(row: EntryReferenceRow) -> Self {
        let authors: Vec<String> = row
            .authors_json
            .as_deref()
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or_default();
        Self {
            id: row.id,
            entry_id: row.entry_id,
            ref_number: row.ref_number,
            cite_label: row.cite_label,
            raw_text: row.raw_text,
            title: row.title,
            authors,
            year: row.year,
            venue: row.venue,
            doi: row.doi,
            abstract_text: row.abstract_text,
            pdf_url: row.pdf_url,
            page_number: row.page_number,
            matched_entry_id: row.matched_entry_id,
            matched_entry_title: row.matched_entry_title,
            matched_entry_citekey: row.matched_entry_citekey,
            matched_has_notes: row.matched_has_notes != 0,
            enriched_at: row.enriched_at,
        }
    }
}

/// Split docparse markdown (which uses `<!-- page N -->` markers) into per-page text.
pub fn split_markdown_into_pages(markdown: &str) -> Vec<PageTextInput> {
    static PAGE_MARKER_RE: OnceLock<Regex> = OnceLock::new();
    let re = PAGE_MARKER_RE
        .get_or_init(|| Regex::new(r"(?m)^\s*<!--\s*page\s+(\d+)\s*-->\s*$").unwrap());

    let mut pages = Vec::new();
    let mut last_end = 0usize;
    let mut current_page: Option<i32> = None;

    for cap in re.captures_iter(markdown) {
        let m = cap.get(0).unwrap();
        if let Some(page_num) = current_page {
            let chunk = markdown[last_end..m.start()].trim();
            if !chunk.is_empty() {
                pages.push(PageTextInput {
                    page_number: page_num,
                    text: chunk.to_string(),
                });
            }
        }
        current_page = cap.get(1).and_then(|g| g.as_str().parse::<i32>().ok());
        last_end = m.end();
    }

    if let Some(page_num) = current_page {
        let chunk = markdown[last_end..].trim();
        if !chunk.is_empty() {
            pages.push(PageTextInput {
                page_number: page_num,
                text: chunk.to_string(),
            });
        }
    } else if !markdown.trim().is_empty() {
        pages.push(PageTextInput {
            page_number: 1,
            text: markdown.trim().to_string(),
        });
    }

    pages
}

/// Lightweight fallback text extraction from a PDF via `lopdf` when docparse markdown is absent.
pub fn extract_pdf_pages_fallback(pdf_path: &Path) -> Vec<PageTextInput> {
    let Ok(doc) = lopdf::Document::load(pdf_path) else {
        return Vec::new();
    };
    let page_map = doc.get_pages();
    let mut page_numbers: Vec<u32> = page_map.keys().copied().collect();
    page_numbers.sort_unstable();

    let mut pages = Vec::new();
    for page_num in page_numbers {
        if let Ok(text) = doc.extract_text(&[page_num]) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                pages.push(PageTextInput {
                    page_number: page_num as i32,
                    text: trimmed.to_string(),
                });
            }
        }
    }
    pages
}

#[derive(Debug, Clone)]
struct PageLine {
    page_number: i32,
    text: String,
}

fn is_references_heading(line: &str) -> bool {
    static REF_HEADING_RE: OnceLock<Regex> = OnceLock::new();
    let re = REF_HEADING_RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:#{1,6}\s*)?(?:\d+(?:\.\d+)*\.?\s+|[IVX]+\.?\s+)?(?:references|bibliography|works\s+cited|literature\s+cited|reference\s+list)\s*:?\s*$",
        )
        .unwrap()
    });
    let cleaned = line.trim().trim_matches('*').trim_matches('_').trim();
    re.is_match(cleaned)
}

fn is_post_references_heading(line: &str) -> bool {
    static STOP_HEADING_RE: OnceLock<Regex> = OnceLock::new();
    let re = STOP_HEADING_RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:#{1,6}\s*)?(?:[A-Z]\.?\s+|\d+(?:\.\d+)*\.?\s+)?(?:appendix(?:\s+[A-Z0-9]+)?|appendices|supplementary\s+material|supporting\s+information|author\s+biograph(?:y|ies)|biographies|ethics\s+statement|broader\s+impact|checklist|neurips\s+paper\s+checklist)\b.*$",
        )
        .unwrap()
    });
    let cleaned = line.trim().trim_matches('*').trim_matches('_').trim();
    if cleaned.len() > 80 {
        return false;
    }
    re.is_match(cleaned)
}

fn is_page_noise_line(line: &str) -> bool {
    let t = line.trim();
    if t.is_empty() {
        return false;
    }
    // Standalone page numbers like "14" or "- 14 -"
    if t.len() <= 6 && t.chars().all(|c| c.is_ascii_digit() || c == '-' || c == ' ') {
        return t.chars().any(|c| c.is_ascii_digit());
    }
    false
}

/// Locate the References / Bibliography section and parse structured references.
pub fn parse_references_from_pages(pages: &[PageTextInput]) -> Vec<ParsedReference> {
    let mut all_lines: Vec<PageLine> = Vec::new();
    for page in pages {
        for raw_line in page.text.lines() {
            all_lines.push(PageLine {
                page_number: page.page_number,
                text: raw_line.trim_end().to_string(),
            });
        }
    }

    if all_lines.is_empty() {
        return Vec::new();
    }

    // Prefer the last References heading in the document (avoids table-of-contents hits)
    let heading_idx = all_lines
        .iter()
        .enumerate()
        .rev()
        .find(|(_, line)| is_references_heading(&line.text))
        .map(|(idx, _)| idx);

    let Some(start_idx) = heading_idx else {
        return Vec::new();
    };

    let mut section_lines: Vec<PageLine> = Vec::new();
    let mut non_empty_seen = 0usize;
    for line in &all_lines[(start_idx + 1)..] {
        let trimmed = line.text.trim();
        if non_empty_seen > 2 && is_post_references_heading(trimmed) {
            break;
        }
        if is_page_noise_line(trimmed) {
            continue;
        }
        if !trimmed.is_empty() {
            non_empty_seen += 1;
        }
        section_lines.push(line.clone());
    }

    if section_lines.is_empty() {
        return Vec::new();
    }

    // Try numbered styles first: bracketed [1], dotted 1., parenthesized (1)
    let bracketed = parse_bracket_numbered(&section_lines);
    if !bracketed.is_empty() {
        return bracketed;
    }

    let dotted = parse_dot_or_paren_numbered(&section_lines);
    if !dotted.is_empty() {
        return dotted;
    }

    // Fall back to author-year unnumbered entries
    parse_author_year_entries(&section_lines)
}

fn parse_bracket_numbered(lines: &[PageLine]) -> Vec<ParsedReference> {
    static BRACKET_START_RE: OnceLock<Regex> = OnceLock::new();
    let re = BRACKET_START_RE
        .get_or_init(|| Regex::new(r"^\s*\[(\d{1,4})\]\s*(.*)$").unwrap());

    let mut entries: Vec<(i32, i32, String)> = Vec::new();
    let mut current: Option<(i32, i32, String)> = None;

    for line in lines {
        let trimmed = line.text.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(cap) = re.captures(trimmed) {
            let num: i32 = cap.get(1).and_then(|m| m.as_str().parse().ok()).unwrap_or(0);
            let rest = cap.get(2).map(|m| m.as_str().trim()).unwrap_or("");
            if num > 0 && num < 5000 {
                if let Some(prev) = current.take() {
                    entries.push(prev);
                }
                current = Some((num, line.page_number, rest.to_string()));
                continue;
            }
        }
        if let Some((_, _, ref mut body)) = current {
            append_continuation(body, trimmed);
        }
    }
    if let Some(last) = current.take() {
        entries.push(last);
    }

    if entries.is_empty() {
        return Vec::new();
    }

    entries
        .into_iter()
        .filter(|(_, _, body)| body.trim().len() >= 15)
        .map(|(num, page, body)| {
            build_parsed_reference(Some(num), Some(format!("[{num}]")), &body, page)
        })
        .collect()
}

fn parse_dot_or_paren_numbered(lines: &[PageLine]) -> Vec<ParsedReference> {
    static NUM_START_RE: OnceLock<Regex> = OnceLock::new();
    let re = NUM_START_RE
        .get_or_init(|| Regex::new(r"^\s*(?:\((\d{1,4})\)|(\d{1,4})\.)\s+(.+)$").unwrap());

    let mut entries: Vec<(i32, i32, String)> = Vec::new();
    let mut current: Option<(i32, i32, String)> = None;
    let mut expected_next: Option<i32> = None;

    for line in lines {
        let trimmed = line.text.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(cap) = re.captures(trimmed) {
            let num: i32 = cap
                .get(1)
                .or_else(|| cap.get(2))
                .and_then(|m| m.as_str().parse().ok())
                .unwrap_or(0);
            let rest = cap.get(3).map(|m| m.as_str().trim()).unwrap_or("");
            // Avoid mistaking a year like "2021. Title" or random number for a ref number
            let valid_seq = match expected_next {
                None => num == 1 || (num > 0 && num <= 5),
                Some(exp) => num >= exp && num <= exp + 5,
            };
            if valid_seq && num < 1900 {
                if let Some(prev) = current.take() {
                    entries.push(prev);
                }
                current = Some((num, line.page_number, rest.to_string()));
                expected_next = Some(num + 1);
                continue;
            }
        }
        if let Some((_, _, ref mut body)) = current {
            append_continuation(body, trimmed);
        }
    }
    if let Some(last) = current.take() {
        entries.push(last);
    }

    if entries.len() < 2 {
        // Require at least 2 sequential numbered refs unless the single ref looks very clear
        if entries.len() == 1 && entries[0].0 == 1 && entries[0].2.len() >= 30 {
            // allow single reference
        } else {
            return Vec::new();
        }
    }

    entries
        .into_iter()
        .filter(|(_, _, body)| body.trim().len() >= 15)
        .map(|(num, page, body)| {
            build_parsed_reference(Some(num), Some(format!("[{num}]")), &body, page)
        })
        .collect()
}

fn looks_like_author_year_start(line: &str) -> bool {
    static AUTHOR_START_RE: OnceLock<Regex> = OnceLock::new();
    let re = AUTHOR_START_RE.get_or_init(|| {
        // Matches e.g. "Liang, P.", "Vaswani, A., Shazeer", "van der Maaten, L.", "Patel & Nakamura (2023)"
        Regex::new(r"^(?:[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'\-]{1,28}(?:\s+(?:de|van|von|der|la|le|di|da))?\s*,|\p{Lu}[\p{L}'\-]+(?:\s+\p{Lu}[\p{L}'\-]+)?\s+(?:et\s+al\.|&|and)\s+)").unwrap()
    });
    re.is_match(line.trim())
}

fn parse_author_year_entries(lines: &[PageLine]) -> Vec<ParsedReference> {
    let mut blocks: Vec<(i32, String)> = Vec::new();
    let mut current: Option<(i32, String)> = None;
    let mut saw_blank = false;

    for line in lines {
        let trimmed = line.text.trim();
        if trimmed.is_empty() {
            saw_blank = true;
            continue;
        }

        let start_new = match &current {
            None => true,
            Some((_, body)) => {
                if saw_blank {
                    true
                } else {
                    let prev_ends_sentence = body.ends_with('.')
                        || body.ends_with(')')
                        || body.contains("doi.org/")
                        || body.contains("arXiv:");
                    prev_ends_sentence && body.len() >= 35 && looks_like_author_year_start(trimmed)
                }
            }
        };

        if start_new {
            if let Some(prev) = current.take() {
                blocks.push(prev);
            }
            current = Some((line.page_number, trimmed.to_string()));
        } else if let Some((_, ref mut body)) = current {
            append_continuation(body, trimmed);
        }
        saw_blank = false;
    }

    if let Some(last) = current.take() {
        blocks.push(last);
    }

    blocks
        .into_iter()
        .filter(|(_, body)| body.trim().len() >= 20)
        .map(|(page, body)| {
            let mut parsed = build_parsed_reference(None, None, &body, page);
            parsed.cite_label = build_author_year_label(&parsed.authors, parsed.year);
            parsed
        })
        .collect()
}

fn append_continuation(body: &mut String, line: &str) {
    if body.is_empty() {
        body.push_str(line);
    } else if body.ends_with('-')
        && !body.ends_with(" -")
        && line.chars().next().is_some_and(|c| c.is_alphabetic())
    {
        body.pop();
        body.push_str(line);
    } else {
        body.push(' ');
        body.push_str(line);
    }
}

fn build_parsed_reference(
    ref_number: Option<i32>,
    cite_label: Option<String>,
    raw: &str,
    page_number: i32,
) -> ParsedReference {
    let raw_text = collapse_whitespace(raw);
    let doi = extract_doi_from_text(&raw_text)
        .and_then(|d| normalize_doi(&d).ok());
    let arxiv_id = extract_arxiv_id_from_text(&raw_text)
        .and_then(|id| normalize_arxiv_id(&id));
    let pdf_url = arxiv_id
        .as_deref()
        .map(|id| format!("https://arxiv.org/pdf/{id}.pdf"));

    let year = extract_year_from_ref(&raw_text);
    let (authors, title, venue) = parse_authors_title_venue(&raw_text, year);

    let effective_label = cite_label.or_else(|| build_author_year_label(&authors, year));

    ParsedReference {
        ref_number,
        cite_label: effective_label,
        raw_text,
        title,
        authors,
        year,
        venue,
        doi,
        arxiv_id,
        pdf_url,
        page_number: if page_number > 0 { Some(page_number) } else { None },
    }
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_year_from_ref(text: &str) -> Option<i32> {
    static PAREN_YEAR_RE: OnceLock<Regex> = OnceLock::new();
    static WORD_YEAR_RE: OnceLock<Regex> = OnceLock::new();

    let paren_re = PAREN_YEAR_RE.get_or_init(|| Regex::new(r"\(((?:19|20)\d{2})[a-z]?\)").unwrap());
    if let Some(cap) = paren_re.captures(text)
        && let Ok(y) = cap[1].parse::<i32>()
        && (1900..=2035).contains(&y)
    {
        return Some(y);
    }

    let word_re = WORD_YEAR_RE.get_or_init(|| Regex::new(r"\b((?:19|20)\d{2})\b").unwrap());
    let mut candidates: Vec<i32> = word_re
        .captures_iter(text)
        .filter_map(|c| c[1].parse::<i32>().ok())
        .filter(|y| (1900..=2035).contains(y))
        .collect();
    candidates.pop()
}

fn parse_authors_title_venue(
    raw: &str,
    year: Option<i32>,
) -> (Vec<String>, Option<String>, Option<String>) {
    // Strip trailing DOI/URL noise for cleaner title/venue parsing
    static TRAILING_IDS_RE: OnceLock<Regex> = OnceLock::new();
    let strip_re = TRAILING_IDS_RE.get_or_init(|| {
        Regex::new(r"(?i)\s*(?:doi:\s*\S+|https?://\S+)\s*\.?$").unwrap()
    });
    let cleaned = strip_re.replace(raw, "").trim().to_string();

    // Case 1: Quoted title: Authors, "Title," Venue, Year.
    static QUOTED_TITLE_RE: OnceLock<Regex> = OnceLock::new();
    let quoted_re = QUOTED_TITLE_RE
        .get_or_init(|| Regex::new(r#"^(.+?)[,\.]\s*["“]([^"”]{6,300})["”][,\.]?\s*(.*)$"#).unwrap());
    if let Some(cap) = quoted_re.captures(&cleaned) {
        let authors = split_authors(cap[1].trim());
        let title = clean_segment(cap[2].trim());
        let venue = clean_venue(cap[3].trim(), year);
        return (authors, title, venue);
    }

    // Case 2: Author (Year). Title. Venue.
    static PAREN_YEAR_SPLIT_RE: OnceLock<Regex> = OnceLock::new();
    let py_re = PAREN_YEAR_SPLIT_RE
        .get_or_init(|| Regex::new(r"^(.+?)\s*\((?:19|20)\d{2}[a-z]?\)\.?\s*(.+)$").unwrap());
    if let Some(cap) = py_re.captures(&cleaned) {
        let authors = split_authors(cap[1].trim());
        let rest = cap[2].trim();
        let (title, venue) = split_title_and_venue(rest, year);
        return (authors, title, venue);
    }

    // Case 3: Sentence-separated: Authors. Title. Venue, Year.
    let segments = split_reference_sentences(&cleaned);
    if segments.len() >= 3 {
        let authors = split_authors(&segments[0]);
        let title = clean_segment(&segments[1]);
        let venue = clean_venue(&segments[2..].join(". "), year);
        return (authors, title, venue);
    } else if segments.len() == 2 {
        let authors = split_authors(&segments[0]);
        let (title, venue) = split_title_and_venue(&segments[1], year);
        return (authors, title, venue);
    }

    (Vec::new(), clean_segment(&cleaned), None)
}

fn split_reference_sentences(text: &str) -> Vec<String> {
    // The first "et al." can end an author list. Other abbreviations stay in the sentence.
    let mut parts = Vec::new();
    let mut current = String::new();
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    let mut i = 0;

    while i < len {
        let ch = chars[i];
        current.push(ch);
        if (ch == '.' || ch == '?') && i + 1 < len && chars[i + 1] == ' ' {
            let lower = current.to_lowercase();
            let is_initial = {
                let trimmed = current.trim_end();
                trimmed.len() >= 2
                    && trimmed.ends_with('.')
                    && trimmed
                        .chars()
                        .rev()
                        .nth(1)
                        .is_some_and(|c| c.is_alphabetic())
                    && trimmed
                        .chars()
                        .rev()
                        .nth(2)
                        .is_none_or(|c| !c.is_alphabetic())
            };
            let is_abbrev = (!parts.is_empty() && lower.ends_with("et al."))
                || lower.ends_with("proc.")
                || lower.ends_with("conf.")
                || lower.ends_with("int.")
                || lower.ends_with("trans.")
                || lower.ends_with("vol.")
                || lower.ends_with("no.")
                || lower.ends_with("pp.")
                || lower.ends_with("eds.")
                || lower.ends_with("ed.");
            if !is_initial && !is_abbrev && current.trim().len() >= 4 {
                parts.push(current.trim().trim_end_matches('.').trim().to_string());
                current.clear();
                i += 2;
                continue;
            }
        }
        i += 1;
    }

    if !current.trim().is_empty() {
        parts.push(current.trim().trim_end_matches('.').trim().to_string());
    }
    parts
}

fn split_title_and_venue(rest: &str, year: Option<i32>) -> (Option<String>, Option<String>) {
    let parts = split_reference_sentences(rest);
    if parts.len() >= 2 {
        let title = clean_segment(&parts[0]);
        let venue = clean_venue(&parts[1..].join(". "), year);
        (title, venue)
    } else {
        (clean_segment(rest), None)
    }
}

fn clean_segment(s: &str) -> Option<String> {
    let trimmed = s
        .trim()
        .trim_matches(|c| matches!(c, '"' | '“' | '”' | '.' | ',' | ';'))
        .trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn clean_venue(s: &str, year: Option<i32>) -> Option<String> {
    let mut v = s.trim().to_string();
    if let Some(y) = year {
        let year_str = y.to_string();
        v = v
            .trim_end_matches('.')
            .trim_end_matches(&year_str)
            .trim_end_matches(',')
            .trim()
            .to_string();
    }
    clean_segment(&v)
}

fn split_authors(author_segment: &str) -> Vec<String> {
    let cleaned = author_segment
        .trim()
        .trim_end_matches(',')
        .trim_end_matches('.')
        .trim();
    if cleaned.is_empty() {
        return Vec::new();
    }

    // Handle "Lastname, F., Lastname2, F2." vs "First Last, First2 Last2, and First3 Last3"
    let normalized = cleaned
        .replace(" & ", ", ")
        .replace(" and ", ", ")
        .replace(";, ", ", ");

    let raw_parts: Vec<&str> = normalized
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();

    if raw_parts.is_empty() {
        return Vec::new();
    }

    // Detect "Lastname, Initials" pairs: e.g. ["Liang", "P.", "Bommasani", "R."]
    let mut authors = Vec::new();
    let mut i = 0;
    while i < raw_parts.len() {
        let part = raw_parts[i].strip_suffix(" et al").unwrap_or(raw_parts[i]);
        if part.eq_ignore_ascii_case("et al") || part.eq_ignore_ascii_case("et al.") {
            i += 1;
            continue;
        }
        let next_is_initials = raw_parts.get(i + 1).is_some_and(|next| {
            let n = next.trim();
            !n.is_empty()
                && n.len() <= 10
                && n.split_whitespace()
                    .all(|tok| tok.ends_with('.') || tok.len() <= 2)
        });
        if next_is_initials && !part.contains(' ') {
            authors.push(format!("{}, {}", part, raw_parts[i + 1]));
            i += 2;
        } else {
            authors.push(part.to_string());
            i += 1;
        }
    }

    authors.truncate(20);
    authors
}

fn extract_surname(author: &str) -> Option<String> {
    let trimmed = author.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some((last, _)) = trimmed.split_once(',') {
        let l = last.trim();
        if !l.is_empty() {
            return Some(l.to_string());
        }
    }
    trimmed
        .split_whitespace()
        .last()
        .map(|s| s.trim_matches('.').to_string())
        .filter(|s| !s.is_empty())
}

fn build_author_year_label(authors: &[String], year: Option<i32>) -> Option<String> {
    let first = authors.first().and_then(|a| extract_surname(a))?;
    let author_part = match authors.len() {
        1 => first,
        2 => {
            if let Some(second) = authors.get(1).and_then(|a| extract_surname(a)) {
                format!("{first} & {second}")
            } else {
                first
            }
        }
        _ => format!("{first} et al."),
    };
    Some(match year {
        Some(y) => format!("{author_part}, {y}"),
        None => author_part,
    })
}

/// Normalize text for fuzzy title matching (lowercase, ASCII-folded, alphanumeric words).
pub fn normalize_title_for_match(title: &str) -> String {
    deunicode::deunicode(title)
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn title_tokens(normalized: &str) -> HashSet<String> {
    normalized
        .split_whitespace()
        .filter(|w| w.len() >= 3)
        .map(ToOwned::to_owned)
        .collect()
}

pub fn title_similarity(a: &str, b: &str) -> f64 {
    let na = normalize_title_for_match(a);
    let nb = normalize_title_for_match(b);
    if na.is_empty() || nb.is_empty() {
        return 0.0;
    }
    if na == nb {
        return 1.0;
    }
    let ta = title_tokens(&na);
    let tb = title_tokens(&nb);
    if ta.is_empty() || tb.is_empty() {
        return 0.0;
    }
    let inter = ta.intersection(&tb).count() as f64;
    let union = ta.union(&tb).count() as f64;
    if union == 0.0 { 0.0 } else { inter / union }
}

/// Persist parsed references for `entry_id`, preserving prior enrichment where possible,
/// then run local library matching.
pub async fn save_parsed_references(
    pool: &SqlitePool,
    entry_id: i64,
    parsed: &[ParsedReference],
    force: bool,
) -> Result<Vec<EntryReference>> {
    if !force {
        let existing_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM entry_references WHERE entry_id = ?")
                .bind(entry_id)
                .fetch_one(pool)
                .await?;
        if existing_count > 0 {
            match_references_to_library(pool, entry_id).await?;
            return list_entry_references(pool, entry_id).await;
        }
    }

    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query("DELETE FROM entry_references WHERE entry_id = ?")
        .bind(entry_id)
        .execute(&mut *tx)
        .await?;

    for item in parsed {
        let authors_json = if item.authors.is_empty() {
            None
        } else {
            serde_json::to_string(&item.authors).ok()
        };
        sqlx::query(
            r#"
            INSERT INTO entry_references (
                entry_id, ref_number, cite_label, raw_text, title,
                authors_json, year, venue, doi, pdf_url, page_number
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            "#,
        )
        .bind(entry_id)
        .bind(item.ref_number)
        .bind(&item.cite_label)
        .bind(&item.raw_text)
        .bind(&item.title)
        .bind(&authors_json)
        .bind(item.year)
        .bind(&item.venue)
        .bind(&item.doi)
        .bind(&item.pdf_url)
        .bind(item.page_number)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    match_references_to_library(pool, entry_id).await?;
    list_entry_references(pool, entry_id).await
}

/// Extract references for an entry from its saved markdown, provided PDF.js pages, or PDF fallback.
pub async fn extract_and_store_references(
    pool: &SqlitePool,
    library_path: &Path,
    entry_id: i64,
    pages_override: Option<Vec<PageTextInput>>,
    force: bool,
) -> Result<Vec<EntryReference>> {
    if !force {
        let existing_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM entry_references WHERE entry_id = ?")
                .bind(entry_id)
                .fetch_one(pool)
                .await?;
        if existing_count > 0 {
            match_references_to_library(pool, entry_id).await?;
            return list_entry_references(pool, entry_id).await;
        }
    }

    let pages = if let Some(override_pages) = pages_override.filter(|p| !p.is_empty()) {
        override_pages
    } else {
        load_pages_for_entry(pool, library_path, entry_id).await?
    };

    let parsed = parse_references_from_pages(&pages);
    if parsed.is_empty() {
        return list_entry_references(pool, entry_id).await;
    }

    save_parsed_references(pool, entry_id, &parsed, force).await
}

async fn load_pages_for_entry(
    pool: &SqlitePool,
    library_path: &Path,
    entry_id: i64,
) -> Result<Vec<PageTextInput>> {
    #[derive(FromRow)]
    struct PdfAttachmentPaths {
        file_path: Option<String>,
        markdown_path: Option<String>,
    }

    let att: Option<PdfAttachmentPaths> = sqlx::query_as(
        r#"
        SELECT a.file_path, a.markdown_path
        FROM attachments a
        JOIN attachment_types at ON at.id = a.attachment_type_id
        WHERE a.entry_id = ? AND at.name = 'pdf'
        ORDER BY a.id ASC
        LIMIT 1
        "#,
    )
    .bind(entry_id)
    .fetch_optional(pool)
    .await?;

    let Some(att) = att else {
        return Ok(Vec::new());
    };

    if let Some(md_rel) = att.markdown_path {
        let md_full = library_path.join(&md_rel);
        if let Ok(markdown) = tokio::fs::read_to_string(&md_full).await {
            let pages = split_markdown_into_pages(&markdown);
            if !pages.is_empty() {
                return Ok(pages);
            }
        }
    }

    if let Some(pdf_rel) = att.file_path {
        let pdf_full = library_path.join(&pdf_rel);
        if pdf_full.exists() {
            let pages = tokio::task::spawn_blocking(move || extract_pdf_pages_fallback(&pdf_full))
                .await
                .unwrap_or_default();
            return Ok(pages);
        }
    }

    Ok(Vec::new())
}

/// Match `entry_references` rows for `entry_id` against local non-deleted `entries`
/// by DOI first, then normalized title + year.
pub async fn match_references_to_library(pool: &SqlitePool, entry_id: i64) -> Result<()> {
    #[derive(FromRow)]
    struct LocalEntryRow {
        id: i64,
        title: Option<String>,
        date: Option<String>,
        doi: Option<String>,
    }

    let local_entries: Vec<LocalEntryRow> = sqlx::query_as(
        r#"
        SELECT
            e.id,
            e.title,
            e.date,
            (
                SELECT ef.value FROM entry_fields ef
                JOIN fields f ON f.id = ef.field_id
                WHERE ef.entry_id = e.id AND f.name = 'DOI'
                LIMIT 1
            ) AS doi
        FROM entries e
        WHERE e.is_deleted = 0 AND e.id != ?
        "#,
    )
    .bind(entry_id)
    .fetch_all(pool)
    .await?;

    let mut doi_index: HashMap<String, i64> = HashMap::new();
    let mut title_index: Vec<(i64, String, HashSet<String>, Option<i32>)> = Vec::new();

    for local in local_entries {
        if let Some(doi) = local.doi.as_deref().and_then(|d| normalize_doi(d).ok()) {
            doi_index.insert(doi.to_lowercase(), local.id);
        }
        if let Some(title) = local.title.as_deref() {
            let norm = normalize_title_for_match(title);
            if norm.len() >= 8 {
                let year = local
                    .date
                    .as_deref()
                    .and_then(crate::filename::extract_year)
                    .and_then(|y| y.parse::<i32>().ok());
                let tokens = title_tokens(&norm);
                title_index.push((local.id, norm, tokens, year));
            }
        }
    }

    #[derive(FromRow)]
    struct RefMatchRow {
        id: i64,
        title: Option<String>,
        year: Option<i32>,
        doi: Option<String>,
        matched_entry_id: Option<i64>,
    }

    let refs: Vec<RefMatchRow> = sqlx::query_as(
        "SELECT id, title, year, doi, matched_entry_id FROM entry_references WHERE entry_id = ?",
    )
    .bind(entry_id)
    .fetch_all(pool)
    .await?;

    for r in refs {
        let mut matched: Option<i64> = None;

        // 1. DOI match
        if let Some(doi) = r.doi.as_deref().and_then(|d| normalize_doi(d).ok()) {
            matched = doi_index.get(&doi.to_lowercase()).copied();
        }

        // 2. Normalized title + year match
        if matched.is_none()
            && let Some(title) = r.title.as_deref()
        {
            let norm = normalize_title_for_match(title);
            if norm.len() >= 10 {
                let tokens = title_tokens(&norm);
                let mut best: Option<(i64, f64)> = None;
                for (local_id, local_norm, local_tokens, local_year) in &title_index {
                    let year_compatible = match (r.year, local_year) {
                        (Some(ry), Some(ly)) => (ry - ly).abs() <= 1,
                        _ => true,
                    };
                    if !year_compatible {
                        continue;
                    }
                    if norm == *local_norm {
                        best = Some((*local_id, 1.0));
                        break;
                    }
                    if tokens.len() >= 4 && local_tokens.len() >= 4 {
                        let inter = tokens.intersection(local_tokens).count() as f64;
                        let union = tokens.union(local_tokens).count() as f64;
                        let sim = if union > 0.0 { inter / union } else { 0.0 };
                        if sim >= 0.85 && best.is_none_or(|(_, s)| sim > s) {
                            best = Some((*local_id, sim));
                        }
                    }
                }
                matched = best.map(|(id, _)| id);
            }
        }

        if matched != r.matched_entry_id {
            sqlx::query("UPDATE entry_references SET matched_entry_id = ? WHERE id = ?")
                .bind(matched)
                .bind(r.id)
                .execute(pool)
                .await?;
        }
    }

    Ok(())
}

/// List all stored references for an entry, joined with live local library match info.
pub async fn list_entry_references(pool: &SqlitePool, entry_id: i64) -> Result<Vec<EntryReference>> {
    let rows: Vec<EntryReferenceRow> = sqlx::query_as(
        r#"
        SELECT
            er.id,
            er.entry_id,
            er.ref_number,
            er.cite_label,
            er.raw_text,
            er.title,
            er.authors_json,
            er.year,
            er.venue,
            er.doi,
            er.abstract,
            er.pdf_url,
            er.page_number,
            CASE WHEN e.id IS NOT NULL AND e.is_deleted = 0 THEN er.matched_entry_id ELSE NULL END AS matched_entry_id,
            CASE WHEN e.id IS NOT NULL AND e.is_deleted = 0 THEN e.title ELSE NULL END AS matched_entry_title,
            CASE WHEN e.id IS NOT NULL AND e.is_deleted = 0 THEN e.citekey ELSE NULL END AS matched_entry_citekey,
            CASE
                WHEN e.id IS NOT NULL AND e.is_deleted = 0 AND (
                    EXISTS (
                        SELECT 1 FROM attachments a
                        JOIN attachment_types at ON at.id = a.attachment_type_id
                        WHERE a.entry_id = e.id AND at.name = 'note'
                    )
                    OR EXISTS (
                        SELECT 1 FROM attachment_annotations an
                        JOIN attachments a ON a.id = an.attachment_id
                        WHERE a.entry_id = e.id
                    )
                ) THEN 1 ELSE 0
            END AS matched_has_notes,
            er.enriched_at
        FROM entry_references er
        LEFT JOIN entries e ON e.id = er.matched_entry_id
        WHERE er.entry_id = ?
        ORDER BY COALESCE(er.ref_number, 999999), er.id
        "#,
    )
    .bind(entry_id)
    .fetch_all(pool)
    .await?;

    Ok(rows.into_iter().map(Into::into).collect())
}

pub async fn get_entry_reference_by_id(
    pool: &SqlitePool,
    reference_id: i64,
) -> Result<Option<EntryReference>> {
    let row: Option<EntryReferenceRow> = sqlx::query_as(
        r#"
        SELECT
            er.id,
            er.entry_id,
            er.ref_number,
            er.cite_label,
            er.raw_text,
            er.title,
            er.authors_json,
            er.year,
            er.venue,
            er.doi,
            er.abstract,
            er.pdf_url,
            er.page_number,
            CASE WHEN e.id IS NOT NULL AND e.is_deleted = 0 THEN er.matched_entry_id ELSE NULL END AS matched_entry_id,
            CASE WHEN e.id IS NOT NULL AND e.is_deleted = 0 THEN e.title ELSE NULL END AS matched_entry_title,
            CASE WHEN e.id IS NOT NULL AND e.is_deleted = 0 THEN e.citekey ELSE NULL END AS matched_entry_citekey,
            CASE
                WHEN e.id IS NOT NULL AND e.is_deleted = 0 AND (
                    EXISTS (
                        SELECT 1 FROM attachments a
                        JOIN attachment_types at ON at.id = a.attachment_type_id
                        WHERE a.entry_id = e.id AND at.name = 'note'
                    )
                    OR EXISTS (
                        SELECT 1 FROM attachment_annotations an
                        JOIN attachments a ON a.id = an.attachment_id
                        WHERE a.entry_id = e.id
                    )
                ) THEN 1 ELSE 0
            END AS matched_has_notes,
            er.enriched_at
        FROM entry_references er
        LEFT JOIN entries e ON e.id = er.matched_entry_id
        WHERE er.id = ?
        "#,
    )
    .bind(reference_id)
    .fetch_optional(pool)
    .await?;

    Ok(row.map(Into::into))
}

#[derive(Debug, Default, Clone)]
pub struct EnrichedMetadata {
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub year: Option<i32>,
    pub venue: Option<String>,
    pub doi: Option<String>,
    pub abstract_text: Option<String>,
    pub pdf_url: Option<String>,
}

/// On-demand metadata enrichment via OpenAlex + Crossref (cached in SQLite `entry_references`).
pub async fn enrich_entry_reference(
    pool: &SqlitePool,
    reference_id: i64,
) -> Result<EntryReference> {
    let current = get_entry_reference_by_id(pool, reference_id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("Reference not found"))?;

    // Return cached result immediately if already enriched with key metadata
    if current.enriched_at.is_some()
        && (current.abstract_text.is_some() || current.doi.is_some())
    {
        return Ok(current);
    }

    let doi = current
        .doi
        .as_deref()
        .and_then(|d| normalize_doi(d).ok())
        .or_else(|| {
            extract_doi_from_text(&current.raw_text).and_then(|d| normalize_doi(&d).ok())
        });
    let arxiv_id = extract_arxiv_id_from_text(&current.raw_text)
        .and_then(|id| normalize_arxiv_id(&id));

    let mut enriched = EnrichedMetadata::default();

    // 1. Direct DOI / arXiv lookup via existing resolver
    if (doi.is_some() || arxiv_id.is_some())
        && let Some(meta) = resolve_best_metadata(doi.as_deref(), arxiv_id.as_deref()).await
    {
        enriched.title = meta.title;
        enriched.authors = meta.citation.authors;
        enriched.year = meta
            .citation
            .date
            .as_deref()
            .and_then(crate::filename::extract_year)
            .and_then(|y| y.parse::<i32>().ok());
        enriched.venue = meta.citation.publication_title;
        enriched.doi = meta.citation.doi.or(doi.clone());
        enriched.abstract_text = meta.citation.abstract_text;
        enriched.pdf_url = meta.pdf_url;
    }

    // 2. Title-based search on OpenAlex + Crossref if still missing abstract or DOI
    if enriched.abstract_text.is_none() || enriched.doi.is_none() {
        let query_title = current
            .title
            .as_deref()
            .filter(|t| t.len() >= 10)
            .unwrap_or(&current.raw_text);
        let (oa, cr) = tokio::join!(
            search_openalex_by_title(query_title, current.year),
            search_crossref_by_query(query_title, current.year)
        );
        if let Some(oa) = oa {
            merge_enriched(&mut enriched, oa);
        }
        if let Some(cr) = cr {
            merge_enriched(&mut enriched, cr);
        }
    }

    let merged_title = enriched.title.or(current.title);
    let merged_authors = if !enriched.authors.is_empty() {
        enriched.authors
    } else {
        current.authors
    };
    let merged_authors_json = if merged_authors.is_empty() {
        None
    } else {
        serde_json::to_string(&merged_authors).ok()
    };
    let merged_year = enriched.year.or(current.year);
    let merged_venue = enriched.venue.or(current.venue);
    let merged_doi = enriched.doi.or(current.doi);
    let merged_abstract = enriched.abstract_text.or(current.abstract_text);
    let merged_pdf_url = enriched.pdf_url.or(current.pdf_url);

    sqlx::query(
        r#"
        UPDATE entry_references
        SET title = ?,
            authors_json = ?,
            year = ?,
            venue = ?,
            doi = ?,
            abstract = ?,
            pdf_url = ?,
            enriched_at = datetime('now')
        WHERE id = ?
        "#,
    )
    .bind(&merged_title)
    .bind(&merged_authors_json)
    .bind(merged_year)
    .bind(&merged_venue)
    .bind(&merged_doi)
    .bind(&merged_abstract)
    .bind(&merged_pdf_url)
    .bind(reference_id)
    .execute(pool)
    .await?;

    // Re-run local library matching in case enrichment uncovered a DOI or canonical title
    match_references_to_library(pool, current.entry_id).await?;

    get_entry_reference_by_id(pool, reference_id)
        .await?
        .ok_or_else(|| anyhow::anyhow!("Reference disappeared after enrichment"))
}

fn merge_enriched(target: &mut EnrichedMetadata, src: EnrichedMetadata) {
    if target.title.is_none() {
        target.title = src.title;
    }
    if target.authors.is_empty() {
        target.authors = src.authors;
    }
    if target.year.is_none() {
        target.year = src.year;
    }
    if target.venue.is_none() {
        target.venue = src.venue;
    }
    if target.doi.is_none() {
        target.doi = src.doi;
    }
    if target.abstract_text.is_none() {
        target.abstract_text = src.abstract_text;
    }
    if target.pdf_url.is_none() {
        target.pdf_url = src.pdf_url;
    }
}

fn candidate_year_distance(expected_year: Option<i32>, year: Option<i32>) -> u32 {
    match expected_year {
        None => 0,
        Some(expected) => year.map_or(u32::MAX, |year| expected.abs_diff(year)),
    }
}

async fn search_openalex_by_title(query: &str, expected_year: Option<i32>) -> Option<EnrichedMetadata> {
    let mut url = Url::parse("https://api.openalex.org/works").ok()?;
    url.query_pairs_mut()
        .append_pair("search", query)
        .append_pair("per-page", "3");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("Wren/0.1 (Academic Reference Manager)")
        .build()
        .ok()?;

    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let results = json.get("results")?.as_array()?;

    let mut best: Option<(f64, EnrichedMetadata)> = None;
    for work in results {
        let Some(title) = work.get("title").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        let year = work.get("publication_year").and_then(Value::as_i64).map(|y| y as i32);
        if let (Some(ey), Some(wy)) = (expected_year, year)
            && (ey - wy).abs() > 2
        {
            continue;
        }
        let sim = title_similarity(query, title);
        if sim < 0.72 {
            continue;
        }
        let authors: Vec<String> = work
            .get("authorships")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| a.pointer("/author/display_name").and_then(Value::as_str))
                    .map(ToOwned::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        let venue = work
            .pointer("/primary_location/source/display_name")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let doi = work
            .get("doi")
            .and_then(Value::as_str)
            .and_then(|d| normalize_doi(d).ok());
        let abstract_text = work
            .get("abstract_inverted_index")
            .and_then(reconstruct_inverted_abstract);
        let pdf_url = [
            work.pointer("/best_oa_location/pdf_url"),
            work.pointer("/primary_location/pdf_url"),
            work.pointer("/open_access/oa_url"),
        ]
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .find_map(web_url)
        .map(String::from);

        let candidate = EnrichedMetadata {
            title: Some(title.to_string()),
            authors,
            year,
            venue,
            doi,
            abstract_text,
            pdf_url,
        };
        if best.as_ref().is_none_or(|(score, metadata)| {
            sim > *score
                || (sim == *score
                    && candidate_year_distance(expected_year, year)
                        < candidate_year_distance(expected_year, metadata.year))
        }) {
            best = Some((sim, candidate));
        }
    }

    best.map(|(_, m)| m)
}

async fn search_crossref_by_query(query: &str, expected_year: Option<i32>) -> Option<EnrichedMetadata> {
    let mut url = Url::parse("https://api.crossref.org/works").ok()?;
    url.query_pairs_mut()
        .append_pair("query.bibliographic", query)
        .append_pair("rows", "3");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("Wren/0.1 (Academic Reference Manager)")
        .build()
        .ok()?;

    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let items = json.pointer("/message/items")?.as_array()?;

    let mut best: Option<(f64, EnrichedMetadata)> = None;
    for item in items {
        let Some(title) = item
            .get("title")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(Value::as_str)
            .map(str::trim)
        else {
            continue;
        };
        let year = item
            .pointer("/issued/date-parts/0/0")
            .and_then(Value::as_i64)
            .map(|y| y as i32);
        if let (Some(ey), Some(wy)) = (expected_year, year)
            && (ey - wy).abs() > 2
        {
            continue;
        }
        let sim = title_similarity(query, title);
        if sim < 0.72 {
            continue;
        }
        let authors: Vec<String> = item
            .get("author")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|a| {
                        let given = a.get("given").and_then(Value::as_str).unwrap_or("");
                        let family = a.get("family").and_then(Value::as_str).unwrap_or("");
                        let full = format!("{given} {family}").trim().to_string();
                        if full.is_empty() { None } else { Some(full) }
                    })
                    .collect()
            })
            .unwrap_or_default();
        let venue = item
            .get("container-title")
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let doi = item
            .get("DOI")
            .and_then(Value::as_str)
            .and_then(|d| normalize_doi(d).ok());
        let abstract_text = item
            .get("abstract")
            .and_then(Value::as_str)
            .map(strip_xml_tags)
            .filter(|s| !s.is_empty());

        let candidate = EnrichedMetadata {
            title: Some(title.to_string()),
            authors,
            year,
            venue,
            doi,
            abstract_text,
            pdf_url: None,
        };
        if best.as_ref().is_none_or(|(score, metadata)| {
            sim > *score
                || (sim == *score
                    && candidate_year_distance(expected_year, year)
                        < candidate_year_distance(expected_year, metadata.year))
        }) {
            best = Some((sim, candidate));
        }
    }

    best.map(|(_, m)| m)
}

fn reconstruct_inverted_abstract(inverted: &Value) -> Option<String> {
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
    let cleaned = strip_xml_tags(&text);
    if cleaned.is_empty() { None } else { Some(cleaned) }
}

fn strip_xml_tags(input: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    collapse_whitespace(&re.replace_all(input, " "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bracket_numbered_references_with_pages_and_dois() {
        let md = r#"<!-- page 1 -->

Introduction text citing [1, 2].

<!-- page 14 -->

## References

[1] Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit. "Attention Is All You Need." Advances in Neural Information Processing Systems, 2017. arXiv:1706.03762

[2] Percy Liang, Rishi Bommasani, Tony Lee. Holistic Evaluation of Language Models. Transactions on Machine Learning Research, 2023. https://doi.org/10.48550/arXiv.2211.09110

<!-- page 15 -->

[3]
Jacob Devlin, Ming-Wei Chang, Kenton Lee, Kristina Toutanova.
BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding.
NAACL-HLT, 2019. doi:10.18653/v1/N19-1423

[4] G. F. Smoot et al. Structure in the COBE differential microwave radiometer first-year maps. 1992.

## Appendix A

Extra experimental details.
"#;

        let pages = split_markdown_into_pages(md);
        let refs = parse_references_from_pages(&pages);
        assert_eq!(refs.len(), 4);

        assert_eq!(refs[0].ref_number, Some(1));
        assert_eq!(refs[0].page_number, Some(14));
        assert_eq!(refs[0].year, Some(2017));
        assert_eq!(refs[0].title.as_deref(), Some("Attention Is All You Need"));
        assert_eq!(refs[0].arxiv_id.as_deref(), Some("1706.03762"));
        assert_eq!(
            refs[0].pdf_url.as_deref(),
            Some("https://arxiv.org/pdf/1706.03762.pdf")
        );

        assert_eq!(refs[1].ref_number, Some(2));
        assert_eq!(refs[1].year, Some(2023));
        assert_eq!(
            refs[1].doi.as_deref(),
            Some("10.48550/arxiv.2211.09110")
        );

        assert_eq!(refs[2].ref_number, Some(3));
        assert_eq!(refs[2].page_number, Some(15));
        assert_eq!(refs[2].year, Some(2019));
        assert_eq!(refs[2].doi.as_deref(), Some("10.18653/v1/n19-1423"));

        assert_eq!(refs[3].authors, vec!["G. F. Smoot"]);
        assert_eq!(
            refs[3].title.as_deref(),
            Some("Structure in the COBE differential microwave radiometer first-year maps")
        );
    }

    #[test]
    fn parses_author_year_references() {
        let pages = vec![
            PageTextInput {
                page_number: 1,
                text: "See (Liang et al., 2021; Patel & Nakamura, 2023).".into(),
            },
            PageTextInput {
                page_number: 11,
                text: r#"References

Liang, P., Bommasani, R., & Lee, T. (2021). Holistic evaluation of language models. Transactions on Machine Learning Research.

Patel, S., & Nakamura, K. (2023). Scholarly reading interfaces for dense PDFs. Proceedings of CHI 2023. https://doi.org/10.1145/3544548.3581001
"#
                .into(),
            },
        ];

        let refs = parse_references_from_pages(&pages);
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].ref_number, None);
        assert_eq!(refs[0].cite_label.as_deref(), Some("Liang et al., 2021"));
        assert_eq!(refs[0].year, Some(2021));
        assert_eq!(
            refs[0].title.as_deref(),
            Some("Holistic evaluation of language models")
        );

        assert_eq!(refs[1].cite_label.as_deref(), Some("Patel & Nakamura, 2023"));
        assert_eq!(refs[1].year, Some(2023));
        assert_eq!(refs[1].doi.as_deref(), Some("10.1145/3544548.3581001"));
        assert_eq!(refs[1].page_number, Some(11));
    }

    #[tokio::test]
    async fn stores_and_matches_references_against_local_library() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let pool = crate::db::connection::create_pool(&dir.path().join("wren.db")).await?;
        crate::db::migrations::run_migrations(&pool).await?;

        // Source paper (entry 1)
        let source_id: i64 = sqlx::query_scalar(
            "INSERT INTO entries (key, item_type_id, title, date)
             SELECT 'source-paper', id, 'Source Paper', '2025' FROM item_types WHERE name = 'journalArticle'
             RETURNING id",
        )
        .fetch_one(&pool)
        .await?;

        // Local library entry 2: matches by DOI
        let doi_match_id: i64 = sqlx::query_scalar(
            "INSERT INTO entries (key, item_type_id, title, date, citekey)
             SELECT 'bert-paper', id, 'BERT: Pre-training of Deep Bidirectional Transformers', '2019', 'devlin2019bert'
             FROM item_types WHERE name = 'journalArticle'
             RETURNING id",
        )
        .fetch_one(&pool)
        .await?;
        sqlx::query(
            "INSERT INTO entry_fields (entry_id, field_id, value)
             SELECT ?, id, '10.18653/v1/N19-1423' FROM fields WHERE name = 'DOI'",
        )
        .bind(doi_match_id)
        .execute(&pool)
        .await?;
        // Add a note attachment to doi_match_id so matched_has_notes is true
        sqlx::query(
            "INSERT INTO attachments (key, entry_id, attachment_type_id, title)
             SELECT 'note-bert', ?, id, 'Reading Notes' FROM attachment_types WHERE name = 'note'",
        )
        .bind(doi_match_id)
        .execute(&pool)
        .await?;

        // Local library entry 3: matches by normalized title + year
        let title_match_id: i64 = sqlx::query_scalar(
            "INSERT INTO entries (key, item_type_id, title, date, citekey)
             SELECT 'attention-paper', id, 'Attention Is All You Need', '2017', 'vaswani2017attention'
             FROM item_types WHERE name = 'conferencePaper'
             RETURNING id",
        )
        .fetch_one(&pool)
        .await?;

        let parsed = vec![
            build_parsed_reference(
                Some(1),
                Some("[1]".into()),
                "Ashish Vaswani et al. \"Attention Is All You Need.\" NeurIPS, 2017.",
                12,
            ),
            build_parsed_reference(
                Some(2),
                Some("[2]".into()),
                "Jacob Devlin et al. BERT. NAACL, 2019. doi:10.18653/v1/N19-1423",
                12,
            ),
            build_parsed_reference(
                Some(3),
                Some("[3]".into()),
                "Jane Doe. Unrelated External Paper. Nature, 2024.",
                13,
            ),
        ];

        let saved = save_parsed_references(&pool, source_id, &parsed, true).await?;
        assert_eq!(saved.len(), 3);

        assert_eq!(saved[0].matched_entry_id, Some(title_match_id));
        assert_eq!(
            saved[0].matched_entry_citekey.as_deref(),
            Some("vaswani2017attention")
        );
        assert!(!saved[0].matched_has_notes);

        assert_eq!(saved[1].matched_entry_id, Some(doi_match_id));
        assert!(saved[1].matched_has_notes);

        assert_eq!(saved[2].matched_entry_id, None);
        assert!(!saved[2].matched_has_notes);

        Ok(())
    }
}
