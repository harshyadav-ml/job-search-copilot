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

import { masterRun, buildInbox } from "../apps/web/lib/master-run.js";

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
    const inbox = buildInbox();
    console.log(`[copilot-cli] Review Inbox (${inbox.length} items awaiting human review):`);
    for (const item of inbox) {
      console.log(`  - [${item.state}] ${item.job_id} | score: ${item.match_score ?? "N/A"}% | ${item.reason}`);
    }
  } else {
    console.log("Usage: copilot <command> [options]");
    console.log("Commands:");
    console.log("  run    --query <q> --profile <p> --threshold <t> --max <m>");
    console.log("  inbox");
  }
}

main().catch((err) => {
  console.error("[copilot-cli] Error:", err.message);
  process.exit(1);
});
