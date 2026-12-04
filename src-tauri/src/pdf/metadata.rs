use anyhow::{Context, Result};
use lopdf::Document;
use regex::Regex;
use std::path::Path;
use std::sync::OnceLock;

/// Extracted PDF Info dictionary metadata (used by legacy PDF import).
#[derive(Debug, Clone, Default)]
pub struct PdfMetadata {
    pub title: Option<String>,
    pub author: Option<String>,
    pub subject: Option<String>,
    pub keywords: Option<String>,
    pub creator: Option<String>,
    pub producer: Option<String>,
    pub page_count: i32,
}

/// Rich metadata extracted directly from a PDF's Info dict, XMP stream, and first pages of text.
#[derive(Debug, Clone, Default)]
pub struct ParsedPdfMetadata {
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub date: Option<String>,
    pub doi: Option<String>,
    pub arxiv_id: Option<String>,
    pub abstract_text: Option<String>,
    pub publication_title: Option<String>,
    pub volume: Option<String>,
    pub issue: Option<String>,
    pub pages: Option<String>,
    pub page_count: i32,
    pub text_preview: Option<String>,
}

/// Check whether `bytes` contains a valid `%PDF-` header within the first 1024 bytes.
pub fn is_valid_pdf(bytes: &[u8]) -> bool {
    let header_len = bytes.len().min(1024);
    bytes[..header_len].windows(5).any(|w| w == b"%PDF-")
}

/// Extract metadata from a PDF file using lopdf.
pub fn extract_metadata(path: &Path) -> Result<PdfMetadata> {
    let doc = Document::load(path)
        .with_context(|| format!("Failed to load PDF: {}", path.display()))?;
    Ok(extract_info_from_doc(&doc))
}

/// Extract rich metadata (Info dictionary, XMP XML, first-pages text, DOI, arXiv ID)
/// from raw PDF bytes. Runs synchronously — call inside `spawn_blocking` from async contexts.
pub fn parse_pdf_metadata(bytes: &[u8]) -> Result<ParsedPdfMetadata> {
    if !is_valid_pdf(bytes) {
        anyhow::bail!("Not a valid PDF file");
    }

    let doc = Document::load_mem(bytes).context("Failed to parse PDF document")?;
    let info = extract_info_from_doc(&doc);
    let creation_date = extract_creation_date(&doc);
    let xmp = extract_xmp_xml(&doc, bytes).map(|xml| parse_xmp(&xml));

    // Fast text preview from first 2 pages: prefer pdfium, fall back to lopdf.
    let text_preview = crate::docparse::pdf::extract_pdf_text_preview(bytes, 2)
        .ok()
        .filter(|t| t.trim().len() >= 20)
        .or_else(|| {
            let pages: Vec<u32> = doc.get_pages().keys().copied().take(2).collect();
            if pages.is_empty() {
                None
            } else {
                doc.extract_text(&pages)
                    .ok()
                    .filter(|t| t.trim().len() >= 20)
            }
        });

    let mut out = ParsedPdfMetadata {
        page_count: info.page_count,
        text_preview: text_preview.as_deref().map(|t| truncate_chars(t, 6000)),
        ..Default::default()
    };

    // 1. DOI: XMP -> Info fields -> first-pages text
    out.doi = xmp
        .as_ref()
        .and_then(|x| x.doi.clone())
        .or_else(|| {
            [&info.subject, &info.keywords, &info.title]
                .into_iter()
                .flatten()
                .find_map(|s| extract_doi_from_text(s))
        })
        .or_else(|| text_preview.as_deref().and_then(extract_doi_from_text));

    // 2. arXiv ID: XMP -> Info fields -> first-pages text
    out.arxiv_id = xmp
        .as_ref()
        .and_then(|x| x.arxiv_id.clone())
        .or_else(|| {
            [&info.subject, &info.keywords, &info.title, &info.creator]
                .into_iter()
                .flatten()
                .find_map(|s| extract_arxiv_id_from_text(s))
        })
        .or_else(|| text_preview.as_deref().and_then(extract_arxiv_id_from_text));

    // 3. Title: XMP -> Info -> first-page text heuristic (ignoring bogus titles)
    out.title = xmp
        .as_ref()
        .and_then(|x| x.title.as_deref())
        .and_then(clean_pdf_title)
        .or_else(|| info.title.as_deref().and_then(clean_pdf_title))
        .or_else(|| text_preview.as_deref().and_then(guess_title_from_text));

    // 4. Authors: XMP -> Info
    if let Some(xmp_authors) = xmp.as_ref().map(|x| &x.authors).filter(|a| !a.is_empty()) {
        out.authors = xmp_authors.clone();
    } else if let Some(ref author_str) = info.author {
        out.authors = split_authors_string(author_str);
    }

    // 5. Date: XMP cover/create date -> Info CreationDate
    out.date = xmp
        .as_ref()
        .and_then(|x| x.date.clone())
        .or(creation_date);

    // 6. Publication details from XMP
    if let Some(ref x) = xmp {
        out.publication_title = x.publication_title.clone();
        out.volume = x.volume.clone();
        out.issue = x.issue.clone();
        out.pages = x.pages.clone();
        out.abstract_text = x.abstract_text.clone();
    }

    // 7. Abstract fallback from Info Subject (if long enough to look like an abstract) or first-page text
    if out.abstract_text.is_none() {
        out.abstract_text = info
            .subject
            .as_deref()
            .map(str::trim)
            .filter(|s| s.len() >= 80 && !s.to_ascii_lowercase().starts_with("doi:"))
            .map(ToOwned::to_owned)
            .or_else(|| text_preview.as_deref().and_then(guess_abstract_from_text));
    }

    Ok(out)
}

