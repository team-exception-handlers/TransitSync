# AI contribution: 50% or more AI-generated
"""Seed management and stream separation for reproducible simulations.

Every keyed draw turns a hash into a standard normal value with Wichura's
AS241 inverse CDF (#191). The reference for that step is AS241 with every
product and sum rounded on its own, as Python float arithmetic does. CPython's
C build of ``NormalDist.inv_cdf`` gives those doubles only where its compiler
kept ``a * b + c`` as two operations. Clang on Apple Silicon fuses them into
one FMA (fused multiply-add, rounded once), which changes about half of all
draws by a few units in the last place (#543). A probe at import compares
the C build with the reference and uses the C build only where they agree,
so every platform gives the same draws as Linux CI and ``compiled_keys``.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from math import fabs, log, sqrt
from statistics import NormalDist, StatisticsError

import numpy as np

# IMPORTANT: Always append new stream names to the end of this tuple.
# Never insert or reorder items, as their index is used in SeedSequence spawn keys.
STREAM_NAMES = (
    "walking_times",
    "group_sizes",
    "run_times",
    "disruptions",
    "loads",
    "prediction_errors",
    "destinations",
)

# Wichura AS241 coefficients as written in CPython's statistics module,
# highest power first: central region, then the near and far tails.
# compiled_keys builds its kernel arrays from these same tuples.
CENTRAL_NUM = (
    2.5090809287301226727e3,
    3.3430575583588128105e4,
    6.7265770927008700853e4,
    4.5921953931549871457e4,
    1.3731693765509461125e4,
    1.9715909503065514427e3,
    1.3314166789178437745e2,
    3.3871328727963666080e0,
)
CENTRAL_DEN = (
    5.2264952788528545610e3,
    2.8729085735721942674e4,
    3.9307895800092710610e4,
    2.1213794301586595867e4,
    5.3941960214247511077e3,
    6.8718700749205790830e2,
    4.2313330701600911252e1,
    1.0,
)
NEAR_NUM = (
    7.74545014278341407640e-4,
    2.27238449892691845833e-2,
    2.41780725177450611770e-1,
    1.27045825245236838258e0,
    3.64784832476320460504e0,
    5.76949722146069140550e0,
    4.63033784615654529590e0,
    1.42343711074968357734e0,
)
NEAR_DEN = (
    1.05075007164441684324e-9,
    5.47593808499534494600e-4,
    1.51986665636164571966e-2,
    1.48103976427480074590e-1,
    6.89767334985100004550e-1,
    1.67638483018380384940e0,
    2.05319162663775882187e0,
    1.0,
)
FAR_NUM = (
    2.01033439929228813265e-7,
    2.71155556874348757815e-5,
    1.24266094738807843860e-3,
    2.65321895265761230930e-2,
    2.96560571828504891230e-1,
    1.78482653991729133580e0,
    5.46378491116411436990e0,
    6.65790464350110377720e0,
)
FAR_DEN = (
    2.04426310338993978564e-15,
    1.42151175831644588870e-7,
    1.84631831751005468180e-5,
    7.86869131145613259100e-4,
    1.48753612908506148525e-2,
    1.36929880922735805310e-1,
    5.99832206555887937690e-1,
    1.0,
)
# The top 53 bits of a digest fill a float's mantissa, so u is exact
_MANTISSA_BITS = 53
_DIGEST_BYTES = 16


def _horner(coefficients: tuple[float, ...], r: float) -> float:
    """((c0 * r + c1) * r + c2) ..., each product and sum rounded on its own."""
    total = coefficients[0]
    for coefficient in coefficients[1:]:
        total = total * r + coefficient
    return total


def reference_inv_cdf(p: float) -> float:
    """Standard normal inverse CDF without fused operations: the draw reference.

    The same branches, constants and operation order as CPython's pure Python
    ``statistics._normal_dist_inv_cdf`` with mu 0 and sigma 1. Python never
    fuses float operations, so this gives the same double on every platform.
    Raises ``StatisticsError`` outside (0, 1), as ``NormalDist.inv_cdf`` does.
    """
    if p <= 0.0 or p >= 1.0:
        raise StatisticsError("p must be in the range 0.0 < p < 1.0")
    q = p - 0.5
    if fabs(q) <= 0.425:
        # Central region: a rational function of r = 0.180625 - q^2
        r = 0.180625 - q * q
        x = _horner(CENTRAL_NUM, r) * q / _horner(CENTRAL_DEN, r)
        # NormalDist returns mu + x * sigma; with mu 0 that maps -0.0 to 0.0
        return 0.0 + x
    # Tails: a rational function of r = sqrt(-log(min(p, 1 - p)))
    r = sqrt(-log(p if q <= 0.0 else 1.0 - p))
    if r <= 5.0:
        r = r - 1.6
        x = _horner(NEAR_NUM, r) / _horner(NEAR_DEN, r)
    else:
        r = r - 5.0
        x = _horner(FAR_NUM, r) / _horner(FAR_DEN, r)
    return 0.0 + (-x if q < 0.0 else x)


# One probability per AS241 branch (central, near tail, far tail) where an
# FMA build of CPython's C inv_cdf was seen to differ from the reference
FMA_PROBES = (0.5118216247002567, 0.9504636963259353, 7.600565685819838e-14)


def _pick_inv_cdf() -> Callable[[float], float]:
    """CPython's C ``inv_cdf`` if it gives the reference doubles, else the reference.

    The C build is about 4 times faster, so Linux x86-64 builds, which do not
    fuse, keep it. A build that fuses differs on the probes and falls back.
    """
    builtin = NormalDist().inv_cdf
    if all(builtin(p) == reference_inv_cdf(p) for p in FMA_PROBES):
        return builtin
    return reference_inv_cdf


_inv_cdf = _pick_inv_cdf()


def _key_digest(*key: object) -> int:
    """128-bit number fixed by ``key`` alone, the same in every process.

    Numbers are read as floats, so 130 and 130.0 match. repr quotes strings,
    so ("A1", "B") and ("A", "1B") never collide. hash() would change with
    PYTHONHASHSEED; hashlib never does (#191).
    """
    parts = tuple(part if isinstance(part, str) else float(part) for part in key)
    digest = hashlib.blake2b(repr(parts).encode(), digest_size=_DIGEST_BYTES)
    return int.from_bytes(digest.digest(), "little")


def _key_parts(key: tuple[object, ...]) -> tuple[str | float, ...]:
    """Keep strings and read every other part as a float, as the digest needs."""
    return tuple(part if isinstance(part, str) else float(part) for part in key)


def _prefixed_normal(prefix: tuple[object, ...]) -> Callable[..., float]:
    """Return ``draw(*rest)``, equal bit for bit to digesting ``(*prefix, *rest)``.

    repr of a tuple with two or more parts is "(" + parts joined by ", " + ")".
    The prefix always holds the seed and the stream index, so the hash of its
    opening text can be computed once and copied for every later key. That
    skips most of the hashing and repr work each draw would otherwise repeat
    (#412). The draws themselves are unchanged.

    ``draw.bind(*more)`` returns the same kind of function with ``more`` added
    to the prefix, so a caller drawing one value kind for many trains hashes
    that kind once too.
    """
    opening = "(" + ", ".join(map(repr, _key_parts(prefix)))
    copy = hashlib.blake2b(opening.encode(), digest_size=_DIGEST_BYTES).copy
    shift = 8 * _DIGEST_BYTES - _MANTISSA_BITS
    inv_cdf = _inv_cdf

    def draw(*rest: str | float) -> float:
        hasher = copy()
        if len(rest) == 1 and type(rest[0]) is str:
            # The usual case, one train or group ID, skips the general join
            hasher.update(f", {rest[0]!r})".encode())
        else:
            tail = "".join(", " + repr(part) for part in _key_parts(rest))
            hasher.update((tail + ")").encode())
        top = int.from_bytes(hasher.digest(), "little") >> shift
        # Same arithmetic as keyed_normal, so the draws are identical
        return inv_cdf((top + 0.5) / 2**_MANTISSA_BITS)

    draw.bind = lambda *more: _prefixed_normal((*prefix, *more))
    # The exact bytes hashed before each key's tail, so compiled_keys can
    # draw many keys in one call with the same numbers (#414)
    draw.key_opening = opening.encode()
    return draw


class StreamManager:
    """Manages independent, reproducible NumPy random generators
    derived from a master seed."""

    def __init__(self, master_seed: int) -> None:
        self.master_seed = master_seed
        # Digests of the keys this manager belongs to; empty for a whole run
        self._key: tuple[int, ...] = ()
        self._streams: dict[str, np.random.Generator] = {}

    def get_stream(self, name: str) -> np.random.Generator:
        """Retrieve or create an isolated NumPy random generator
        for a given stream name.

        Uses numpy.random.SeedSequence with a spawn key index so that request
        order, consumption count, or stream omissions never affect other streams.
        """
        if name not in self._streams:
            index = _stream_index(name)
            seq = np.random.SeedSequence(
                self.master_seed, spawn_key=(index, *self._key)
            )
            self._streams[name] = np.random.default_rng(seq)
        return self._streams[name]

    def keyed(self, *key: str | float) -> StreamManager:
        """Streams that belong to one thing, such as a feeder train arrival.

        Paired runs with the same seed give the same thing the same draws, even
        when a hold changes how many other things drew before it (section 9).
        No key returns this manager.
        """
        if not key:
            return self
        child = StreamManager(self.master_seed)
        child._key = (*self._key, _key_digest(*key))
        return child

    def keyed_normal(self, name: str, *key: str | float) -> float:
        """One standard normal draw fixed by the seed, ``name`` and ``key`` alone.

        e = Phi^-1(u) with u from a hash, which is about 5 times faster than a
        SeedSequence or Philox generator per draw (#191).
        """
        digest = _key_digest(self.master_seed, *self._key, _stream_index(name), *key)
        top = digest >> (8 * _DIGEST_BYTES - _MANTISSA_BITS)
        # Adding 0.5 keeps u strictly between 0 and 1, where Phi^-1 is finite
        return _inv_cdf((top + 0.5) / 2**_MANTISSA_BITS)

    def keyed_normal_from(
        self, name: str, *prefix: str | float
    ) -> Callable[..., float]:
        """Return ``draw(*rest)`` equal to ``keyed_normal(name, *prefix, *rest)``.

        Use it when many draws share the start of their key, such as every
        train in one decision. It gives the same numbers, about 3 times faster.
        """
        return _prefixed_normal(
            (self.master_seed, *self._key, _stream_index(name), *prefix)
        )

    def reset(self) -> None:
        """Reset the manager and all underlying streams back to their initial states."""
        self._streams.clear()


def _stream_index(name: str) -> int:
    if name not in STREAM_NAMES:
        raise ValueError(f"unknown stream {name!r}")
    return STREAM_NAMES.index(name)
