# AI contribution: 50% or more AI-generated
"""The web tests' saved paired comparison still matches the API (#276).

Without this, the web tests would keep passing on an old shape after the
endpoint changes. Only the shape is checked, so the numbers may go out of date.

To capture it again, POST the web app's default settings for Gare Centrale
to ``/simulation/paired-comparison`` with 3 replications and save the JSON.
"""

import json
from pathlib import Path

from api.paired_comparison import PairedComparisonResponse

FIXTURE_PATH = (
    Path(__file__).resolve().parents[2]
    / "web"
    / "tests"
    / "fixtures"
    / "paired-comparison-response.json"
)


def test_saved_web_response_matches_the_paired_comparison_model():
    saved = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))

    # Raises on an unknown field or a missing required one
    response = PairedComparisonResponse.model_validate(saved)

    # Catches a missing field that has a default
    assert response.model_dump(mode="json") == saved
