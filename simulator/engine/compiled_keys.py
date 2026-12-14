# AI contribution: 50% or more AI-generated
"""Compiled keyed normal draws, bit for bit equal to random_streams (#414).

Every prediction error is a keyed draw: the BLAKE2b digest of the key's repr
turned into a standard normal value with ``NormalDist.inv_cdf`` (#191, #412).
A decision draws a load and an arrival value for every train in view, which
is millions of draws in a full service day. This module computes one
decision's draws in a single compiled call instead of one Python call each.

Nothing here is approximate. BLAKE2b (RFC 7693) is integer arithmetic, so the
digest is exact on every platform. The inverse normal CDF is the same
Wichura AS241 rational approximation CPython uses, with the same constants
and operation order, and fastmath stays off so every product and sum rounds
as it does in CPython. Like ``compiled_prediction``, the tail branch relies on
Numba's ``log`` and ``sqrt`` matching the C library's, which the tests check.
The kernel runs serially: Numba's parallel workqueue layer is not safe when
two API requests call it at once.
"""

from functools import lru_cache
from threading import Lock

import numpy as np
from numba import njit

# One compile even when several applications start together
_WARMUP_LOCK = Lock()

# BLAKE2b initialisation vector and message schedule (RFC 7693, section 2.6
# and 2.7). Rounds 10 and 11 reuse the first two schedule rows.
_IV = np.array(
    [
        0x6A09E667F3BCC908,
        0xBB67AE8584CAA73B,
        0x3C6EF372FE94F82B,
        0xA54FF53A5F1D36F1,
        0x510E527FADE682D1,
        0x9B05688C2B3E6C1F,
        0x1F83D9ABFB41BD6B,
        0x5BE0CD19137E2179,
    ],
    dtype=np.uint64,
)
_SIGMA = np.array(
    [
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
        [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
        [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
        [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
        [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
        [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
        [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
        [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
        [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    ],
    dtype=np.int64,
)
# Column groups of the four column and four diagonal mixes in each round
_MIX = np.array(
    [
        [0, 4, 8, 12],
        [1, 5, 9, 13],
        [2, 6, 10, 14],
        [3, 7, 11, 15],
        [0, 5, 10, 15],
        [1, 6, 11, 12],
        [2, 7, 8, 13],
        [3, 4, 9, 14],
    ],
    dtype=np.int64,
)
# Wichura AS241 coefficients as written in CPython's statistics module,
# highest power first: central region, then the near and far tails
_CENTRAL_NUM = np.array(
    [
        2.5090809287301226727e3,
        3.3430575583588128105e4,
        6.7265770927008700853e4,
        4.5921953931549871457e4,
        1.3731693765509461125e4,
        1.9715909503065514427e3,
        1.3314166789178437745e2,
        3.3871328727963666080e0,
    ]
)
_CENTRAL_DEN = np.array(
    [
        5.2264952788528545610e3,
        2.8729085735721942674e4,
        3.9307895800092710610e4,
        2.1213794301586595867e4,
        5.3941960214247511077e3,
        6.8718700749205790830e2,
        4.2313330701600911252e1,
        1.0,
    ]
)
_NEAR_NUM = np.array(
    [
        7.74545014278341407640e-4,
        2.27238449892691845833e-2,
        2.41780725177450611770e-1,
        1.27045825245236838258e0,
        3.64784832476320460504e0,
        5.76949722146069140550e0,
        4.63033784615654529590e0,
        1.42343711074968357734e0,
    ]
)
_NEAR_DEN = np.array(
    [
        1.05075007164441684324e-9,
        5.47593808499534494600e-4,
        1.51986665636164571966e-2,
        1.48103976427480074590e-1,
        6.89767334985100004550e-1,
        1.67638483018380384940e0,
        2.05319162663775882187e0,
        1.0,
    ]
)
_FAR_NUM = np.array(
    [
        2.01033439929228813265e-7,
        2.71155556874348757815e-5,
        1.24266094738807843860e-3,
        2.65321895265761230930e-2,
        2.96560571828504891230e-1,
        1.78482653991729133580e0,
        5.46378491116411436990e0,
        6.65790464350110377720e0,
    ]
)
_FAR_DEN = np.array(
    [
        2.04426310338993978564e-15,
        1.42151175831644588870e-7,
        1.84631831751005468180e-5,
        7.86869131145613259100e-4,
        1.48753612908506148525e-2,
        1.36929880922735805310e-1,
        5.99832206555887937690e-1,
        1.0,
    ]
)
# random_streams digests 16 bytes and keeps the top 53 bits as the mantissa
_DIGEST_BYTES = 16
_BLOCK_BYTES = 128


@njit(cache=True, inline="always")
def _rotr(x, n):
    """Rotate a 64-bit word right by ``n`` bits."""
    return (x >> np.uint64(n)) | (x << np.uint64(64 - n))


@njit(cache=True)
def _compress(h, message, start, counter, last, m, v):
    """Mix the 128-byte block at ``message[start:]`` into the state ``h``.

    RFC 7693, section 3.2. ``counter`` is the number of message bytes hashed
    so far, including this block; ``last`` marks the final block. ``m`` and
    ``v`` are scratch words reused across calls, so hashing allocates nothing.
    """
    for word in range(16):
        value = np.uint64(0)
        for byte in range(8):
            shift = np.uint64(8 * byte)
            value |= np.uint64(message[start + 8 * word + byte]) << shift
        m[word] = value
    for word in range(8):
        v[word] = h[word]
        v[word + 8] = _IV[word]
    v[12] ^= np.uint64(counter)
    if last:
        v[14] = ~v[14]
    for round_index in range(12):
        for mix in range(8):
            a = _MIX[mix, 0]
            b = _MIX[mix, 1]
            c = _MIX[mix, 2]
            d = _MIX[mix, 3]
            x = m[_SIGMA[round_index, 2 * mix]]
            y = m[_SIGMA[round_index, 2 * mix + 1]]
            # The G function: two add-xor-rotate passes per column or diagonal
            v[a] = v[a] + v[b] + x
            v[d] = _rotr(v[d] ^ v[a], 32)
            v[c] = v[c] + v[d]
            v[b] = _rotr(v[b] ^ v[c], 24)
            v[a] = v[a] + v[b] + y
            v[d] = _rotr(v[d] ^ v[a], 16)
            v[c] = v[c] + v[d]
            v[b] = _rotr(v[b] ^ v[c], 63)
    for word in range(8):
        h[word] ^= v[word] ^ v[word + 8]


@njit(cache=True)
def _top_bits(prefix, suffix, message, h, m, v):
    """The top 53 bits of the 16-byte BLAKE2b digest of ``prefix + suffix``.

    random_streams reads the digest as a little-endian 128-bit integer and
    shifts it right by 75 bits, which keeps the top 53 bits of the second
    state word. ``message`` is a zeroed scratch buffer of whole blocks, long
    enough for the message; it is zeroed again before returning, because the
    final block must be zero padded.
    """
    length = len(prefix) + len(suffix)
    blocks = max(1, (length + _BLOCK_BYTES - 1) // _BLOCK_BYTES)
    message[: len(prefix)] = prefix
    message[len(prefix) : length] = suffix
    for word in range(8):
        h[word] = _IV[word]
    # Parameter block: digest length 16, no key, fanout 1, depth 1
    h[0] ^= np.uint64(0x01010000 | _DIGEST_BYTES)
    for index in range(blocks):
        last = index == blocks - 1
        counter = length if last else (index + 1) * _BLOCK_BYTES
        _compress(h, message, index * _BLOCK_BYTES, counter, last, m, v)
    message[:length] = 0
    return h[1] >> np.uint64(11)


@njit(cache=True, fastmath={"contract"})
def _horner(coefficients, r):
    """((c0 * r + c1) * r + c2) ..., the same operations in the same order."""
    total = coefficients[0]
    for index in range(1, len(coefficients)):
        total = total * r + coefficients[index]
    return total


@njit(cache=True, fastmath={"contract"})
def _inv_cdf(p):
    """Standard normal inverse CDF, CPython's Wichura AS241 with mu 0, sigma 1.

    Same branches, constants and operation order as
    ``statistics._normal_dist_inv_cdf``, so the result is the same double.
    ``p`` is strictly between 0 and 1.
    """
    q = p - 0.5
    if abs(q) <= 0.425:
        # Central region: a rational function of r = 0.180625 - q^2
        r = 0.180625 - q * q
        x = _horner(_CENTRAL_NUM, r) * q / _horner(_CENTRAL_DEN, r)
        # CPython returns mu + (x * sigma); with mu 0 this also maps -0.0 to 0.0
        return 0.0 + x * 1.0
    # Tails: a rational function of r = sqrt(-log(min(p, 1 - p)))
    r = p if q <= 0.0 else 1.0 - p
    r = np.sqrt(-np.log(r))
    if r <= 5.0:
        r = r - 1.6
        x = _horner(_NEAR_NUM, r) / _horner(_NEAR_DEN, r)
    else:
        r = r - 5.0
        x = _horner(_FAR_NUM, r) / _horner(_FAR_DEN, r)
    if q < 0.0:
        x = -x
    return 0.0 + x * 1.0


@njit(cache=True, fastmath=False)
def _from_top(top):
    """The standard normal value for a digest's top 53 bits, or NaN.

    Same double operations as random_streams: (top + 0.5) / 2**53. For the
    largest top, 2**53 - 1, the sum rounds up to 2**53 and u is exactly 1.0,
    where ``NormalDist.inv_cdf`` raises. NaN marks that case so the caller
    can redo the draws in Python and raise the same error.
    """
    u = (np.float64(top) + 0.5) / 9007199254740992.0
    if u >= 1.0:
        return np.nan
    return _inv_cdf(u)


@njit(cache=True, fastmath=False)
def _normal(prefix, suffix, message, h, m, v):
    """One keyed standard normal value, as ``_prefixed_normal``'s draw gives."""
    return _from_top(_top_bits(prefix, suffix, message, h, m, v))


@njit(cache=True, fastmath=False)
def _pairs(first, second, suffixes, offsets, both):
    """For each key: its ``first`` draw, then its ``second`` draw if ``both``.

    ``suffixes`` holds every key's closing bytes back to back, and key ``i``
    is ``suffixes[offsets[i]:offsets[i + 1]]``.
    """
    count = len(offsets) - 1
    result = np.empty(count + int(both.sum()), dtype=np.float64)
    longest = 0
    for i in range(count):
        longest = max(longest, offsets[i + 1] - offsets[i])
    # One zeroed scratch buffer of whole blocks fits the longest message
    message = np.zeros(
        max(len(first), len(second)) + longest + _BLOCK_BYTES, dtype=np.uint8
    )
    h = np.empty(8, dtype=np.uint64)
    m = np.empty(16, dtype=np.uint64)
    v = np.empty(16, dtype=np.uint64)
    position = 0
    for i in range(count):
        suffix = suffixes[offsets[i] : offsets[i + 1]]
        result[position] = _normal(first, suffix, message, h, m, v)
        position += 1
        if both[i]:
            result[position] = _normal(second, suffix, message, h, m, v)
            position += 1
    return result


@lru_cache(maxsize=8)
def _suffixes(keys: tuple[str, ...]) -> tuple[np.ndarray, np.ndarray]:
    """Every key's closing bytes, ``", 'ID')"``, packed with their offsets.

    A decision sees the same train population as the one before it, so the
    packed bytes are cached by the key tuple instead of rebuilt every time.
    """
    encoded = [f", {key!r})".encode() for key in keys]
    offsets = np.zeros(len(encoded) + 1, dtype=np.int64)
    offsets[1:] = np.cumsum([len(part) for part in encoded])
    return np.frombuffer(b"".join(encoded), dtype=np.uint8), offsets


def interleaved_normals(first, second, keys, both) -> list[float] | None:
    """Draws equal to ``first(key)`` then, where ``both``, ``second(key)``.

    ``first`` and ``second`` are draws from ``StreamManager.keyed_normal_from``
    (or their ``bind``); ``keys`` are the last key part of each draw and
    ``both`` says which keys also take the second draw. Returns None, so the
    caller draws one value at a time, when a draw is some other callable or a
    key is not a plain ``str`` (a subclass may have its own repr).
    """
    # Only random_streams' prefix-bound draws expose the bytes they hash
    first_opening = getattr(first, "key_opening", None)
    second_opening = getattr(second, "key_opening", None)
    if first_opening is None or second_opening is None:
        return None
    if not all(type(key) is str for key in keys):
        return None
    suffixes, offsets = _suffixes(tuple(keys))
    draws = _pairs(
        np.frombuffer(first_opening, dtype=np.uint8),
        np.frombuffer(second_opening, dtype=np.uint8),
        suffixes,
        offsets,
        np.fromiter(both, dtype=np.bool_, count=len(keys)),
    )
    # NaN only for the one digest where Python raises; let Python redo it
    if np.isnan(draws).any():
        return None
    return draws.tolist()


@lru_cache(maxsize=1)
def warmup():
    """Compile the kernel for a run's array types before the first request."""
    with _WARMUP_LOCK:
        # Read-only byte views, as interleaved_normals passes, are their own
        # Numba type; writable arrays here would compile the wrong version
        empty = np.frombuffer(b"", dtype=np.uint8)
        _pairs(empty, empty, empty, np.zeros(1, dtype=np.int64), np.zeros(0, np.bool_))
