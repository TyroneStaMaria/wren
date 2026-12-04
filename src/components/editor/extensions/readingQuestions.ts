import { markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
} from "@codemirror/view";
import { toast } from "@/stores/toastStore";

export function getReadingQuestions(markdown: string) {
  const questions = new Map<string, { code: string; text: string; from: number }>();
  markdownLanguage.parser.parse(markdown).iterate({
    enter(node) {
      if (!node.name.startsWith("ATXHeading")) return;
      const match = /^#{1,6}\s+(RQ\d+)\s*:\s*(.+)$/i.exec(markdown.slice(node.from, node.to));
      if (!match) return;
      const code = match[1].toUpperCase();
      if (!questions.has(code)) questions.set(code, { code, text: match[2].trim(), from: node.from });
    },
  });
  return Array.from(questions.values());
}

export function jumpToReadingQuestion(view: EditorView, code: string) {
  const question = getReadingQuestions(view.state.doc.toString()).find((item) => item.code === code);
  if (!question) {
    toast.error(`Add a heading such as “### ${code}: Your question” to this note.`);
    return;
  }
  view.dispatch({
    selection: { anchor: question.from },
    effects: EditorView.scrollIntoView(question.from, { y: "center" }),
  });
  view.focus();
}

class ReadingQuestionLink extends WidgetType {
  constructor(readonly code: string) {
    super();
  }

  eq(other: ReadingQuestionLink) {
    return this.code === other.code;
  }

  toDOM(view: EditorView) {
    const link = document.createElement("button");
    link.type = "button";
    link.className = "cm-md-attachment-link";
    link.textContent = this.code;
    link.title = `Go to ${this.code} in this note`;
    link.addEventListener("click", () => jumpToReadingQuestion(view, this.code));
    return link;
  }
}

const questionLinks = new MatchDecorator({
  regexp: /\[\[(RQ\d+)\]\]/gi,
  decoration(match, view, pos) {
    // Keep the Markdown editable while its line is active.
    if (view.state.doc.lineAt(pos).number === view.state.doc.lineAt(view.state.selection.main.head).number) return null;
    for (let node = syntaxTree(view.state).resolveInner(pos + 2); node; ) {
      if (["InlineCode", "FencedCode", "CodeBlock", "Image"].includes(node.name)) return null;
      // Markdown can parse the inner brackets as a reference link.
      if (node.name === "Link" && (node.from < pos || node.to > pos + match[0].length)) return null;
      const parent = node.parent;
      if (!parent) break;
      node = parent;
    }
    return Decoration.replace({ widget: new ReadingQuestionLink(match[1].toUpperCase()) });
  },
});

export const readingQuestionLinks = ViewPlugin.fromClass(class {
  decorations;

  constructor(view: EditorView) {
    this.decorations = questionLinks.createDeco(view);
  }

  update(update: Parameters<typeof questionLinks.updateDeco>[0]) {
    this.decorations = update.selectionSet
      ? questionLinks.createDeco(update.view)
      : questionLinks.updateDeco(update, this.decorations);
  }
}, { decorations: (plugin) => plugin.decorations });
