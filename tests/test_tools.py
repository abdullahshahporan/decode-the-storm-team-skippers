"""Checks for the offline bench: py -m unittest tests.test_tools -v"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for folder in (ROOT, ROOT / "tools"):
    if str(folder) not in sys.path:
        sys.path.insert(0, str(folder))

import bench  # noqa: E402
import make_maps  # noqa: E402
from skyfleet.engine import SimulationEngine  # noqa: E402

PUBLIC = [json.loads(p.read_text(encoding="utf-8-sig")) for p in sorted((ROOT / "scenarios").glob("*.json"))]


class MapTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.maps = {g: make_maps.make_group(g) for g in make_maps.GROUPS}
        cls.every = [s for group in cls.maps.values() for s in group]

    def each(self):
        for s in self.every:
            with self.subTest(map=s["id"]):
                yield s

    def test_deterministic_and_files_current(self) -> None:
        with tempfile.TemporaryDirectory() as a, tempfile.TemporaryDirectory() as b:
            for group in make_maps.GROUPS:
                first = make_maps.write_group(group, Path(a))
                second = make_maps.write_group(group, Path(b))
                on_disk = sorted((make_maps.MAPS_DIR / group).glob("*.json"))
                self.assertEqual([p.name for p in on_disk], [p.name for p in first])
                for x, y, z in zip(first, second, on_disk):
                    self.assertEqual(x.read_bytes(), y.read_bytes())
                    self.assertEqual(x.read_bytes(), z.read_bytes(), "rerun tools/make_maps.py")

    def test_groups_are_separate_and_cover_themes(self) -> None:
        self.assertEqual([len(self.maps["tune"]), len(self.maps["hold"])], [20, 12])
        self.assertEqual(len({s["seed"] for s in self.every}), 32)
        for group in self.maps.values():
            self.assertEqual({s["id"].split("_", 2)[2] for s in group}, set(make_maps.THEMES))
            self.assertEqual({s["biome"] for s in group}, set(make_maps.BIOMES))

    def test_schema_matches_public(self) -> None:
        def shape(items):
            return {(k, type(v).__name__) for item in items for k, v in item.items()}

        lists = [k for k, v in PUBLIC[0].items() if isinstance(v, list)]
        want = {k: shape(i for s in PUBLIC for i in s[k]) for k in lists}
        for s in self.each():
            self.assertEqual(list(s), list(PUBLIC[0]))
            for k in lists:
                if s[k]:
                    self.assertEqual(shape(s[k]), want[k], k)

    def test_engine_accepts_every_map(self) -> None:
        for s in self.each():
            engine = SimulationEngine(s, record_replay=False)
            config = engine.get_init_config()
            json.dumps(config, allow_nan=False)
            self.assertEqual(config["fleet_budget"], s["fleet_budget"])
            self.assertEqual(len(config["hubs"]), len(s["hubs"]))
            self.assertLessEqual(engine.fleet_summary["total_cost"], s["fleet_budget"])

    def test_ranges(self) -> None:
        for s in self.each():
            orders = s["orders"] + s["hidden_orders"]
            hubs = {h["id"]: h for h in s["hubs"]}
            self.assertEqual(len({o["id"] for o in orders}), len(orders))
            self.assertTrue(145 <= len(orders) <= 205)
            self.assertTrue(850 <= s["fleet_budget"] <= 1150)
            self.assertTrue(3 <= len(hubs) <= 5)
            self.assertTrue(all(1 <= h["charge_pads"] <= 3 for h in s["hubs"]))
            self.assertTrue(1 <= len(s["storms"]) <= 3 and 1 <= len(s["no_fly_zones"]) <= 3)
            self.assertTrue(len(s["hub_blackouts"]) <= 2 and len(s["recon_zones"]) <= 3)
            for point in [*s["hubs"], *s["storms"], *s["no_fly_zones"], *s["recon_zones"], *orders]:
                self.assertTrue(45 <= point["x"] <= 955 and 45 <= point["y"] <= 955)
            for z in s["no_fly_zones"]:
                self.assertEqual(z["start_tick"] - z["warn_tick"], 15)
                self.assertTrue(z["start_tick"] < z["end_tick"] < 240)
                for h in s["hubs"]:
                    self.assertGreater(make_maps.dist(z, h), z["radius"] + 25)
            for b in s["hub_blackouts"]:
                self.assertEqual(b["start_tick"] - b["warn_tick"], 15)
                self.assertTrue(b["hub_id"] in hubs and b["start_tick"] < b["end_tick"] < 240)
            for surge in (x for storm in s["storms"] for x in storm["surges"]):
                self.assertEqual(surge["start_tick"] - surge["warn_tick"], 10)
                self.assertTrue(surge["start_tick"] < surge["end_tick"] < 240)
            wind = [w["tick"] for w in s["wind_schedule"]]
            self.assertTrue(wind[0] == 0 and wind == sorted(set(wind)) and wind[-1] < 240)
            for o in s["orders"]:
                self.assertTrue(0 <= o["spawn_tick"] <= 205)
                self.assertTrue(o["spawn_tick"] < o["deadline_tick"] < o["expire_tick"])
                self.assertLessEqual(o["deadline_tick"], 238)
            for o in s["hidden_orders"]:
                self.assertLess(o["rel_deadline"], o["rel_expire"])
                self.assertIn(o["recon_zone_id"], {z["id"] for z in s["recon_zones"]})
            for o in orders:
                self.assertIn(o["origin_hub_id"], hubs)
                self.assertTrue(1.0 <= o["weight"] <= 16.0)
                self.assertEqual(o["perishable"], o["decay_rate"] > 0)
                self.assertTrue(not o["perishable"] or 0.020 <= o["decay_rate"] <= 0.035)
            cold = sum(o["perishable"] for o in orders) / len(orders)
            self.assertTrue(0.20 <= cold <= 0.50, cold)
            usable = sum(make_maps.serviceable(o, s["hubs"]) for o in orders) / len(orders)
            self.assertGreaterEqual(usable, 0.90)


class BenchTests(unittest.TestCase):
    def run_source(self, *sources: str) -> list:
        with tempfile.TemporaryDirectory() as tmp:
            bots = []
            for i, source in enumerate(sources):
                path = Path(tmp) / f"b{i}.py"
                path.write_text(source, encoding="utf-8")
                bots.append({"path": str(path)})
            return bench.run_all(bots, [ROOT / "scenarios" / "pub_01_valley_ops.json"], workers=2)

    def test_reproduces_public_starter_score(self) -> None:
        maps = [p for _, p in bench.find_maps("public", None)]
        rows = bench.run_all([{"path": str(ROOT / "bot.py")}], maps, workers=4)[0]
        self.assertEqual([r["score"] for r in rows], [200.95, 176.90, 215.88, 100.22])
        self.assertEqual(round(bench.set_score([r["score"] for r in rows])["set"], 2), 151.51)

    def test_controller_failures_are_reported_as_zero(self) -> None:
        head = "class SkyFleetController:\n    def __init__(self, config):\n        pass\n"
        rows = self.run_source(
            head + "    def decide(self, state):\n        raise ValueError('boom')\n",
            head + "    def decide(self, state):\n        return ()\n",
            "import os\n",
        )
        for row, text in zip((r[0] for r in rows), ("ValueError: boom", "plain list", "SECURITY")):
            self.assertEqual(row["score"], 0.0)
            self.assertIn(text, row["error"])

    def test_override_constant(self) -> None:
        source = "A = 1  # keep\nNOTE = 'é'; B: float = 2.5\nC = A + 1\nD = 1\nD = 2\ndef f():\n    A = 9\n"
        self.assertIn("A = 7  # keep\n", bench.override_constant(source, "A", "7"))
        self.assertIn("NOTE = 'é'; B: float = -3.0\n", bench.override_constant(source, "B", "-3.0"))
        for name, value in (("C", "1"), ("D", "1"), ("MISSING", "1"), ("A", "x + 1")):
            with self.subTest(name=name), self.assertRaises(ValueError):
                bench.override_constant(source, name, value)

    def test_paired_difference(self) -> None:
        a = [{"score": v} for v in (10.0, 20.0, 30.0)]
        b = [{"score": v} for v in (11.0, 23.0, 35.0)]
        p = bench.paired(a, b)
        self.assertEqual(p["mean"], 3.0)
        self.assertAlmostEqual(p["se"], 2 / 3**0.5)


if __name__ == "__main__":
    unittest.main()