fn extract_info_from_doc(doc: &Document) -> PdfMetadata {
    let page_count = doc.get_pages().len() as i32;
    let mut metadata = PdfMetadata {
        page_count,
        ..Default::default()
    };

    if let Some(info) = get_info_dictionary(doc) {
        metadata.title = get_text_string(info, b"Title");
        metadata.author = get_text_string(info, b"Author");
        metadata.subject = get_text_string(info, b"Subject");
        metadata.keywords = get_text_string(info, b"Keywords");
        metadata.creator = get_text_string(info, b"Creator");
        metadata.producer = get_text_string(info, b"Producer");
    }

    metadata
}

fn get_info_dictionary(doc: &Document) -> Option<&lopdf::Dictionary> {
    let info_obj = doc.trailer.get(b"Info").ok()?;
    match info_obj {
        lopdf::Object::Reference(id) => doc.get_dictionary(*id).ok(),
        lopdf::Object::Dictionary(dict) => Some(dict),
        _ => None,
    }
}

fn extract_creation_date(doc: &Document) -> Option<String> {
    let info = get_info_dictionary(doc)?;
    let raw = get_text_string(info, b"CreationDate")
        .or_else(|| get_text_string(info, b"ModDate"))?;
    parse_pdf_date(&raw)
}

/// Parse PDF date strings like `D:20240115123045Z` or ISO `2024-01-15` into `YYYY-MM-DD` or `YYYY`.
pub fn parse_pdf_date(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("D:")
        .or_else(|| trimmed.strip_prefix("d:"))
        .unwrap_or(trimmed);

    // ISO-ish: YYYY-MM-DD or YYYY/MM/DD or YYYY-MM or YYYY
    static ISO_RE: OnceLock<Regex> = OnceLock::new();
    let iso_re = ISO_RE.get_or_init(|| {
        Regex::new(r"^((?:19|20)\d{2})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?(?:$|T|\s)").unwrap()
    });
    if let Some(caps) = iso_re.captures(stripped) {
        let year: u32 = caps.get(1)?.as_str().parse().ok()?;
        if !(1900..=2100).contains(&year) {
            return None;
        }
        return match (caps.get(2), caps.get(3)) {
            (Some(m), Some(d)) => {
                let month: u32 = m.as_str().parse().ok()?;
                let day: u32 = d.as_str().parse().ok()?;
                if (1..=12).contains(&month) && (1..=31).contains(&day) {
                    Some(format!("{year:04}-{month:02}-{day:02}"))
                } else {
                    Some(format!("{year:04}"))
                }
            }
            (Some(m), None) => {
                let month: u32 = m.as_str().parse().ok()?;
                if (1..=12).contains(&month) {
                    Some(format!("{year:04}-{month:02}"))
                } else {
                    Some(format!("{year:04}"))
                }
            }
            _ => Some(format!("{year:04}")),
        };
    }

    // Compact PDF date: YYYYMMDD...
    if stripped.len() >= 4 && stripped[..4].bytes().all(|b| b.is_ascii_digit()) {
        let year: u32 = stripped[..4].parse().ok()?;
        if !(1900..=2100).contains(&year) {
            return None;
        }
        if stripped.len() >= 8 && stripped[4..8].bytes().all(|b| b.is_ascii_digit()) {
            let month: u32 = stripped[4..6].parse().ok()?;
            let day: u32 = stripped[6..8].parse().ok()?;
            if (1..=12).contains(&month) && (1..=31).contains(&day) {
                return Some(format!("{year:04}-{month:02}-{day:02}"));
            }
        }
        if stripped.len() >= 6 && stripped[4..6].bytes().all(|b| b.is_ascii_digit()) {
            let month: u32 = stripped[4..6].parse().ok()?;
            if (1..=12).contains(&month) {
                return Some(format!("{year:04}-{month:02}"));
            }
        }
        return Some(format!("{year:04}"));
    }

    None
}

