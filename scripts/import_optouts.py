#!/usr/bin/env python3
"""scripts/import_optouts.py

One-time import script to import email addresses from optout_list.txt into the optouts database table.
Implements Step 4.1 of Phase 4.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

# Add repo root to sys.path
repo_root = Path(__file__).resolve().parents[1]
if str(repo_root) not in sys.path:
    sys.path.insert(0, str(repo_root))

from services.outreach.src.closer.storage.db import init_db, add_optout


def import_optouts(file_path: Path | str | None = None) -> int:
    """Read optout_list.txt and insert non-comment lines into optouts table."""
    init_db()
    if file_path is None:
        file_path = repo_root / "services" / "outreach" / "optout_list.txt"
    else:
        file_path = Path(file_path)

    if not file_path.exists():
        print(f"Opt-out list file not found: {file_path}")
        return 0

    count = 0
    with open(file_path, "r", encoding="utf-8") as f:
        for line in f:
            clean = line.strip()
            if clean and not clean.startswith("#"):
                if "@" in clean:
                    if add_optout(clean, reason="Imported from optout_list.txt"):
                        count += 1
                        print(f"  Imported: {clean}")

    print(f"Successfully imported {count} opt-out email(s).")
    return count


if __name__ == "__main__":
    optout_file = sys.argv[1] if len(sys.argv) > 1 else None
    import_optouts(optout_file)
