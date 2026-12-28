"""Shared harness: plays a controller in the genuine engine the way run.py does and records what matters.

Every job is a plain dict, so jobs run in worker processes. Set CANDIDATE=path to test another file.
"""

from __future__ import annotations

import atexit
import hashlib
import json
import math
import os
import random
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import run as kit  # noqa: E402
from skyfleet.engine import SimulationEngine  # noqa: E402
from skyfleet.helpers import DRONE_SPECS  # noqa: E402
from skyfleet.validator import validate_fleet_draft  # noqa: E402

CANDIDATE = Path(os.environ.get("CANDIDATE", ROOT / "candidate.py")).resolve()
KINDS = {"S": "SCOUT", "R": "RUNNER", "H": "HEAVY"}
WORKERS = min(6, os.cpu_count() or 1)


def controller_class():
    """Load the bot with the same restricted builtins as the judge's runner."""
    return kit._load_controller_class(CANDIDATE, sandboxed=True)[0]


# ------------------------------------------------------------------ scenario building
def hub(i, x, y, pads=2):
    return {"id": i, "name": i, "x": float(x), "y": float(y), "charge_pads": pads}


def order(i, x, y, hub_id="H1", kg=2.0, spawn=0, due=200, expire=None, priority="CRITICAL", reward=200.0, decay=0.0):
    return {"id": i, "x": float(x), "y": float(y), "hub_id": hub_id, "origin_hub_id": hub_id, "weight": kg,
            "priority": priority, "spawn_tick": spawn, "deadline_tick": due,
            "expire_tick": due + 30 if expire is None else expire, "base_reward": reward,
            "perishable": decay > 0.0, "decay_rate": decay}


def zone(x, y, r, start, end, warn=None, i="Z1"):
    return {"id": i, "x": float(x), "y": float(y), "radius": float(r),
            "warn_tick": max(0, start - 15) if warn is None else warn, "start_tick": start, "end_tick": end}


def outage(hub_id, start, end, i="B1"):
    return {"id": i, "hub_id": hub_id, "warn_tick": max(0, start - 15), "start_tick": start, "end_tick": end}


def world(orders=(), hubs=None, wind=((0, 0.0, 0.0),), budget=1000, size=14, **extra):
    hubs = hubs or [hub("H1", 200, 500)]
    base = {"id": "test", "seed": 1, "max_ticks": 240, "fleet_budget": budget, "max_fleet_size": size, "hubs": hubs,
            "default_fleet": [{"drone_class": "SCOUT", "home_hub": hubs[0]["id"]}],
            "wind_schedule": [{"tick": t, "vx": float(a), "vy": float(b)} for t, a, b in wind],
            "orders": list(orders)}
    base.update(extra)
    return base


def job(scenario, fleet="draft", **options):
    """fleet: 'draft' uses select_fleet, otherwise a string such as 'SSR' (all at the first hub) or (kind, hub) pairs."""
    if fleet not in ("draft", None):         # None: the engine's own drones
        home = scenario["hubs"][0]["id"]
        fleet = [{"drone_class": KINDS[f[0]], "home_hub": home if isinstance(f, str) else f[1]} for f in fleet]
    return {"scenario": scenario, "fleet": fleet, **options}


# ------------------------------------------------------------------ playing
def faulty(rule, tick):
    kind, number = rule
    return tick % number == 0 if kind == "every" else tick >= number


