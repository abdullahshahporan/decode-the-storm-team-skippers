# Team Skippers: how to run, test and submit

Run all commands from the project root. Python 3.9 or newer, no packages needed.

| Goal | Command | Time here |
|---|---|---|
| Official check | `py run.py --bot candidate.py --check --all` | about 35 s |
| Our tests | `py -m unittest discover -s tests` | about 100 s |
| Score on many maps | `py tools/bench.py --bot candidate.py --set all` | about 35 s |
| 3D replay desk | `py desk/serve.py` | opens the browser |
| Build the submission | `py tools/release.py TEAM_CODE` | about 35 s |

`release.py` copies `candidate.py` to `<TEAM_CODE>.py`, confirms the organizer files are untouched, runs the official check on the exact file and prints `READY TO SUBMIT` or `NOT READY`.

## Folders

| Path | Content |
|---|---|
| `candidate.py` | The controller. The only code that is submitted |
| `desk/` | Offline 3D replay desk: mission view, compare, fleet and score calculators. Not submitted |
| `tests/` | Contract, policy and tool tests |
| `tools/` | Map generator, benchmark, release script. `maps/tune` for tuning, `maps/hold` for the final check only, `maps/regress` holds maps that once caused a crash or a zone hit |
| `evidence/` | Logs and replays behind every number we quote |
| `workplan/` | Requirements, design, status, video script |

`support/`, `skyfleet/`, `scenarios/`, `viewer/`, `run.py` and `bot.py` are not changed.

New replay for the desk: `py run.py --bot candidate.py --scenario pub_01_valley_ops --no-snapshots --save-replay evidence/replays/skippers/pub_01_valley_ops.json`
