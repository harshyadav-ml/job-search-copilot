import json
from pathlib import Path
import pytest
from packages.contracts.pydantic.id import normalize_url, mint_job_id


def test_job_id_vectors():
    vectors_path = Path(__file__).resolve().parents[2] / "vectors" / "job_id.json"
    with open(vectors_path, "r", encoding="utf-8") as f:
        vectors = json.load(f)

    assert len(vectors) > 0, "Vectors list must not be empty"

    for v in vectors:
        input_url = v.get("input_url")
        fallback = v.get("fallback")
        expected_normalized = v.get("expected_normalized_url")
        expected_id = v.get("expected_job_id")

        if input_url:
            normalized = normalize_url(input_url)
            assert normalized == expected_normalized, f"Vector '{v['name']}': normalize_url mismatch"

        minted = mint_job_id(
            url=input_url,
            fallback=fallback,
        )
        assert minted == expected_id, f"Vector '{v['name']}': mint_job_id mismatch"
