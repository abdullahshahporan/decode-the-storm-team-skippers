# Design

Status: **approved by the team in chat on 2026-12-28**. Two read-only reviews (architect, critic) are reconciled here. Requirement IDs are in `PROBLEM.md`.

This file is the design as approved. The final code differs in places: no pad booking, a different value formula and different reserve numbers. `STATUS.md` lists what was built, tried and dropped.

## 1. Which planner

| | A. Greedy single trips (seed design) | B. Matching over route columns | C. Rolling route plans |
|---|---|---|---|
| Idea | Every tick, best trip by value per tick | Enumerate many trips, solve one assignment | Each drone keeps a plan of multi-drop trips, built by insertion, improved by bounded local search |
| Work per tick, 14 drones, 60 orders | ~29,000 move steps, ~50 ms | ~440,000 steps, ~750 ms, over our limit unless pruned hard | A's build plus a cap of 25,000 steps (~43 ms) |
| Memory | under 1 MB | ~3 MB | under 1 MB |
| Evidence | Prototype set score **583** | none | Insertion part only: **612**. Local search part not measured |
| Main weakness | Slow drones take light valuable orders | CPU, and columns go stale when orders spawn | Plan churn, stale energy checks |

**Choice: C, grown out of A.** Reference: the starter scores 151.5.

These numbers come from the architect's throwaway prototype on the four public maps (48 runs). One small change can move a map by about 25 points, so set-score gaps under 10 count as noise. The prototype had 13 crashes in 48 runs with no diagnosed cause. Finding that cause comes first.

## 2. Components

All in one file, `candidate.py`. Plain functions and small tuples, standard library only.

| Function | Job | Must hold |
|---|---|---|
| `select_fleet(config)` | Scout and Runner mix within budget, spread over hubs | Pure. Returns `None` on any doubt |
| `forecast(state)` | Per future tick: wind, storm circles, zone circles | Same update order as the engine: tick first, then new wind, then storms |
| `leg(x, y, target, radius, tick, kg, spec)` | Simulate a flight exactly: moves, drain, end point, zone hits | Tries direct, then left and right waypoints. Every segment checked |
| `trip(drone, hub, sequence)` | Load, drops in order, safe dock | Value, energy, ticks, lowest battery on the way. `None` if unsafe |
| `build(drones, orders)` | Insert orders into plans, best gain first | One owner per order |
| `improve(plans)` | Relocate and swap orders between plans | Stops at a fixed step count, never by clock |
| `charge_plan(hub)` | Pad bookings by predicted battery ratio | Knows blackout windows |
| `emit(plans)` | One checked action per live drone, with label | Walks fleet order with a shadow copy of cargo and orders |
| `safe_actions(state)` | Fallback when planning fails | See section 5 |

Data flow per tick: `state -> forecast -> drop stale plans -> recheck energy of every airborne drone -> build -> improve -> charge plan -> emit`.

~~~text
decide(state):
    try:    actions = plan_tick(state)
    except Exception: actions = safe_actions(state)   # guarded again, last resort []
    return list(actions)

plan_tick(state):
    env = forecast(state)
    keep plans whose orders still exist and whose safety check still passes
    airborne with cargo: re-simulate the remaining trip from the observed position
        unsafe -> nearest safe dock, keep the cargo and continue from there
    docked drones: best insertion over visible orders, then improve() under the step cap
    commit only a trip that starts now; everything later stays a tentative plan
    emit()
~~~

A drone in flight changes target only if its trip became unsafe or impossible, or the new trip is at least 15% better. This prevents zigzag.

## 3. Value model

Rank a trip by `(sum(V) - 450 * E + 15 * work) / (ticks + E / 9)`.

- `V = b * (700 + 60 * slack)` on time, `225 * b` late, 0 after expiry. `b` includes priority weight and freshness at the real delivery tick. Slack counts only for Urgent and Critical.
- `E` is battery used. `E / 9` is the charging time it causes. 450 and 15 are starting values derived from the efficiency formula. They must earn their place on synthetic maps.
- The seed design treated energy only as a tie-break. Efficiency is worth 175 points, so it belongs in the rank.
- Perishables: charge first, load last, drop perishables first.
- The run stops after tick 239, so a final trip needs no return leg, only battery above the reserve at its last action.

## 4. Fleet, charging, hazards

**Fleet.** Alternate Scout and Runner, spread over hubs by pad count. Prototype results: Scout and Runner mix 612, one Heavy 580, repeating S,R,H 564, only Runners 579, only Scouts 534. This disagrees with the seed design, which wants about two Heavies. Heavy orders hold 8–24% of value, so one Heavy limited to orders above 7.5 kg gets a fair retest when the planner is stable.

**Charging.** Charge until the next planned trip plus reserve is covered, not to full. Top up when idle or before a known outage. Charging and pad waiting took 15–28% of drone time in the prototype, so pads are booked. A drone may charge mid-trip with cargo aboard, which matters on long maps like pub_04.

