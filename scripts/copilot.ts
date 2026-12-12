#!/usr/bin/env tsx
/**
 * scripts/copilot.ts
 *
 * Developer CLI for Job Search Copilot.
 * Usage:
 *   npx tsx scripts/copilot.ts run --query "..." --profile prof_x --threshold 65 --max 5
 *   npx tsx scripts/copilot.ts inbox
 *   npx tsx scripts/copilot.ts status
 */

import fs from "fs";
import path from "path";
import { masterRun, buildInboxAsync, getDailyTailoredCountAsync } from "../apps/web/lib/master-run.js";

function loadLocalEnv(): void {
  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "apps/web/.env"),
  ];
  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf("=");
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      let val = line.slice(idx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!Object.prototype.hasOwnProperty.call(process.env, key)) {
        process.env[key] = val;
      }
    }
  }
}

loadLocalEnv();

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] || "help";

  if (command === "run") {
    let query = "machine learning intern";
    let profileId = "prof_default";
    let threshold = 65;
    let max = 5;

    for (let i = 1; i < args.length; i++) {
      if (args[i] === "--query" && args[i + 1]) query = args[++i];
      else if (args[i] === "--profile" && args[i + 1]) profileId = args[++i];
      else if (args[i] === "--threshold" && args[i + 1]) threshold = parseInt(args[++i], 10);
      else if (args[i] === "--max" && args[i + 1]) max = parseInt(args[++i], 10);
    }

    console.log(`[copilot-cli] Starting Master Run: query="${query}" profile="${profileId}" threshold=${threshold} max=${max}`);
    const result = await masterRun(profileId, query, {
      threshold,
      maxAutoTailor: max,
      concurrency: 2,
    });

    console.log("\n[copilot-cli] Master Run Finished!");
    console.log(`  Discovered: ${result.total_discovered}`);
    console.log(`  Scored:     ${result.total_scored}`);
    console.log(`  Tailored:   ${result.tailored_count}`);
    console.log(`  Inbox Items: ${result.inbox.length}`);
    for (const item of result.inbox) {
      console.log(`    - [${item.state.toUpperCase()}] ${item.job_id} (${item.reason})`);
    }
  } else if (command === "inbox") {
    const inbox = await buildInboxAsync();
    console.log(`[copilot-cli] Review Inbox (${inbox.length} items awaiting human review):`);
    for (const item of inbox) {
      console.log(`  - [${item.state}] ${item.job_id} | score: ${item.match_score ?? "N/A"}% | ${item.reason}`);
    }
  } else if (command === "status") {
    const [inbox, dailyTailored] = await Promise.all([
      buildInboxAsync(),
      getDailyTailoredCountAsync(),
    ]);
    console.log("[copilot-cli] Pipeline Status:");
    console.log(`  Daily tailored count: ${dailyTailored}`);
    console.log(`  Active inbox items:   ${inbox.length}`);
  } else {
    console.log("Usage: copilot <command> [options]");
    console.log("Commands:");
    console.log("  run    --query <q> --profile <p> --threshold <t> --max <m>");
    console.log("  inbox");
    console.log("  status");
  }
}

main().catch((err) => {
  console.error("[copilot-cli] Error:", err.message);
  process.exit(1);
});
