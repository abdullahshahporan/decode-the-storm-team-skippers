# Team Skippers: Decode the Storm

Our entry for the Decode December final round. Team code `DD-2026-0F0968C7`.

The controller commands a fleet of delivery drones for 240 ticks through wind, moving storms, no-fly zones and hub power cuts. It plans every route again on each tick, using a simulation of the coming weather.

- **Submitted file:** [DD-2026-0F0968C7.py](DD-2026-0F0968C7.py), one file, standard library only
- **Public set score:** 653.68 (the starter bot scores 151.51)
- **Safety on the public maps:** no crashes, no zone violations, no invalid actions

## Run it

Run from the project root. Python 3.9 or newer, no packages needed. On macOS or Linux use `python3` instead of `py`.

| Goal | Command |
|---|---|
| Play one map in the organizers' viewer | `py run.py --bot DD-2026-0F0968C7.py --scenario pub_01_valley_ops --view` |
| Official check on all public maps | `py run.py --bot DD-2026-0F0968C7.py --check --all` |
| Our 3D replay desk | `py desk/serve.py` |
| Our tests | `py -m unittest discover -s tests` |
| Scores on public, tuning and held-out maps | `py tools/bench.py --bot candidate.py --set all` |

## How the controller works

1. **Fleet.** It drafts Runners and Scouts in turn until the budget is used.
2. **Forecast.** Each tick it works out wind, storms and no-fly zones for the coming ticks from what the game shows.
3. **Flight simulation.** Every flight is priced for time and battery with the engine's own movement rules. If a hazard is in the way, it tries paths around it.
4. **Insertion.** Each new order goes into the drone route where it adds the most value.
5. **Search.** It removes a few orders, or one drone's whole route, and inserts them again. The new plan is kept only if it is worth more. This is called large neighbourhood search (LNS).
6. **Action.** Each drone does the first step of its route. The next tick starts again with fresh data.

The controller uses no trained model and has no map-specific rules. The search uses a fixed random seed and a work limit, so runs are repeatable.

## Results

Set score = 0.70 × average + 0.30 × minimum.

| Maps | Starter bot | Our controller |
|---|---:|---:|
| Public (4) | 151.51 | **653.68** |
| Tuning maps (20, made by us) | 126.73 | 605.26 |
| Held-out maps (12, made by us) | 128.68 | 610.45 |

Public maps one by one: 699.12, 678.29, 709.48 and 607.32. We do not know the scores on the private maps. Logs are in [evidence/final](evidence/final).

We also ran 244 harder stress maps: average 585.9, 1 crash and no zone violations.

## Algorithms we tried, and why they did not help

We listed several well-known algorithms and tested the ones that fit most easily into our planner. Each was compared with the current controller on the same 64 maps: 4 public, 20 tuning and 40 generated stress maps. The current average is 654.27.

| Change | Average score change (± standard error) | Why we think it did not help |
|---|---:|---|
| Regret-2 insertion, in about half of the search tries | +0.04 ± 1.25 | It picks a better order for inserting parcels. Our search already removes and reinserts parcels many times per tick, so it reaches equally good routes without it |
| 2-opt between drones plus or-opt, together | +0.36 ± 1.55 | They swap and reorder stops. A route has at most 6 drops per hub stop, and the search already tries every position for each parcel it inserts |
| Worst removal, one part of ALNS | −0.22 ± 1.22 | It removes the least useful parcels first. Our search already removes related parcels or a whole route, and this found nothing better |
| Docking where more orders are expected | +0.87 ± 1.45 | Past orders say little about where the next one appears, and the empty flight costs battery |
| One Heavy drone, usually in place of a Runner | −5.46 ± 2.91 | It is slow (speed 22 against 32) and each long trip carries few parcels. It helped on maps where our drones were often idle and hurt on busy ones. We cannot tell which kind a map is when we draft the fleet |

The scores are measured. The reasons are our reading of them, supported by one more test: giving the search twice as much work added only +1.1 ± 2.6 points. So the route search is already close to its limit, and another route algorithm finds almost the same plan. Most of the value we still miss is in parcels above 7.5 kg, which better routing cannot deliver without a Heavy drone.

None of the changes gave a proven gain, so we kept the simpler controller.

We considered these but **did not test** them:

| Algorithm | Why we left it out |
|---|---|
| Hungarian assignment | It matches one order to one drone. Our drones carry several parcels per trip, and the search already handles that |
| A* path finding | Flights already go around hazards with simulated detour points. Allowing one more detour point gave +1.1 ± 3.3, so we expected little from a full path search |
| PSO, GA or CMA-ES tuning | We tuned the settings by hand, one at a time, and nearby values scored about the same. Automatic tuning could also fit our own maps too closely |
| Linear or machine learning model | The planner already uses the real scoring rules, and we had no data from the private maps to train on |

The test versions were temporary copies and are not in this repository. Earlier experiments are in [workplan/STATUS.md](workplan/STATUS.md).

## Known limits

- Parcels above 7.5 kg are never delivered, because the fleet has no Heavy drone.
- Maps with drops far from their hub score lowest.
- A loaded order can sometimes be dropped from the plan and expire on board. This happened to 3 orders on the public maps.
- Hub-to-hub relays are not built.
- One stress map with very strong wind still causes a crash.

## How we used AI

The event allows AI and coding agents. We used Claude Code. The main agent wrote the controller and combined the work. It started seven subagents, each with one limited job:

| Subagent | Job | Could change |
|---|---|---|
| Architect | Recommend a planning algorithm | Nothing |
| Critic | Find gaps and risks in our problem brief | Nothing |
| Bench builder | Build the map generator and benchmark | `tools/` and its tests |
| Desk builder | Build the 3D replay desk | `desk/` |
| Test writer | Write contract and policy tests | `tests/` |
| Code reviewer | Look for bugs in the controller | Nothing in the project |
| Stress tester | Try to break the controller on hard maps | Nothing in the project |

Only the main agent edited the controller. The reviewer and the stress tester worked separately from it. The bugs we confirmed from their reports were fixed, and maps that had failed became regression tests.

The team set the goals and limits, and decided what to publish. No AI runs inside the submitted controller.

## Folders

| Path | Content |
|---|---|
| `DD-2026-0F0968C7.py` | The submission, same bytes as `candidate.py` |
| `candidate.py` | Working copy of the controller |
| `desk/` | Offline 3D replay desk |
| `tests/`, `tools/` | Tests, map generator, benchmark, release script |
| `evidence/` | Logs and replays |
| `workplan/` | Problem brief, design, status, video script |
| `skyfleet/`, `scenarios/`, `viewer/`, `docs/`, `run.py`, `bot.py` | From the organizers. The engine and maps are unchanged |

The organizers' original README is now [docs/PARTICIPANT_GUIDE.md](docs/PARTICIPANT_GUIDE.md).