def play(spec):
    """Options: fault=(every|from, n); hooks=[(tick, 'expire', order) | (tick, 'crash_first_mover')]."""
    scenario = spec["scenario"]
    cls = controller_class()
    meta = SimulationEngine(scenario, record_replay=False)
    began = time.process_time()
    bot = cls(meta.get_init_config())
    fleet = spec["fleet"]
    draft_errors = []
    if fleet == "draft":
        fleet = bot.select_fleet(meta.get_init_config())
        if fleet is not None:
            if type(fleet) is not list:
                draft_errors.append("draft is not a plain list")
            fleet, found = validate_fleet_draft(fleet, meta.fleet_budget, meta.max_fleet_size,
                                                {h["id"] for h in meta.hubs})
            draft_errors += found
            if found:
                fleet = None
    engine = SimulationEngine(scenario, record_replay=False, fleet_draft=fleet)
    if fleet is not None:
        bot = cls(engine.get_init_config())
    init_cpu = time.process_time() - began

    injected = [0]
    if spec.get("fault"):
        genuine = bot.plan_tick

        def broken(state):
            if faulty(spec["fault"], state["tick"]):
                injected[0] += 1
                raise RuntimeError("injected fault")
            return genuine(state)

        bot.plan_tick = broken

    hooks = {}
    for tick, *what in spec.get("hooks", ()):
        hooks.setdefault(tick, []).append(what)
    gust = 0.35 * max(math.hypot(w["vx"], w["vy"]) for w in scenario["wind_schedule"])
    protocol, invalid, futile, log, trace, diag = [], [], [], [], {}, []
    walls, cpu, broken_at, seen_events, victim = [], 0.0, None, 0, None
    for tick in range(engine.max_ticks):
        for what in hooks.get(tick, ()):
            if what[0] == "expire":
                engine._order_map[what[1]]["expire_tick"] = tick - 1
                engine._activate_arrivals()
        obs = engine.get_observation()
        c0, w0 = time.process_time(), time.perf_counter()
        actions = bot.decide(obs)
        walls.append(time.perf_counter() - w0)
        cpu += time.process_time() - c0
        if broken_at is None and bot.failures > injected[0]:
            broken_at = (tick, getattr(bot, "last_error", "?"))
        if type(actions) is not list:
            protocol.append(f"t{tick}: returned {type(actions).__name__}")
            break
        live = {d["id"]: d for d in obs["drones"] if not d["crashed"]}
        ids = [a.get("drone_id") for a in actions]
        if len(ids) != len(set(ids)) or set(ids) != set(live):
            protocol.append(f"t{tick}: actions for {ids}, live {sorted(live)}")
        orders = {o["id"]: o for o in obs["orders"]}
        for a in actions:
            label = a.get("debug_label")
            if label is not None and (type(label) is not str or len(label) > 32):
                protocol.append(f"t{tick}: label {label!r}")
            d = live.get(a.get("drone_id"))
            if d is None:
                continue
            row = [tick, a["type"], d["x"], d["y"], d["battery"], d["payload_weight"], label]
            row += [{k: v for k, v in a.items() if k not in ("type", "drone_id", "debug_label")}]
            trace.setdefault(d["id"], []).append(row)
            if a["type"] == "LOAD":
                for oid in a["order_ids"]:
                    o = orders.get(oid)
                    if o:
                        far = math.hypot(o["x"] - d["x"], o["y"] - d["y"]) - 20.0
                        soonest = tick + 1 + max(0, math.ceil(far / (d["max_speed"] + gust) - 1e-9))
                        if soonest > min(o["expire_tick"], engine.max_ticks - 1):
                            futile.append((tick, d["id"], oid, soonest, o["expire_tick"]))
        log.append(actions)
        invalid += [f"t{tick}: {e}" for e in engine.step(actions)]
        for what in hooks.get(tick, ()):
            if what[0] == "crash_first_mover" and victim is None:
                away = [d for d in engine.drones if not d["crashed"] and engine._is_at_hub(d) is None]
                if away:
                    victim = away[0]["id"]
                    engine._consume_battery(away[0], 1e6)
        for e in engine.events[seen_events:]:
            if e["type"] in ("CRASH", "NFZ_VIOLATION") and e["drone_id"] != victim and len(diag) < 8:
                diag.append((e, [r[:7] for r in trace[e["drone_id"]][-6:]]))
        seen_events = len(engine.events)
    score = engine.get_score()
    stats = score["stats"]
    return {
        "total": score["total_score"], "crashes": stats["crashed_drones"] - (victim is not None), "victim": victim,
        "nfz": engine.nfz_violations, "invalid": invalid, "invalid_count": engine.invalid_actions,
        "failures": bot.failures, "injected": injected[0], "first_failure": broken_at, "protocol": protocol,
        "futile": futile, "draft_errors": draft_errors, "fleet": [d["id"] for d in engine.drones],
        "deliveries": [e for e in engine.events if e["type"] == "DELIVERY"],
        "scans": [e for e in engine.events if e["type"] == "RECON_SCAN"],
        "loads": [(t, a["drone_id"], tuple(a["order_ids"])) for t, acts in enumerate(log) for a in acts
                  if a["type"] == "LOAD"],
        "moves": sum(a["type"] == "MOVE" for acts in log for a in acts),
        "battery": {d["id"]: round(d["battery"], 3) for d in engine.drones},
        "used": engine.total_battery_used, "digest": digest(log), "ticks": len(log), "diag": diag,
        "init_cpu": init_cpu, "cpu": cpu, "worst": max(walls), "trace": trace if spec.get("trace") else None,
    }


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


