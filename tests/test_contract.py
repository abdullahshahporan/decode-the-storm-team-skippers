"""Protocol, sandbox, draft, determinism, faults and load (T01-T03, T13, T14, T17, T24)."""

from __future__ import annotations

import ast
import copy
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import helpers_for_tests as H  # noqa: E402
from skyfleet.engine import SimulationEngine  # noqa: E402
from skyfleet.security import validate_bot_source  # noqa: E402
from skyfleet.validator import validate_fleet_draft  # noqa: E402

PUBLIC = H.public_maps()
REGRESS = sorted((H.ROOT / "tools" / "maps" / "regress").glob("*.json"))
FAULTS = {"always": ("every", 1), "every_7th": ("every", 7), "from_60": ("from", 60)}
FAULT_MAPS = [n for n in PUBLIC if n[:6] in ("pub_01", "pub_04")]
RUNS = {}


def setUpModule():
    jobs = {f"public {n}": H.job(s) for n, s in PUBLIC.items()}
    jobs |= {f"fault {k} {n}": H.job(PUBLIC[n], fault=f) for k, f in FAULTS.items() for n in FAULT_MAPS}
    jobs |= {f"renamed {n}": H.job(H.renamed(s)) for n, s in PUBLIC.items()}
    five = [H.hub(f"H{i}", x, y, 1) for i, (x, y) in
            enumerate(((120, 120), (880, 130), (500, 500), (110, 870), (900, 880)))]
    spread = [H.order(f"O{i}", 60 + 97 * i % 880, 40 + 61 * i % 900, f"H{i % 5}", 2.0, 5 * i, 5 * i + 60)
              for i in range(30)]
    jobs["five hubs"] = H.job(H.world(spread, five))
    jobs["one hub"] = H.job(H.world([dict(o, hub_id="H1", origin_hub_id="H1") for o in spread]))
    jobs["no orders"] = H.job(H.world())
    jobs["dense"] = H.job(H.dense_world(), fleet=[("SR"[i % 2], f"H{i % 3 + 1}") for i in range(14)])
    jobs |= {f"regress {p.stem}": H.job(json.loads(p.read_text(encoding="utf-8"))) for p in REGRESS}
    RUNS.update(H.submit(jobs))


class Source(unittest.TestCase):
    def test_sandbox_and_imports(self):
        raw = H.CANDIDATE.read_bytes()
        source = raw.decode("utf-8")
        self.assertEqual(validate_bot_source(source), (True, []))
        names = set()
        for node in ast.walk(ast.parse(source)):
            if isinstance(node, ast.Import):
                names |= {a.name.split(".")[0] for a in node.names}
            elif isinstance(node, ast.ImportFrom):
                self.assertEqual(node.level, 0)
                names.add(node.module.split(".")[0])
        allowed = {"__future__", "math", "random", "heapq", "collections", "itertools", "functools", "bisect",
                   "dataclasses", "typing", "copy", "enum", "statistics", "json"}
        self.assertLessEqual(names, allowed)


class Draft(unittest.TestCase):
    def config(self, budget, size=14):
        return SimulationEngine(H.world(hubs=[H.hub("A", 100, 100, 1), H.hub("B", 800, 700, 3)], budget=budget,
                                        size=size), record_replay=False).get_init_config()

    def draft(self, cfg):
        return H.controller_class()(copy.deepcopy(cfg)).select_fleet(cfg)

    def test_budget_and_size_bounds(self):
        for size in (1, 14):
            for budget in (0, 79, 80, 109, 110, 149, 150, 1000, 5000):
                with self.subTest(budget=budget, size=size):
                    draft = self.draft(self.config(budget, size))
                    if budget < 80:
                        self.assertIsNone(draft)
                    if draft is not None:
                        self.assertIs(type(draft), list)
                        self.assertEqual(validate_fleet_draft(draft, budget, size, {"A", "B"})[1], [])

    def test_unknown_fields_are_ignored(self):
        cfg = self.config(1000)
        plain = self.draft(copy.deepcopy(cfg))
        cfg["surprise"] = {"nested": [None]}
        cfg["hubs"][0]["colour"] = "blue"
        cfg["drone_specs"]["SCOUT"]["mood"] = None
        self.assertEqual(self.draft(cfg), plain)

    def test_stateless(self):
        cls = H.controller_class()
        for name, scenario in PUBLIC.items():
            with self.subTest(map=name):
                cfg = SimulationEngine(scenario, record_replay=False).get_init_config()
                before = copy.deepcopy(cfg)
                bot = cls(cfg)
                other = bot.select_fleet(self.config(300))
                first = bot.select_fleet(cfg)
                self.assertIsNotNone(first)
                self.assertEqual(first, bot.select_fleet(cfg))
                self.assertEqual(first, cls(copy.deepcopy(cfg)).select_fleet(cfg))
                self.assertEqual(other, cls(cfg).select_fleet(self.config(300)))
                self.assertEqual(cfg, before, "config was changed")