#[derive(Default)]
struct XmpMetadata {
    title: Option<String>,
    authors: Vec<String>,
    doi: Option<String>,
    arxiv_id: Option<String>,
    date: Option<String>,
    abstract_text: Option<String>,
    publication_title: Option<String>,
    volume: Option<String>,
    issue: Option<String>,
    pages: Option<String>,
}

fn extract_xmp_xml(doc: &Document, raw_bytes: &[u8]) -> Option<String> {
    // Try catalog /Metadata stream first
    if let Ok(root_ref) = doc.trailer.get(b"Root")
        && let Ok(root_id) = root_ref.as_reference()
        && let Ok(catalog) = doc.get_dictionary(root_id)
        && let Ok(meta_obj) = catalog.get(b"Metadata")
        && let Ok(meta_id) = meta_obj.as_reference()
        && let Ok(lopdf::Object::Stream(stream)) = doc.get_object(meta_id)
    {
        let content = stream
            .decompressed_content()
            .unwrap_or_else(|_| stream.content.clone());
        if let Ok(xml) = String::from_utf8(content)
            && xml.contains("xmpmeta")
        {
            return Some(xml);
        }
    }

    // Fallback: scan uncompressed raw bytes for <x:xmpmeta ... </x:xmpmeta>
    let start = raw_bytes.windows(10).position(|w| w == b"<x:xmpmeta")?;
    let end_rel = raw_bytes[start..]
        .windows(12)
        .position(|w| w == b"</x:xmpmeta>")?;
    let slice = &raw_bytes[start..start + end_rel + 12];
    if slice.len() <= 512 * 1024 {
        String::from_utf8(slice.to_vec()).ok()
    } else {
        None
    }
}

fn parse_xmp(xml: &str) -> XmpMetadata {
    let mut out = XmpMetadata::default();

    // DOI from prism:doi, pdfx:doi, or dc:identifier
    out.doi = xml_tag_or_attr(xml, "prism:doi")
        .or_else(|| xml_tag_or_attr(xml, "pdfx:doi"))
        .or_else(|| xml_tag_or_attr(xml, "dc:identifier"))
        .and_then(|s| extract_doi_from_text(&s));

    out.arxiv_id = xml_tag_or_attr(xml, "dc:identifier")
        .or_else(|| xml_tag_or_attr(xml, "pdfx:arxiv"))
        .and_then(|s| extract_arxiv_id_from_text(&s));

    out.title = xml_rdf_list_or_text(xml, "dc:title").into_iter().next();
    out.authors = xml_rdf_list_or_text(xml, "dc:creator");
    out.abstract_text = xml_rdf_list_or_text(xml, "dc:description")
        .into_iter()
        .next()
        .filter(|s| s.len() >= 40);
    out.publication_title = xml_tag_or_attr(xml, "prism:publicationName");
    out.volume = xml_tag_or_attr(xml, "prism:volume");
    out.issue = xml_tag_or_attr(xml, "prism:number");

    let start_page = xml_tag_or_attr(xml, "prism:startingPage");
    let end_page = xml_tag_or_attr(xml, "prism:endingPage");
    out.pages = match (start_page, end_page) {
        (Some(s), Some(e)) if s != e => Some(format!("{s}–{e}")),
        (Some(s), _) => Some(s),
        (None, Some(e)) => Some(e),
        (None, None) => xml_tag_or_attr(xml, "prism:pageRange"),
    };

    out.date = xml_tag_or_attr(xml, "prism:coverDate")
        .or_else(|| xml_tag_or_attr(xml, "prism:publicationDate"))
        .or_else(|| xml_tag_or_attr(xml, "xmp:CreateDate"))
        .and_then(|d| parse_pdf_date(&d));

    out
}

