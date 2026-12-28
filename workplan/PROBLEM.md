# Problem and acceptance brief

Engine 2.1.0, kit revision `b1cb0b7` (local checkout equals upstream HEAD, checked 2026-12-28). The supplied brief in `support/` stays untouched. This file is the working version, corrected against the actual engine code. Test IDs T01–T23 are defined in `support/TEST_PLAN.md`; T24+ are added here.

## 1. Task in one paragraph

One Python file defines `SkyFleetController`. It drafts up to 14 drones once from static config, then for ticks 0..239 returns at most one action per drone. Each map has 145–205 orders. The organizers call every map over-subscribed, though light orders came close to fully served in a prototype on two public maps. The score rewards high-value on-time delivery, energy efficiency and safety. Seven private maps are 60% of the result, four public maps 10%, the video 30%.

Users: the judge's runner (calls the file), our developers (run and tune it), a narrator (needs clear replays), human video judges.

## 2. What the controller can and cannot see

| Item | Visible | Hidden |
|---|---|---|
| Orders | AVAILABLE and LOADED orders already spawned | Future orders, orders in unscanned recon zones, future order mix |
| Wind | Current value, plus schedule changes up to 20 ticks ahead (exact) | Changes beyond 20 ticks |
| Storms | Position, velocity, radius; surge flag 10 ticks before start | Surge start and end ticks as numbers, surges not yet warned |
| No-fly zones | From 15 ticks before start, with exact start and end | Zones not yet warned |
| Blackouts | From 15 ticks before start (or in config when warned by tick 20), exact window | Later blackouts |
| Pads | Pad count, and pad use of the previous tick | Any future booking |
| Recon | Every zone centre and window from config | Contents of the hidden orders |

Consequence: hazard prediction for the next 15 ticks is exact for no-fly zones and blackouts. Storm motion follows from velocity plus known wind. Anything later needs margin.

## 3. Engine facts that decide the design (read from `skyfleet/engine.py`)

1. Actions run in fleet list order. Observed wind, storms and zones are the ones used for this tick's action. They advance after the tick.
2. MOVE lands at `pos + min(dist, speed) * unit + 0.35 * wind`, clamped to the map. So a drone can reach any point in a disc of radius `speed` around `pos + 0.35 * wind`. Aiming at `target - 0.35 * wind` lands exactly on the target when it is inside that disc. MOVE coordinates outside 0..1000 are invalid.
3. Wind does not move a drone that does not MOVE.
4. LOAD takes one tick for any number of orders. Each DELIVER takes one tick for one order.
5. Loading at `t` with `m` moves gives delivery at `t + 1 + m`. Delivery at `deadline_tick` is on time. Delivery at `expire_tick` still counts at 50%.
6. Freshness counts from the first LOAD, not from spawn. Waiting at a hub before loading costs no freshness.
7. Move drain is `(base + 0.035 * dist + 0.12 * kg) * 2.4 if the segment touches a storm`, plus 6 if it touches an ACTIVE zone. Speed is cut only when the move starts inside.
   The segment is the real one after drift, not the commanded line. The 6 is added after the storm multiplier. Zone and outage windows include both end ticks.
8. A drone crashes when `battery + 1e-6 < drain`, or when it ends airborne at 0. Observed battery is rounded to 3 decimals.
9. Docked IDLE, LOAD, UNLOAD, CHARGE are free. Charging gives 9 per tick and works with cargo aboard, so a drone can stop at a hub on a long trip without a relay.
10. A pad goes to the lowest battery ratio first, then drone ID.
11. A drone still flying after tick 239 is not a crash. Final trips do not need a return leg, only battery above 0.
12. Efficiency counts all battery used, including empty flights and crashed drones. Useful work uses the original hub, so relays cannot inflate it.
13. Hidden orders count in the score denominator even if never scanned.

## 4. Three traps, resolved

| Trap | Evidence | Rule we follow |
|---|---|---|
| Return type | `run.py` raises a fatal error for a non-list, so the map scores 0. The PDF calls it an invalid action | Always build and return a plain `list` |
| Drone crash is not controller failure | Crash: −25 safety points, cargo FAILED, capacity lost. Controller exception, bad draft or timeout: whole map 0 | Plan so crashes never happen, and keep a safe fallback inside `decide` so an internal error cannot zero the map |
| Rounding and drift | Position and battery rounded to 3 decimals, storm radius to 2 | Command inside 19.9 / 24.9, keep battery reserve, never plan to exact equality |

Also: the live frame score can fall when new orders spawn. Only `final_score.total_score` is compared.

## 5. Score arithmetic

`total = 450*V + 250*S + 175*E/(E+32)*coverage + 125*safety + 60*A`, no cap at 1000. `F(set) = 0.70*mean + 0.30*min`. Composite = `0.60*F(private) + 0.10*F(public) + 3*video_mark`.

