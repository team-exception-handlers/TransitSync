# AI contribution: 50% or more AI-generated
"""Environment-backed settings for the FastAPI application."""

import os
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, field_validator

DEFAULT_CORS_ORIGINS = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
)
# Environment variable for each simulation limit (see api/run_limits.py)
LIMIT_VARIABLES = {
    "max_concurrent_runs": "TRANSITSYNC_MAX_CONCURRENT_RUNS",
    "run_requests_per_minute": "TRANSITSYNC_RUN_REQUESTS_PER_MINUTE",
    "run_timeout_s": "TRANSITSYNC_RUN_TIMEOUT_S",
    "run_workers": "TRANSITSYNC_RUN_WORKERS",
}


class Settings(BaseModel):
    """Validated API settings: allowed browser origins and simulation limits."""

    cors_origins: tuple[str, ...] = DEFAULT_CORS_ORIGINS
    # One API process runs Python on one core at a time, so more parallel
    # runs than this only make each one slower.
    max_concurrent_runs: int = Field(default=4, ge=1, le=64)
    # Per client. The web app sends one or two requests per user action.
    run_requests_per_minute: int = Field(default=30, ge=1, le=10_000)
    # For all runs of one request: about 5 times the slowest normal request
    # (a 22 s comparison). Coordinated runs are slower (Performance wiki page).
    run_timeout_s: float = Field(default=120.0, gt=0, le=3600, allow_inf_nan=False)
    # Worker processes for the two sides of a comparison (#334). Fixed rather
    # than os.cpu_count(), which ignores a container's CPU limit. Two lets one
    # comparison run both sides at once; 0 runs them in the API process.
    run_workers: int = Field(default=2, ge=0, le=64)

    @classmethod
    def from_environment(cls) -> "Settings":
        """Load origins and limits from the process environment.

        Unset variables keep the defaults: the Vite origins and the limits
        above. Invalid values raise Pydantic's ``ValidationError``.
        """
        values: dict[str, object] = {}
        configured_origins = os.environ.get("TRANSITSYNC_CORS_ORIGINS")
        if configured_origins is not None:
            values["cors_origins"] = tuple(
                origin.strip() for origin in configured_origins.split(",")
            )
        for field, variable in LIMIT_VARIABLES.items():
            configured = os.environ.get(variable)
            if configured is not None:
                values[field] = configured.strip()
        return cls.model_validate(values)

    @field_validator("cors_origins")
    @classmethod
    def validate_cors_origins(cls, origins: tuple[str, ...]) -> tuple[str, ...]:
        """Validate exact HTTP(S) origins without paths.

        Args:
            origins: Configured browser origins.

        Returns the unchanged origins; raises ``ValueError`` for malformed input.
        """
        if not origins:
            raise ValueError("at least one CORS origin is required")

        for origin in origins:
            try:
                parsed_origin = urlsplit(origin)
                port = parsed_origin.port
            except ValueError as exc:
                raise ValueError(f"invalid CORS origin: {origin!r}") from exc

            if (
                not origin
                or parsed_origin.scheme not in {"http", "https"}
                or not parsed_origin.hostname
                or parsed_origin.username is not None
                or parsed_origin.password is not None
                or parsed_origin.path
                or parsed_origin.query
                or parsed_origin.fragment
                or (port is not None and not 1 <= port <= 65535)
            ):
                raise ValueError(
                    "CORS origins must be HTTP(S) origins without paths, "
                    f"credentials, queries, or fragments: {origin!r}"
                )

        return origins
