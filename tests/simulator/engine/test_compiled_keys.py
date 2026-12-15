# AI contribution: 50% or more AI-generated
"""Compiled keyed draws give exactly the numbers of the Python draws (#414).

Every prediction error comes from a keyed draw, so one wrong bit anywhere
changes what strategies observe and every decision after it. These tests
compare bit-exact doubles against ``hashlib`` and the unfused AS241 reference
in random_streams, including the BLAKE2b block boundaries and every branch of
the inverse CDF. The reference, not CPython's C ``NormalDist``, is what the
draws follow: a C build with FMA differs from it in the last bits (#543).
"""

import hashlib
import math
from statistics import NormalDist, StatisticsError

import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from simulator.engine.compiled_keys import (
    _BLOCK_BYTES,
    _from_top,
    _inv_cdf,
    _pairs,
    _top_bits,
    interleaved_normals,
    warmup,
)
from simulator.engine.random_streams import StreamManager, reference_inv_cdf

DECISION = ("REM-12", "mcgill-rem-north", 1234.0)


def same_bits(first, second):
    """Equal as IEEE-754 doubles, including the sign of zero."""
    return first == second and math.copysign(1, first) == math.copysign(1, second)


def bound(seed=42, decision=DECISION):
    """The load and arrival draws prediction_error binds for one decision."""
    draw = StreamManager(seed).keyed_normal_from("prediction_errors", *decision)
    return draw.bind("load"), draw.bind("arrival")


def python_draws(first, second, keys, both):
    """The one-call-per-value order prediction_error used before (#412)."""
    draws = []
    for key, flag in zip(keys, both, strict=True):
        draws.append(first(key))
        if flag:
            draws.append(second(key))
    return draws


def digest_top(message):
    """The top 53 bits random_streams keeps from a 16-byte BLAKE2b digest."""
    digest = hashlib.blake2b(message, digest_size=16).digest()
    return int.from_bytes(digest, "little") >> 75


@pytest.mark.parametrize("length", [0, 1, 3, 127, 128, 129, 255, 256, 257, 400])
def test_digest_matches_hashlib_at_block_boundaries(length):
    """Messages that end exactly on, just before or just after a 128-byte block.

    BLAKE2b marks only the true last block as final, and a message that fills
    its block exactly gets no extra padding block, so these are the lengths a
    port most often gets wrong. The prefix and suffix split is arbitrary.
    """
    message = bytes((7 * i + 3) % 256 for i in range(length))
    split = length // 3
    scratch = np.zeros(length + _BLOCK_BYTES, dtype=np.uint8)
    h, m, v = (np.empty(n, dtype=np.uint64) for n in (8, 16, 16))
    top = _top_bits(
        np.frombuffer(message[:split], dtype=np.uint8),
        np.frombuffer(message[split:], dtype=np.uint8),
        scratch,
        h,
        m,
        v,
    )
    assert int(top) == digest_top(message)
    # The scratch buffer is left zeroed for the next message's padding
    assert not scratch.any()


def test_known_digest_of_abc():
    """Hand-checkable anchor: the top 53 bits of BLAKE2b-128("abc").

    hashlib gives the digest 0xcf4ab791c62b8d2b2109c90275287816 for b"abc"
    (RFC 7693 parameters, 16-byte output). Read little-endian, the top 53
    bits are its last 8 bytes reversed, shifted right by 11.
    """
    digest = bytes.fromhex("cf4ab791c62b8d2b2109c90275287816")
    assert hashlib.blake2b(b"abc", digest_size=16).digest() == digest
    expected = int.from_bytes(digest[8:], "little") >> 11
    assert digest_top(b"abc") == expected
    scratch = np.zeros(2 * _BLOCK_BYTES, dtype=np.uint8)
    h, m, v = (np.empty(n, dtype=np.uint64) for n in (8, 16, 16))
    empty = np.zeros(0, dtype=np.uint8)
    abc = np.frombuffer(b"abc", dtype=np.uint8)
    assert int(_top_bits(abc, empty, scratch, h, m, v)) == expected


