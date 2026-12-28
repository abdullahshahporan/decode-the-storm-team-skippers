"""Behaviour in small hand-made scenarios on the genuine engine (T04-T13, T20-T22) and random maps.

Reference numbers: a Scout at H1 (200, 500) that loads at t and flies 220 units needs 5 moves (4 moves leave 52
units, more than the 20 unit radius), so it delivers at t + 6.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import helpers_for_tests as H  # noqa: E402
from helpers_for_tests import hub, job, order, outage, world, zone  # noqa: E402
from skyfleet.engine import SimulationEngine  # noqa: E402

RUNS = {}
FUZZ = range(30)
TWO = [hub("H1", 200, 500), hub("H2", 500, 500)]


def ring(count, spawn=0, step=0, due=60, hub_id="H1", at=(200, 500), kg=2.0):
    """Orders about 200 to 300 units around a hub."""
    spots = ((230, 0), (0, 260), (160, -200), (-150, 170), (290, 60), (120, 240))
    return [order(f"O{i}", at[0] + spots[i % 6][0], at[1] + spots[i % 6][1], hub_id, kg, spawn + step * i,
                  spawn + step * i + due) for i in range(count)]


def recon(x, y, start, end, count=8):
    hidden = [{"id": f"HO{i}", "recon_zone_id": "R1", "x": x, "y": y, "hub_id": "H1", "weight": 1.0,
               "priority": "CRITICAL", "rel_deadline": 60, "rel_expire": 90, "base_reward": 250.0}
              for i in range(count)]
    return {"recon_zones": [{"id": "R1", "x": float(x), "y": float(y), "radius": 60.0, "active_tick": start,
                             "expire_tick": end}], "hidden_orders": hidden}


def build_jobs():
    j = {}
    # claims
    j["one order, two drones"] = job(world([order("O1", 420, 500)]), "SS")
    j["one order, 14 drones"] = job(world([order("O1", 420, 500)]), "SRSRSRSRSRSRSR")
    twins = [order(f"O{i}", 420, 500, spawn=3) for i in range(4)]
    j["identical orders"] = job(world(twins), "SSR")
    j["vanish before load"] = job(world([order("O1", 700, 500, "H2"), order("O2", 420, 500, spawn=20)], TWO), "S",
                                  hooks=[(4, "expire", "O1")])
    j["vanish in flight"] = job(world([order("O1", 700, 500), order("O2", 420, 500, spawn=20)]), "S",
                                hooks=[(6, "expire", "O1")])
    j["owner crashes"] = job(world([order("O1", 700, 500, "H2")], TWO), "SS", hooks=[(3, "crash_first_mover")])
    j["low value"] = job(world([order("O1", 600, 500, due=100, priority="STANDARD", reward=100.0)]), "S")
    # capacity
    for kind, cap in (("S", 4.0), ("R", 7.5), ("H", 16.0)):
        for kg in (cap, cap + 0.001):
            j[f"kg {kind} {kg}"] = job(world([order("O1", 330, 500, kg=kg)]), kind)
        half = [order("O1", 330, 500, kg=cap / 2), order("O2", 330, 500, kg=cap / 2 + 0.001)]
        j[f"kg pair {kind}"] = job(world(half), kind)
    # time limits
    for name, due, expire in (("on time", 6, 6), ("one late", 5, 6), ("too late", 5, 5)):
        j[f"limit {name}"] = job(world([order("O1", 420, 500, due=due, expire=expire, reward=300.0)]), "S")
    for spawn in (233, 234):
        j[f"end {spawn}"] = job(world([order("O1", 420, 500, spawn=spawn, due=300, reward=300.0)]), "S")
    # cold chain from tick 0
    j["cold tick 0"] = job(world([order("O1", 420, 500, decay=0.025)]), "S")
    # zones
    line = [order("O1", 700, 500, due=120)]
    j["static zone"] = job(world(line, no_fly_zones=[zone(450, 500, 60, 0, 239)]), "S")
    j["static storm and zone"] = job(world(line, no_fly_zones=[zone(450, 500, 60, 0, 239)], storms=[
        {"id": "S1", "x": 450.0, "y": 400.0, "vx": 0.0, "vy": 0.0, "radius": 70.0}]), "R")
    for start in (16, 19, 22, 26, 30, 36):
        j[f"warned {start}"] = job(world([order("O1", 600, 500, spawn=3, kg=9.0)], no_fly_zones=[
            zone(520, 500, 50, start, start + 60)]), "H")
    for kind, gap, start in (("S", 30, 0), ("S", 20, 14), ("H", 30, 22)):       # zone edge close to the drop
        j[f"near drop {kind} {gap} {start}"] = job(world([order("O1", 600, 500, spawn=3, kg=3.0)], no_fly_zones=[
            zone(550 - gap, 500, 50, start, 239)]), kind)
    for wind in ((0, 20), (0, -20), (14, 14)):
        y = 570 if wind[1] > 0 else 430
        j[f"wind to zone {wind}"] = job(world(line, wind=((0, *wind),), no_fly_zones=[zone(400, y, 60, 0, 239)]), "S")
    j["drop in zone"] = job(world([order("O1", 500, 500)], no_fly_zones=[zone(500, 500, 60, 0, 60)]), "SS")
    j["drop in zone forever"] = job(world([order("O1", 500, 500)], no_fly_zones=[zone(500, 500, 60, 0, 239)]), "SS")
    j["zone on hub"] = job(world([order("O1", 560, 500, spawn=32)], no_fly_zones=[zone(200, 500, 60, 45, 90)]), "SR")
    # storms
    surge = {"id": "S1", "x": 420.0, "y": 380.0, "vx": 0.5, "vy": 2.0, "radius": 80.0,
             "surges": [{"warn_tick": 20, "start_tick": 30, "end_tick": 80, "surge_radius": 150.0}]}
    j["surging storm"] = job(world(ring(18, step=5, due=70), wind=((0, 6, 4), (50, -8, -6)), storms=[surge]), "SRH")
    still = dict(surge, x=200.0, y=500.0, vx=0.0, vy=0.0, surges=[
        {"warn_tick": 20, "start_tick": 30, "end_tick": 80, "surge_radius": 230.0}])
    j["storm on hub"] = job(world(ring(18, step=5, due=70), storms=[still]), "SRH")
    # wind
    for tick in (22, 26, 31, 38):
        far = [order(f"O{i}", 200 + 90 * i, 480 + 10 * i, kg=1.0 + i % 3) for i in range(2, 9)]
        j[f"wind flip {tick}"] = job(world(far, wind=((0, -20, 0), (tick, 20, 0), (tick + 30, -20, 0))), "SRH")
    for wind in ((20, 0), (-20, 0), (0, 20)):
        far = [order(f"O{i}", 250 + 90 * i, 500 - 40 * i, kg=1.0 + i % 3) for i in range(1, 9)]
        j[f"strong wind {wind}"] = job(world(far, wind=((0, *wind),)), "SRH")
    corners = [order(f"O{i}", x, y) for i, (x, y) in enumerate(((0, 0), (1000, 0), (0, 1000), (1000, 1000)))]
    j["map corners"] = job(world(corners, [hub("H1", 0, 500), hub("H2", 1000, 500)], ((0, 14, 14), (60, -14, -14))),
                           [("S", "H1"), ("S", "H1")])
    # charging
    one_pad = [hub("H1", 200, 500, 1)]
    j["one pad"] = job(world(ring(30, step=6, due=60), one_pad, hub_blackouts=[outage("H1", 40, 75)]), "SRH")
    low = [{"id": f"L{i}", "drone_class": "SCOUT", "home_hub": "H1", "battery": b} for i, b in enumerate((9., 9., 30.))]
    j["outage while charging"] = job(world(ring(12, step=8, due=80), one_pad, hub_blackouts=[outage("H1", 3, 40)],
                                           drones=low), None)
    j["all hubs dark"] = job(world(ring(20, step=6), TWO, hub_blackouts=[outage("H1", 30, 90), outage(
        "H2", 32, 90, "B2")]), "SRSR")
    # long trips: with a full load neither class can fly 900 out and 450 to the nearest dock on one charge
    for kind, kg in (("S", 4.0), ("R", 7.5), ("H", 16.0)):
        j[f"hub stop {kind}"] = job(world([order("O1", 950, 500, kg=kg, due=220, reward=250.0)], [
            hub("H1", 50, 500), hub("H2", 500, 500)]), kind)
    # recon: a Scout docked at H1 is 500 from the centre and senses it after 9 moves, on tick 8 at the earliest
    for start, end in ((0, 8), (0, 6), (30, 60), (60, 60)):
        j[f"recon {start}-{end}"] = job(world(**recon(700, 500, start, end)), "S")
    j["recon runner"] = job(world(**recon(700, 500, 10, 80)), "R")
    for seed in FUZZ:
        j[f"fuzz {seed}"] = job(H.fuzz_world(seed))
    return j


def setUpModule():
    RUNS.update(H.submit(build_jobs()))


class Policy(H.RunChecks, unittest.TestCase):
    def clean(self, name, *delivered):
        r = RUNS[name].result()
        self.assert_clean(r)
        for oid in delivered:
            self.assertIn(oid, self.delivered(r), f"{name}: {oid} was reachable, loads {r['loads']}")
        return r

    def each(self, start, *delivered):
        for name in RUNS:
            if name.startswith(start):
                with self.subTest(name):
                    yield name, self.clean(name, *delivered)

    # ---------------------------------------------------------------- claims
    def test_one_order_gives_one_load(self):
        for _, r in self.each("one order", "O1"):
            self.assertEqual(len(r["loads"]), 1)

    def test_identical_orders(self):
        r = self.clean("identical orders", "O0", "O1", "O2", "O3")
        loaded = [o for _, _, ids in r["loads"] for o in ids]
        self.assertEqual(sorted(loaded), sorted(set(loaded)))

    def test_order_vanishes(self):
        for _, r in self.each("vanish", "O2"):
            self.assertNotIn("O1", self.delivered(r))

    def test_reservation_released(self):
        r = self.clean("owner crashes", "O1")
        self.assertIsNotNone(r["victim"], "no drone ever took off")

    def test_idle_drone_serves_ordinary_order(self):
        """An idle Scout, an empty book and one Standard order of usual value: refusing it scores 0."""
        self.clean("low value", "O1")

    # ---------------------------------------------------------------- limits
    def test_capacity(self):
        for kind, cap in (("S", 4.0), ("R", 7.5), ("H", 16.0)):
            with self.subTest(kind):
                self.clean(f"kg {kind} {cap}", "O1")
                self.assertEqual(self.clean(f"kg {kind} {cap + 0.001}")["loads"], [])
                self.assertEqual(len(self.clean(f"kg pair {kind}", "O1", "O2")["loads"]), 2)

    def test_deadline_and_expiry_equality(self):
        r = self.clean("limit on time", "O1")
        self.assertEqual((r["deliveries"][0]["tick"], r["deliveries"][0]["ontime"]), (6, True))
        r = self.clean("limit one late", "O1")
        self.assertEqual((r["deliveries"][0]["tick"], r["deliveries"][0]["ontime"]), (6, False))
        self.assertEqual(self.clean("limit too late")["loads"], [])

    def test_last_tick_delivery(self):
        self.assertEqual(self.clean("end 233", "O1")["deliveries"][0]["tick"], 239)
        self.assertEqual(self.clean("end 234")["loads"], [])

    # ---------------------------------------------------------------- cold chain
    def choice(self, first, second):
        """One Scout with room for one of two mirror-image orders at tick 30. Returns the loaded ID."""
        due = 38                                        # delivery at 36, no time for a second trip
        orders = [dict(order("A", 200, 720, kg=3.0, due=due, expire=due), **first),
                  dict(order("B", 200, 280, kg=3.0, due=due, expire=due), **second)]
        fleet = [{"drone_class": "SCOUT", "home_hub": "H1"}]
        engine = SimulationEngine(world(orders), record_replay=False, fleet_draft=fleet)
        bot = H.controller_class()(engine.get_init_config())
        engine.tick = 30
        for o in orders:
            engine._order_map[o["id"]]["first_loaded_tick"] = o.get("first")
        actions = bot.decide(engine.get_observation())
        self.assertEqual(bot.failures, 0, getattr(bot, "last_error", ""))
        self.assertEqual([a["type"] for a in actions], ["LOAD"])
        self.assertEqual(engine.step(actions), [])
        return actions[0]["order_ids"]

    def test_first_loaded_zero(self):
        aged = {"perishable": True, "decay_rate": 0.02, "first": 0}
        fresh = {"perishable": True, "decay_rate": 0.02, "first": None}
        self.assertEqual(self.choice(aged, fresh), ["B"])
        self.assertEqual(self.choice(fresh, aged), ["A"])

    def test_waiting_at_hub_does_not_age(self):
        # Fresh 110 * 0.94 beats 100. Counting from spawn would give 110 * 0.64.
        cold = {"perishable": True, "decay_rate": 0.01, "base_reward": 110.0}
        plain = {"base_reward": 100.0}
        self.assertEqual(self.choice(cold, plain), ["A"])
        self.assertEqual(self.choice(plain, cold), ["B"])

    def test_cold_chain_pickup_at_tick_zero(self):
        r = self.clean("cold tick 0", "O1")
        first = r["deliveries"][0]
        self.assertAlmostEqual(first["freshness"], 1 - 0.025 * (first["tick"] - r["loads"][0][0]), places=3)
        self.assertGreaterEqual(first["freshness"], 0.85)

    # ---------------------------------------------------------------- hazards
    def test_static_zone_on_path(self):
        for _ in self.each("static", "O1"):
            pass

    def test_nfz_warned_on_active_leg(self):
        for _ in self.each("warned", "O1"):
            pass

    def test_return_from_drop_beside_zone(self):
        """The drop point lies 20 to 30 units behind the zone. A way round exists and the battery allows it."""
        for _ in self.each("near drop", "O1"):
            pass

    def test_wind_into_zone(self):
        for _ in self.each("wind to zone", "O1"):
            pass

    def test_drop_inside_active_zone(self):
        self.assertGreater(self.clean("drop in zone", "O1")["deliveries"][0]["tick"], 60)
        self.assertEqual(self.clean("drop in zone forever")["deliveries"], [])

    def test_zone_over_hub(self):
        self.clean("zone on hub", "O1")

    def test_storms(self):
        for name in ("surging storm", "storm on hub"):
            with self.subTest(name):
                self.assertGreater(len(self.clean(name)["deliveries"]), 0)

    def test_no_crash_wind_flip_beyond_20_ticks(self):
        for _, r in self.each("wind flip"):
            self.assertGreater(len(r["deliveries"]), 0)

    def test_strong_wind(self):
        for _, r in self.each("strong wind"):
            self.assertGreater(len(r["deliveries"]), 0)

    def test_edge_aim_clamped(self):
        self.clean("map corners", "O0", "O1", "O2", "O3")

    # ---------------------------------------------------------------- charging and range
    def test_one_pad_three_drones_outage(self):
        r = self.clean("one pad")
        self.assertTrue(any(e["tick"] > 85 for e in r["deliveries"]), "no service after the outage")

    def test_outage_while_charging(self):
        r = self.clean("outage while charging")
        self.assertTrue(any(e["tick"] > 45 for e in r["deliveries"]), "no service after the outage")

    def test_all_hubs_dark(self):
        r = self.clean("all hubs dark")
        self.assertTrue(any(e["tick"] > 95 for e in r["deliveries"]), "no service after the outage")

    def test_long_range_needs_hub_stop(self):
        for _ in self.each("hub stop", "O1"):
            pass

    # ---------------------------------------------------------------- recon
    def test_recon_window_edges(self):
        self.assertEqual([e["tick"] for e in self.clean("recon 0-8")["scans"]], [8])
        self.assertEqual(self.clean("recon 0-6")["moves"], 0, "flew to a zone that closes before arrival")
        self.assertEqual(len(self.clean("recon 30-60")["scans"]), 1)
        self.clean("recon 60-60")   # known limit: a one-tick window can be missed, see STATUS.md

    def test_recon_runner_radius(self):
        r = self.clean("recon runner")
        self.assertEqual(len(r["scans"]), 1)
        self.assertGreater(len(r["deliveries"]), 0)

    # ---------------------------------------------------------------- random maps
    def test_fuzz(self):
        for seed in FUZZ:
            with self.subTest(seed=seed):
                self.clean(f"fuzz {seed}")


if __name__ == "__main__":
    unittest.main()