- An on-time order with weighted fresh value `b` is worth `b*(700 + 60*slack)/T` points. Late is `225*b/T`. On time is worth about three times late.
- One crash costs 25 points, one zone hit 6.25, one invalid action 0.5.
- Coverage is full at 30% of all orders delivered.
- The weakest map has extra weight, so robustness beats a single strong map.

## 6. Measured starting point

`py run.py --bot bot.py --all --no-snapshots`, Python 3.14.2, Windows. Full logs in `evidence/baseline/`.

| Map | Score | Delivered | Crashes |
|---|---:|---:|---:|
| pub_01_valley_ops | 200.95 | 28/145 | 9 |
| pub_02_gale_corridor | 176.90 | 26/155 | 8 |
| pub_03_cold_chain_surge | 215.88 | 38/160 | 9 |
| pub_04_frontier_relay | 100.22 | 15/145 | 10 |
| Set score | **151.51** | mean 173.49 | min 100.22 |

The starter loses nearly its whole fleet on every map because it flies to an order without checking the return trip.

Public demand shape, used for sizing only and never coded into the bot: Critical orders are 18–38% of orders but 47–69% of value. Orders up to 4 kg hold 43–73% of value, above 7.5 kg 8–24%. Median hub-to-drop distance is 221–264 units on three maps and 581 on pub_04.

## 7. Requirements

| ID | Level | Requirement | Acceptance check |
|---|---|---|---|
| R01 | MUST | One self-contained UTF-8 file, allowed imports only | T01, `--check` |
| R02 | MUST | Valid draft within budget, stateless `select_fleet`, works on a fresh instance | T02 |
| R03 | MUST | Deterministic plain-list protocol, one action per live drone | T03, T17 |
| R04 | MUST | One owner per order, legal hub, capacity and range | T04, T05, T06, zero invalid actions on public maps |
| R05 | MUST | Rank by value at the real delivery tick | T07 |
| R06 | MUST | Correct cold-chain clock, tick 0 and hand-overs included | T08 |
| R07 | MUST | Predict storms and zones, avoid active crossings when a safe option exists | T09, T10, zero zone hits on public maps |
| R08 | MUST | Never start a trip that cannot reach a safe dock, except provably safe final flights | T11, zero crashes on public maps |
| R09 | MUST | Charging that respects pads, queues and blackouts | T12 |
| R10 | MUST | No map IDs, fixed hubs or map-specific branches | T13, renamed and shifted scenario gives a valid run |
| R11 | MUST | CPU: init ≤ 1000 ms, decide ≤ 12000 ms total, worst tick ≤ 250 ms on this machine (hard limits 5000 / 30000 / 2000) | T14, T17 |
| R12 | MUST | Honest measurement: average, minimum, set score, safety, CPU | T15, T16 |
| R13 | MUST | Truthful 3–5 minute video, own voice or captions | T18, recorded by the team |
| R14 | MUST | Release exactly the verified bytes under the assigned team code | T19 |
| R15 | SHOULD | Scan recon zones when it pays | T20 |
| R16 | SHOULD | Carry several orders per trip | T21 |
| R17 | SHOULD | Relay through a hub, only with a verified gain | T22 |
| R18 | SHOULD | Short `debug_label` on every action, 32 characters at most | T23 |
| R21 | MUST | An internal error in planning degrades to a safe action, never an exception | T24: inject a fault into the planner, the run finishes and stays valid |
| R22 | SHOULD | Policy choices hold on unseen maps, not only the four public ones | T25: synthetic maps on the genuine engine, compare mean and minimum of candidate against starter and previous version |
| R23 | SHOULD | Separate offline replay desk: route comparison, inspection, event bookmarks, fleet and score calculators | T26: loads four real exports, tick and score match the JSON, no console errors, keyboard use works |
| R24 | SHOULD | 3D view of a real replay, with a 2D fallback | T27: positions equal the replay at sampled ticks, works offline, reduced motion respected |
| R19 | SKIP | Online services, scenario lookup, engine changes | T01, T19, clean `git diff` on organizer files |
| R20 | SKIP | Rendering code inside the controller | T01 |

R24 changes the supplied brief, which skipped 3D during the round. The team asked for it in chat. It stays outside the controller and is the first thing cut when time is short.

Submission gate, confirmed by the team from the official checklist: one UTF-8 file named `<team_code>.py` containing `SkyFleetController`; `py run.py --bot <team_code>.py --check --all` exits clean; at most 5 s init CPU, 30 s total CPU and 2 s wall per tick. `py tools/release.py TEAM_CODE` builds the file and runs this gate.

## 8. Open points

1. Real minutes left in the round, team code, portal and video file limits are not supplied.
2. `info.txt` is mentioned by the team but is not in `support/`. Its ideas are summarised in `support/EXPERIENCE.md`, which is what we use.
3. Synthetic maps imitate the published ranges. They show robustness, not a private score.
4. The judging machine may be slower than this one. The 250 ms and 12 s targets leave about 2.5 times margin on total CPU.
