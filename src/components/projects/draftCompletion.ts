import {
  pickedCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { buildPdfLink } from "@/lib/wrenLinks";
import type { EntrySummary, ProjectHighlightItem } from "@/types/schema";

export function highlightQuote(highlight: ProjectHighlightItem) {
  return highlight.content?.trim() || highlight.comment?.trim() || "";
}

export function highlightMarkdown(highlight: ProjectHighlightItem) {
  const quote = highlightQuote(highlight)
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n");
  const source = highlight.citekey ? `@${highlight.citekey}` : highlight.entryTitle;
  const link = buildPdfLink(highlight.entryKey, highlight.attachmentKey, {
    page: highlight.pageNumber,
    annotationKey: highlight.annotationKey,
  });
  return `${quote}\n>\n> — ${source} ([p. ${highlight.pageNumber} ↗](${link}))`;
}

export function draftCompletion(
  papers: EntrySummary[],
  highlights: ProjectHighlightItem[],
): CompletionSource {
  function update(
    _result: CompletionResult,
    _from: number,
    _to: number,
    context: CompletionContext,
  ) {
    return complete(context);
  }

  function complete({ state, pos }: CompletionContext): CompletionResult | null {
    if (!state.selection.main.empty) return null;
    const line = state.doc.lineAt(pos);
    const before = state.sliceDoc(line.from, pos);
    const after = state.sliceDoc(pos, line.to);
    const wiki = /(?<![\\\[])\[\[([^\[\]]*)\]{0,2}$/.exec(before);
    const citation = /(?:^|[^\w.%+@\\-])(@[A-Za-z0-9_:.\-]*)$/.exec(before);
    const token = wiki?.[0] ?? citation?.[1];
    if (token == null) return null;

    const from = pos - token.length;
    for (let node = syntaxTree(state).resolveInner(from, 1); node; ) {
      if (/^(InlineCode|FencedCode|CodeBlock|Link|Image|Autolink)$/.test(node.name)) return null;
      const parent = node.parent;
      if (!parent) break;
      node = parent;
    }

    if (wiki) {
      const query = wiki[1].trim().toLowerCase();
      const close = wiki[0].endsWith("]]") ? "" : /^([^\[\]]*\]\]|\])/.exec(after)?.[0] ?? "";
      const options: Completion[] = highlights
        .filter((item) => highlightQuote(item) &&
          [item.content, item.comment, item.entryTitle, item.citekey]
            .some((value) => value?.toLowerCase().includes(query)))
        .slice(0, 20)
        .map((item) => ({
          label: highlightQuote(item).replace(/\s+/g, " "),
          detail: `${item.entryTitle} · p. ${item.pageNumber}`,
          apply(view, completion, start, end) {
            const { state } = view;
            const prefix = state.sliceDoc(Math.max(0, start - 2), start);
            const suffix = state.sliceDoc(end, end + 2);
            const leading = prefix === "" || prefix === "\n\n" ? "" : prefix.endsWith("\n") ? "\n" : "\n\n";
            const trailing = suffix === "\n\n" ? "" : suffix.startsWith("\n") ? "\n" : "\n\n";
            const insert = leading + highlightMarkdown(item) + trailing;
            view.dispatch({
              changes: { from: start, to: end, insert },
              selection: { anchor: start + insert.length },
              annotations: pickedCompletion.of(completion),
              userEvent: "input.complete",
            });
          },
        }));
      return options.length ? { from, to: pos + close.length, options, filter: false, update } : null;
    }

    const query = token.slice(1).toLowerCase();
    const restOfKey = /^[A-Za-z0-9_:.\-]*[A-Za-z0-9_\-]/.exec(after)?.[0] ?? "";
    const options = papers
      .flatMap((paper) => {
        const key = paper.citekey;
        if (!key || ![key, paper.title, paper.creatorsDisplay]
          .some((value) => value.toLowerCase().includes(query))) return [];
        return [{ label: `@${key}`, detail: paper.title }];
      })
      .slice(0, 20);
    return options.length ? { from, to: pos + restOfKey.length, options, filter: false, update } : null;
  }

  return complete;
}
