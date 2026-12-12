import * as fontkit from "fontkit";
import {
  SOURCE_SANS_3_REGULAR_DATA_URI,
  SOURCE_SANS_3_BOLD_DATA_URI,
  SOURCE_SANS_3_ITALIC_DATA_URI,
  SOURCE_SANS_3_BOLD_ITALIC_DATA_URI,
} from "./fonts-data.js";

export const PDF_FONT_FAMILY = "SourceSans3";

type FontRegistrar = {
  register: (config: {
    family: string;
    fonts: Array<{
      src: string;
      fontWeight?: "normal" | "bold";
      fontStyle?: "normal" | "italic";
    }>;
  }) => void;
  registerHyphenationCallback: (cb: (word: string) => string[]) => void;
};

const _registeredFonts = new WeakSet<object>();

/**
 * Registers the locally bundled Source Sans 3 Regular/Bold/Italic fonts and
 * disables hyphenation cleanly on the given @react-pdf Font singleton.
 * Safe to invoke multiple times and across both Node ESM and browser bundles.
 */
export function ensurePdfFontsRegistered(fontApi: FontRegistrar): void {
  if (!fontApi || typeof fontApi.register !== "function") return;
  if (_registeredFonts.has(fontApi as unknown as object)) return;

  fontApi.register({
    family: PDF_FONT_FAMILY,
    fonts: [
      {
        src: SOURCE_SANS_3_REGULAR_DATA_URI,
        fontWeight: "normal",
        fontStyle: "normal",
      },
      {
        src: SOURCE_SANS_3_BOLD_DATA_URI,
        fontWeight: "bold",
        fontStyle: "normal",
      },
      {
        src: SOURCE_SANS_3_ITALIC_DATA_URI,
        fontWeight: "normal",
        fontStyle: "italic",
      },
      {
        src: SOURCE_SANS_3_BOLD_ITALIC_DATA_URI,
        fontWeight: "bold",
        fontStyle: "italic",
      },
    ],
  });

  if (typeof fontApi.registerHyphenationCallback === "function") {
    fontApi.registerHyphenationCallback((word: string) => [word]);
  }

  _registeredFonts.add(fontApi as unknown as object);
}

type FontVariant = "regular" | "bold" | "italic";
type FontkitFont = ReturnType<typeof fontkit.create>;

const _fontkitCache = new Map<FontVariant, FontkitFont>();

function decodeDataUriToUint8Array(dataUri: string): Uint8Array {
  const b64 = dataUri.slice(dataUri.indexOf(",") + 1);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(b64, "base64");
  }
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function getFontkitFont(variant: FontVariant): FontkitFont | null {
  if (_fontkitCache.has(variant)) {
    return _fontkitCache.get(variant)!;
  }
  const uri =
    variant === "bold"
      ? SOURCE_SANS_3_BOLD_DATA_URI
      : variant === "italic"
      ? SOURCE_SANS_3_ITALIC_DATA_URI
      : SOURCE_SANS_3_REGULAR_DATA_URI;
  try {
    const fk = fontkit.create(decodeDataUriToUint8Array(uri) as Buffer);
    _fontkitCache.set(variant, fk);
    return fk;
  } catch {
    return null;
  }
}

/**
 * Computes exact typographic advance width (in PDF points) for a string
 * using the bundled Source Sans 3 metrics. Falls back cleanly if fontkit
 * cannot parse in an unexpected runtime.
 */
export function measureTextWidthPt(
  text: string,
  fontSize: number,
  variant: FontVariant = "regular"
): number {
  if (!text) return 0;
  const fk = getFontkitFont(variant);
  if (fk && typeof fk.layout === "function" && fk.unitsPerEm) {
    try {
      const run = fk.layout(text);
      return (run.advanceWidth / fk.unitsPerEm) * fontSize;
    } catch {
      // Fallback to empirical Source Sans 3 average advance ratio (~0.48 em)
    }
  }
  return text.length * fontSize * (variant === "bold" ? 0.51 : 0.47);
}
