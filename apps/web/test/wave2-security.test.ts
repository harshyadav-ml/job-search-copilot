/**
 * apps/web/test/wave2-security.test.ts
 *
 * Wave 2 Security Hardening Verification:
 * - SEC-08: CSV formula injection neutralization (=, +, -, @, \t, \r)
 * - SEC-09: 5 MB upload cap on POST /api/pipeline/profile & 10 MB zlib inflate cap
 * - SEC-12: Explicit rejection of javascript:, data:, vbscript: schemes in getSafeJobUrl
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { sanitizeCsvCell } from "../lib/csv.js";
import { POST as handleProfilePost } from "../app/api/pipeline/profile/route.js";
import { extractTextFromPdfBuffer } from "../lib/pdf-extract.js";
import { getSafeJobUrl } from "../lib/url-helper.js";

test("SEC-08 CSV Formula Injection: prefixes dangerous leading characters and escapes quotes", () => {
  assert.equal(sanitizeCsvCell("=cmd|' /C calc'!A0"), `"'=cmd|' /C calc'!A0"`);
  assert.equal(sanitizeCsvCell("+SUM(A1:A2)"), `"'+SUM(A1:A2)"`);
  assert.equal(sanitizeCsvCell("-1+1"), `"'-1+1"`);
  assert.equal(sanitizeCsvCell("@HYPERLINK(\"http://evil\")"), `"'@HYPERLINK(""http://evil"")"`);
  assert.equal(sanitizeCsvCell("\t=1"), `"'\t=1"`);
  assert.equal(sanitizeCsvCell("\r=1"), `"'\r=1"`);
  // Normal strings and timestamps remain untouched
  assert.equal(sanitizeCsvCell("2026-12-10T10:00:00Z"), `"2026-12-10T10:00:00Z"`);
  assert.equal(sanitizeCsvCell("Acme Corp"), `"Acme Corp"`);
});

test("SEC-09 Upload Cap: POST /api/pipeline/profile rejects files exceeding 5 MB with 413", async () => {
  const oversized = new Uint8Array(5 * 1024 * 1024 + 10);
  oversized.fill(65); // 'A'
  const file = new File([oversized], "huge-resume.txt", { type: "text/plain" });
  const form = new FormData();
  form.set("file", file);

  const req = new NextRequest("http://localhost:3000/api/pipeline/profile", {
    method: "POST",
    body: form,
  });

  const res = await handleProfilePost(req);
  assert.equal(res.status, 413);
  const json = await res.json();
  assert.equal(json.error?.code, "file_too_large");
});

test("SEC-09 Decompression Bomb Cap: extractTextFromPdfBuffer bounds FlateDecode streams to 10 MB", () => {
  // Build a highly compressible 12 MB buffer of spaces so zlib output exceeds 10 MB maxOutputLength
  const hugeText = Buffer.alloc(12 * 1024 * 1024, "A");
  const compressed = zlib.deflateSync(hugeText);
  const fakePdf = Buffer.concat([
    Buffer.from("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n", "latin1"),
    compressed,
    Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
  ]);

  // Should cleanly abort decompression at maxOutputLength without throwing or allocating 12 MB text
  const extracted = extractTextFromPdfBuffer(fakePdf);
  assert.equal(extracted, "");
});

test("SEC-12 URL Scheme Validation: explicitly rejects javascript:, data:, and vbscript:", () => {
  assert.equal(
    getSafeJobUrl({ url: "javascript:alert(1)", title: "Engineer", company: "Acme", source: "remoteok" }),
    ""
  );
  assert.equal(
    getSafeJobUrl({ url: "  JaVaScRiPt:alert(document.cookie)", title: "Engineer", company: "Acme", source: "remoteok" }),
    ""
  );
  assert.equal(
    getSafeJobUrl({ url: "data:text/html,<script>alert(1)</script>", title: "Engineer", company: "Acme", source: "wellfound" }),
    ""
  );
  assert.equal(
    getSafeJobUrl({ url: "vbscript:msgbox(1)", title: "Engineer", company: "Acme", source: "naukri" }),
    ""
  );

  // Legitimate paths still normalize properly
  assert.equal(
    getSafeJobUrl({ url: "/remote-jobs/backend-1", title: "Backend", company: "Acme", source: "remoteok" }),
    "https://remoteok.com/remote-jobs/backend-1"
  );
});
