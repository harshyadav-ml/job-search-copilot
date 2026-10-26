"""
Pydantic models and ID helpers for Job Search Copilot.
"""

from .id import normalize_url, mint_job_id

try:
    from .models import *
except ImportError:
    pass
