import {
  TextHighlight,
  AreaHighlight,
  FreetextHighlight,
  DrawingHighlight,
  ShapeHighlight,
  MonitoredHighlightContainer,
  useHighlightContainerContext,
  usePdfHighlighterContext,
  type Tip,
} from "@/components/pdf/pdfjs";

import { toast } from "@/stores/toastStore";
import { HighlightPopup } from "./HighlightPopup";
import type { PdfPassageActionPayload } from "./SelectionActionPill";
import {
  type AppHighlight,
  DEFAULT_TEXT_HIGHLIGHT_COLOR,
  DEFAULT_AREA_HIGHLIGHT_COLOR,
} from "./usePDFAnnotations";

export interface HighlightRendererProps {
  onColorChange: (highlightId: string, color: string) => void;
  onCommentChange?: (highlightId: string, comment: string) => void;
  onQuoteToNote?: (payload: PdfPassageActionPayload) => void;
  onAskCompanion?: (payload: PdfPassageActionPayload) => void;
  onDelete: (highlightId: string) => void;
  onEdit: (highlightId: string, edit: Partial<AppHighlight>) => void;
  isEditable: boolean;
  showTipEnabled: boolean;
  selectionRects: DOMRect[];
}

export function HighlightRenderer({
  onColorChange,
  onCommentChange,
  onQuoteToNote,
  onAskCompanion,
  onDelete,
  onEdit,
  isEditable,
  showTipEnabled,
  selectionRects: _selectionRects,
}: HighlightRendererProps) {
  const { highlight, viewportToPdfScaled, screenshot, isScrolledTo, highlightBindings, zoomScale } =
    useHighlightContainerContext<AppHighlight>();
  const { toggleEditInProgress } = usePdfHighlighterContext();
  let component;

  if (highlight.type === "text") {
    component = (
      <TextHighlight
        highlight={highlight}
        isScrolledTo={isScrolledTo}
        highlightColor={highlight.highlightColor || DEFAULT_TEXT_HIGHLIGHT_COLOR}
        highlightStyle={"highlight"}
      />
    );
  } else if (highlight.type === "freetext") {
    const baseFontSize = parseFloat(highlight.fontSize || "14");
    const scaledFontSize = `${Math.round(baseFontSize * zoomScale)}px`;
    component = (
      <FreetextHighlight
        highlight={highlight}
        isScrolledTo={isScrolledTo}
        bounds={highlightBindings.textLayer}
        color={highlight.color}
        backgroundColor={highlight.backgroundColor}
        fontSize={scaledFontSize}
        onChange={(boundingRect) => {
          onEdit(highlight.id, {
            position: {
              boundingRect: viewportToPdfScaled(boundingRect),
              rects: [],
              usePdfCoordinates: true,
            },
          });
          toggleEditInProgress(false);
        }}
        onTextChange={(newText) => {
          onEdit(highlight.id, { content: { text: newText } });
        }}
        onStyleChange={isEditable ? (style) => {
          onEdit(highlight.id, {
            ...(style.color !== undefined && { color: style.color }),
            ...(style.backgroundColor !== undefined && { backgroundColor: style.backgroundColor }),
            ...(style.fontSize !== undefined && { fontSize: style.fontSize }),
            ...(style.fontFamily !== undefined && { fontFamily: style.fontFamily }),
          });
        } : undefined}
        onEditStart={isEditable ? () => toggleEditInProgress(true) : undefined}
        onEditEnd={isEditable ? () => toggleEditInProgress(false) : undefined}
        onDelete={isEditable ? () => onDelete(highlight.id) : undefined}
      />
    );
  } else if (highlight.type === "drawing") {
    component = (
      <DrawingHighlight
        highlight={highlight}
        isScrolledTo={isScrolledTo}
        bounds={highlightBindings.textLayer}
        onChange={(boundingRect) => {
          onEdit(highlight.id, {
            position: {
              boundingRect: viewportToPdfScaled(boundingRect),
              rects: [],
              usePdfCoordinates: true,
            },
          });
        }}
        onStyleChange={(newImage, newStrokes) => {
          onEdit(highlight.id, {
            content: { image: newImage, strokes: newStrokes },
          });
        }}
        onEditStart={isEditable ? () => toggleEditInProgress(true) : undefined}
        onEditEnd={isEditable ? () => toggleEditInProgress(false) : undefined}
        onDelete={isEditable ? () => onDelete(highlight.id) : undefined}
      />
    );
  } else if (highlight.type === "shape") {
    component = (
      <ShapeHighlight
        highlight={highlight}
        isScrolledTo={isScrolledTo}
        bounds={highlightBindings.textLayer}
        shapeType={highlight.shapeType || "rectangle"}
        strokeColor={highlight.strokeColor || "#000000"}
        strokeWidth={highlight.strokeWidth || 2}
        startPoint={highlight.content?.shape?.startPoint}
        endPoint={highlight.content?.shape?.endPoint}
        onChange={(boundingRect) => {
          onEdit(highlight.id, {
            position: {
              boundingRect: viewportToPdfScaled(boundingRect),
              rects: [],
              usePdfCoordinates: true,
            },
          });
        }}
        onStyleChange={isEditable ? (style) => {
          onEdit(highlight.id, {
            ...(style.strokeColor !== undefined && { strokeColor: style.strokeColor }),
            ...(style.strokeWidth !== undefined && { strokeWidth: style.strokeWidth }),
          });
        } : undefined}
        onEditStart={isEditable ? () => toggleEditInProgress(true) : undefined}
        onEditEnd={isEditable ? () => toggleEditInProgress(false) : undefined}
        onDelete={isEditable ? () => onDelete(highlight.id) : undefined}
      />
    );
  } else {
    component = (
      <AreaHighlight
        highlight={highlight}
        isScrolledTo={isScrolledTo}
        highlightColor={highlight.highlightColor || DEFAULT_AREA_HIGHLIGHT_COLOR}
        bounds={highlightBindings.textLayer}
        onChange={(boundingRect) => {
          onEdit(highlight.id, {
            position: {
              boundingRect: viewportToPdfScaled(boundingRect),
              rects: [],
              usePdfCoordinates: true,
            },
            content: { image: screenshot(boundingRect) },
          });
          toggleEditInProgress(false);
        }}
        onEditStart={isEditable ? () => toggleEditInProgress(true) : undefined}
        onDelete={isEditable ? () => onDelete(highlight.id) : undefined}
      />
    );
  }

  const showTip = showTipEnabled && (highlight.type === "text" || highlight.type === "area" || highlight.type === "shape");
  const isTextOrArea = highlight.type === "text" || highlight.type === "area";
  const passageText = (highlight.selectedText || highlight.content?.text || "").trim();
  const pageNumber = highlight.position.boundingRect.pageNumber;

  const askCompanion = onAskCompanion && (
    (highlight.type === "text" && passageText) || highlight.type === "area"
  ) ? async () => {
    if (highlight.type === "text") {
      onAskCompanion({ text: passageText, page: pageNumber, annotationKey: highlight.dbKey });
      return;
    }
    try {
      const capture = highlight.content?.image || screenshot(highlight.position.boundingRect);
      const image = new Image();
      image.src = capture;
      await image.decode();
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1100 / Math.max(image.naturalWidth, image.naturalHeight));
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      onAskCompanion({
        text: "",
        page: pageNumber,
        annotationKey: highlight.dbKey,
        imageUrl: canvas.toDataURL("image/jpeg", 0.78),
      });
    } catch {
      toast.error("Could not capture the selected figure.");
    }
  } : undefined;

  const SHAPE_COLORS = [
    { name: "Black", value: "#000000" },
    { name: "Red", value: "#EF4444" },
    { name: "Blue", value: "#3B82F6" },
    { name: "Green", value: "#22C55E" },
    { name: "Purple", value: "#A855F7" },
    { name: "Orange", value: "#F97316" },
  ];

  const highlightTip: Tip = {
    position: highlight.position,
    content: showTip ? (
      <HighlightPopup
        currentColor={
          highlight.type === "shape"
            ? highlight.strokeColor || "#000000"
            : highlight.highlightColor ||
              (highlight.type === "area"
                ? DEFAULT_AREA_HIGHLIGHT_COLOR
                : DEFAULT_TEXT_HIGHLIGHT_COLOR)
        }
        colors={highlight.type === "shape" ? SHAPE_COLORS : undefined}
        comment={highlight.comment}
        canComment={isTextOrArea}
        onColorChange={(newColor) => {
          if (highlight.type === "shape") {
            onEdit(highlight.id, { strokeColor: newColor });
          } else {
            onColorChange(highlight.id, newColor);
          }
        }}
        onCommentChange={
          isTextOrArea && onCommentChange
            ? (nextComment) => onCommentChange(highlight.id, nextComment)
            : undefined
        }
        onQuoteToNote={
          highlight.type === "text" && passageText && onQuoteToNote
            ? () =>
                onQuoteToNote({
                  text: passageText,
                  page: pageNumber,
                  annotationKey: highlight.dbKey,
                })
            : undefined
        }
        onAskCompanion={askCompanion ? () => void askCompanion() : undefined}
        onDelete={() => onDelete(highlight.id)}
      />
    ) : null,
  };

  return (
    <MonitoredHighlightContainer
      highlightTip={showTip ? highlightTip : undefined}
      key={highlight.id}
    >
      {component}
    </MonitoredHighlightContainer>
  );
}