fn xml_tag_or_attr(xml: &str, name: &str) -> Option<String> {
    // Check element <name ...>content</name>
    let open = format!("<{name}");
    let close = format!("</{name}>");
    if let Some(start) = xml.find(&open) {
        let after_open = &xml[start + open.len()..];
        let next_char = after_open.as_bytes().first().copied();
        if matches!(next_char, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n'))
            && let Some(gt) = after_open.find('>')
        {
            let body_start = &after_open[gt + 1..];
            if let Some(end) = body_start.find(&close) {
                let inner = strip_xml_tags(&body_start[..end]);
                let cleaned = unescape_xml(&inner).trim().to_owned();
                if !cleaned.is_empty() {
                    return Some(cleaned);
                }
            }
        }
    }

    // Check attribute name="value"
    let attr = format!("{name}=\"");
    if let Some(start) = xml.find(&attr) {
        let rest = &xml[start + attr.len()..];
        if let Some(end) = rest.find('"') {
            let cleaned = unescape_xml(&rest[..end]).trim().to_owned();
            if !cleaned.is_empty() {
                return Some(cleaned);
            }
        }
    }

    None
}

fn xml_rdf_list_or_text(xml: &str, name: &str) -> Vec<String> {
    let open = format!("<{name}");
    let close = format!("</{name}>");
    let Some(start) = xml.find(&open) else {
        return Vec::new();
    };
    let after_open = &xml[start + open.len()..];
    let Some(gt) = after_open.find('>') else {
        return Vec::new();
    };
    let body_start = &after_open[gt + 1..];
    let Some(end) = body_start.find(&close) else {
        return Vec::new();
    };
    let body = &body_start[..end];

    static LI_RE: OnceLock<Regex> = OnceLock::new();
    let li_re = LI_RE.get_or_init(|| Regex::new(r"(?s)<rdf:li\b[^>]*>(.*?)</rdf:li>").unwrap());
    let items: Vec<String> = li_re
        .captures_iter(body)
        .filter_map(|cap| {
            let text = unescape_xml(&strip_xml_tags(cap.get(1)?.as_str()));
            let collapsed = collapse_whitespace(&text);
            (!collapsed.is_empty()).then_some(collapsed)
        })
        .collect();

    if !items.is_empty() {
        return items;
    }

    let plain = collapse_whitespace(&unescape_xml(&strip_xml_tags(body)));
    if plain.is_empty() {
        Vec::new()
    } else {
        vec![plain]
    }
}

fn strip_xml_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    for ch in input.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

pub fn unescape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let replacement = match entity {
                "amp" => Some("&".to_owned()),
                "lt" => Some("<".to_owned()),
                "gt" => Some(">".to_owned()),
                "quot" => Some("\"".to_owned()),
                "apos" => Some("'".to_owned()),
                s if s.starts_with("#x") || s.starts_with("#X") => u32::from_str_radix(&s[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                s if s.starts_with('#') => s[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(rep) = replacement {
                out.push_str(&rep);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Extract the first valid DOI found inside arbitrary text.
pub fn extract_doi_from_text(text: &str) -> Option<String> {
    static DOI_RE: OnceLock<Regex> = OnceLock::new();
    let re = DOI_RE.get_or_init(|| Regex::new(r"(?i)\b(10\.\d{4,9}/[^\s\]\)>,;\x22'<>]+)").unwrap());
    for cap in re.captures_iter(text) {
        let mut candidate = cap.get(1)?.as_str().trim();
        // Trim trailing punctuation commonly attached in prose/citations
        while let Some(last) = candidate.chars().last() {
            if matches!(last, '.' | ',' | ';' | ':' | ')' | ']' | '}') {
                // Keep ')' if there's an unmatched '(' inside the DOI
                if last == ')' && candidate.matches('(').count() >= candidate.matches(')').count() {
                    break;
                }
                candidate = &candidate[..candidate.len() - last.len_utf8()];
            } else {
                break;
            }
        }
        if candidate.len() >= 8 && candidate.len() <= 512 && candidate.contains('/') {
            return Some(candidate.to_ascii_lowercase());
        }
    }
    None
}

/// Extract an arXiv identifier (e.g. `2401.12345` or `cs/0102003`) from text or URL.
pub fn extract_arxiv_id_from_text(text: &str) -> Option<String> {
    static ARXIV_RE: OnceLock<Regex> = OnceLock::new();
    let re = ARXIV_RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:arxiv(?:\.org/(?:abs|pdf|html)/|:)\s*)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7}(?:v\d+)?)",
        )
        .unwrap()
    });
    if let Some(cap) = re.captures(text) {
        let id = cap.get(1)?.as_str().trim().trim_end_matches(".pdf");
        return Some(id.to_owned());
    }
    // Also check arXiv DOI format: 10.48550/arXiv.2401.12345
    static ARXIV_DOI_RE: OnceLock<Regex> = OnceLock::new();
    let doi_re = ARXIV_DOI_RE
        .get_or_init(|| Regex::new(r"(?i)10\.48550/arxiv\.(\d{4}\.\d{4,5}(?:v\d+)?)").unwrap());
    doi_re
        .captures(text)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_owned())
}