class Runs(H.RunChecks, unittest.TestCase):
    def test_public_maps(self):
        for name in PUBLIC:
            with self.subTest(map=name):
                r = RUNS[f"public {name}"].result()
                print(f"\n  {name}: {r['total']:.1f}, {len(r['deliveries'])} delivered, crashes {r['crashes']}, "
                      f"worst {r['worst'] * 1000:.0f} ms, cpu {r['cpu']:.1f} s", end="")
                self.assert_clean(r)
                self.assertLess(r["init_cpu"], 5.0)
                self.assertLess(r["cpu"], 30.0)
                self.assertLess(r["worst"], 2.0)

    def test_regression_maps(self):
        """Generated maps on which earlier versions crashed or entered a no-fly zone."""
        for path in REGRESS:
            with self.subTest(map=path.stem):
                self.assert_clean(RUNS[f"regress {path.stem}"].result())

    def test_empty_order_book(self):
        r = RUNS["no orders"].result()
        self.assert_clean(r)
        self.assertEqual(r["loads"], [])

    def test_renamed_ids(self):
        for name in PUBLIC:
            with self.subTest(map=name):
                r = RUNS[f"renamed {name}"].result()
                self.assert_clean(r)
                self.assertGreater(len(r["deliveries"]), 0)

    def test_hub_counts(self):
        for name in ("one hub", "five hubs"):
            with self.subTest(name):
                r = RUNS[name].result()
                self.assert_clean(r)
                self.assertGreater(len(r["deliveries"]), 0)

    def test_fault_injection_safe_actions(self):
        for kind in FAULTS:
            for name in FAULT_MAPS:
                with self.subTest(fault=kind, map=name):
                    r = RUNS[f"fault {kind} {name}"].result()
                    self.assertGreater(r["injected"], 0)
                    # Zone hits are accepted here. A crash of over 20% of the fleet counts as a mass crash.
                    self.assert_clean(r, crashes=len(r["fleet"]) // 5, nfz=10**6)

    def test_worst_tick_dense(self):
        r = RUNS["dense"].result()
        print(f"\n  dense 14x205: worst tick {r['worst'] * 1000:.0f} ms (target 250), "
              f"cpu {r['cpu']:.2f} s (target 12), {len(r['deliveries'])} delivered", end="")
        self.assert_clean(r)
        self.assertLessEqual(r["worst"], 2.0)
        self.assertLessEqual(r["cpu"], 30.0)

    def test_repeated_instances(self):
        """Separate interpreters with different string hash seeds must act exactly like the pool run."""
        script = str(Path(H.__file__).resolve())
        names = sorted(PUBLIC)
        started = []
        for seed, index in (("1", 1), ("2", 1), ("3", 3)):
            env = dict(os.environ, PYTHONHASHSEED=seed)
            started.append((names[index], subprocess.Popen([sys.executable, script, str(index)], env=env, text=True,
                                                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)))
        for name, process in started:
            out, err = process.communicate()
            self.assertEqual(process.returncode, 0, err)
            self.assertEqual(out.split()[0], RUNS[f"public {name}"].result()["digest"], name)


if __name__ == "__main__":
    unittest.main()
