"""src.closer.config.settings — centralised environment config.

Loads .env on import and exposes all settings as typed module-level constants.
Every other module reads from here — never from os.getenv() directly.
"""
from __future__ import annotations

import os
from dotenv import load_dotenv

load_dotenv()

def _env_str(key: str, default: str = "") -> str:
    val = os.getenv(key)
    return default if val is None else (val.strip() or default)


def _env_int(key: str, default: int) -> int:
    val = (os.getenv(key) or "").strip()
    if not val:
        return default
    try:
        return int(val)
    except ValueError:
        return default


def _env_float(key: str, default: float) -> float:
    val = (os.getenv(key) or "").strip()
    if not val:
        return default
    try:
        return float(val)
    except ValueError:
        return default


# ── SMTP ──────────────────────────────────────────────────────────────
SMTP_HOST: str = _env_str("SMTP_HOST", "smtp.gmail.com")
SMTP_PORT: int = _env_int("SMTP_PORT", 587)
SMTP_USER: str = os.getenv("SMTP_USER", "").strip()
SMTP_PASSWORD: str = os.getenv("SMTP_PASSWORD", "").strip()
SENDER_NAME: str = os.getenv("SENDER_NAME", "").strip()

# ── Feature flags ─────────────────────────────────────────────────────
DRY_RUN: bool = os.getenv("DRY_RUN", "true").strip().lower() == "true"
SEND_METHOD: str = _env_str("SEND_METHOD", "gmail_api").lower()
MAX_SENDS_PER_SESSION: int = _env_int("MAX_SENDS_PER_SESSION", 5)
MAX_SENDS_PER_DAY: int = _env_int("MAX_SENDS_PER_DAY", 10)
GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "").strip()
ANTHROPIC_API_KEY: str = os.getenv("ANTHROPIC_API_KEY", "").strip()
OPENAI_API_KEY: str = os.getenv("OPENAI_API_KEY", "").strip()
LLM_MODEL: str = _env_str("LLM_MODEL", _env_str("GROQ_MODEL", "openai/gpt-oss-120b"))
LLM_TIMEOUT: float = _env_float("LLM_TIMEOUT", 30.0)

# If GROQ_API_KEY is present, default LLM_ENABLED to True
LLM_ENABLED: bool = True if bool(GROQ_API_KEY) else (os.getenv("LLM_ENABLED", "false").strip().lower() == "true")

# ── Runtime State ─────────────────────────────────────────────────────
LLM_SESSION_DISABLED: bool = False

