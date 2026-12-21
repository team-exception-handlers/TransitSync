# AI contribution: Below 50% AI-generated
# Pin the multi-platform manifest digest so rebuilds use the same image.
# The tag names the image the digest belongs to, so Dependabot can suggest
# newer ones; Docker pulls by the digest. Update both together.
FROM python:3.15.3-slim@sha256:b70a7fb3e60ceaf202ec9643be7d05cfddd334840ec58c54cda64242d743e41d

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# requirements.txt (generated from requirements.in) pins every package, direct
# and transitive, with the hash of each published file (Sonar S8544).
# --require-hashes rejects any package that is missing from it or whose
# download does not match its hash.
# Wheels only, so no package can run a setup script during the build (Sonar S8541).
COPY requirements.txt .
RUN pip install --no-cache-dir --only-binary :all: --require-hashes \
    --requirement requirements.txt

COPY api ./api
COPY config ./config
COPY simulator ./simulator

# Numba caches compiled code next to the sources by default, but /app is
# read-only for the non-root user, so importing a compiled module would fail.
# Give it a cache folder that user owns, and fill it at build time so a
# container started on a machine with the same CPU features skips the
# compile. On other CPUs Numba recompiles into the same folder.
ENV NUMBA_CACHE_DIR=/var/cache/numba
RUN addgroup --system app && adduser --system --ingroup app app \
    && mkdir -p "$NUMBA_CACHE_DIR" && chown app:app "$NUMBA_CACHE_DIR"
USER app
RUN python -c "from simulator.control.compiled_prediction import warmup; warmup()"

EXPOSE 8000

# uvicorn's default logging only sets up its own loggers, so the api and
# simulator info lines never showed up in docker logs. this config gives every
# logger a handler at INFO (see the Logging wiki page)
CMD ["uvicorn", "api.main:app", "--host", "0.0.0.0", "--port", "8000", "--log-config", "config/logging.json"]
