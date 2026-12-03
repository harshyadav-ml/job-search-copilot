"""
tests/conftest.py

Shared pytest configuration for the job-search-copilot monorepo test suite.

Adds all service source directories to sys.path at collection time, and
pre-registers a unified `src` namespace in sys.modules so that:

  - `from src.config import ...`   → services/discovery/src/config/
  - `from src.closer import ...`   → services/outreach/src/closer/
  - `from src.closer.api import app` → services/outreach/src/closer/api.py

Both are needed simultaneously because:
  - discovery's api.py / pipeline.py use bare `from src.config import ...`
  - outreach tests use bare `from src.closer.xxx import ...`

The unified src namespace merges both by pointing `src` to discovery/src
(for src.config, src.events, etc.) and explicitly pre-registering
`src.closer` to point at services/outreach/src/closer.
"""
from __future__ import annotations

import importlib.util
import os
import sys

# ── Repo layout ───────────────────────────────────────────────────────────────
_REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
_DISCOVERY_SRC = os.path.join(_REPO_ROOT, "services", "discovery", "src")
_OUTREACH_ROOT = os.path.join(_REPO_ROOT, "services", "outreach")
_OUTREACH_SRC  = os.path.join(_REPO_ROOT, "services", "outreach", "src")

# ── sys.path ─────────────────────────────────────────────────────────────────
for _p in [
    _REPO_ROOT,
    _OUTREACH_ROOT,
    _OUTREACH_SRC,
    os.path.join(_REPO_ROOT, "services", "discovery"),
    _DISCOVERY_SRC,
]:
    if _p not in sys.path:
        sys.path.insert(0, _p)

# ── Unified `src` namespace ───────────────────────────────────────────────────
# Step 1: Register `src` → discovery/src so `from src.config import ...` works.
if "src" not in sys.modules:
    _spec = importlib.util.spec_from_file_location(
        "src",
        os.path.join(_DISCOVERY_SRC, "__init__.py"),
        submodule_search_locations=[_DISCOVERY_SRC],
    )
    if _spec and _spec.loader:
        _src_mod = importlib.util.module_from_spec(_spec)
        sys.modules["src"] = _src_mod
        _spec.loader.exec_module(_src_mod)  # type: ignore[union-attr]

# Step 2: Register `src.closer` → outreach/src/closer so outreach tests work.
# This patches the unified `src` namespace to also expose `closer`.
_closer_dir = os.path.join(_OUTREACH_SRC, "closer")
if "src.closer" not in sys.modules and os.path.isdir(_closer_dir):
    _c_spec = importlib.util.spec_from_file_location(
        "src.closer",
        os.path.join(_closer_dir, "__init__.py"),
        submodule_search_locations=[_closer_dir],
    )
    if _c_spec and _c_spec.loader:
        _closer_mod = importlib.util.module_from_spec(_c_spec)
        sys.modules["src.closer"] = _closer_mod
        # Attach to the src namespace so `src.closer` attribute access works
        setattr(sys.modules["src"], "closer", _closer_mod)
        _c_spec.loader.exec_module(_closer_mod)  # type: ignore[union-attr]
