# AI contribution: 50% or more AI-generated
"""The API's logging config makes api and simulator info lines visible.

Uvicorn's default config only sets up its own loggers, so ``log.info`` calls in
``api`` and ``simulator`` were dropped in Docker (Release 1 feedback, logging).
``config/logging.json`` gives the root logger a handler at INFO, and the
Dockerfile passes it to Uvicorn with ``--log-config``.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import uvicorn.config

ROOT = Path(__file__).resolve().parents[2]
LOG_CONFIG = ROOT / "config" / "logging.json"

# runs in a fresh python so the logging setup can't leak into other tests.
# uvicorn.Config(...) loads log_config the exact same way `--log-config` does
LOAD_AND_LOG = """
import logging, sys
import uvicorn
uvicorn.Config("api.main:app", log_config=sys.argv[1])
logging.getLogger("api.simulation_run").info("starting API simulation")
logging.getLogger("simulator.engine.runner").info("run finished")
logging.getLogger("simulator.engine.event_queue").debug("noisy event loop line")
logging.getLogger("uvicorn.error").info("Application startup complete.")
"""


def _log_output(config_path):
    """Return what a process using ``config_path`` writes to stderr."""
    assert config_path.is_file(), f"{config_path.relative_to(ROOT)} is missing"
    result = subprocess.run(
        [sys.executable, "-c", LOAD_AND_LOG, str(config_path)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stderr


def test_api_and_simulator_info_lines_are_printed():
    output = _log_output(LOG_CONFIG)

    # the logger name has to be in the line, so you can tell where it came from
    assert "INFO api.simulation_run: starting API simulation" in output
    assert "INFO simulator.engine.runner: run finished" in output


def test_uvicorn_lines_still_print_and_debug_stays_hidden():
    output = _log_output(LOG_CONFIG)

    # our config replaces uvicorn's, so make sure its own messages survive
    assert "Application startup complete." in output
    # debug is for local digging, the event loop would flood docker logs
    assert "noisy event loop line" not in output


def test_default_uvicorn_config_drops_info_lines(tmp_path):
    # the reason this file exists: uvicorn's own default config (what docker
    # used before) loses our info lines. if this ever starts passing without
    # our config, uvicorn changed and the --log-config flag might be removable
    default = tmp_path / "default.json"
    default.write_text(json.dumps(uvicorn.config.LOGGING_CONFIG))
    output = _log_output(default)

    assert "starting API simulation" not in output


def test_dockerfile_starts_uvicorn_with_the_logging_config():
    dockerfile = (ROOT / "Dockerfile").read_text()
    cmd = next(line for line in dockerfile.splitlines() if line.startswith("CMD "))

    # CMD is a JSON array, so read it as one instead of searching the text
    args = json.loads(cmd.removeprefix("CMD "))
    assert args[args.index("--log-config") + 1] == "config/logging.json"


# a real spawned worker, started the way RunPool starts one. spawn gives it a
# fresh python, so it only logs if _start_worker loads the config itself
WORKER_LOGS = """
import logging
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import get_context

from api.run_pool import _start_worker

if __name__ == "__main__":
    with ProcessPoolExecutor(
        1, mp_context=get_context("spawn"), initializer=_start_worker
    ) as pool:
        log = logging.getLogger("api.simulation_run")
        pool.submit(log.info, "starting API simulation in a worker").result()
"""


def test_pool_workers_print_info_lines(tmp_path):
    # comparisons run both sides in these workers (#526), and Uvicorn's
    # --log-config only ever reaches the API process
    script = tmp_path / "worker_logs.py"
    script.write_text(WORKER_LOGS)
    result = subprocess.run(
        [sys.executable, str(script)],
        cwd=ROOT,
        env={**os.environ, "PYTHONPATH": str(ROOT)},
        capture_output=True,
        text=True,
        check=True,
    )

    assert "INFO api.simulation_run: starting API simulation in a worker" in (
        result.stderr
    )