# ------------------------------------------------------------------ worker pool
_pool = None


def submit(jobs):
    """Start every job of a module. Returns name -> future."""
    global _pool
    if _pool is None:
        _pool = ProcessPoolExecutor(WORKERS)
        atexit.register(_pool.shutdown)
    return {name: _pool.submit(play, spec) for name, spec in jobs.items()}


class RunChecks:
    """Mixin for TestCase: the invariants of every normal run."""

    def assert_clean(self, r, crashes=0, nfz=0):
        self.assertEqual(r["draft_errors"], [])
        self.assertEqual(r["protocol"][:3], [])
        self.assertEqual(r["ticks"], 240)
        self.assertEqual(r["failures"], r["injected"], f"swallowed planner exception: {r['first_failure']}")
        self.assertEqual((r["invalid_count"], r["invalid"][:3]), (0, []))
        self.assertLessEqual(r["crashes"], crashes, f"crash: {r['diag'][:2]}")
        self.assertLessEqual(r["nfz"], nfz, f"zone hit: {r['diag'][:2]}")
        self.assertEqual(r["futile"][:3], [], "loaded an order that cannot arrive before expiry or the end")

    def delivered(self, r):
        return {e["order_id"]: e for e in r["deliveries"]}


# ------------------------------------------------------------------ larger maps
def public_maps():
    return {p.stem: json.loads(p.read_text(encoding="utf-8-sig")) for p in sorted((ROOT / "scenarios").glob("*.json"))}


def renamed(scenario):
    """Unicode, spaced and very long IDs, hubs in reverse order. Geometry is unchanged."""
    s = json.loads(json.dumps(scenario))
    hubs = {h["id"]: f"কেন্দ্র {i} – Ø" for i, h in enumerate(s["hubs"])}
    for h in s["hubs"]:
        h["id"] = h["name"] = hubs[h["id"]]
    s["hubs"].reverse()
    zones = {}
    for i, z in enumerate(s.get("recon_zones", [])):
        zones[z["id"]] = z["id"] = f"অঞ্চল-{i}"
    for i, o in enumerate(s["orders"] + s.get("hidden_orders", [])):
        o["id"] = f"অর্ডার {i:03d} " + "x" * (60 if i % 7 == 0 else 0)
        for key in ("hub_id", "origin_hub_id"):
            if key in o:
                o[key] = hubs[o[key]]
        if "recon_zone_id" in o:
            o["recon_zone_id"] = zones[o["recon_zone_id"]]
    for d in s["default_fleet"]:
        d["home_hub"] = hubs[d["home_hub"]]
    for b in s.get("hub_blackouts", []):
        b["hub_id"] = hubs[b["hub_id"]]
    for key in ("storms", "no_fly_zones", "hub_blackouts"):
        for i, z in enumerate(s.get(key, [])):
            z["id"] = f"{key}–{i}–ঝড়"
    return s


