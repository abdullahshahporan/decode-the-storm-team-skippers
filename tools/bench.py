#!/usr/bin/env python3
"""Run bots over many maps in parallel, using run.py's own loader and scenario loop.

    py tools/bench.py --bot candidate.py --bot bot.py --set tune
    py tools/bench.py --bot candidate.py --bot candidate.py --set-attr RESERVE=6.0

A --set-attr applies to the --bot written just before it. Written before every
--bot, it applies to all of them.
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import math
import os
import statistics
import sys
import tempfile
import time
import traceback
from concurrent.futures import ProcessPoolExecutor, as_completed
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import run  # noqa: E402  (the organizers' runner, never modified)

SET_DIRS = {
    "public": ROOT / "scenarios",
    "tune": ROOT / "tools" / "maps" / "tune",
    "hold": ROOT / "tools" / "maps" / "hold",
}


# ---------------------------------------------------------------- bot sources
def override_constant(source: str, name: str, literal: str) -> str:
    """Replace the value of the single top-level `NAME = <literal>` line."""
    try:
        ast.literal_eval(literal)
    except (ValueError, SyntaxError) as exc:
        raise ValueError(f"--set-attr {name}: {literal!r} is not a Python literal") from exc
    spots = []
    for node in ast.parse(source).body:
        if isinstance(node, ast.Assign):
            targets = node.targets
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            targets = [node.target]
        else:
            continue
        if any(isinstance(t, ast.Name) and t.id == name for t in targets):
            spots.append(node.value)
    if len(spots) != 1:
        raise ValueError(f"--set-attr {name}: expected 1 top-level assignment, found {len(spots)}")
    val = spots[0]
    try:
        ast.literal_eval(val)
    except ValueError as exc:
        raise ValueError(f"--set-attr {name}: the current value is not a literal") from exc
    if val.lineno != val.end_lineno:
        raise ValueError(f"--set-attr {name}: the current value spans several lines")
    lines = source.split("\n")
    row = lines[val.lineno - 1].encode("utf-8")  # ast columns are UTF-8 byte offsets
    lines[val.lineno - 1] = (
        row[: val.col_offset] + literal.encode("utf-8") + row[val.end_col_offset :]
    ).decode("utf-8")
    return "\n".join(lines)


def prepare_bots(specs: list[tuple[str, list[str]]], workdir: Path) -> list[dict[str, str]]:
    """Snapshot each bot, so editing the file during a run cannot mix two versions."""
    bots: list[dict[str, str]] = []
    for idx, (raw, attrs) in enumerate(specs):
        path = run._resolve_bot_path(raw)
        if not path.is_file():
            raise FileNotFoundError(f"Bot file not found: {path}")
        data = path.read_bytes()
        if attrs:
            source = data.decode("utf-8-sig").replace("\r\n", "\n")
            for attr in attrs:
                name, sep, literal = attr.partition("=")
                if not sep:
                    raise ValueError(f"--set-attr needs NAME=VALUE, got {attr!r}")
                source = override_constant(source, name.strip(), literal.strip())
            data = source.encode("utf-8")
        copy = workdir / str(idx) / path.name
        copy.parent.mkdir(parents=True)
        copy.write_bytes(data)
        label = path.stem + "".join(f" {a}" for a in attrs)
        if any(b["label"] == label for b in bots):
            label += f" #{idx + 1}"
        bots.append({"label": label, "path": str(copy), "source_path": str(path),
                     "sha256": hashlib.sha256(data).hexdigest()})
    return bots


# -------------------------------------------------------------------- running
def _failure(scenario: Path, error: str, detail: str = "") -> dict[str, Any]:
    return {"map": scenario.stem, "score": 0.0, "error": error, "traceback": detail}


def run_one(bot_path: str, scenario_path: str) -> dict[str, Any]:
    """Worker: one bot on one map, sandboxed as in `run.py --check`."""
    bot, scenario = Path(bot_path), Path(scenario_path)
    try:
        ok, errors = run.validate_bot_source(bot.read_text(encoding="utf-8-sig", errors="replace"))
        if not ok:
            return _failure(scenario, "SECURITY: " + "; ".join(errors))
        cls, _, mod, load_ms = run._load_controller_class(bot, sandboxed=True, suppress_output=True)
        res = run._run_single_scenario(
            cls, scenario, bot_mod=mod, load_cpu_ms=load_ms, suppress_output=True
        )
    except BaseException as exc:  # a failing controller is a result, not a bench crash
        return _failure(scenario, f"{type(exc).__name__}: {exc}", traceback.format_exc())

    score, stats, comp = res["score"], res["score"]["stats"], res["score"]["components"]
    over = [
        f"{what} {res[key]:.0f} ms > {limit:.0f} ms"
        for what, key, limit in (
            ("init CPU", "init_cpu_ms", run.MAX_INIT_CPU_MS),
            ("decide CPU", "cpu_total_ms", run.MAX_TOTAL_CPU_MS),
            ("tick wall", "max_tick_ms", run.MAX_TICK_WALL_MS),
        )
        if res[key] > limit
    ]
    return {
        "map": scenario.stem,
        "score": 0.0 if over else score["total_score"],
        "error": "TIME LIMIT: " + "; ".join(over) if over else None,
        "raw_score": score["total_score"],
        "value": comp["delivery_value"],
        "sla": comp["ontime_sla"],
        "eff": comp["energy_efficiency"],
        "safety": comp["fleet_safety"],
        "early": comp.get("early_bonus", 0.0),
        "delivered": stats["delivered_orders"],
        "total": stats["total_orders"],
        "ontime": stats["ontime_orders"],
        "late": stats["late_orders"],
        "crashes": stats["crashed_drones"],
        "nfz": stats["nfz_violations"],
        "invalid": stats["invalid_actions"],
        "recon": stats["recon_scanned"],
        "recon_total": stats["recon_total"],
        "init_cpu_ms": res["init_cpu_ms"],
        "cpu_ms": res["cpu_total_ms"],
        "max_tick_ms": res["max_tick_ms"],
        "fleet": run._format_fleet(res["fleet_summary"]),
        "errors_sample": res["errors_sample"],
    }


def run_all(bots: list[dict[str, str]], maps: list[Path], workers: int = 12) -> list[list[dict[str, Any]]]:
    """Return results[bot][map], in the order given."""
    out: list[list[Any]] = [[None] * len(maps) for _ in bots]
    lost = []
    with ProcessPoolExecutor(max_workers=max(1, min(workers, 61))) as pool:
        jobs = {
            pool.submit(run_one, bot["path"], str(path)): (b, m)
            for m, path in enumerate(maps)
            for b, bot in enumerate(bots)
        }
        for job in as_completed(jobs):
            b, m = jobs[job]
            try:
                out[b][m] = job.result()
            except BrokenProcessPool:
                lost.append((b, m))
    # A worker that dies takes its neighbours' jobs with it. Rerun each alone to find the culprit.
    for b, m in lost:
        with ProcessPoolExecutor(max_workers=1) as pool:
            try:
                out[b][m] = pool.submit(run_one, bots[b]["path"], str(maps[m])).result()
            except BrokenProcessPool as exc:
                out[b][m] = _failure(maps[m], f"WORKER DIED: {exc}")
    return out


def set_score(scores: list[float]) -> dict[str, float]:
    mean, low = statistics.fmean(scores), min(scores)
    return {"mean": mean, "min": low, "set": 0.70 * mean + 0.30 * low}


def paired(first: list[dict[str, Any]], other: list[dict[str, Any]]) -> dict[str, Any]:
    diffs = [o["score"] - f["score"] for f, o in zip(first, other)]
    se = statistics.stdev(diffs) / math.sqrt(len(diffs)) if len(diffs) > 1 else None
    return {"diffs": diffs, "mean": statistics.fmean(diffs), "se": se}


# ------------------------------------------------------------------ reporting
def print_bot(label: str, rows: list[dict[str, Any]], groups: list[str]) -> None:
    print(f"\n=== {label} ===")
    print(f"{'map':<27} {'score':>7} {'value':>6} {'sla':>6} {'eff':>6} {'safe':>6} {'early':>5} "
          f"{'deliv':>7} {'cr':>3} {'nfz':>3} {'inv':>4} {'rec':>3} {'cpu':>6} {'tick':>6}  fleet")
    for r in rows:
        if "raw_score" in r:
            deliv = f"{r['delivered']}/{r['total']}"
            recon = f"{r['recon']}/{r['recon_total']}"
            print(f"{r['map']:<27} {r['score']:>7.2f} {r['value']:>6.1f} {r['sla']:>6.1f} {r['eff']:>6.1f} "
                  f"{r['safety']:>6.1f} {r['early']:>5.1f} {deliv:>7} {r['crashes']:>3} {r['nfz']:>3} "
                  f"{r['invalid']:>4} {recon:>3} {r['cpu_ms']:>6.0f} {r['max_tick_ms']:>6.1f}  {r['fleet']}")
        else:
            print(f"{r['map']:<27} {0:>7.2f}")
        if r["error"]:
            print(f"    FAILED, scored 0: {r['error']}")
    for group in dict.fromkeys(groups):
        print_summary(group, [r for r, g in zip(rows, groups) if g == group])
    if len(set(groups)) > 1:
        print_summary("all", rows)


def print_summary(name: str, rows: list[dict[str, Any]]) -> None:
    s = set_score([r["score"] for r in rows])
    total = lambda key: sum(r.get(key, 0) for r in rows)  # noqa: E731
    top = lambda key: max(r.get(key, 0.0) for r in rows)  # noqa: E731
    print(f"{name:>6} ({len(rows)}): mean {s['mean']:.2f}  min {s['min']:.2f}  SET {s['set']:.2f} | "
          f"crashes {total('crashes')}  nfz {total('nfz')}  invalid {total('invalid')}  "
          f"failed {sum(bool(r['error']) for r in rows)} | max CPU {top('cpu_ms'):.0f} ms  "
          f"max init {top('init_cpu_ms'):.0f} ms  max tick {top('max_tick_ms'):.1f} ms")


def print_comparison(bots: list[dict[str, str]], results: list[list[dict[str, Any]]], groups: list[str]) -> None:
    print(f"\n=== difference against [1] {bots[0]['label']} (positive means better than [1]) ===")
    for i, bot in enumerate(bots[1:], start=2):
        print(f"  [{i}] {bot['label']}")
    print(f"{'map':<27} {'[1]':>8}" + "".join(f"{f'[{i}]':>9}" for i in range(2, len(bots) + 1)))
    for m, base in enumerate(results[0]):
        print(f"{base['map']:<27} {base['score']:>8.2f}"
              + "".join(f"{rows[m]['score'] - base['score']:>+9.2f}" for rows in results[1:]))
    names = list(dict.fromkeys(groups))
    for name in names + (["all"] if len(names) > 1 else []):
        pick = [m for m, g in enumerate(groups) if name in (g, "all")]
        first = [results[0][m] for m in pick]
        for i, rows in enumerate(results[1:], start=2):
            other = [rows[m] for m in pick]
            p = paired(first, other)
            se = f"{p['se']:.2f}" if p["se"] is not None else "n/a"
            gain = set_score([r["score"] for r in other])["set"] - set_score([r["score"] for r in first])["set"]
            print(f"{name:>6} [{i}]: mean diff {p['mean']:+.2f} (SE {se}, n={len(pick)})  "
                  f"better on {sum(d > 0 for d in p['diffs'])}, worse on {sum(d < 0 for d in p['diffs'])}  "
                  f"set score {gain:+.2f}")


# ------------------------------------------------------------------------ CLI
class _BotArg(argparse.Action):
    def __call__(self, parser, namespace, values, option_string=None):  # type: ignore[override]
        namespace.bots = [*namespace.bots, (values, [])]


class _AttrArg(argparse.Action):
    def __call__(self, parser, namespace, values, option_string=None):  # type: ignore[override]
        if namespace.bots:
            namespace.bots[-1][1].append(values)
        else:
            namespace.shared = [*namespace.shared, values]


def find_maps(which: str, substring: str | None) -> list[tuple[str, Path]]:
    found = []
    for name in SET_DIRS if which == "all" else [which]:
        paths = sorted(SET_DIRS[name].glob("*.json"))
        if not paths:
            raise FileNotFoundError(f"No maps in {SET_DIRS[name]}. Run: py tools/make_maps.py")
        found += [(name, p) for p in paths if not substring or substring in p.stem]
    if not found:
        raise FileNotFoundError(f"No map name contains {substring!r}")
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.set_defaults(bots=[], shared=[])
    parser.add_argument("--bot", action=_BotArg, help="bot file, repeatable (default bot.py)")
    parser.add_argument("--set-attr", action=_AttrArg, metavar="NAME=VALUE", help="override a top-level constant")
    parser.add_argument("--set", choices=["public", "tune", "hold", "all"], default="public")
    parser.add_argument("--maps", help="only maps whose name contains this text")
    parser.add_argument("--json", type=Path, help="also write every result here")
    parser.add_argument("--workers", type=int, default=12)
    args = parser.parse_args(argv)

    specs = [(raw, args.shared + attrs) for raw, attrs in (args.bots or [("bot.py", [])])]
    started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="skybench_") as tmp:
        try:
            maps = find_maps(args.set, args.maps)
            bots = prepare_bots(specs, Path(tmp))
        except (OSError, ValueError, SyntaxError) as exc:
            print(f"Error: {exc}", file=sys.stderr)
            return 2
        results = run_all(bots, [p for _, p in maps], args.workers)

    groups = [g for g, _ in maps]
    for bot, rows in zip(bots, results):
        print_bot(f"{bot['label']} (sha256 {bot['sha256'][:12]})", rows, groups)
    if len(bots) > 1:
        print_comparison(bots, results, groups)
    print(f"\n{len(bots) * len(maps)} runs in {time.perf_counter() - started:.1f} s, {args.workers} workers, "
          f"{os.cpu_count()} logical cores")

    if args.json:
        payload = []
        for bot, rows in zip(bots, results):
            by_group = {g: set_score([r["score"] for r, h in zip(rows, groups) if h == g]) for g in dict.fromkeys(groups)}
            payload.append({
                "bot": bot["label"], "source_path": bot["source_path"], "sha256": bot["sha256"],
                "summary": {**by_group, "overall": set_score([r["score"] for r in rows])},
                "vs_first": paired(results[0], rows) if rows is not results[0] else None,
                "maps": [{"group": g, **r} for g, r in zip(groups, rows)],
            })
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(payload, indent=1), encoding="utf-8")
    return 1 if any(r["error"] for rows in results for r in rows) else 0


if __name__ == "__main__":
    raise SystemExit(main())
