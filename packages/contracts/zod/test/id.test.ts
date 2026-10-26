import { test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { normalize_url, mint_job_id } from "../src/id.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

interface TestVector {
  name: string;
  input_url: string | null;
  fallback?: { company: string; title: string; source: string };
  expected_normalized_url: string;
  expected_job_id: string;
}

test("mint_job_id and normalize_url pass all shared vectors", () => {
  const vectorsPath = path.resolve(__dirname, "../../vectors/job_id.json");
  const raw = fs.readFileSync(vectorsPath, "utf-8");
  const vectors: TestVector[] = JSON.parse(raw);

  assert.ok(vectors.length > 0, "Vectors list must not be empty");

  for (const v of vectors) {
    if (v.input_url) {
      const normalized = normalize_url(v.input_url);
      assert.strictEqual(
        normalized,
        v.expected_normalized_url,
        `Vector '${v.name}': normalize_url mismatch`
      );
    }
    const minted = mint_job_id(v.input_url, v.fallback);
    assert.strictEqual(
      minted,
      v.expected_job_id,
      `Vector '${v.name}': mint_job_id mismatch`
    );
  }
});
