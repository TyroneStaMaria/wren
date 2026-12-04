/**
 * Build a wren:// URL to select/open an entry.
 */
export function buildEntryLink(entryKey: string): string {
  return `wren://select/library/items/${encodeURIComponent(entryKey)}`;
}

/**
 * Build a wren:// URL to open a PDF attachment, optionally at a specific page or annotation.
 */
export function buildPdfLink(
  entryKey: string,
  attachmentKey: string,
  options?: { page?: number; annotationKey?: string }
): string {
  const url = `wren://open-pdf/library/items/${encodeURIComponent(entryKey)}/${encodeURIComponent(attachmentKey)}`;
  const params = new URLSearchParams();
  if (options?.page) params.set("page", String(options.page));
  if (options?.annotationKey) params.set("annotation", options.annotationKey);
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

export interface ParsedPdfLink {
  entryKey: string;
  attachmentKey: string;
  page?: number;
  annotationKey?: string;
}

/**
 * Parse a wren://open-pdf/library/items/{entryKey}/{attachmentKey}?page=N&annotation=KEY URL.
 */
export function parsePdfLink(url: string): ParsedPdfLink | null {
  const match = url.match(
    /^wren:\/\/open-pdf\/library\/items\/([^/?#]+)\/([^/?#]+)(?:\?([^#]*))?$/
  );
  if (!match) return null;

  try {
    const params = new URLSearchParams(match[3] ?? "");
    const pageNum = Number(params.get("page"));
    return {
      entryKey: decodeURIComponent(match[1]),
      attachmentKey: decodeURIComponent(match[2]),
      page: Number.isSafeInteger(pageNum) && pageNum > 0 ? pageNum : undefined,
      annotationKey: params.get("annotation") || undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Parse a wren://select/library/items/{entryKey} URL.
 */
export function parseEntryLink(url: string): { entryKey: string } | null {
  const match = url.match(/^wren:\/\/select\/library\/items\/([^/?#]+)$/);
  if (!match) return null;
  try {
    return { entryKey: decodeURIComponent(match[1]) };
  } catch {
    return null;
  }
}

export interface PdfQuoteBlockInput {
  text: string;
  page: number;
  entryKey?: string;
  attachmentKey?: string;
  annotationKey?: string;
}

/**
 * Format a PDF passage as a Markdown blockquote with a clickable p. N anchor.
 */
export function formatPdfQuoteBlock({
  text,
  page,
  entryKey,
  attachmentKey,
  annotationKey,
}: PdfQuoteBlockInput): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  const lines = cleaned.split("\n").map((line) => `> ${line}`);
  const anchorLabel = `p. ${page} ↗`;

  if (entryKey && attachmentKey) {
    const href = buildPdfLink(entryKey, attachmentKey, { page, annotationKey });
    lines.push(`> — [${anchorLabel}](${href})`);
  } else {
    lines.push(`> — p. ${page}`);
  }

  return `${lines.join("\n")}\n\n`;
}
