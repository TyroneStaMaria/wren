export type IdentifierKind = 'doi' | 'arxiv' | 'isbn' | 'url' | 'bibtex';

export interface DetectedIdentifier {
  kind: IdentifierKind;
  label: string;
  value: string;
}

const DOI_REGEX = /^(?:(?:https?:\/\/)?(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/\S+)$/i;
const ARXIV_URL_REGEX = /^https?:\/\/(?:(?:www|export)\.)?arxiv\.org\/(?:abs|pdf|html)\/([a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?\/?$/i;
const ARXIV_ID_REGEX = /^(?:arXiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)$/i;
const ISBN_REGEX = /^(?:ISBN(?:-1[03])?:?\s*)?((?:97[89][\s-]?)?(?:\d[\s-]?){9}[\dXx])$/i;
const URL_REGEX = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const BIBTEX_REGEX = /^@[a-zA-Z]+\s*\{/;

/**
 * Detect whether a pasted or typed string looks like a scholarly identifier, URL, or BibTeX entry.
 */
export function detectIdentifier(raw: string): DetectedIdentifier | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (BIBTEX_REGEX.test(trimmed)) {
    return { kind: 'bibtex', label: 'BibTeX', value: trimmed };
  }

  const arxivUrlMatch = trimmed.match(ARXIV_URL_REGEX);
  if (arxivUrlMatch) {
    return { kind: 'arxiv', label: 'arXiv', value: arxivUrlMatch[1] };
  }

  const doiMatch = trimmed.match(DOI_REGEX);
  if (doiMatch) {
    return { kind: 'doi', label: 'DOI', value: doiMatch[1] };
  }

  const arxivIdMatch = trimmed.match(ARXIV_ID_REGEX);
  if (arxivIdMatch) {
    return { kind: 'arxiv', label: 'arXiv', value: arxivIdMatch[1] };
  }

  const isbnMatch = trimmed.match(ISBN_REGEX);
  if (isbnMatch) {
    const digits = isbnMatch[1].replace(/[\s-]/g, '');
    if (digits.length === 10 || digits.length === 13) {
      return { kind: 'isbn', label: 'ISBN', value: digits };
    }
  }

  if (URL_REGEX.test(trimmed)) {
    return { kind: 'url', label: 'URL', value: trimmed };
  }

  return null;
}
