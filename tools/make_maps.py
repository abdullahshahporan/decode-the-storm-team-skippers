#!/usr/bin/env python3
"""Generate synthetic maps with the schema and measured distributions of the public ones.

    py tools/make_maps.py            write tools/maps/tune (20) and tools/maps/hold (12)
    py tools/make_maps.py --stats    also compare them with the public maps

Use `tune` to choose parameters and `hold` only for the final check. The numbers
marked GUESS go beyond anything the four public maps show.
"""

from __future__ import annotations

import argparse
import json
import math
import random
from pathlib import Path
from statistics import median
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
MAPS_DIR = ROOT / "tools" / "maps"
THEMES = [
    "tight_budget", "heavy_cargo", "pad_contention", "blackout_heavy", "relay",
    "strong_gale", "multi_recon", "dense_hubs", "cold_chain", "mixed",
]
BIOMES = ["valley", "coastal_gale", "urban_night", "mountain_frontier", "archipelago"]
GROUPS = {"tune": (20, 710_000), "hold": (12, 930_000)}  # count, first seed

EDGE = (45.0, 955.0)          # public drops are clamped to this box
MIN_DROP = 123.0              # closest public drop to its origin hub
WINDOWS = {                   # deadline - spawn, uniform per priority
    "normal": {"STANDARD": (32, 50), "URGENT": (25, 38), "CRITICAL": (21, 30)},
    "tight": {"STANDARD": (28, 44), "URGENT": (22, 33), "CRITICAL": (18, 26)},
}
GRACE = {"STANDARD": (22, 36), "URGENT": (20, 32), "CRITICAL": (18, 28)}
REWARD = {"STANDARD": (80, 108), "URGENT": (98, 146), "CRITICAL": (128, 178)}
WIND = {"calm": (3, 8), "medium": (9, 14), "strong": (15, 21), "gale": (20, 26)}  # GUESS above 21.3, below 8.3
# class: (payload, speed, battery, base drain), only for the serviceability estimate
CLASSES = [(4.0, 42.0, 85.0, 0.9), (7.5, 32.0, 115.0, 1.1), (16.0, 22.0, 155.0, 1.5)]


def dist(a: dict[str, Any], b: dict[str, Any]) -> float:
    return math.hypot(a["x"] - b["x"], a["y"] - b["y"])


def clamp(v: float) -> float:
    return min(EDGE[1], max(EDGE[0], v))


def place(rng: random.Random, box: tuple[float, float], accept: Any) -> dict[str, float]:
    """Rejection sampling. Callers relax `accept` with the attempt number."""
    for attempt in range(5000):
        p = {"x": float(round(rng.uniform(*box), -1)), "y": float(round(rng.uniform(*box), -1))}
        if accept(p, max(0.0, 1.0 - attempt / 4000)):
            return p
    raise RuntimeError("could not place a map feature")


def make_hubs(rng: random.Random, theme: str) -> tuple[list[dict[str, Any]], Any]:
    """Return hubs, plus for relay maps a sampler of far drops (else None)."""
    far = None
    if theme == "relay":  # two depots on one side, a pass hub in the middle, drops beyond it
        flip, turn = rng.random() < 0.5, rng.random() < 0.5

        def turned(x: float, y: float) -> dict[str, float]:
            x = 1000.0 - x if flip else x
            return {"x": y, "y": x} if turn else {"x": x, "y": y}

        spots = [
            turned(rng.randint(13, 19) * 10.0, rng.randint(22, 32) * 10.0),
            turned(rng.randint(13, 19) * 10.0, rng.randint(68, 78) * 10.0),
            turned(rng.randint(48, 58) * 10.0, rng.randint(42, 58) * 10.0),
        ]
        far = lambda: turned(rng.uniform(685, 950), rng.uniform(115, 880))  # noqa: E731
    else:
        count = 5 if theme == "dense_hubs" else rng.choice([3, 3, 4, 4, 5])
        gap = 240.0 if theme == "dense_hubs" else 350.0  # GUESS: public hubs are never closer than 350
        spots = []
        for _ in range(count):
            spots.append(place(rng, (150, 850), lambda p, k: all(dist(p, q) >= gap * (0.7 + 0.3 * k) for q in spots)))
    pads = {
        "pad_contention": [1, 1, 2], "dense_hubs": [1, 2, 2], "cold_chain": [1, 2, 2],
        "blackout_heavy": [2, 2, 3],
    }.get(theme, [2, 2, 3, 3, 3])
    hubs = [
        {"id": f"H{i}", "name": f"Hub {i}", **s, "charge_pads": rng.choice(pads)}
        for i, s in enumerate(spots, start=1)
    ]
    return hubs, far


