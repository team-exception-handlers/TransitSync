# AI contribution: 50% or more AI-generated
"""The keyed draws follow one inverse normal CDF on every platform (#543).

CPython's C ``NormalDist.inv_cdf`` gives different doubles depending on
whether its compiler fused ``a * b + c`` into one FMA (fused multiply-add).
random_streams defines the reference as AS241 with no fused operations,
probes the C build at import, and uses it only when it agrees. These tests pin
that reference, check it is CPython's own pure Python algorithm, and check
that the probe picks a function giving the reference doubles.
"""

import importlib.util
import math
import sys
from statistics import NormalDist, StatisticsError

import numpy as np
import pytest

from simulator.engine import random_streams
from simulator.engine.random_streams import (
    FMA_PROBES,
    StreamManager,
    reference_inv_cdf,
)


def same_bits(first, second):
    """Equal as IEEE-754 doubles, including the sign of zero."""
    return first == second and math.copysign(1, first) == math.copysign(1, second)


def sweep():
    """Dense tails and uniform centre values strictly between 0 and 1."""
    tails = np.exp(-np.linspace(0.0, 36.0, 4_001))
    rng = np.random.default_rng(191)
    values = np.concatenate([tails, 1.0 - tails[1:], rng.random(4_000)])
    return [float(p) for p in values[(values > 0.0) & (values < 1.0)]]


@pytest.fixture(scope="module")
def pure_python_inv_cdf():
    """CPython's own pure Python ``_normal_dist_inv_cdf``, loaded without C.

    Blocking the ``_statistics`` accelerator makes a fresh copy of the
    statistics module keep its Python definition. The copy is not put in
    ``sys.modules``, so the rest of the test run still uses the usual module.
    """
    spec = importlib.util.find_spec("statistics")
    module = importlib.util.module_from_spec(spec)
    saved = sys.modules.get("_statistics")
    sys.modules["_statistics"] = None
    try:
        spec.loader.exec_module(module)
    finally:
        if saved is None:
            sys.modules.pop("_statistics", None)
        else:
            sys.modules["_statistics"] = saved
    return lambda p: module._normal_dist_inv_cdf(p, 0.0, 1.0)


@pytest.mark.parametrize(
    ("p", "expected"),
    [
        # Unfused doubles; an FMA build of CPython 3.12 on Apple Silicon gave
        # 0.029636756665895336, 1.6493663344832383 and -7.385386367252763
        (FMA_PROBES[0], 0.029636756665895346),
        (FMA_PROBES[1], 1.6493663344832388),
        (FMA_PROBES[2], -7.385386367252762),
    ],
)
def test_reference_gives_unfused_doubles_on_fma_probes(p, expected):
    """Each probe, one per AS241 branch, pins the reference's exact double."""
    assert same_bits(reference_inv_cdf(p), expected)


def test_reference_is_cpythons_pure_python_algorithm(pure_python_inv_cdf):
    """Same double as statistics' Python code, which never fuses operations."""
    for p in sweep():
        assert same_bits(reference_inv_cdf(p), pure_python_inv_cdf(p))


@pytest.mark.parametrize("p", [0.0, 1.0, -0.5, 1.5])
def test_reference_raises_outside_the_unit_interval(p):
    """Same error as NormalDist, so a digest of 2**53 - 1 still raises."""
    with pytest.raises(StatisticsError):
        reference_inv_cdf(p)


def test_probe_keeps_the_c_build_only_when_it_gives_the_reference():
    """The C build is used if it is unfused, else the reference replaces it."""
    builtin = NormalDist().inv_cdf
    unfused = all(builtin(p) == reference_inv_cdf(p) for p in FMA_PROBES)
    picked = random_streams._inv_cdf
    if unfused:
        assert picked is not reference_inv_cdf
    else:
        assert picked is reference_inv_cdf
    for p in sweep():
        assert same_bits(picked(p), reference_inv_cdf(p))


def test_keyed_draws_follow_the_reference():
    """keyed_normal and the prefix-bound draws give the reference's doubles."""
    manager = StreamManager(42)
    draw = manager.keyed_normal_from("prediction_errors", "REM-12")
    for train in ("A", "B", "REM-0001", "x" * 200):
        digest = random_streams._key_digest(
            42, random_streams._stream_index("prediction_errors"), "REM-12", train
        )
        top = digest >> 75
        expected = reference_inv_cdf((top + 0.5) / 2**53)
        assert same_bits(
            manager.keyed_normal("prediction_errors", "REM-12", train), expected
        )
        assert same_bits(draw(train), expected)
