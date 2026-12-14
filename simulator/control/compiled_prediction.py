# AI contribution: 50% or more AI-generated
"""Compiled train estimates with the same arithmetic as prediction_error.

The caller validates the inputs and supplies each train's keyed draws (#192);
this module owns no randomness. Fastmath is off so rounding stays exact. The
error constants are arguments, not literals, so the kernel always uses the
values prediction_error defines and Numba's disk cache can never keep old ones.
"""

import math
from functools import lru_cache
from threading import Lock

import numpy as np
from numba import njit

# One compile even when several applications start together
_WARMUP_LOCK = Lock()


@njit(cache=True, fastmath=False)
def train_values(
    rows,
    draws,
    now_s,
    arrival_kappa,
    load_kappa,
    count_sigma,
    sigma_scale_s,
    sigma_offset_min,
):
    """Arrival, load and arrival-z per (load, arrival, has next stop) row.

    ``count_sigma`` is the load error's relative standard deviation; the two
    ``sigma_`` values define the arrival error sigma(tau) in seconds.
    """
    result = np.zeros((len(rows), 3))
    position = 0
    for i in range(len(rows)):
        load_z = draws[position]
        position += 1
        result[i, 1] = max(
            0, round(rows[i, 0] * (1.0 + load_kappa * count_sigma * load_z))
        )
        if rows[i, 2]:
            z = draws[position]
            position += 1
            horizon = max(rows[i, 1] - now_s, 0.0) / 60.0
            sigma = sigma_scale_s * math.log(horizon + sigma_offset_min)
            error = sigma * z
            result[i, 0] = rows[i, 1] + arrival_kappa * error
            result[i, 2] = z
    return result


@lru_cache(maxsize=1)
def warmup():
    """Compile the kernels for a run's array types before the first request.

    That includes the keyed draws the prediction error model batches (#414),
    so the API's one warm-up call covers every kernel a decision uses.
    """
    from simulator.engine.compiled_keys import warmup as warmup_draws

    with _WARMUP_LOCK:
        train_values(np.zeros((1, 3)), np.zeros(1), 0.0, 1.0, 1.0, 0.1, 60.0, 1.4)
    warmup_draws()
