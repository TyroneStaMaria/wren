import type { Highlight, ScaledPosition, ShapeType } from "@/components/pdf/pdfjs";
import type { Annotation } from "@/services/tauri/commands";

export interface AppHighlight extends Highlight {
  dbKey?: string;
  highlightColor?: string;
  selectedText?: string;
  comment?: string;
  color?: string;
  backgroundColor?: string;
  fontSize?: string;
  fontFamily?: string;
  shapeType?: ShapeType;
  strokeColor?: string;
  strokeWidth?: number;
}

export type ToolMode = "highlight" | "area" | "freetext" | "drawing" | "rectangle" | null;

export interface HighlightColorOption {
  name: string;
  value: string;
}

/** Muted scholarly highlight palette (Phase 3) */
export const SCHOLARLY_HIGHLIGHT_COLORS: HighlightColorOption[] = [
  { name: "Amber", value: "#E9C97B" },
  { name: "Sage", value: "#A9C9A4" },
  { name: "Terracotta", value: "#E2A28D" },
  { name: "Slate", value: "#A8B9CC" },
];

export const DEFAULT_TEXT_HIGHLIGHT_COLOR = SCHOLARLY_HIGHLIGHT_COLORS[0].value;
export const DEFAULT_AREA_HIGHLIGHT_COLOR = SCHOLARLY_HIGHLIGHT_COLORS[0].value;

export function convertAnnotationToHighlight(annotation: Annotation): AppHighlight {
  const position = JSON.parse(annotation.positionJson) as ScaledPosition;

  if (position.boundingRect && !position.boundingRect.width) {
    position.boundingRect.width = position.boundingRect.x2 - position.boundingRect.x1;
    position.boundingRect.height = position.boundingRect.y2 - position.boundingRect.y1;
  }
  if (position.rects) {
    position.rects = position.rects.map(rect => ({
      ...rect,
      width: rect.width || (rect.x2 - rect.x1),
      height: rect.height || (rect.y2 - rect.y1),
    }));
  }

  let highlightType = annotation.annotationType;
  if (highlightType === "highlight") {
    highlightType = "text";
  }

  if (highlightType === "drawing" && annotation.comment) {
    try {
      const drawingContent = JSON.parse(annotation.comment);
      return {
        id: String(annotation.id),
        dbKey: annotation.key,
        type: "drawing" as AppHighlight["type"],
        position,
        content: { image: drawingContent.image, strokes: drawingContent.strokes },
        highlightColor: annotation.color,
      };
    } catch {
      // Fall through to default handling
    }
  }

  if (highlightType === "shape" && annotation.comment) {
    try {
      const shapeData = JSON.parse(annotation.comment);
      return {
        id: String(annotation.id),
        dbKey: annotation.key,
        type: "shape" as AppHighlight["type"],
        position,
        content: { shape: shapeData },
        shapeType: shapeData.shapeType,
        strokeColor: shapeData.strokeColor,
        strokeWidth: shapeData.strokeWidth,
        highlightColor: annotation.color,
      };
    } catch {
      // Fall through to default handling
    }
  }

  const fallbackColor =
    highlightType === "area" ? DEFAULT_AREA_HIGHLIGHT_COLOR : DEFAULT_TEXT_HIGHLIGHT_COLOR;

  if (highlightType === "freetext") {
    const freetextContent = annotation.comment || annotation.selectedText || "";
    if (annotation.color?.startsWith("{")) {
      try {
        const style = JSON.parse(annotation.color);
        return {
          id: String(annotation.id),
          dbKey: annotation.key,
          type: "freetext" as AppHighlight["type"],
          position,
          content: { text: freetextContent },
          backgroundColor: style.bg || "#F6E9B2",
          color: style.fg || "#1F2430",
          fontSize: style.fs || "14px",
          fontFamily: style.ff,
        };
      } catch {
        // Fall through to default
      }
    }
    return {
      id: String(annotation.id),
      dbKey: annotation.key,
      type: "freetext" as AppHighlight["type"],
      position,
      content: { text: freetextContent },
      highlightColor: annotation.color || fallbackColor,
    };
  }

  const selectedText = annotation.selectedText || "";

  return {
    id: String(annotation.id),
    dbKey: annotation.key,
    type: highlightType as AppHighlight["type"],
    position,
    content: { text: selectedText },
    highlightColor: annotation.color || fallbackColor,
    selectedText,
    comment: annotation.comment || undefined,
  };
}
