import { ChatGPTError, isObject } from "./errors.js";
import type { ResponseInputContent, ResponseInputMessage } from "./types.js";

// Adapter transport limits, independent of (potentially smaller) application limits.
export const RESPONSE_INPUT_LIMITS = {
  messages: 128,
  partsPerMessage: 32,
  textCharacters: 1_000_000,
  images: 4,
  imageBytes: 5 * 1024 * 1024,
  totalImageBytes: 10 * 1024 * 1024,
} as const;

function invalid(): never {
  throw new ChatGPTError("invalid_request", "Use bounded text messages or user image parts with inline PNG, JPEG, WebP, or GIF base64 data. Put system guidance in instructions.");
}

/** Validate untrusted callers and copy only supported fields before handing data to the SDK. */
export function validateResponseInput(value: unknown): ResponseInputMessage[] {
  const messages: unknown = typeof value === "string" ? [{ role: "user", content: value }] : value;
  if (!Array.isArray(messages) || !messages.length || messages.length > RESPONSE_INPUT_LIMITS.messages) invalid();
  let textCharacters = 0;
  let images = 0;
  let imageBytes = 0;
  function text(value: unknown): string {
    if (typeof value !== "string") invalid();
    textCharacters += value.length;
    if (textCharacters > RESPONSE_INPUT_LIMITS.textCharacters) invalid();
    return value;
  }
  return Array.from(messages, (message): ResponseInputMessage => {
    if (!isObject(message)) invalid();
    const { role, content } = message;
    if (role !== "user" && role !== "assistant" && role !== "developer") invalid();
    if (typeof content === "string") return { role, content: text(content) };
    if (role !== "user" || !Array.isArray(content) || !content.length || content.length > RESPONSE_INPUT_LIMITS.partsPerMessage) invalid();
    const parts = Array.from(content, (part): ResponseInputContent => {
      if (!isObject(part)) invalid();
      if (part.type === "input_text") return { type: "input_text", text: text(part.text) };
      if (part.type !== "input_image" || typeof part.image_url !== "string" ||
          (part.detail !== "auto" && part.detail !== "low" && part.detail !== "high")) invalid();
      if (++images > RESPONSE_INPUT_LIMITS.images ||
          part.image_url.length > Math.ceil(RESPONSE_INPUT_LIMITS.imageBytes / 3) * 4 + 32) invalid();
      const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(part.image_url);
      if (!match) invalid();
      const encoded = match[2];
      if (!encoded || encoded.length % 4 !== 0) invalid();
      const bytes = Buffer.from(encoded, "base64");
      if (!bytes.length || bytes.length > RESPONSE_INPUT_LIMITS.imageBytes ||
          bytes.toString("base64") !== encoded) invalid();
      imageBytes += bytes.length;
      if (imageBytes > RESPONSE_INPUT_LIMITS.totalImageBytes) invalid();
      return { type: "input_image", image_url: part.image_url, detail: part.detail };
    });
    return { role, content: parts };
  });
}