@pytest.mark.parametrize(
    "p",
    [
        2**-53 * 0.5,  # smallest u a key can give: far tail
        math.exp(-25.0),  # r = sqrt(-log p) = 5, the near/far tail boundary
        math.nextafter(math.exp(-25.0), 0.0),
        0.075,  # q = -0.425 exactly: last central value
        math.nextafter(0.075, 0.0),  # first lower tail value
        0.5,  # q = 0, where x is +0.0
        math.nextafter(0.5, 1.0),
        0.925,  # q = 0.425 exactly
        math.nextafter(0.925, 1.0),
        math.nextafter(1.0, 0.0),  # largest double below 1
    ],
)
def test_inverse_cdf_matches_reference_on_every_branch(p):
    """Each AS241 branch and its boundaries give the reference's exact double."""
    assert same_bits(_inv_cdf(p), reference_inv_cdf(p))


def test_inverse_cdf_matches_reference_on_many_probabilities():
    """A dense sweep of the tails and the centre, bit for bit, on any platform."""
    tails = np.exp(-np.linspace(0.0, 36.0, 20_001))
    rng = np.random.default_rng(414)
    probabilities = np.concatenate([tails, 1.0 - tails[1:], rng.random(20_000)])
    for p in probabilities[(probabilities > 0.0) & (probabilities < 1.0)]:
        assert same_bits(_inv_cdf(float(p)), reference_inv_cdf(float(p)))


@settings(deadline=None)  # the first example loads the compiled kernel
@given(
    keys=st.lists(st.text(max_size=40), max_size=40),
    flags=st.lists(st.booleans(), min_size=40, max_size=40),
    seed=st.integers(min_value=0, max_value=2**63 - 1),
)
def test_interleaved_draws_equal_python_draws(keys, flags, seed):
    """Any train IDs (quotes, unicode, long) give the Python draws in order."""
    first, second = bound(seed)
    both = flags[: len(keys)]
    compiled = interleaved_normals(first, second, keys, both)
    expected = python_draws(first, second, keys, both)
    assert len(compiled) == len(expected)
    assert all(same_bits(a, b) for a, b in zip(compiled, expected, strict=True))
    assert all(type(value) is float for value in compiled)


def test_long_decision_prefix_spans_several_blocks():
    """A decision key longer than one block still matches every draw."""
    decision = ("T" * 150, "P" * 200, 98765.0)
    first, second = bound(7, decision)
    keys = [f"REM-{i:05d}" for i in range(50)]
    both = [i % 3 != 0 for i in range(50)]
    compiled = interleaved_normals(first, second, keys, both)
    expected = python_draws(first, second, keys, both)
    assert all(same_bits(a, b) for a, b in zip(compiled, expected, strict=True))


def test_largest_digest_is_flagged_where_python_raises():
    """u = (2**53 - 1 + 0.5) / 2**53 rounds to 1.0, where inv_cdf has no value.

    The kernel returns NaN there instead of a number Python never produces,
    and the smallest and next-largest digests still give the reference values.
    """
    top = 2**53 - 1
    assert (top + 0.5) / 2**53 == 1.0
    with pytest.raises(StatisticsError):
        NormalDist().inv_cdf((top + 0.5) / 2**53)
    with pytest.raises(StatisticsError):
        reference_inv_cdf((top + 0.5) / 2**53)
    assert math.isnan(_from_top(top))
    for value in (0, 1, 2**52, top - 1):
        expected = reference_inv_cdf((value + 0.5) / 2**53)
        assert same_bits(_from_top(value), expected)


def test_nan_draws_send_the_caller_to_python(monkeypatch):
    """A flagged draw makes interleaved_normals return None, not NaN values."""
    import simulator.engine.compiled_keys as compiled

    monkeypatch.setattr(compiled, "_pairs", lambda *args: np.array([0.5, np.nan]))
    first, second = bound()
    assert compiled.interleaved_normals(first, second, ["A"], [True]) is None


class TrainName(str):
    """A str subclass may define its own repr, which the key text uses."""


def test_other_callables_and_key_types_fall_back_to_python():
    """None tells the caller to draw one value at a time instead."""
    first, second = bound()
    assert interleaved_normals(first, lambda key: 0.0, ["A"], [True]) is None
    assert interleaved_normals(first, second, ["A", TrainName("B")], [1, 1]) is None
    assert interleaved_normals(first, second, ["A", 3], [0, 0]) is None


def test_no_keys_give_no_draws():
    """An empty train population is valid and draws nothing."""
    first, second = bound()
    assert interleaved_normals(first, second, [], []) == []


def test_run_after_warmup_adds_no_signature():
    """The first request uses the kernel version warm-up compiled."""
    warmup()
    before = list(_pairs.signatures)
    first, second = bound()
    interleaved_normals(first, second, ["A", "B"], [True, False])
    assert list(_pairs.signatures) == before
