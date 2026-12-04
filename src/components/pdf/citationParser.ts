import type { EntryReference } from "@/services/tauri/references";

export interface DetectedNumericCluster {
  kind: "numeric";
  start: number;
  end: number;
  raw: string;
  numbers: number[];
}

export interface AuthorYearItem {
  surname: string;
  secondSurname?: string;
  year: number;
  label: string;
}

export interface DetectedAuthorYearCluster {
  kind: "author-year";
  start: number;
  end: number;
  raw: string;
  items: AuthorYearItem[];
}

export type DetectedCitationMatch = DetectedNumericCluster | DetectedAuthorYearCluster;

export interface ResolvedCitationItem {
  label: string;
  refNumber?: number;
  reference: EntryReference | null;
}

export interface ResolvedCitationCluster {
  start: number;
  end: number;
  raw: string;
  items: ResolvedCitationItem[];
}

/**
 * Expand a numeric citation inner string like "3, 36, 50, 73-75, 79" into ordered unique numbers.
 */
export function expandNumericCluster(inner: string): number[] {
  const parts = inner
    .split(/[,;]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return [];

  const result: number[] = [];
  const seen = new Set<number>();

  for (const part of parts) {
    const rangeMatch = part.match(/^(\d{1,4})\s*[-–—]\s*(\d{1,4})$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start >= 1 && end >= start && end - start <= 30 && end <= 2000) {
        for (let n = start; n <= end; n++) {
          if (!seen.has(n)) {
            seen.add(n);
            result.push(n);
          }
        }
        continue;
      }
      return [];
    }

    const singleMatch = part.match(/^(\d{1,4})$/);
    if (singleMatch) {
      const n = Number(singleMatch[1]);
      if (n >= 1 && n <= 2000 && (n < 1900 || parts.length > 1)) {
        if (!seen.has(n)) {
          seen.add(n);
          result.push(n);
        }
        continue;
      }
      return [];
    }

    return [];
  }

  return result;
}

/**
 * Parse author-year items from inside parentheses, e.g.:
 * "Liang et al., 2021; Patel & Nakamura, 2023"
 * "e.g., Smith, 2020, 2021"
 */
export function parseAuthorYearCluster(inner: string): AuthorYearItem[] {
  const segments = inner
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

  const items: AuthorYearItem[] = [];
  const itemRe =
    /^(?:(?:see|e\.g\.|i\.e\.|cf\.|also|for example)\s*,?\s*)?([A-Z\u00C0-\u024F][A-Za-z\u00C0-\u024F'-]{1,28})(?:\s+(?:&|and)\s+([A-Z\u00C0-\u024F][A-Za-z\u00C0-\u024F'-]{1,28})|\s+et\s+al\.?)?,?\s*((?:19|20)\d{2}[a-z]?(?:\s*,\s*(?:19|20)\d{2}[a-z]?)*)$/;

  for (const seg of segments) {
    const cleaned = seg.trim();
    const match = cleaned.match(itemRe);
    if (!match) continue;
    const surname = match[1];
    const secondSurname = match[2];
    const yearsStr = match[3];
    const years = Array.from(yearsStr.matchAll(/((?:19|20)\d{2})/g)).map((m) =>
      Number(m[1]),
    );
    for (const year of years) {
      const authorLabel = secondSurname
        ? `${surname} & ${secondSurname}`
        : cleaned.includes("et al")
          ? `${surname} et al.`
          : surname;
      items.push({
        surname,
        secondSurname,
        year,
        label: `${authorLabel}, ${year}`,
      });
    }
  }

  return items;
}

/**
 * Detect numeric ([3, 36, 50], [12-15]) and author-year ((Liang et al., 2021; ...),
 * Liang et al. (2021)) citations in a text string.
 */
export function detectCitationsInText(text: string): DetectedCitationMatch[] {
  const matches: DetectedCitationMatch[] = [];

  // 1. Numeric bracketed citations: [3], [3, 36, 50, 73, 79], [12–15]
  const numericRe = /\[(\d{1,4}(?:\s*[-–—]\s*\d{1,4})?(?:\s*[,;]\s*\d{1,4}(?:\s*[-–—]\s*\d{1,4})?)*)\]/g;
  for (const m of text.matchAll(numericRe)) {
    const numbers = expandNumericCluster(m[1]);
    if (numbers.length > 0 && m.index !== undefined) {
      matches.push({
        kind: "numeric",
        start: m.index,
        end: m.index + m[0].length,
        raw: m[0],
        numbers,
      });
    }
  }

  // 2. Parenthetical author-year citations: (Liang et al., 2021; Patel & Nakamura, 2023)
  const parenRe = /\(([^()]{4,220})\)/g;
  for (const m of text.matchAll(parenRe)) {
    const items = parseAuthorYearCluster(m[1]);
    if (items.length > 0 && m.index !== undefined) {
      matches.push({
        kind: "author-year",
        start: m.index,
        end: m.index + m[0].length,
        raw: m[0],
        items,
      });
    }
  }

  // 3. Narrative author-year citations: Liang et al. (2021), Patel & Nakamura (2023)
  const narrativeRe =
    /\b([A-Z\u00C0-\u024F][A-Za-z\u00C0-\u024F'-]{1,28})(?:\s+(?:&|and)\s+([A-Z\u00C0-\u024F][A-Za-z\u00C0-\u024F'-]{1,28})|\s+et\s+al\.?)\s*\(((?:19|20)\d{2})[a-z]?\)/g;
  for (const m of text.matchAll(narrativeRe)) {
    if (m.index === undefined) continue;
    const start = m.index;
    const end = start + m[0].length;
    // Skip if overlapping an already-captured parenthetical match
    if (matches.some((existing) => start < existing.end && end > existing.start)) {
      continue;
    }
    const surname = m[1];
    const secondSurname = m[2];
    const year = Number(m[3]);
    const authorLabel = secondSurname
      ? `${surname} & ${secondSurname}`
      : m[0].includes("et al")
        ? `${surname} et al.`
        : surname;
    matches.push({
      kind: "author-year",
      start,
      end,
      raw: m[0],
      items: [{ surname, secondSurname, year, label: `${authorLabel}, ${year}` }],
    });
  }

  matches.sort((a, b) => a.start - b.start);
  return matches;
}