/// Filter out common junk embedded PDF titles (Word filenames, arXiv IDs, `.pdf`/`.tex` names).
pub fn clean_pdf_title(raw: &str) -> Option<String> {
    let cleaned = collapse_whitespace(raw);
    if cleaned.len() < 4 {
        return None;
    }
    let lower = cleaned.to_ascii_lowercase();
    if lower == "untitled"
        || lower == "document"
        || lower.starts_with("microsoft word")
        || lower.starts_with("microsoft powerpoint")
        || lower.starts_with("latex")
        || lower.starts_with("arxiv:")
        || lower.ends_with(".pdf")
        || lower.ends_with(".dvi")
        || lower.ends_with(".tex")
        || lower.ends_with(".doc")
        || lower.ends_with(".docx")
        || lower.ends_with(".ps")
    {
        return None;
    }
    // Single-token filename-like titles without spaces (e.g. "2401.12345" or "paper_final_v2")
    if !cleaned.contains(' ') && (cleaned.contains('_') || cleaned.contains('.') || cleaned.chars().all(|c| c.is_ascii_digit())) {
        return None;
    }
    Some(cleaned)
}

/// Split an Info dictionary author string into individual names.
pub fn split_authors_string(author: &str) -> Vec<String> {
    let mut names: Vec<String> = author
        .split(';')
        .map(|name| collapse_whitespace(name))
        .filter(|name| !name.is_empty())
        .collect();

    if names.len() == 1 {
        let single = &names[0];
        if single.contains(" and ") {
            names = single
                .split(" and ")
                .map(collapse_whitespace)
                .filter(|name| !name.is_empty())
                .collect();
        } else if single.contains(',') {
            let comma_parts: Vec<&str> = single.split(',').collect();
            if comma_parts.len() > 2
                || (comma_parts.len() == 2 && comma_parts.iter().all(|p| p.trim().contains(' ')))
            {
                names = single
                    .split(',')
                    .map(collapse_whitespace)
                    .filter(|name| !name.is_empty())
                    .collect();
            }
        }
    }

    names
}

