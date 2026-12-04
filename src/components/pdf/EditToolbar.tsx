import {
  ChevronDown,
  MessageSquareText,
  Square,
  BoxSelect,
  Pencil,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { SCHOLARLY_HIGHLIGHT_COLORS, type ToolMode } from "./pdfAnnotationUtils";

const STROKE_COLORS = [
  { name: "Ink", value: "#1F2430" },
  { name: "Terracotta", value: "#C25E44" },
  { name: "Indigo", value: "#4F5BD5" },
  { name: "Sage", value: "#4E8254" },
  { name: "Slate", value: "#64748B" },
];

interface EditToolbarProps {
  toolMode: ToolMode;
  onToolModeChange: (mode: ToolMode) => void;
  areaHighlightColor: string;
  onAreaColorChange: (color: string) => void;
  drawingColor: string;
  onDrawingColorChange: (color: string) => void;
  shapeColor: string;
  onShapeColorChange: (color: string) => void;
}

interface ColorDropdownProps {
  colors: { name: string; value: string }[];
  selectedColor: string;
  onColorChange: (color: string) => void;
}

function ColorDropdown({ colors, selectedColor, onColorChange }: ColorDropdownProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-6 w-4 px-0">
          <ChevronDown className="h-3 w-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-0">
        <div className="flex gap-1 p-1">
          {colors.map((color) => (
            <button
              key={color.value}
              type="button"
              className={cn(
                "h-5 w-5 rounded-full border border-black/15 transition-transform hover:scale-110",
                selectedColor === color.value && "ring-2 ring-foreground ring-offset-1"
              )}
              style={{ backgroundColor: color.value }}
              onClick={() => onColorChange(color.value)}
              title={color.name}
            />
          ))}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function EditToolbar({
  toolMode,
  onToolModeChange,
  areaHighlightColor,
  onAreaColorChange,
  drawingColor,
  onDrawingColorChange,
  shapeColor,
  onShapeColorChange,
}: EditToolbarProps) {
  return (
    <div className="flex h-8 items-center justify-center gap-1 border-t bg-muted/30 px-3">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn("h-6 gap-1 px-2 text-xs relative", toolMode === "area" && "bg-accent text-accent-foreground")}
            onClick={() => onToolModeChange(toolMode === "area" ? null : "area")}
          >
            <BoxSelect className="h-3.5 w-3.5" />
            <span>Area</span>
            <span
              className="h-2 w-2 rounded-full border border-black/15"
              style={{ backgroundColor: areaHighlightColor }}
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Select an area</TooltipContent>
      </Tooltip>

      <ColorDropdown
        colors={SCHOLARLY_HIGHLIGHT_COLORS}
        selectedColor={areaHighlightColor}
        onColorChange={onAreaColorChange}
      />

      <div className="mx-1 h-3.5 w-px bg-border" />

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn("h-6 gap-1 px-2 text-xs", toolMode === "freetext" && "bg-accent text-accent-foreground")}
            onClick={() => onToolModeChange(toolMode === "freetext" ? null : "freetext")}
          >
            <MessageSquareText className="h-3.5 w-3.5" />
            <span>Note</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>Place a text note</TooltipContent>
      </Tooltip>

      <div className="mx-1 h-3.5 w-px bg-border" />

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn("h-6 gap-1 px-2 text-xs", toolMode === "rectangle" && "bg-accent text-accent-foreground")}
            onClick={() => onToolModeChange(toolMode === "rectangle" ? null : "rectangle")}
          >
            <Square className="h-3.5 w-3.5" />
            <span>Box</span>
            <span
              className="h-2 w-2 rounded-full border border-black/15"
              style={{ backgroundColor: shapeColor }}
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Draw a rectangle</TooltipContent>
      </Tooltip>

      <ColorDropdown
        colors={STROKE_COLORS}
        selectedColor={shapeColor}
        onColorChange={onShapeColorChange}
      />

      <div className="mx-1 h-3.5 w-px bg-border" />

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn("h-6 gap-1 px-2 text-xs", toolMode === "drawing" && "bg-accent text-accent-foreground")}
            onClick={() => onToolModeChange(toolMode === "drawing" ? null : "drawing")}
          >
            <Pencil className="h-3.5 w-3.5" />
            <span>Draw</span>
            <span
              className="h-2 w-2 rounded-full border border-black/15"
              style={{ backgroundColor: drawingColor }}
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Draw freehand</TooltipContent>
      </Tooltip>

      <ColorDropdown
        colors={STROKE_COLORS}
        selectedColor={drawingColor}
        onColorChange={onDrawingColorChange}
      />
    </div>
  );
}