function normalizeSurname(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function extractAuthorSurname(author: string): string {
  const trimmed = author.trim();
  if (!trimmed) return "";
  if (trimmed.includes(",")) {
    return normalizeSurname(trimmed.split(",")[0]);
  }
  const parts = trimmed.split(/\s+/);
  return normalizeSurname(parts[parts.length - 1] ?? "");
}

function matchAuthorYearReference(
  item: AuthorYearItem,
  references: EntryReference[],
): EntryReference | null {
  const targetFirst = normalizeSurname(item.surname);
  const targetSecond = item.secondSurname ? normalizeSurname(item.secondSurname) : null;
  if (!targetFirst) return null;

  let best: { ref: EntryReference; score: number } | null = null;
  for (const ref of references) {
    const yearMatches =
      ref.year === item.year ||
      (ref.year === null && ref.rawText.includes(String(item.year)));
    if (!yearMatches) continue;

    const firstAuthorSurname = ref.authors[0] ? extractAuthorSurname(ref.authors[0]) : "";
    const secondAuthorSurname = ref.authors[1] ? extractAuthorSurname(ref.authors[1]) : "";
    const rawNorm = normalizeSurname(ref.rawText.slice(0, 120));

    let score = 0;
    if (firstAuthorSurname === targetFirst) {
      score += 3;
    } else if (rawNorm.startsWith(targetFirst) || rawNorm.includes(targetFirst)) {
      score += 1.5;
    } else {
      continue;
    }

    if (targetSecond) {
      if (secondAuthorSurname === targetSecond) {
        score += 2;
      } else if (rawNorm.includes(targetSecond)) {
        score += 1;
      }
    }

    if (!best || score > best.score) {
      best = { ref, score };
    }
  }

  return best?.ref ?? null;
}

/**
 * Resolve a detected citation cluster against the entry's extracted references.
 * Returns null if none of the items match a known reference (avoids false positives).
 */
export function resolveCitationCluster(
  match: DetectedCitationMatch,
  references: EntryReference[],
): ResolvedCitationCluster | null {
  if (references.length === 0) return null;

  if (match.kind === "numeric") {
    const byNumber = new Map<number, EntryReference>();
    for (const ref of references) {
      if (ref.refNumber !== null) {
        byNumber.set(ref.refNumber, ref);
      }
    }
    const items: ResolvedCitationItem[] = match.numbers.map((num) => ({
      label: `[${num}]`,
      refNumber: num,
      reference: byNumber.get(num) ?? null,
    }));
    if (!items.some((i) => i.reference !== null)) return null;
    return { start: match.start, end: match.end, raw: match.raw, items };
  }

  const items: ResolvedCitationItem[] = match.items.map((item) => ({
    label: item.label,
    reference: matchAuthorYearReference(item, references),
  }));
  if (!items.some((i) => i.reference !== null)) return null;
  return { start: match.start, end: match.end, raw: match.raw, items };
}

/**
 * Generate a clean citekey for an EntryReference (preferring matchedEntryCitekey if in library).
 */
export function formatReferenceCiteKey(ref: EntryReference): string {
  if (ref.matchedEntryCitekey) return ref.matchedEntryCitekey;
  const firstAuthor = ref.authors[0] ? extractAuthorSurname(ref.authors[0]) : "ref";
  const year = ref.year ? String(ref.year) : "";
  const titleWord =
    (ref.title ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .find((w) => w.length >= 4 && !["with", "from", "that", "this", "into", "over"].includes(w)) ??
    "";
  return `${firstAuthor || "ref"}${year}${titleWord}` || `ref${ref.refNumber ?? ref.id}`;
}

/**
 * Format a clean BibTeX entry directly from an EntryReference (for external refs).
 */
export function formatReferenceBibtex(ref: EntryReference): string {
  const key = formatReferenceCiteKey(ref);
  const lines: string[] = [`@article{${key},`];
  if (ref.title) lines.push(`  title = {${ref.title}},`);
  if (ref.authors.length > 0) lines.push(`  author = {${ref.authors.join(" and ")}},`);
  if (ref.year) lines.push(`  year = {${ref.year}},`);
  if (ref.venue) lines.push(`  journal = {${ref.venue}},`);
  if (ref.doi) lines.push(`  doi = {${ref.doi}},`);
  if (ref.pdfUrl) lines.push(`  url = {${ref.pdfUrl}},`);
  lines.push("}");
  return lines.join("\n");
}
