// Chrome runs this function in the active tab. It cannot use module variables.
export function readActivePage() {
  const meta = {};
  const metaKeys = new Set([
    'dc.identifier',
    'dc.title',
    'dc.creator',
    'dc.date',
    'dc.description',
    'og:title',
    'og:description',
    'description',
  ]);
  for (const element of document.head?.querySelectorAll('meta[content]') ?? []) {
    const key = (element.getAttribute('name') || element.getAttribute('property'))?.toLowerCase();
    if (key?.startsWith('citation_') || (key && metaKeys.has(key))) {
      (meta[key] ??= []).push(element.content);
    }
  }

  const linkedData = [...document.querySelectorAll('script[type="application/ld+json"]')]
    .slice(0, 12)
    .map((script) => script.textContent)
    .filter((value) => typeof value === 'string' && value.length <= 256 * 1024);

  const altPdfLinks = [
    ...(document.head?.querySelectorAll('link[rel~="alternate"][type="application/pdf"][href]') ?? []),
  ].map((el) => el.href);

  const embeddedPdfLinks = [
    ...document.querySelectorAll('embed[type="application/pdf"][src], object[type="application/pdf"][data], iframe[src]'),
  ]
    .map((el) => el.getAttribute('src') || el.getAttribute('data'))
    .filter((href) => typeof href === 'string' && (/\.pdf(?:[?#]|$)/i.test(href) || /(?:\/|get|stamp)pdf/i.test(href)))
    .slice(0, 5);

  // Score candidate <a href> PDF links in the page DOM, prioritizing primary paper PDFs over supplements.
  const scoredLinks = [];
  const seenHref = new Set();
  for (const anchor of document.querySelectorAll('a[href]')) {
    const href = anchor.href;
    if (!href || seenHref.has(href) || !/^https?:/i.test(href)) continue;
    const type = (anchor.getAttribute('type') || '').toLowerCase();
    const download = (anchor.getAttribute('download') || '').toLowerCase();
    const label = [
      anchor.textContent,
      anchor.getAttribute('aria-label'),
      anchor.getAttribute('title'),
    ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().toLowerCase();

    const hrefIsPdf = /\.pdf(?:[?#]|$)/i.test(href) || /\/(?:pdf|epdf)\b/i.test(href) || /[?&](?:pdf|format=pdf)/i.test(href);
    const labelIsPdf = /\b(?:download\s+pdf|view\s+pdf|full\s*text\s*pdf|get\s+pdf|pdf)\b/i.test(label);
    const attrIsPdf = type === 'application/pdf' || download.endsWith('.pdf');
    if (!hrefIsPdf && !labelIsPdf && !attrIsPdf) continue;

    let score = 0;
    if (attrIsPdf) score += 5;
    if (hrefIsPdf) score += 3;
    if (/\b(?:download\s+pdf|view\s+pdf|full\s*text\s*pdf|read\s+pdf)\b/i.test(label)) score += 4;
    else if (label === 'pdf') score += 3;
    else if (labelIsPdf) score += 1;
    if (/supplement|appendix|slides|poster|errat|corrigend|rebuttal|review/i.test(`${href} ${label}`)) {
      score -= 4;
    }

    seenHref.add(href);
    scoredLinks.push({ href, score });
  }
  scoredLinks.sort((a, b) => b.score - a.score);

  return {
    url: location.href,
    title: document.title,
    canonicalUrl: document.head?.querySelector('link[rel~="canonical"][href]')?.href,
    meta,
    linkedData,
    altPdfLinks,
    embeddedPdfLinks,
    pdfLinks: scoredLinks.slice(0, 6).map((item) => item.href),
  };
}

const clean = (value) => (typeof value === 'string' ? value.trim() || undefined : undefined);
const list = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);

export function webUrl(value, base) {
  if (!value) return undefined;
  try {
    const url = new URL(value, base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return undefined;
    url.hash = '';
    return url;
  } catch {
    return undefined;
  }
}

export function doiFrom(value) {
  const text = clean(value);
  if (!text) return undefined;
  const url = webUrl(text);
  let doi = text.replace(/^doi:\s*/i, '');
  if (url && ['doi.org', 'dx.doi.org'].includes(url.hostname)) {
    try {
      doi = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return undefined;
    }
  } else if (url) {
    const match = /\/(10\.\d{4,9}\/[^?#\s]+)/i.exec(url.pathname);
    if (match) {
      try {
        doi = decodeURIComponent(match[1]).replace(/\.pdf$/i, '');
      } catch {
        return undefined;
      }
    }
  }
  doi = doi.replace(/[.,;:\)]+$/, '');
  return doi.length <= 512 && /^10\.\d{4,9}\/\S+$/i.test(doi) ? doi.toLowerCase() : undefined;
}

export function arxivIdFrom(value) {
  const text = clean(value);
  if (!text) return undefined;
  const direct = /^(?:arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)$/i.exec(text);
  if (direct) return direct[1];
  const urlMatch = /arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)/i.exec(text);
  if (urlMatch) return urlMatch[1].replace(/\.pdf$/i, '');
  const doiMatch = /10\.48550\/arxiv\.(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(text);
  if (doiMatch) return doiMatch[1];
  return undefined;
}

export function looksLikePdfUrl(urlObj) {
  if (!urlObj) return false;
  const path = urlObj.pathname.toLowerCase();
  const search = urlObj.search.toLowerCase();
  return (
    path.endsWith('.pdf')
    || /\/(?:pdf|epdf)\//.test(path)
    || path.endsWith('/pdf')
    || path.includes('stamppdf/getpdf')
    || /[?&]format=pdf(?:&|$)/.test(search)
  );
}

export function sitePdfUrls(urlObj) {
  if (!urlObj) return [];
  const host = urlObj.hostname.toLowerCase();
  const path = urlObj.pathname;
  const candidates = [];

  if (host === 'arxiv.org' || host === 'www.arxiv.org') {
    const id = arxivIdFrom(urlObj.href);
    if (id) candidates.push(`https://arxiv.org/pdf/${id}.pdf`);
  } else if (host === 'openreview.net' || host === 'www.openreview.net') {
    const id = urlObj.searchParams.get('id');
    if (id && /^\/(?:forum|pdf)$/i.test(path)) {
      candidates.push(`https://openreview.net/pdf?id=${encodeURIComponent(id)}`);
    }
  } else if (host === 'aclanthology.org' || host === 'www.aclanthology.org') {
    const m = /^\/([A-Za-z0-9.-]+)\/?$/.exec(path);
    if (m && !m[1].endsWith('.pdf')) {
      candidates.push(`https://aclanthology.org/${m[1]}.pdf`);
    }
  } else if (host === 'www.biorxiv.org' || host === 'biorxiv.org' || host === 'www.medrxiv.org' || host === 'medrxiv.org') {
    const m = /^(\/content\/10\.\d+\/[^?#]+?)(?:\.full(?:\.pdf)?|\.abstract)?\/?$/i.exec(path);
    if (m) candidates.push(`${urlObj.origin}${m[1]}.full.pdf`);
  } else if (host === 'pmc.ncbi.nlm.nih.gov' || (host === 'www.ncbi.nlm.nih.gov' && path.startsWith('/pmc/'))) {
    const m = /^((?:\/pmc)?\/articles\/PMC\d+)\/?/i.exec(path);
    if (m) candidates.push(`${urlObj.origin}${m[1]}/pdf/`);
  } else if (host === 'proceedings.neurips.cc' || host === 'papers.nips.cc') {
    if (/-Abstract(?:-Conference)?\.html$/i.test(path)) {
      candidates.push(`${urlObj.origin}${path.replace(/\/hash\//, '/file/').replace(/-Abstract(-Conference)?\.html$/i, '-Paper$1.pdf')}`);
    }
  } else if (host === 'proceedings.mlr.press') {
    const m = /^\/(v\d+)\/([^/]+)\.html$/i.exec(path);
    if (m) candidates.push(`https://proceedings.mlr.press/${m[1]}/${m[2]}/${m[2]}.pdf`);
  } else if (host === 'dl.acm.org') {
    const m = /^\/doi\/(?:abs\/|fullHtml\/)?(10\.\d{4,9}\/.+)$/i.exec(path);
    if (m) candidates.push(`https://dl.acm.org/doi/pdf/${m[1]}`);
  } else if (host === 'www.nature.com' || host === 'nature.com') {
    const m = /^\/articles\/([^/?#]+?)(?:\.pdf)?\/?$/i.exec(path);
    if (m) candidates.push(`https://www.nature.com/articles/${m[1]}.pdf`);
  } else if (host === 'link.springer.com') {
    const m = /^\/article\/(10\.\d{4,9}\/.+)$/i.exec(path);
    if (m) candidates.push(`https://link.springer.com/content/pdf/${m[1]}.pdf`);
  } else if (host === 'ieeexplore.ieee.org') {
    const m = /^\/(?:abstract\/)?document\/(\d+)/i.exec(path);
    if (m) candidates.push(`https://ieeexplore.ieee.org/stampPDF/getPDF.jsp?tp=&arnumber=${m[1]}`);
  }

  return candidates;
}

function schemaType(node, types) {
  return list(node?.['@type']).some((type) => {
    return typeof type === 'string' && types.includes(type.split(/[\/:#]/).at(-1));
  });
}

function articleFrom(linkedData) {
  const nodes = [];
  const collect = (value, depth = 0) => {
    if (!value || depth > 8 || nodes.length >= 3000) return;
    if (Array.isArray(value)) {
      for (const node of value) collect(node, depth + 1);
    } else if (typeof value === 'object') {
      nodes.push(value);
      collect(value['@graph'], depth + 1);
      collect(value.mainEntity, depth + 1);
    }
  };
  for (const source of linkedData) {
    try {
      collect(JSON.parse(source));
    } catch {
      // Ignore malformed JSON-LD blocks.
    }
  }

  const article = nodes.find((node) => schemaType(node, ['ScholarlyArticle', 'MedicalScholarlyArticle']));
  if (!article) return {};

  const nodeById = new Map(nodes
    .filter((node) => typeof node['@id'] === 'string' && Object.keys(node).length > 1)
    .map((node) => [node['@id'], node]));
  const dereference = (node) => nodeById.get(node?.['@id']) ?? node;
  const authors = list(article.author).map((author) => {
    const person = dereference(author);
    return clean(person) ?? clean(person?.name) ?? clean([person?.givenName, person?.familyName].filter(Boolean).join(' '));
  }).filter(Boolean);

  const seen = new Set();
  let container = dereference(list(article.isPartOf)[0]);
  let publicationTitle;
  let volume;
  let issue;
  while (container && !seen.has(container) && seen.size < 8) {
    seen.add(container);
    volume ??= clean(String(container.volumeNumber ?? ''));
    issue ??= clean(String(container.issueNumber ?? ''));
    if (schemaType(container, ['Periodical'])) publicationTitle = clean(container.name);
    container = dereference(list(container.isPartOf)[0]);
  }

  const pdfUrls = [...list(article.encoding), ...list(article.associatedMedia)]
    .map(dereference)
    .filter((media) => {
      const fmt = clean(media?.encodingFormat || media?.fileFormat)?.toLowerCase() ?? '';
      return fmt.includes('pdf');
    })
    .map((media) => clean(media?.contentUrl || media?.url))
    .filter(Boolean);

  const identifiers = list(article.identifier).map((item) => (typeof item === 'string' ? item : item?.value));
  return {
    title: clean(article.headline) ?? clean(article.name),
    authors,
    date: clean(article.datePublished),
    publicationTitle,
    doi: [...identifiers, ...list(article.sameAs), article['@id'], article.url].map(doiFrom).find(Boolean),
    abstract: clean(article.abstract),
    volume: clean(String(article.volumeNumber ?? '')) ?? volume,
    issue: clean(String(article.issueNumber ?? '')) ?? issue,
    pages: clean(article.pagination) ?? pageRange(article.pageStart, article.pageEnd),
    pdfUrls,
    scholarly: true,
  };
}

function pageRange(start, end) {
  const first = clean(String(start ?? ''));
  const last = clean(String(end ?? ''));
  return first && last && first !== last ? `${first}–${last}` : first ?? last;
}

function publicationDate(value) {
  const parts = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?(?:$|T|\s)/.exec(value ?? '');
  if (!parts) return clean(value);
  return parts.slice(1).filter(Boolean).map((part) => part.padStart(2, '0')).join('-');
}

function dedupeUrls(rawUrls, base) {
  const out = [];
  const seen = new Set();
  for (const raw of rawUrls) {
    const resolved = webUrl(raw, base);
    if (!resolved) continue;
    if (seen.has(resolved.href)) continue;
    seen.add(resolved.href);
    out.push(resolved.href);
  }
  return out;
}

export function captureFromPage(page, tab) {
  const tabUrl = webUrl(page?.url || tab.url);
  if (!tabUrl) return undefined;
  const canonical = webUrl(page?.canonicalUrl, tabUrl);
  const url = canonical?.origin === tabUrl.origin ? canonical.href : tabUrl.href;
  const values = (name) => (page?.meta?.[name] ?? []).map(clean).filter(Boolean);
  const tag = (name) => values(name)[0];

  const title = tag('citation_title') ?? tag('dc.title');
  const taggedAuthors = values('citation_author').length ? values('citation_author') : values('dc.creator');
  const article = articleFrom(page?.linkedData ?? []);
  const doi = [...values('citation_doi'), ...values('dc.identifier'), article.doi, tabUrl.href]
    .map(doiFrom).find(Boolean);
  const arxivId = [...values('citation_arxiv_id'), ...values('dc.identifier'), doi, tabUrl.href, canonical?.href]
    .map(arxivIdFrom).find(Boolean);

  const isDirectPdf = !page || looksLikePdfUrl(tabUrl);
  const pdfCandidates = dedupeUrls([
    ...(isDirectPdf ? [tabUrl.href] : []),
    ...values('citation_pdf_url'),
    ...(page?.altPdfLinks ?? []),
    ...(article.pdfUrls ?? []),
    ...sitePdfUrls(tabUrl),
    ...(canonical ? sitePdfUrls(canonical) : []),
    ...(page?.embeddedPdfLinks ?? []),
    ...(page?.pdfLinks ?? []),
  ], tabUrl);

  const structuredTitle = title ?? article.title;
  const kind = structuredTitle || article.scholarly || doi || arxivId || isDirectPdf || pdfCandidates.length > 0
    ? 'paper'
    : 'webpage';
  const fallbackTitle = tag('og:title') ?? clean(page?.title) ?? clean(tab.title) ?? tabUrl.hostname;

  return {
    fallbackTitle,
    isDirectPdf,
    hasStructuredTitle: Boolean(structuredTitle),
    pdfCandidates,
    draft: {
      kind,
      title: structuredTitle ?? fallbackTitle,
      url,
      authors: taggedAuthors.length ? taggedAuthors : article.authors ?? [],
      date: publicationDate(
        tag('citation_publication_date')
        ?? tag('citation_date')
        ?? tag('citation_online_date')
        ?? tag('dc.date')
        ?? article.date,
      ),
      publicationTitle: tag('citation_journal_title') ?? tag('citation_conference_title') ?? article.publicationTitle,
      doi,
      arxivId,
      abstract: tag('citation_abstract') ?? article.abstract ?? tag('dc.description'),
      volume: tag('citation_volume') ?? article.volume,
      issue: tag('citation_issue') ?? article.issue,
      pages: pageRange(tag('citation_firstpage'), tag('citation_lastpage')) ?? article.pages,
    },
  };
}

export function enrichCapture(draft, details, { overwriteFallbackTitle = false } = {}) {
  if (!details || typeof details !== 'object') return draft;
  const enriched = { ...draft };
  const incomingTitle = clean(details.title);
  if (incomingTitle && (overwriteFallbackTitle || !clean(enriched.title))) {
    enriched.title = incomingTitle;
  }
  const fields = ['date', 'doi', 'arxivId', 'publicationTitle', 'abstract', 'volume', 'issue', 'pages'];
  for (const field of fields) {
    enriched[field] ??= clean(details[field]);
  }
  enriched.date = publicationDate(enriched.date);
  if (!enriched.authors?.length && Array.isArray(details.authors)) {
    enriched.authors = details.authors.map(clean).filter(Boolean);
  }
  if (enriched.doi || enriched.arxivId || enriched.authors?.length || enriched.publicationTitle) {
    enriched.kind = 'paper';
  }
  return enriched;
}

export function isPdfBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 5) return false;
  const limit = Math.min(bytes.length - 4, 1024);
  for (let i = 0; i < limit; i += 1) {
    if (
      bytes[i] === 0x25 // %
      && bytes[i + 1] === 0x50 // P
      && bytes[i + 2] === 0x44 // D
      && bytes[i + 3] === 0x46 // F
      && bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export function filenameFromResponse(response, fallbackUrl) {
  const disposition = response?.headers?.get?.('content-disposition') ?? '';
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;\r\n]+)/i.exec(disposition);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ''));
    } catch {
      // ignore malformed encoding
    }
  }
  const plainMatch = /filename\s*=\s*(?:"([^"]+)"|([^;\r\n]+))/i.exec(disposition);
  if (plainMatch) {
    const name = clean(plainMatch[1] || plainMatch[2]);
    if (name) return name;
  }
  try {
    const url = new URL(fallbackUrl);
    const segment = url.pathname.split('/').filter(Boolean).at(-1);
    if (segment) return decodeURIComponent(segment);
  } catch {
    // ignore invalid URL
  }
  return 'paper.pdf';
}

export function encodeAsciiJsonHeader(payload, maxBytes = 6000) {
  const toAscii = (obj) => JSON.stringify(obj).replace(
    /[^\x20-\x7E]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  let encoded = toAscii(payload);
  if (encoded.length <= maxBytes) return encoded;

  // Trim abstract first if metadata header would be too large for HTTP header limits.
  const trimmed = { ...payload };
  if (typeof trimmed.abstract === 'string') {
    trimmed.abstract = trimmed.abstract.slice(0, 1200);
    encoded = toAscii(trimmed);
    if (encoded.length <= maxBytes) return encoded;
    delete trimmed.abstract;
    encoded = toAscii(trimmed);
    if (encoded.length <= maxBytes) return encoded;
  }
  if (Array.isArray(trimmed.authors) && trimmed.authors.length > 20) {
    trimmed.authors = trimmed.authors.slice(0, 20);
    encoded = toAscii(trimmed);
  }
  return encoded;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Match a completed Chrome download item against the active tab's paper/PDF capture.
export function matchDownloadedPdf(downloads, capture, nowMs = Date.now()) {
  if (!Array.isArray(downloads) || !capture) return null;
  const { draft, pdfCandidates = [] } = capture;
  const candidateSet = new Set([draft?.url, ...pdfCandidates].filter(Boolean));
  const doi = clean(draft?.doi)?.toLowerCase();
  const doiSuffix = doi?.split('/').slice(1).join('/');
  const arxivId = clean(draft?.arxivId)?.toLowerCase().replace(/v\d+$/, '');
  const titleWords = (draft?.title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 4 && !['with', 'from', 'that', 'this', 'into', 'using', 'based', 'towards', 'system', 'study', 'paper'].includes(w));

  let urlStem;
  try {
    const seg = new URL(draft.url).pathname.split('/').filter(Boolean).at(-1);
    if (seg && seg.length >= 5) urlStem = decodeURIComponent(seg).replace(/\.pdf$/i, '').toLowerCase();
  } catch {
    // ignore
  }

  for (const item of downloads) {
    if (!item || item.state !== 'complete' || item.exists === false) continue;
    const filename = clean(item.filename);
    if (!filename) continue;
    const lowerFile = filename.toLowerCase();
    const isPdf = lowerFile.endsWith('.pdf') || (item.mime || '').toLowerCase().includes('pdf');
    if (!isPdf) continue;

    const endMs = Date.parse(item.endTime || item.startTime || '');
    const ageMs = Number.isFinite(endMs) ? Math.max(0, nowMs - endMs) : Number.POSITIVE_INFINITY;
    if (ageMs > 24 * 60 * 60 * 1000) continue;

    const urls = [item.url, item.finalUrl, item.referrer].filter(Boolean);
    if (urls.some((u) => candidateSet.has(u))) return item;

    const haystack = `${lowerFile} ${urls.join(' ').toLowerCase()}`;
    if (doi && (haystack.includes(doi) || (doiSuffix && doiSuffix.length >= 6 && haystack.includes(doiSuffix)))) {
      return item;
    }
    if (arxivId && haystack.includes(arxivId)) return item;
    if (urlStem && haystack.includes(urlStem)) return item;

    // Match title words against downloaded filename (e.g., Google Scholar PDF Reader saves by paper title)
    const baseName = lowerFile.split(/[/\\]/).at(-1) ?? lowerFile;
    if (ageMs <= 30 * 60 * 1000 && titleWords.length > 0) {
      const matchedWords = titleWords.filter((w) => baseName.includes(w));
      if (matchedWords.length >= 2 || (titleWords[0].length >= 6 && baseName.includes(titleWords[0]))) {
        return item;
      }
    }

    // A blob download from a PDF reader extension (e.g. Google Scholar PDF Reader) in the last 2 minutes
    if (ageMs <= 2 * 60 * 1000 && typeof item.url === 'string' && item.url.startsWith('blob:chrome-extension://')) {
      return item;
    }
  }
  return null;
}