def fuzz_world(seed):
    """Small random map. Zones keep clear of hubs, warnings follow the published lead times."""
    r = random.Random(seed)
    hubs = []
    while len(hubs) < 1 + seed % 4:
        x, y = r.uniform(60, 940), r.uniform(60, 940)
        if all(math.hypot(h["x"] - x, h["y"] - y) > 200 for h in hubs):
            hubs.append(hub(f"H{len(hubs) + 1}", round(x, 1), round(y, 1), r.randint(1, 3)))

    def place(gap):
        while True:
            x, y = round(r.uniform(0, 1000), 1), round(r.uniform(0, 1000), 1)
            if all(math.hypot(h["x"] - x, h["y"] - y) > gap for h in hubs):
                return x, y

    orders = []
    for i in range(r.randint(20, 45)):
        x, y = place(0)
        spawn = r.randint(0, 200)
        due = spawn + r.randint(20, 60)
        orders.append(order(f"O{i}", x, y, r.choice(hubs)["id"], round(r.choice((3, 7, 15)) * r.uniform(0.2, 1), 1),
                            spawn, due, due + r.randint(5, 35), r.choice(("STANDARD", "URGENT", "CRITICAL")),
                            round(r.uniform(60, 250), 1), r.choice((0, 0, 0.01, 0.025))))
    wind = [(t, round(r.uniform(-14, 14), 1), round(r.uniform(-14, 14), 1))
            for t in [0] + sorted(r.sample(range(20, 220), r.randint(0, 3)))]
    zones = []
    for i in range(r.randint(0, 3)):
        radius, start = r.uniform(40, 85), r.randint(0, 180)
        zones.append(zone(*place(radius + 30), radius, start, start + r.randint(20, 70), i=f"Z{i}"))
    storms = []
    for i in range(r.randint(0, 2)):
        x, y = place(0)
        radius, start = r.uniform(50, 90), r.randint(20, 160)
        storms.append({"id": f"S{i}", "x": x, "y": y, "vx": r.uniform(-3, 3), "vy": r.uniform(-3, 3), "radius": radius,
                       "surges": [{"warn_tick": start - 10, "start_tick": start, "end_tick": start + 40,
                                   "surge_radius": radius * 1.5}]})
    dark = [outage(r.choice(hubs)["id"], s, s + r.randint(15, 45)) for s in r.sample(range(10, 190), r.randint(0, 1))]
    recon, hidden = [], []
    if seed % 3 == 0:
        x, y = place(0)
        start = r.randint(0, 100)
        recon = [{"id": "R1", "x": x, "y": y, "radius": 60.0, "active_tick": start, "expire_tick": start + 80}]
        near = min(hubs, key=lambda h: math.hypot(h["x"] - x, h["y"] - y))["id"]
        hidden = [{"id": f"HO{i}", "recon_zone_id": "R1", "x": x, "y": y, "hub_id": near, "weight": 2.0,
                   "priority": "CRITICAL", "rel_deadline": 30, "rel_expire": 60, "base_reward": 200.0} for i in range(5)]
    return world(orders, hubs, wind, budget=r.choice((190, 300, 450, 700, 1000)), no_fly_zones=zones, storms=storms,
                 hub_blackouts=dark, recon_zones=recon, hidden_orders=hidden)


def dense_world():
    r = random.Random(5)
    hubs = [hub("H1", 200, 250, 3), hub("H2", 780, 300, 2), hub("H3", 500, 800, 3)]
    orders = []
    for i in range(205):
        due = r.randint(40, 230)
        orders.append(order(f"O{i:03d}", r.uniform(20, 980), r.uniform(20, 980), hubs[i % 3]["id"],
                            round(r.uniform(0.5, 7.4), 1), 0, due, 239, r.choice(("STANDARD", "URGENT", "CRITICAL")),
                            round(r.uniform(60, 250), 1), r.choice((0, 0.015))))
    zones = [zone(400, 450, 70, 20, 90, i="Z1"), zone(620, 560, 60, 70, 160, i="Z2")]
    storm = {"id": "S1", "x": 500.0, "y": 300.0, "vx": 2.0, "vy": 1.0, "radius": 80.0}
    return world(orders, hubs, ((0, 8, -5), (80, -10, 4)), budget=1600, no_fly_zones=zones, storms=[storm])


if __name__ == "__main__":      # used by the hash-seed test: prints the digest of one public run
    which = sorted(public_maps())[int(sys.argv[1])]
    result = play(job(public_maps()[which]))
    print(result["digest"], result["total"])
