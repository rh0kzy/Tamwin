"""Tamwin planner core (P0-3): matrix + scenario in, verified routes out.

This module is the server-side solver core adapted from the week-1 routing
spike (``spikes/week1-routing/src/plan.py`` + ``src/verify.py``). The
boundary is deliberate and matches the ADR in ``p0-contracts.md`` section 5:

* **In:** a road distance/time matrix (the spike's committed
  ``results/matrix.json`` shape) plus a scenario (spike ``scenario.json``
  shape: depot windows, per-drop demand/windows, fleet capacities/ranges).
* **Out:** per-vehicle stop sequences with kg/m3 loads and arrival times,
  independently re-verified before being reported as feasible.
* **Not here:** OSM graph building (extract download, corridor clip,
  snap, Dijkstra) stays spike-side. This core runs on a prepared matrix
  and needs no 289 MiB extract. ``POST /plan`` is wired in
  ``server/main.py``; graph preparation/cache on the hub remains
  future work (caller supplies the matrix).

Demand model: each drop carries explicit ``demand_kg`` / ``demand_m3``.
The web ``Item`` entity carries ``unit_weight_kg`` / ``unit_volume_m3``;
per-drop demands are derived client-side from ledger request lines
(``ERR_PLAN_ITEM_WEIGHT`` refusal when missing). This core still
receives explicit demands and reads no ledger.

Determinism: search strategies are fixed exactly as in the spike
(PATH_CHEAPEST_ARC + GUIDED_LOCAL_SEARCH, input order preserved).
OR-Tools 9.15 exposes no ``random_seed`` for these strategies, so the
scenario ``seed`` is recorded in the output for provenance but does not
drive a solver RNG -- determinism is empirical (fixed strategies),
re-verified by solving twice, never a solver guarantee. See README.md.
"""
from __future__ import annotations

from .planner import plan_routes
from .verify import verify_plan

__all__ = ["plan_routes", "verify_plan"]