/// Heuristic fallback to guess a paper title from leading lines of page 1 text.
fn guess_title_from_text(text: &str) -> Option<String> {
    let mut title_lines: Vec<String> = Vec::new();
    for raw_line in text.lines().take(25) {
        let line = collapse_whitespace(raw_line);
        if line.is_empty() {
            if !title_lines.is_empty() {
                break;
            }
            continue;
        }
        let lower = line.to_ascii_lowercase();
        // Skip common running headers / arXiv stamps / publication headers
        if lower.starts_with("arxiv:")
            || lower.starts_with("published ")
            || lower.starts_with("preprint")
            || lower.starts_with("proceedings of ")
            || lower.starts_with("accepted ")
            || lower.starts_with("doi:")
            || lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.contains('@')
            || line.len() <= 3
            || line.chars().all(|c| c.is_ascii_digit() || c == '.')
        {
            if !title_lines.is_empty() {
                break;
            }
            continue;
        }
        if lower == "abstract" || lower.starts_with("abstract ") || lower.starts_with("abstract:") {
            break;
        }
        title_lines.push(line);
        if title_lines.len() >= 3 || title_lines.iter().map(|l| l.len()).sum::<usize>() >= 120 {
            break;
        }
    }

    let joined = title_lines.join(" ");
    if joined.len() >= 10 && joined.len() <= 300 {
        clean_pdf_title(&joined)
    } else {
        None
    }
}

/// Heuristic fallback to extract an abstract paragraph from first-page text.
fn guess_abstract_from_text(text: &str) -> Option<String> {
    static ABS_RE: OnceLock<Regex> = OnceLock::new();
    let re = ABS_RE.get_or_init(|| {
        Regex::new(r"(?is)\babstract\b[\s:—–.-]*\n?(.{80,2500}?)(?:\n\s*(?:1[\s.]+introduction|introduction\b|keywords\b|index terms\b)|\n\s*\n\s*\n|$)")
            .unwrap()
    });
    let cap = re.captures(text)?;
    let raw = cap.get(1)?.as_str();
    let cleaned = collapse_whitespace(raw);
    (cleaned.len() >= 60).then_some(cleaned)
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    text.chars().take(max_chars).collect()
}