**Hazards.** Zones are exact for 15 ticks ahead. Storms follow known velocity and wind, using the larger of current and target radius. A detour passes the circle centre at radius + 22 or + 50 units on either side. If both sides fail, wait docked. Storm crossing is allowed when cheaper in `ticks + drain / 9`, since grazing a storm costs little.

**Reserve.** `max(5, 8% of battery)` plus one adverse tick, rechecked every tick. Extra reserve for legs that go past the 20-tick wind forecast.

**Relays (R17)** stay off by default. Mid-trip charging covers most of the benefit with less risk.

## 5. When something goes wrong

`safe_actions` uses no planner code. Docked: charge if low, else idle. Airborne: deliver if in range, else fly to the nearest dock, aiming with wind correction. `select_fleet` and `__init__` have their own guards. The bot cannot read a clock (`time` is a blocked import), so CPU is limited by fixed work caps.

| Case | Expected behaviour | Test |
|---|---|---|
| Wind turns after the 20-tick forecast | Reserve holds, drone lands | `test_no_crash_wind_flip_beyond_20_ticks` |
| Zone warned on an active leg | Detour, or leave before start | `test_nfz_warned_on_active_leg` |
| Drift pushes the landing point into a zone | Re-aim | `test_wind_into_zone` |
| One pad, three drones, outage | Others leave or wait docked, none stranded | `test_one_pad_three_drones_outage` |
| Planner raises | Run stays valid, no mass crash | `test_fault_injection_safe_actions` |
| 14 drones, 205 orders | Worst tick ≤ 250 ms | `test_worst_tick_under_250ms_dense` |
| No new events | Plans do not change | `test_plan_stable_without_new_events` |
| Owner crashes or order vanishes | Order is free again next tick | `test_reservation_released` |
| Budget below the cheapest drone | Returns `None`, no exception | `test_budget_below_cheapest` |
| Deadline, expiry, radius 20/25, payload, tick 0 and 239 equality | As in the engine | `test_boundaries` (one sub-test each) |
| `first_loaded_tick` 0 versus null | 0 ages, null does not | `test_first_loaded_zero` |
| Wind-corrected aim outside the map | Clamped to 0..1000 | `test_edge_aim_clamped` |
| Hub and order IDs renamed, map shifted | Still valid, no crash | `test_renamed_ids` |
| Two fresh instances | Same draft, same actions | `test_repeated_instances` |

## 6. Testing on unseen maps

Private maps are 60% of the result, so four public maps are not enough to tune on. `tools/make_maps.py` will generate synthetic scenarios inside the published ranges (145–205 orders, budgets, pads, storms, zones, blackouts, recon) and run them on the genuine engine. One group is for tuning, another is only for the final check. A change is kept if mean and minimum both hold on synthetic maps and the public set score does not drop. These scores show robustness. They are not a private-score forecast.

## 7. Replay desk (separate from the controller)

New folder `desk/`. `support/` and `viewer/` are not edited. The official Viewer stays the source for judged video footage.

- **Start:** `py desk/serve.py`, standard library only. It lists the replays in `evidence/` so nobody has to pick files. Drag and drop also works.
- **Mission view:** 3D replay with three.js 0.188.0 (MIT), stored in the repo so it runs offline. Low sun, soft shadows, fog, instanced trees, wind-blown storm particles, zone walls that rise on activation, pad lights that go dark in an outage. Real replay positions only. One-click 2D view, and automatic 2D without WebGL.
- **Compare:** starter against candidate, two maps on one timeline, with the score gap over time.
- **Inspect:** drone, order and hub details, event list, jump to an event, bookmarks with notes, export for the video editor.
- **Plan:** fleet budget calculator and competition score calculator. Blank scores stay unknown.
- **Look:** mission-control layout, one accent colour, status shown by shape and text as well as colour, keyboard control, reduced motion respected.

## 8. Work split

| Order | Task | Who | Files | Done when |
|---|---|---|---|---|
| 1 | Thin version: forecast, leg, trip, emit, fallback | Lead | `candidate.py` | Real delivery and safe landing in an exported replay, `--check --all` passes |
| 2a | Contract and boundary tests | Agent 1 | `tests/` | Runs with `py -m unittest discover -s tests -v`, failures reported before repair |
| 2b | Synthetic map generator and parallel runner | Agent 2 | `tools/` | 24 maps load in the engine, results as a table |
| 2c | Replay desk | Agent 3 | `desk/` | T26, T27, checked in a real browser |
| 3 | Insertion, charging, local search, fleet retest, one change at a time | Lead | `candidate.py` | Each change kept or rejected with numbers |
| 4 | Break-it review: tester and code reviewer | 2 fresh agents, read-only | none | Every confirmed bug has a failing test first |
| 5 | Freeze, evidence, video notes | Lead | `workplan/`, `evidence/` | All four replays exported, R-table complete |

Cut order when time is short: relays, Heavy retest, 3D effects, local search. Tests and safety are never cut.