def make_wind(rng: random.Random, theme: str) -> list[dict[str, Any]]:
    level = "gale" if theme == "strong_gale" else rng.choice(["calm", "medium", "medium", "strong"])
    parts = 5 if level == "gale" else rng.choice([3, 4, 5])
    sign, swap = rng.choice([-1, 1]), rng.random() < 0.3
    out = []
    for i in range(parts):
        speed, angle = rng.uniform(*WIND[level]), math.radians(rng.uniform(18, 48))
        main = round(speed * math.cos(angle) * 2) / 2 * sign * (-1) ** i  # flips at every change
        side = round(speed * math.sin(angle) * 2) / 2 * rng.choice([-1, 1])
        tick = 0 if i == 0 else round((i * 240 / parts + rng.uniform(-10, 10)) / 5) * 5
        out.append({"tick": tick, "vx": side if swap else main, "vy": main if swap else side})
    return out


def make_storms(rng: random.Random, theme: str, hubs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    storms = []
    for i in range(1, (rng.choice([2, 3]) if theme == "strong_gale" else rng.choice([1, 1, 2, 3])) + 1):
        radius = float(rng.randint(72, 86))
        spot = place(rng, (280, 720), lambda p, k: all(dist(p, h) >= radius + 60 * k for h in hubs))
        surges = []
        if rng.random() < 0.6:
            start = rng.randint(12, 26) * 5
            surges.append({
                "warn_tick": start - 10, "start_tick": start, "end_tick": start + rng.randint(9, 11) * 5,
                "surge_radius": radius + rng.randint(28, 36),
            })
        storms.append({
            "id": f"S{i}", **spot,
            "vx": round(rng.choice([-1, 1]) * rng.uniform(1.6, 3.0), 1),
            "vy": round(rng.choice([-1, 1]) * rng.uniform(1.3, 2.5), 1),
            "radius": radius, "surges": surges,
        })
    return storms


def make_nfzs(rng: random.Random, hubs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    zones = []
    for i in range(1, rng.choice([1, 1, 2, 2, 3]) + 1):
        radius = float(rng.randint(70, 90))
        # 26: beyond the dock radius, so a drone waiting at a hub is never inside a zone
        spot = place(rng, (200, 800), lambda p, k: all(dist(p, h) >= radius + 26 + 80 * k for h in hubs))
        start = rng.randint(8, 30) * 5
        zones.append({
            "id": f"NFZ-{i}", **spot, "radius": radius,
            "warn_tick": start - 15, "start_tick": start, "end_tick": start + rng.randint(11, 14) * 5,
        })
    return zones


def make_blackouts(rng: random.Random, theme: str, hubs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    count = 2 if theme == "blackout_heavy" else rng.choice([0, 0, 1, 1, 2])
    length = (9, 14) if theme == "blackout_heavy" else (8, 9)  # GUESS above 45 ticks
    out = []
    for i, hub in enumerate(rng.sample(hubs, count), start=1):
        start = rng.randint(6, 32) * 5
        out.append({
            "id": f"BO-{i}", "hub_id": hub["id"],
            "warn_tick": start - 15, "start_tick": start, "end_tick": start + rng.randint(*length) * 5,
        })
    return out


def make_weight(rng: random.Random, light: float, heavy: float, top: float) -> float:
    u = rng.random()
    if u < light:
        return round(rng.uniform(1.0, 4.0), 1)
    if u < 1.0 - heavy:
        return round(rng.uniform(4.0, 7.0), 1)
    return round(rng.uniform(7.7, top), 1)


def make_reward(rng: random.Random, priority: str, d: float, extra: float = 0.0) -> float:
    return round(rng.uniform(*REWARD[priority]) + 0.045 * d + extra, 1)


def make_scenario(seed: int, theme: str, name: str) -> dict[str, Any]:
    rng = random.Random(seed)
    biome = BIOMES[seed % len(BIOMES)]
    hubs, far = make_hubs(rng, theme)
    storms = make_storms(rng, theme, hubs)
    wind = make_wind(rng, theme)
    nfzs = make_nfzs(rng, hubs)
    blackouts = make_blackouts(rng, theme, hubs)

    total = rng.randint(145, 205)
    budget = 50 * (rng.randint(17, 18) if theme == "tight_budget" else rng.randint(19, 23))
    crit, std = rng.triangular(0.16, 0.38, 0.20), rng.uniform(0.32, 0.47)
    mix = [("CRITICAL", crit), ("STANDARD", std), ("URGENT", 1.0 - crit - std)]
    if theme == "heavy_cargo":  # GUESS: heavier than any public map (max 11.5 kg)
        light, heavy, top = rng.uniform(0.20, 0.32), rng.uniform(0.38, 0.50), 14.0
    else:
        light, heavy, top = rng.uniform(0.38, 0.64), rng.uniform(0.12, 0.28), 11.2
    windows = WINDOWS["tight" if theme in ("relay", "cold_chain") or rng.random() < 0.4 else "normal"]
    cold_share = rng.uniform(0.42, 0.49) if theme == "cold_chain" else rng.uniform(0.22, 0.38)

    # Recon zones and their hidden orders, anchored to the hub nearest to the zone.
    zones: list[dict[str, Any]] = []
    hidden: list[dict[str, Any]] = []
    for i in range(1, (3 if theme == "multi_recon" else rng.choice([0, 1, 1, 2])) + 1):
        spot = place(rng, (120, 880), lambda p, k: (
            min(dist(p, h) for h in hubs) >= 170 + 110 * k and all(dist(p, z) >= 100 + 150 * k for z in zones)
        ))
        zone = {
            "id": f"R{i}", **spot, "radius": float(rng.choice([80, 85, 90, 95])),
            "active_tick": rng.randint(4, 10) * 5, "expire_tick": rng.randint(32, 38) * 5,
        }
        zones.append(zone)
        hub = min(hubs, key=lambda h: dist(h, zone))
        for _ in range(rng.randint(6, 8)):
            angle, r = rng.uniform(0, math.tau), rng.uniform(0, 0.85 * zone["radius"])
            drop = {"x": round(clamp(zone["x"] + r * math.cos(angle)), 1),
                    "y": round(clamp(zone["y"] + r * math.sin(angle)), 1)}
            priority = rng.choices(["CRITICAL", "URGENT", "STANDARD"], [0.5, 0.35, 0.15])[0]
            deadline = rng.randint(24, 38)
            cold = theme == "cold_chain" and priority == "CRITICAL"
            hidden.append({
                "id": f"HO{len(hidden) + 1:03d}", "recon_zone_id": zone["id"], **drop,
                "hub_id": hub["id"], "origin_hub_id": hub["id"],
                "weight": round(rng.uniform(1.2, 6.5), 1), "priority": priority,
                "rel_deadline": deadline, "rel_expire": deadline + rng.randint(23, 34),
                "base_reward": make_reward(rng, priority, dist(drop, hub), 12.0),
                "perishable": cold, "decay_rate": round(rng.uniform(0.020, 0.035), 3) if cold else 0.0,
            })

    # Visible orders. The origin hub is drawn first, then a drop around it, so the
    # origin is often not the nearest hub, as on the public maps.
    count = total - len(hidden)
    shares = [0.45, 0.43, 0.12] if far else [rng.uniform(0.8, 1.25) for _ in hubs]
    spawns = [rng.randint(0, 205) for _ in range(count)]
    if theme == "cold_chain":  # GUESS: two demand bursts, hinted at by the pub_03 description only
        for start in (rng.randint(20, 90), rng.randint(110, 170)):
            for k in rng.sample(range(count), count // 10):
                spawns[k] = start + rng.randint(0, 14)
    orders = []
    for i, spawn in enumerate(sorted(spawns), start=1):
        hub = rng.choices(hubs, shares)[0]
        while True:
            if far and hub is not hubs[2] and rng.random() < 0.65:
                drop = far()
            else:
                angle, r = rng.uniform(0, math.tau), rng.uniform(128, 440)
                drop = {"x": clamp(hub["x"] + r * math.cos(angle)), "y": clamp(hub["y"] + r * math.sin(angle))}
            drop = {k: round(v, 1) for k, v in drop.items()}
            d = dist(drop, hub)
            if d >= MIN_DROP:
                break
        priority = rng.choices([p for p, _ in mix], [w for _, w in mix])[0]
        window = rng.randint(*windows[priority]) + (round(0.022 * d) if far else 0)
        deadline = min(238, spawn + window)
        orders.append({
            "id": f"O{i:03d}", **drop, "hub_id": hub["id"], "origin_hub_id": hub["id"],
            "weight": make_weight(rng, light, heavy, top), "priority": priority,
            "spawn_tick": spawn, "deadline_tick": deadline,
            "expire_tick": deadline + rng.randint(*GRACE[priority]),
            "base_reward": make_reward(rng, priority, d), "perishable": False, "decay_rate": 0.0,
        })
    # Perishables: never STANDARD, and more often CRITICAL than URGENT.
    need = round(cold_share * total) - sum(o["perishable"] for o in hidden)
    pool = [o for o in orders if o["priority"] != "STANDARD"]
    pool.sort(key=lambda o: -(rng.random() ** (1.0 if o["priority"] == "URGENT" else 0.5)))
    for o in pool[: max(0, need)]:
        o["perishable"], o["decay_rate"] = True, round(rng.uniform(0.020, 0.035), 3)

    # Same default fleet pattern as the public maps, trimmed to the budget.
    pattern = ["SCOUT", "RUNNER", "HEAVY", "SCOUT", "RUNNER", "SCOUT", "HEAVY", "RUNNER", "SCOUT", "SCOUT"]
    price = {"SCOUT": 80, "RUNNER": 110, "HEAVY": 150}
    fleet = pattern[: 9 if budget <= 1000 else 10]
    while sum(price[c] for c in fleet) > budget:
        fleet.pop()

    return {
        "id": name, "name": name.replace("_", " ").title(), "biome": biome,
        "description": f"Synthetic {theme.replace('_', ' ')} map, seed {seed}. Not an organizer map.",
        "seed": seed, "max_ticks": 240, "fleet_budget": budget, "max_fleet_size": 14,
        "default_fleet": [{"drone_class": c, "home_hub": hubs[i % len(hubs)]["id"]} for i, c in enumerate(fleet)],
        "hubs": hubs, "storms": storms, "wind_schedule": wind, "no_fly_zones": nfzs,
        "hub_blackouts": blackouts, "recon_zones": zones, "orders": orders, "hidden_orders": hidden,
    }


def make_group(group: str) -> list[dict[str, Any]]:
    count, first = GROUPS[group]
    return [
        make_scenario(first + 37 * i + i // len(THEMES), THEMES[i % len(THEMES)],
                      f"{group}_{i + 1:02d}_{THEMES[i % len(THEMES)]}")
        for i in range(count)
    ]


def write_group(group: str, out: Path = MAPS_DIR) -> list[Path]:
    folder = out / group
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob(f"{group}_*.json"):
        old.unlink()
    paths = []
    for scenario in make_group(group):
        path = folder / f"{scenario['id']}.json"
        path.write_bytes((json.dumps(scenario, indent=2) + "\n").encode("utf-8"))
        paths.append(path)
    return paths


# ----------------------------------------------------------------- statistics
def serviceable(order: dict[str, Any], hubs: list[dict[str, Any]]) -> bool:
    """Can one class load at spawn, arrive on time and still reach a hub? No wind, storms or queues."""
    origin = next(h for h in hubs if h["id"] == order["origin_hub_id"])
    out, back = dist(order, origin), min(dist(order, h) for h in hubs)
    window = order["rel_deadline"] if "rel_deadline" in order else order["deadline_tick"] - order["spawn_tick"]
    for payload, speed, battery, base in CLASSES:
        there, home = math.ceil(out / speed), math.ceil(max(0.0, back - 25) / speed)
        drain = there * (base + 0.12 * order["weight"]) + home * base + 0.035 * (out + back) + 0.3
        if order["weight"] <= payload and there + 1 <= window and drain <= battery:
            return True
    return False


def describe(scenarios: list[dict[str, Any]]) -> dict[str, str]:
    """Median over maps with the range, for each statistic."""
    rows: dict[str, list[float]] = {}
    weight = {"STANDARD": 1.0, "URGENT": 2.0, "CRITICAL": 4.0}
    for s in scenarios:
        hubs = {h["id"]: h for h in s["hubs"]}
        orders = s["orders"] + s["hidden_orders"]
        value = [o["base_reward"] * weight[o["priority"]] for o in orders]

        def share(test: Any) -> float:
            return 100 * sum(v for o, v in zip(orders, value) if test(o)) / sum(value)

        def part(test: Any) -> float:
            return 100 * sum(map(test, orders)) / len(orders)

        stats = {
            "orders": len(orders),
            "hidden orders": len(s["hidden_orders"]),
            "budget": s["fleet_budget"],
            "distance median": median(dist(o, hubs[o["origin_hub_id"]]) for o in orders),
            "origin is nearest %": part(lambda o: min(hubs.values(), key=lambda h: dist(h, o))["id"] == o["origin_hub_id"]),
            "value CRITICAL %": share(lambda o: o["priority"] == "CRITICAL"),
            "value URGENT %": share(lambda o: o["priority"] == "URGENT"),
            "value STANDARD %": share(lambda o: o["priority"] == "STANDARD"),
            "value <=4 kg %": share(lambda o: o["weight"] <= 4.0),
            "value 4-7.5 kg %": share(lambda o: 4.0 < o["weight"] <= 7.5),
            "value >7.5 kg %": share(lambda o: o["weight"] > 7.5),
            "perishable %": part(lambda o: o["perishable"]),
            "serviceable %": part(lambda o: serviceable(o, s["hubs"])),
            "total value": sum(value),
            "wind max": max(math.hypot(w["vx"], w["vy"]) for w in s["wind_schedule"]),
        }
        for key, val in stats.items():
            rows.setdefault(key, []).append(val)
    return {k: f"{median(v):.0f} ({min(v):.0f}-{max(v):.0f})" for k, v in rows.items()}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stats", action="store_true", help="compare with the public maps")
    args = parser.parse_args()
    columns = {}
    for group in GROUPS:
        paths = write_group(group)
        print(f"{len(paths)} maps written to {MAPS_DIR / group}")
        columns[group] = describe([json.loads(p.read_text(encoding="utf-8")) for p in paths])
    if args.stats:
        public = sorted((ROOT / "scenarios").glob("*.json"))
        columns = {"public": describe([json.loads(p.read_text(encoding="utf-8-sig")) for p in public]), **columns}
        print("\nmedian over maps (lowest-highest map)")
        print(f"{'':<22}" + "".join(f"{c:>24}" for c in columns))
        for key in columns["public"]:
            print(f"{key:<22}" + "".join(f"{col[key]:>24}" for col in columns.values()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