/// Helper to extract a text string from a PDF dictionary.
fn get_text_string(dict: &lopdf::Dictionary, key: &[u8]) -> Option<String> {
    dict.get(key)
        .ok()
        .and_then(|obj| match obj {
            lopdf::Object::String(bytes, _) => {
                // UTF-16BE with BOM
                if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
                    decode_utf16be(&bytes[2..])
                } else if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
                    String::from_utf8(bytes[3..].to_vec()).ok()
                } else if let Ok(utf8) = String::from_utf8(bytes.clone()) {
                    Some(utf8)
                } else {
                    // Fallback to Latin-1
                    Some(bytes.iter().map(|&b| b as char).collect::<String>())
                }
            }
            lopdf::Object::Name(name) => String::from_utf8(name.clone()).ok(),
            _ => None,
        })
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Decode UTF-16BE bytes to a String.
fn decode_utf16be(bytes: &[u8]) -> Option<String> {
    if !bytes.len().is_multiple_of(2) {
        return None;
    }

    let chars: Vec<u16> = bytes
        .chunks(2)
        .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
        .collect();

    String::from_utf16(&chars).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_doi_and_arxiv_from_text() {
        assert_eq!(
            extract_doi_from_text("Published in Nature. DOI: 10.1038/s41586-023-06291-2."),
            Some("10.1038/s41586-023-06291-2".to_string())
        );
        assert_eq!(
            extract_arxiv_id_from_text("arXiv:2401.12345v2 [cs.CL] 22 Jan 2024"),
            Some("2401.12345v2".to_string())
        );
        assert_eq!(
            extract_arxiv_id_from_text("https://doi.org/10.48550/arXiv.2303.08774"),
            Some("2303.08774".to_string())
        );
    }

    #[test]
    fn parses_xmp_metadata_block() {
        let xmp = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/">
            <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
                <rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"
                                 xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/">
                    <dc:title><rdf:Alt><rdf:li xml:lang="x-default">Attention &amp; Transformers</rdf:li></rdf:Alt></dc:title>
                    <dc:creator><rdf:Seq><rdf:li>Alice Smith</rdf:li><rdf:li>Bob Jones</rdf:li></rdf:Seq></dc:creator>
                    <prism:doi>10.1145/1234567.1234568</prism:doi>
                    <prism:publicationName>NeurIPS</prism:publicationName>
                    <prism:coverDate>2024-05-10</prism:coverDate>
                    <prism:startingPage>10</prism:startingPage>
                    <prism:endingPage>22</prism:endingPage>
                </rdf:Description>
            </rdf:RDF>
        </x:xmpmeta>"#;
        let parsed = parse_xmp(xmp);
        assert_eq!(parsed.title.as_deref(), Some("Attention & Transformers"));
        assert_eq!(parsed.authors, vec!["Alice Smith", "Bob Jones"]);
        assert_eq!(parsed.doi.as_deref(), Some("10.1145/1234567.1234568"));
        assert_eq!(parsed.publication_title.as_deref(), Some("NeurIPS"));
        assert_eq!(parsed.date.as_deref(), Some("2024-05-10"));
        assert_eq!(parsed.pages.as_deref(), Some("10–22"));
    }

    #[test]
    fn parses_pdf_dates_and_filters_junk_titles() {
        assert_eq!(parse_pdf_date("D:20240115123045Z"), Some("2024-01-15".to_string()));
        assert_eq!(parse_pdf_date("2023-07"), Some("2023-07".to_string()));
        assert_eq!(clean_pdf_title("Microsoft Word - paper.docx"), None);
        assert_eq!(clean_pdf_title("2401.12345.pdf"), None);
        assert_eq!(
            clean_pdf_title("Attention Is All You Need"),
            Some("Attention Is All You Need".to_string())
        );
    }

    #[test]
    fn parses_real_pdf_bytes_with_info_and_xmp() {
        use lopdf::{Dictionary, Object, Stream, dictionary};

        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
        });
        let pages = dictionary! {
            "Type" => "Pages",
            "Kids" => vec![page_id.into()],
            "Count" => 1,
        };
        doc.objects.insert(pages_id, Object::Dictionary(pages));

        let xmp = br#"<x:xmpmeta xmlns:x="adobe:ns:meta/">
            <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
                <rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"
                                 xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/">
                    <dc:title><rdf:Alt><rdf:li>Scaling Laws for Neural Language Models</rdf:li></rdf:Alt></dc:title>
                    <dc:creator><rdf:Seq><rdf:li>Jared Kaplan</rdf:li><rdf:li>Sam McCandlish</rdf:li></rdf:Seq></dc:creator>
                    <prism:doi>10.48550/arXiv.2001.08361</prism:doi>
                    <prism:coverDate>2020-01-23</prism:coverDate>
                </rdf:Description>
            </rdf:RDF>
        </x:xmpmeta>"#;
        let meta_id = doc.add_object(Stream::new(
            dictionary! { "Type" => "Metadata", "Subtype" => "XML" },
            xmp.to_vec(),
        ));
        let catalog_id = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => pages_id,
            "Metadata" => meta_id,
        });
        let info_id = doc.add_object(Dictionary::from_iter(vec![
            ("Title", Object::string_literal("2001.08361.pdf")),
            ("CreationDate", Object::string_literal("D:20200123000000Z")),
        ]));
        doc.trailer.set("Root", catalog_id);
        doc.trailer.set("Info", info_id);

        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).expect("serialize minimal pdf");

        assert!(is_valid_pdf(&bytes));
        let parsed = parse_pdf_metadata(&bytes).expect("parse pdf metadata");
        assert_eq!(parsed.page_count, 1);
        assert_eq!(
            parsed.title.as_deref(),
            Some("Scaling Laws for Neural Language Models")
        );
        assert_eq!(parsed.authors, vec!["Jared Kaplan", "Sam McCandlish"]);
        assert_eq!(parsed.doi.as_deref(), Some("10.48550/arxiv.2001.08361"));
        assert_eq!(parsed.date.as_deref(), Some("2020-01-23"));
    }
}
