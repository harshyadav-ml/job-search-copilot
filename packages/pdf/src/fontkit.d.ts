declare module "fontkit" {
  export interface GlyphRun {
    advanceWidth: number;
  }

  export interface Font {
    unitsPerEm: number;
    layout(text: string): GlyphRun;
    hasGlyphForCodePoint?(codePoint: number): boolean;
  }

  export function create(buffer: Uint8Array | Buffer): Font;
  export function openSync(filename: string): Font;
}
