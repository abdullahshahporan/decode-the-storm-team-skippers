# Status

Updated 2026-12-28. Controller frozen: `candidate.py`, sha256 `3582b1a57627…`.

| Phase | State | Evidence |
|---|---|---|
| 1. Understand | Done | `PROBLEM.md`, `evidence/baseline/` |
| 2. Design | Done, approved in chat | `DESIGN.md` |
| 3 and 4. Build | Done | `candidate.py`, `desk/`, `tests/`, `tools/` |
| 5. Break it | Done | Code review and 244 stress maps by two separate reviewers, confirmed bugs fixed |
| 6. Optimise | Done | `evidence/final/bench.log` |
| 7. Finish | Waiting for the team | `DD-2026-0F0968C7.py` is ready. Video and upload are left |

## Final numbers

Set score = 0.70 mean + 0.30 minimum.

| Maps | Starter | Ours | Crashes, zone hits, invalid actions |
|---|---:|---:|---|
| Public (4) | 151.51 | **653.68** (699.12, 678.29, 709.48, 607.32) | 0, 0, 0 |
| Tuning maps (20, ours) | 126.73 | 605.26 | 0, 0, 0 |
| Held-out maps (12, ours) | 128.68 | 610.45 | 0, 0, 0 |

- The held-out maps were scored twice before the final run, but no setting was chosen from them. The code reviewer also used them once in a before/after comparison of small fixes.
- 244 stress maps: 1 crash and 0 zone hits. The version before the fixes had 3 and 26.
- CPU: 2.9 to 5.7 s per public map in the official check, worst tick 76 ms. The heaviest stress map used 19 s with 14 runs in parallel.
- 49 tests pass. The replay desk passes its 17 checks.

## Requirements

| ID | State | Proof |
|---|---|---|
| R01 to R06, R10, R21 | Done | `tests/test_contract.py`, `tests/test_policy.py`, `evidence/final/check.log` |
| R07, R08 | Done on public, tuning and held-out maps. One stress-map crash left (wind above 70) | `bench.log`, `tools/maps/regress` |
| R09 Charging | Partly. Outages are planned and trip drones get pads first. Pads are not booked ahead | `test_one_pad_three_drones_outage`, `share_pads` |
| R11 CPU | Met on public, tuning and held-out maps. The heaviest stress maps pass 12 s when many runs share the machine | `check.log`, `bench.log` |
| R12, R22 | Done | `tools/bench.py`, `evidence/final/bench.log` |
| R13 Video | Script ready, recording is for the team | `VIDEO_SCRIPT.md` |
| R14 Release | Done, READY TO SUBMIT | `DD-2026-0F0968C7.py`, same bytes as `candidate.py` |
| R15, R16, R18 | Done | Replays in `evidence/replays/skippers` |
| R17 Relays | Not built. Charging mid-trip with cargo is used instead | |
| R23, R24 | Done | `node desk/check.mjs` |

## Tried and dropped

| Idea | Result |
|---|---|
| Heavy drones in the fleet | One: no gain. Two or more: worse |
| Only Runners, or more Scouts | Worse |
| Moving idle drones to other hubs | +1.8 ± 1.3, not proven |
| Simulated annealing in the route search | +0.3 ± 2.5, not proven |
| Larger battery reserves | No gain, no fewer crashes |
| Exact storm radius (limit 4) | 244 stress maps: 585.4 against 585.9, zone hits 2 against 0. Not used |
| The same plus recon checks on every tick (limit 5) | 586.1 against 585.9, crashes 2 against 1, zone hits 2 against 0. Not used |
| Extra worth for loaded orders (limit 3) | Tuning maps only: +1.6 ± 3.5 at best, not proven. Not used |

## Known limits

1. Parcels above 7.5 kg are never delivered. They hold 8 to 39% of the value per map.
2. Maps where drops lie far from their hub score lowest (607 public, 487 on our hardest tuning map).
3. A loaded order can be dropped from the plan and expire on board. It happened to 3 orders on the public maps (O027 on Valley Ops, O077 and O113 on Cold Chain Surge).
4. The forecast storm radius is one tick early while a surge grows, and too large for about 5 ticks while it shrinks.
5. A recon zone that is open for a single tick can be missed.
6. A slower judging machine was not tested. An older Python may also be slower.
