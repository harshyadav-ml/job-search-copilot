import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fontsDir = path.resolve(__dirname, "../fonts");
const outFile = path.resolve(__dirname, "../src/fonts-data.ts");

function readFontDataUri(filename) {
  const buf = fs.readFileSync(path.join(fontsDir, filename));
  return `data:font/ttf;base64,${buf.toString("base64")}`;
}

const content = `// Auto-generated from local Source Sans 3 TrueType font files in packages/pdf/fonts/.
// Embedded as data URIs so neither browser nor server rendering makes any network call.

export const SOURCE_SANS_3_REGULAR_DATA_URI = ${JSON.stringify(readFontDataUri("SourceSans3-Regular.ttf"))};
export const SOURCE_SANS_3_BOLD_DATA_URI = ${JSON.stringify(readFontDataUri("SourceSans3-Bold.ttf"))};
export const SOURCE_SANS_3_ITALIC_DATA_URI = ${JSON.stringify(readFontDataUri("SourceSans3-It.ttf"))};
export const SOURCE_SANS_3_BOLD_ITALIC_DATA_URI = ${JSON.stringify(readFontDataUri("SourceSans3-BoldIt.ttf"))};
`;

fs.writeFileSync(outFile, content, "utf8");
console.log("Generated", outFile);
