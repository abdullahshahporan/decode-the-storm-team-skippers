"""Decode the Storm controller: rolling multi-drop route plans on an exact physics forecast.

Every drone owns a route, a tuple of segments (hub, loads, drops). The first segment starts
where the drone is now. Every other segment starts docked at its hub, where the drone may charge
and load. Routes are built by best insertion, then improved by a bounded destroy-and-repair search.
"""

from __future__ import annotations

import math
import random

# --- score model, in units of (weighted reward * points per reward) ---------------------------
ON_TIME = 700.0        # 450 delivery value + 250 on-time SLA
EARLY = 60.0           # early bonus at full slack
LATE = 225.0           # half of the delivery value, no SLA
ENERGY_PRICE = 500.0   # marginal efficiency loss per battery unit
WORK_PRICE = 14.0      # marginal efficiency gain per unit of useful work
TICK_PRICE = 4000.0    # value of one free drone tick
RECON_VALUE = 60000.0  # expected value per hidden order

# --- safety -----------------------------------------------------------------------------------
RESERVE = 5.0          # battery left at the dock when a segment is planned from a hub
RESERVE_AIR = 1.5      # same, for a segment already in the air
RESERVE_BLIND = 0.7    # extra per tick flown beyond the visible wind forecast
DROP_R = 19.5
DOCK_R = 24.5
NFZ_PAD = 0.6
STORM_PAD = 0.1

# --- search limits (the sandbox has no clock, so work is counted) -------------------------------
WORK_CAP = 4000        # work units per tick, one unit is about 20 microseconds
RUN_WORK = 400000      # work units for the whole run
STALE_CAP = 150        # stop the search after this many tries without a gain
RETRY = 3              # an order nobody wanted is offered again every RETRY ticks
IDLE_FLOOR = 0.3       # share of TICK_PRICE that is left when the whole fleet is idle
GAPS = (12.0, 34.0)    # clearance of detour waypoints
TURNS = 2              # waypoints per detour
FAR = 10               # legs that start later than this are cached on even ticks only
MAX_SEGMENTS = 4
MAX_DROPS = 6
MAX_MOVES = 70

DRIFT = 0.35
PRIORITY = {"STANDARD": 1.0, "URGENT": 2.0, "CRITICAL": 4.0}
CLASS_ID = {"SCOUT": 0, "RUNNER": 1, "HEAVY": 2}
SPECS = {  # speed, payload, battery, base drain, sensor radius, cost
    "SCOUT": (42.0, 4.0, 85.0, 0.9, 160.0, 80),
    "RUNNER": (32.0, 7.5, 115.0, 1.1, 100.0, 110),
    "HEAVY": (22.0, 16.0, 155.0, 1.5, 80.0, 150),
}
DRAFT_PATTERN = "RS"


def touches(x1, y1, x2, y2, cx, cy, r2):
    """Segment against circle, same geometry as the engine."""
    dx = x2 - x1
    dy = y2 - y1
    length = dx * dx + dy * dy
    ax = cx - x1
    ay = cy - y1
    if length > 1e-12:
        u = (ax * dx + ay * dy) / length
        if u > 0.0:
            if u > 1.0:
                u = 1.0
            ax -= u * dx
            ay -= u * dy
    return ax * ax + ay * ay <= r2


class SkyFleetController:
    # ------------------------------------------------------------------ draft and setup
    def select_fleet(self, config: dict) -> list[dict] | None:
        try:
            return draft_fleet(config)
        except Exception:
            return None

    def __init__(self, config: dict) -> None:
        self.failures = 0
        self.last_error = ""
        self.ready = False
        try:
            self.setup(config)
            self.ready = True
        except Exception as err:
            self.last_error = repr(err)

    def setup(self, config):
        self.rng = random.Random(7)
        self.end = int(config.get("max_ticks", 240))
        self.hubs = [h["id"] for h in config["hubs"]]
        self.hub_no = {h: i for i, h in enumerate(self.hubs)}
        self.nh = len(self.hubs)
        self.pads = [int(h.get("charge_pads", 1)) for h in config["hubs"]]
        self.nx = [float(h["x"]) for h in config["hubs"]]
        self.ny = [float(h["y"]) for h in config["hubs"]]
        self.radius = [[DOCK_R] * 3 for _ in self.hubs]
        self.info = [None] * self.nh   # order facts by node number
        self.names = list(self.hubs)
        self.node_of = {}
        self.nfz = ()
        self.legs = {}
        self.homes = {}
        self.env = [None] * (self.end + 1)
        self.env_key = None
        self.surge_seen = {}
        self.outages = {}
        self.busy = [0.5] * 3
        self.tick_price = [TICK_PRICE] * 3
        self.work = 0
        self.spent = 0
        self.refused = {}   # order nobody wanted -> tick of the last full offer
        for b in config.get("initial_hub_blackouts") or []:
            self.outages[b["id"]] = (self.hub_no.get(b["hub_id"], -1), b["start_tick"], b["end_tick"])
        self.routes = {}
        self.last_pos = {}
        self.hint = {}      # drone node -> detour waypoint already being flown
        self.detour = {}
        self.zones = {}
        for z in config.get("initial_recon_zones") or []:
            n = self.add_node(z["id"], z["x"], z["y"], [SPECS[c][4] - 2.0 for c in ("SCOUT", "RUNNER", "HEAVY")])
            count = z.get("hidden_order_count") or 0
            self.info[n] = (0.0, count * RECON_VALUE, z["expire_tick"], z["expire_tick"], 1, 0.0, 0.0, -1, None,
                            z["active_tick"], 0.0)
            self.zones[z["id"]] = n

    def add_node(self, name, x, y, radius):
        self.nx.append(float(x))
        self.ny.append(float(y))
        self.radius.append(radius)
        self.info.append(None)
        self.names.append(name)
        return len(self.nx) - 1

    # ------------------------------------------------------------------ tick entry
    def decide(self, state: dict) -> list[dict]:
        if self.ready:
            try:
                return list(self.plan_tick(state))
            except Exception as err:
                self.failures += 1
                self.last_error = repr(err)
        try:
            return safe_actions(state)
        except Exception:
            return []

    def plan_tick(self, state):
        self.now = state["tick"]
        self.forecast(state)
        self.read_orders(state)
        self.read_drones(state)
        for c in range(3):
            mine = [self.routes[d] for d in self.routes if d in self.drones and self.drones[d][0] == c]
            if mine:
                busy = sum(1 for r in mine if len(r) > 1 or r[0][1] or r[0][2]) / len(mine)
                self.busy[c] += 0.2 * (busy - self.busy[c])
            self.tick_price[c] = TICK_PRICE * (IDLE_FLOOR + (1.0 - IDLE_FLOOR) * self.busy[c])
        self.spent += self.work
        self.work = 0
        self.cap = min(WORK_CAP, max(300, 3 * (RUN_WORK - self.spent) // (self.end - self.now + 1)))
        self.memo = {}
        self.prefix = {}
        self.sync_routes()
        self.search()
        for did, route in self.routes.items():
            self.routes[did] = tidy(route)
        return self.emit()

    # ------------------------------------------------------------------ hazard forecast
    def forecast(self, state):
        """Fill env[t] = (drift x, drift y, storms, zones) for the rest of the run, exact while data is visible."""
        now = self.now
        winds = [(now, state["wind"]["vx"], state["wind"]["vy"])]
        winds += [(w["tick"], w["vx"], w["vy"]) for w in state["wind_forecast"]]
        nfz = tuple((z["x"], z["y"], z["radius"], z["start_tick"], z["end_tick"]) for z in state["no_fly_zones"])
        for b in state["hub_blackouts"]:
            self.outages[b["id"]] = (self.hub_no.get(b["hub_id"], -1), b["start_tick"], b["end_tick"])
        surges = tuple((s["surge_status"], s["target_radius"]) for s in state["storms"])
        key = (tuple(winds[1:]), nfz, surges)
        same = key == self.env_key or self.only_past_changed(key)
        if same and self.env[now] is not None:
            old = self.env[now]
            same = abs(old[0] - DRIFT * winds[0][1]) < 1e-6 and abs(old[1] - DRIFT * winds[0][2]) < 1e-6
            for s, o in zip(state["storms"], old[2]):
                if abs(s["x"] - o[0]) > 0.05 or abs(s["y"] - o[1]) > 0.05 or s["radius"] > o[3] + 0.05:
                    same = False
        else:
            same = False
        self.env_key = key
        if nfz != self.nfz:
            self.nfz = nfz
            self.tighten([n for n in self.node_of.values()])
        if same:
            return
        before = self.env[:]
        storms = []
        for s in state["storms"]:
            sid = s["id"]
            if s["surge_status"] == "WARNING":
                start = self.surge_seen.setdefault((sid, s["target_radius"]), now) + 10
            elif s["surge_status"] == "SURGE":
                span = s["target_radius"] - s["base_radius"]
                start = now - round(5.0 * (s["radius"] - s["base_radius"]) / span) if span > 0.0 else now - 5
            else:
                start = None
            storms.append([s["x"], s["y"], s["vx"], s["vy"], s["radius"], s["base_radius"], s["target_radius"], start])
        w = 0
        for t in range(now, self.end + 1):
            while w + 1 < len(winds) and winds[w + 1][0] <= t:
                w += 1
            vx, vy = winds[w][1], winds[w][2]
            circles = []
            for s in storms:
                if t > now:
                    for i, v in ((0, vx), (1, vy)):
                        p = s[i] + s[i + 2] + 0.15 * v
                        if p < 0.0:
                            p = -p
                            s[i + 2] = abs(s[i + 2])
                        elif p > 1000.0:
                            p = 2000.0 - p
                            s[i + 2] = -abs(s[i + 2])
                        s[i] = min(1000.0, max(0.0, p))
                r = s[4]
                if s[7] is not None and t >= s[7]:
                    r = max(r, s[5] + (s[6] - s[5]) * min(1.0, (t - s[7] + 1) / 5.0))
                    s[4] = r
                circles.append((s[0], s[1], (r + STORM_PAD) ** 2, r, (r + 60.0) ** 2))
            active = tuple((z[0], z[1], (z[2] + NFZ_PAD) ** 2, z[2], (z[2] + 60.0) ** 2) for z in nfz if z[3] <= t <= z[4])
            self.env[t] = (DRIFT * vx, DRIFT * vy, tuple(circles), active)
        changed = now
        while changed <= self.end and alike(before[changed], self.env[changed]):
            changed += 1
        self.legs = {k: v for k, v in self.legs.items() if v and ((k >> 2) & 4095) + v[0] < changed}
        self.homes = {}

    def tighten(self, nodes):
        """Beside a zone the drone must come close to the drop point, not stop at the edge of its radius."""
        for n in nodes:
            x, y = self.nx[n], self.ny[n]
            r = DROP_R
            for z in self.nfz:
                if z[2] < math.hypot(x - z[0], y - z[1]) <= z[2] + DROP_R + 1.0:
                    r = 4.0
            if r != self.radius[n][0]:
                self.radius[n] = [r] * 3
                self.legs = {}
                self.homes = {}

    def only_past_changed(self, key):
        """Entries that dropped out because they started or ended do not change the stored forecast."""
        old = self.env_key
        if old is None or key[2] != old[2]:
            return False
        return set(key[0]) <= set(old[0]) and set(key[1]) <= set(old[1])

    def fly(self, cls, x, y, points, t):
        """Simulate a flight through points [(x, y, radius)]. Returns moves, fixed drain, drain per kg, first hazard."""
        speed, _, _, base, _, _ = cls
        env = self.env
        last = self.end
        sqrt = math.sqrt
        self.work += 2
        moves = 0
        fixed = 0.0
        per_kg = 0.0
        storm = None
        for tx, ty, radius in points:
            r2 = radius * radius
            while True:
                gx = tx - x
                gy = ty - y
                d2 = gx * gx + gy * gy
                if d2 <= r2:
                    break
                if moves >= MAX_MOVES:
                    return None
                i = t + moves
                wx, wy, storms, zones = env[i if i < last else last]
                s = speed
                near = None
                for c in storms:
                    q = (x - c[0]) ** 2 + (y - c[1]) ** 2
                    if q <= c[4]:
                        near = (c,) if near is None else near + (c,)
                        if q <= c[2]:
                            s = speed * 0.55
                close = None
                for c in zones:
                    q = (x - c[0]) ** 2 + (y - c[1]) ** 2
                    if q <= c[4]:
                        if q <= c[2]:
                            if q <= c[3] * c[3]:
                                return (moves, fixed, per_kg, c, True)
                            c = (c[0], c[1], c[3] * c[3], c[3], c[4])   # parked inside the margin: use the true edge
                        close = (c,) if close is None else close + (c,)
                px = gx - wx                           # same arithmetic as step_to, inlined for speed
                py = gy - wy
                q = sqrt(px * px + py * py)
                if q > s:
                    m = sqrt(d2) / s
                    px = gx - m * wx
                    py = gy - m * wy
                    m = sqrt(px * px + py * py) / s
                    px = gx - m * wx
                    py = gy - m * wy
                    q = sqrt(px * px + py * py)
                    if q < 1e-9:
                        px, py, q = gx, gy, sqrt(d2)
                    k = s / q
                    px *= k
                    py *= k
                x2 = x + px
                y2 = y + py
                x2 = (0.0 if x2 < 0.0 else 1000.0 if x2 > 1000.0 else x2) + wx
                y2 = (0.0 if y2 < 0.0 else 1000.0 if y2 > 1000.0 else y2) + wy
                x2 = 0.0 if x2 < 0.0 else 1000.0 if x2 > 1000.0 else x2
                y2 = 0.0 if y2 < 0.0 else 1000.0 if y2 > 1000.0 else y2
                if close:
                    for c in close:
                        if touches(x, y, x2, y2, c[0], c[1], c[2]):
                            return (moves, fixed, per_kg, c, True)
                k = 1.0
                if near:
                    for c in near:
                        if touches(x, y, x2, y2, c[0], c[1], c[2]):
                            k = 2.4
                            if storm is None:
                                storm = c
                            break
                fixed += (base + 0.035 * sqrt((x2 - x) ** 2 + (y2 - y) ** 2)) * k
                per_kg += 0.12 * k
                x = x2
                y = y2
                moves += 1
        return (moves, fixed, per_kg, storm, False)

    def route_leg(self, cls, x, y, tx, ty, radius, t, hint=None):
        """Best of the direct flight and detours around the first hazard. Returns (moves, fixed, per_kg, waypoint)."""
        res = self.fly(cls, x, y, ((tx, ty, radius),), t)
        if res is None:
            return 0
        if res[3] is None:
            return (res[0], res[1], res[2], None)
        best = 0
        best_cost = 1e18
        price = ENERGY_PRICE + TICK_PRICE / 9.0
        if not res[4]:
            best = (res[0], res[1], res[2], None)
            best_cost = res[0] * TICK_PRICE + (res[1] + 3.0 * res[2]) * price
        if hint:
            r = self.fly(cls, x, y, ((hint[0], hint[1], 14.0), (tx, ty, radius)), t)
            if r is not None and not r[4]:
                cost = r[0] * TICK_PRICE + (r[1] + 3.0 * r[2]) * price
                if cost < best_cost:
                    best_cost = cost
                    best = (r[0], r[1], r[2], hint)
        path = ()
        found = res[3]
        for turn in range(TURNS):
            gx = tx - x
            gy = ty - y
            d = math.hypot(gx, gy) or 1.0
            better = None
            queue = [found]
            seen = 0
            while seen < len(queue) and seen < 3:
                c = queue[seen]
                seen += 1
                for side in (1.0, -1.0):
                    for gap in GAPS:
                        wx = c[0] - side * gy / d * (c[3] + gap)
                        wy = c[1] + side * gx / d * (c[3] + gap)
                        if not (0.0 <= wx <= 1000.0 and 0.0 <= wy <= 1000.0):
                            continue
                        points = path + ((wx, wy, 14.0),)
                        r = self.fly(cls, x, y, points + ((tx, ty, radius),), t)
                        if r is None:
                            continue
                        if r[4]:
                            if all(abs(r[3][0] - q[0]) + abs(r[3][1] - q[1]) > 40.0 for q in queue):
                                queue.append(r[3])
                            continue
                        cost = r[0] * TICK_PRICE + (r[1] + 3.0 * r[2]) * price
                        if cost < best_cost - 1.0:
                            best_cost = cost
                            best = (r[0], r[1], r[2], points[0][:2])
                            better = (points, r[3])
            if better is None or better[1] is None:
                break
            path, found = better
        if not best and res[4]:
            best = self.round_zone(cls, x, y, tx, ty, radius, t, res[3])
        return best

    def round_zone(self, cls, x, y, tx, ty, radius, t, c):
        """Walk around a zone on a ring outside it. Needed when the drone or the target sits close to the edge."""
        a0 = math.atan2(y - c[1], x - c[0])
        a1 = math.atan2(ty - c[1], tx - c[0])
        ring = (c[3] + 12.0) * 1.08                     # 45 degree chords of this ring clear the zone
        best = 0
        for side in (1.0, -1.0):
            sweep = (side * (a1 - a0)) % (2.0 * math.pi)
            points = []
            inside = True
            for k in range(1, int(sweep / (math.pi / 4.0)) + 1):
                a = a0 + side * k * math.pi / 4.0
                wx = c[0] + ring * math.cos(a)
                wy = c[1] + ring * math.sin(a)
                inside = inside and 0.0 <= wx <= 1000.0 and 0.0 <= wy <= 1000.0
                points.append((wx, wy, 5.0))
            if not points or not inside:
                continue
            r = self.fly(cls, x, y, points + [(tx, ty, radius)], t)
            if r is not None and not r[4] and (not best or r[0] < best[0]):
                best = (r[0], r[1], r[2], points[0][:2])
        return best

    def clear_leg(self, cls, x, y, tx, ty, radius, t):
        """Fast straight flight. None when a hazard may be near, then the full simulation decides."""
        gx = tx - x
        gy = ty - y
        d = math.sqrt(gx * gx + gy * gy)
        if d <= radius:
            return (0, 0.0, 0.0, None)
        ux = gx / d
        uy = gy / d
        s2 = cls[0] * cls[0]
        env = self.env
        last = self.end
        left = d - radius
        i = t if t < last else last
        first = env[i]
        wx = wy = 1e9
        moves = 0
        while left > 0.0:
            e = env[i]
            if e[0] != wx or e[1] != wy:
                wx = e[0]
                wy = e[1]
                side = wy * ux - wx * uy
                pace = wx * ux + wy * uy + math.sqrt(max(1.0, s2 - side * side))
                if pace < 2.0:
                    return None
            left -= pace
            moves += 1
            if i < last:
                i += 1
            if moves > MAX_MOVES:
                return None
        final = env[i]
        for a, b in zip(first[2], final[2]):
            r = max(a[3], b[3]) + 8.0 + 0.5 * math.hypot(b[0] - a[0], b[1] - a[1])
            if touches(x, y, tx, ty, 0.5 * (a[0] + b[0]), 0.5 * (a[1] + b[1]), r * r):
                return None
        for z in self.nfz:
            if z[3] <= t + moves and z[4] >= t and touches(x, y, tx, ty, z[0], z[1], (z[2] + 8.0) ** 2):
                return None
        gone = min(d, d - radius - left)
        return (moves, moves * cls[3] + 0.035 * gone, 0.12 * moves, None)

    def leg(self, c, a, b, t):
        if t > self.now + FAR:
            t &= -2
        key = (((a << 14) | b) << 14) | (t << 2) | c
        res = self.legs.get(key)
        if res is None:
            cls = self.cls[c]
            x, y, tx, ty, radius = self.nx[a], self.ny[a], self.nx[b], self.ny[b], self.radius[b][c]
            res = self.clear_leg(cls, x, y, tx, ty, radius, t)
            if res is None:
                res = self.route_leg(cls, x, y, tx, ty, radius, t, self.hint.get(a))
            self.legs[key] = res
        return res

    cls = (SPECS["SCOUT"], SPECS["RUNNER"], SPECS["HEAVY"])

    def home(self, c, a, t):
        """Cheapest dock to fly to from node a at tick t: (hub, leg) or None."""
        if t > self.now + FAR:
            t &= -2
        key = (((a << 12) | t) << 2) | c
        if key in self.homes:
            return self.homes[key]
        best = None
        low = 1e18
        x, y = self.nx[a], self.ny[a]
        price = ENERGY_PRICE + TICK_PRICE / 9.0
        fast = self.cls[c][0] + 12.0
        for far, h in sorted((math.hypot(self.nx[h] - x, self.ny[h] - y), h) for h in range(self.nh)):
            if (far - DOCK_R) / fast * TICK_PRICE >= low:
                break
            s = self.leg(c, a, h, t)
            if s:
                k = s[0] * TICK_PRICE + (s[1] + 3.0 * s[2]) * price
                if k < low:
                    low = k
                    best = (h, s)
        self.homes[key] = best
        return best

    # ------------------------------------------------------------------ observation
    def read_orders(self, state):
        """info[node] = (kg, weighted reward, deadline, expiry, span, early, decay, hub, first load, start, work)."""
        self.visible = []
        self.owner = {}
        for o in state["orders"]:
            n = self.node_of.get(o["id"])
            if n is None:
                n = self.add_node(o["id"], o["x"], o["y"], [DROP_R] * 3)
                self.node_of[o["id"]] = n
                self.tighten([n])
            origin = self.hub_no[o["origin_hub_id"]]
            work = (o["weight"] + 2.0) * math.hypot(self.nx[origin] - o["x"], self.ny[origin] - o["y"])
            self.info[n] = (
                o["weight"], o["base_reward"] * PRIORITY.get(o["priority"], 1.0), o["deadline_tick"], o["expire_tick"],
                max(1, o["deadline_tick"] - o["spawn_tick"]), 0.0 if o["priority"] == "STANDARD" else EARLY,
                o["decay_rate"] if o["perishable"] else 0.0, self.hub_no[o["hub_id"]], o["first_loaded_tick"],
                0, work * WORK_PRICE)
            if o["status"] == "AVAILABLE":
                self.visible.append(n)
        for z in state["recon_zones"]:
            n = self.zones.get(z["id"])
            if n is not None and self.info[n][1] > 0.0:
                self.visible.append(n)

    def read_drones(self, state):
        """drone = (class no, node, docked hub or -1, battery, max battery, max payload, cargo nodes, cargo kg)."""
        self.drones = {}
        self.order_ids = [d["id"] for d in state["drones"]]
        for d in state["drones"]:
            did = d["id"]
            if d["crashed"]:
                self.routes.pop(did, None)
                continue
            x, y = d["x"], d["y"]
            seen = self.last_pos.get(did)
            if seen is None or seen[0] != x or seen[1] != y:
                seen = (x, y, self.add_node(did, x, y, None))
                self.last_pos[did] = seen
                if did in self.detour:
                    self.hint[seen[2]] = self.detour.pop(did)
            dock = -1
            best = 24.99
            for h in range(self.nh):
                r = math.hypot(x - self.nx[h], y - self.ny[h])
                if r <= best:
                    best = r
                    dock = h
            cargo = tuple(self.node_of[o] for o in d["cargo"])
            for n in cargo:
                self.owner[n] = did
            self.drones[did] = (CLASS_ID[d["drone_class"]], seen[2], dock, d["battery"], d["max_battery"],
                                d["max_payload"], cargo, d["payload_weight"])

    # ------------------------------------------------------------------ route evaluation
    def charge_end(self, hub, t, ticks):
        """First tick after `ticks` powered charging ticks that start at t."""
        windows = [o for o in self.outages.values() if o[0] == hub and o[2] >= t]
        if not windows:
            return t + ticks
        while ticks > 0:
            if t > self.end:
                return t
            if not any(a <= t <= b for _, a, b in windows):
                ticks -= 1
            t += 1
        return t

    def value(self, n, t, loaded):
        f = self.info[n]
        if t > f[3]:
            return 0.0
        b = f[1]
        if f[6] > 0.0:
            b *= max(0.35, 1.0 - f[6] * (t - loaded))
        if t <= f[2]:
            return b * (ON_TIME + f[5] * (f[2] - t) / f[4])
        return b * LATE

    def score(self, did, route):
        """Plan value of a route or None when it breaks a rule. Result: (value, start charge ticks, final hub)."""
        key = (did, route)
        memo = self.memo
        if key in memo:
            return memo[key]
        self.work += 1
        self.broken = None
        memo[key] = res = self.evaluate(did, route)
        if res is None and self.broken is not None:
            i = self.broken
            if i + 1 < len(route):
                self.prefix[(did, route[:i + 1], route[i + 1][0])] = False
        return res

    def evaluate(self, did, route):
        c, node, dock, battery, full, cap, _, kg = self.drones[did]
        info = self.info
        leg = self.leg
        t = self.now
        end = self.end
        total = 0.0
        first_wait = 0
        final_hub = dock
        loaded_at = {}
        count = len(route)
        start = 0
        saved = self.prefix
        env = self.env
        seen_until = self.now + 19
        for i in range(count - 1, 0, -1):             # reuse the flight up to the last known hub stop
            old = saved.get((did, route[:i], route[i][0]))
            if old is not None:
                if old is False:
                    return None
                t, node, battery, kg, total, first_wait, final_hub, loaded_at = old
                if loaded_at:
                    loaded_at = dict(loaded_at)
                start = i
                break
        for i in range(start, count):
            self.broken = i
            hub, loads, drops = route[i]
            for n in loads:
                kg += info[n][0]
            if kg > cap + 1e-6:
                return None
            ahead = route[i + 1][0] if i + 1 < count else -2
            docked = hub >= 0
            reserve = RESERVE if docked else RESERVE_AIR
            wait = 0
            charged = 0
            for attempt in range(6):
                x = t + wait
                if loads:
                    if x >= end:
                        return None
                    for n in loads:
                        old = info[n][8]
                        loaded_at[n] = x if old is None else old
                    x += 1
                need = 0.0
                gain = 0.0
                at = node
                off = None                             # where the drone really stops: short of the node centre
                w = kg
                for n in drops:
                    step = leg(c, at, n, x)
                    if not step:
                        return None
                    x += step[0]
                    need += step[1] + step[2] * w
                    if off:
                        need += self.overshoot(c, off, at, n, w)
                    off = self.stop_point(at, n, c) if step[0] else None
                    f = info[n]
                    if f[7] < 0:                      # recon centre: no service tick
                        if x - 1 < f[9] or x - 1 > f[3] or x > end:
                            return None
                        gain += f[1]
                    else:
                        if x >= end:
                            return None
                        old = loaded_at.get(n)
                        if old is None:
                            old = f[8] if f[8] is not None else x
                        v = self.value(n, x, old)
                        if v <= 0.0 or (env[x][3] and self.in_zone(at, n, step[0], env[x][3])):
                            return None
                        gain += v + f[10]
                        need += 0.35
                        w -= f[0]
                        x += 1
                    at = n
                if ahead >= 0:
                    if at == node and hub == ahead:
                        step = (0, 0.0, 0.0)
                    else:
                        step = leg(c, at, ahead, x)
                    if not step:
                        return None
                    goal = ahead
                elif at == node and docked:
                    step = (0, 0.0, 0.0)
                    goal = hub
                else:
                    got = self.home(c, at, x)
                    if got is None:
                        return None
                    goal, step = got
                back = step[1] + step[2] * w
                if off:
                    back += self.overshoot(c, off, at, goal, w)
                if x + step[0] > end:                 # the run stops before landing
                    back *= max(0.0, (end - x) / step[0])
                need += back
                x += step[0]
                margin = reserve if x <= seen_until else reserve + RESERVE_BLIND * min(20, x - seen_until)
                short = need + margin - battery - 9.0 * charged
                if short <= 0.0:
                    break
                if not docked or need + margin > full:
                    return None
                charged += math.ceil(short / 9.0)
                wait = self.charge_end(hub, t, charged) - t
            else:
                return None
            if i == 0:
                first_wait = wait
            battery = min(full, battery + 9.0 * charged) - need
            total += gain - ENERGY_PRICE * need
            t = x
            node = goal
            kg = w
            final_hub = goal
            if ahead >= 0:
                saved[(did, route[:i + 1], ahead)] = (t, node, battery, kg, total, first_wait, final_hub, dict(loaded_at))
        fade = min(1.0, max(0.0, (end - t) / 30.0))
        price = self.tick_price[c]
        total -= price * (min(t, end) - self.now) + fade * price / 9.0 * (full - battery)
        return (total, first_wait, final_hub)

    def stop_point(self, a, n, c):
        """First point inside the radius of node n on the way from node a."""
        gx, gy = self.nx[a] - self.nx[n], self.ny[a] - self.ny[n]
        k = min(1.0, self.radius[n][c] / max(1.0, math.sqrt(gx * gx + gy * gy)))
        return self.nx[n] + gx * k, self.ny[n] + gy * k

    def overshoot(self, c, off, at, goal, w):
        """Extra battery when the next leg starts at the real stop point instead of the node centre."""
        gx, gy = self.nx[goal], self.ny[goal]
        extra = math.hypot(off[0] - gx, off[1] - gy) - math.hypot(self.nx[at] - gx, self.ny[at] - gy)
        cls = self.cls[c]
        return extra * (0.035 + (cls[3] + 0.12 * w) / cls[0]) if extra > 0.0 else 0.0

    def in_zone(self, a, n, moves, zones):
        """True when the service tick at order n, reached from node a, happens inside an active zone."""
        x, y = self.nx[a], self.ny[a]
        if moves:
            x, y = self.stop_point(a, n, 0)
        return any((x - z[0]) ** 2 + (y - z[1]) ** 2 <= z[2] for z in zones)

    # ------------------------------------------------------------------ route editing
    def sync_routes(self):
        """Make last tick's routes agree with what really happened."""
        ok = set(self.visible)
        for did, d in self.drones.items():
            dock, cargo = d[2], d[6]
            segs = list(self.routes.get(did) or ((-1, (), ()),))
            carried = set(cargo)
            out = []
            held = set(carried)
            for i, (hub, loads, drops) in enumerate(segs):
                loads = tuple(n for n in loads if n in ok and self.info[n][7] == hub)
                held.update(loads)
                drops = tuple(n for n in drops if n in held or (n in ok and self.info[n][7] < 0))
                if i == 0:
                    hub = dock
                out.append((hub, loads, drops))
            if out[0][0] < 0 and out[0][1]:
                out[0] = (-1, (), out[0][2])
            route = tidy(out)
            if self.score(did, route) is None:
                route = self.rebuild(did, route)
            self.routes[did] = route

    def rebuild(self, did, route):
        """Keep the longest feasible start of a broken route, otherwise start from a bare return flight."""
        dock = self.drones[did][2]
        for cut in range(len(route) - 1, 0, -1):
            if self.score(did, route[:cut]) is not None:
                return route[:cut]
        best = ((dock, (), ()),)
        for n in self.drones[did][6]:
            res = self.best_insert(did, best, n)
            if res:
                best = res[1]
        return best

    def candidates(self, did, route, n):
        """All places where order n can enter the route."""
        f = self.info[n]
        hub = f[7]
        out = []
        size = len(route)
        if hub < 0 or self.owner.get(n) == did:       # recon centre, or cargo already aboard
            for i in range(size):
                h, loads, drops = route[i]
                for p in range(len(drops) + 1):
                    out.append(route[:i] + ((h, loads, drops[:p] + (n,) + drops[p:]),) + route[i + 1:])
            if hub >= 0 and size < MAX_SEGMENTS:
                for h in range(self.nh):
                    if h != route[0][0]:
                        out.append(route[:1] + ((h, (), (n,)),) + route[1:])
            return out
        for i in range(size):
            h, loads, drops = route[i]
            if h == hub and len(drops) < MAX_DROPS:
                more = loads + (n,)
                for p in range(len(drops) + 1):
                    out.append(route[:i] + ((h, more, drops[:p] + (n,) + drops[p:]),) + route[i + 1:])
        if size < MAX_SEGMENTS:
            fresh = ((hub, (n,), (n,)),)
            for i in range(1, size + 1):
                out.append(route[:i] + fresh + route[i:])
        return out

    def best_insert(self, did, route, n):
        d = self.drones[did]
        kg = self.info[n][0]
        if kg > d[5] + 1e-6 and self.owner.get(n) != did:
            return None
        base = self.score(did, route)
        base = base[0] if base else -1e15
        best = None
        for r in self.candidates(did, route, n):
            s = self.score(did, r)
            if s is not None and (best is None or s[0] - base > best[0]):
                best = (s[0] - base, r)
        if best is None and self.info[n][7] >= 0 and self.owner.get(n) != did and len(route) <= MAX_SEGMENTS - 2:
            hub = self.info[n][7]                      # too far for one charge: stop at a hub on the way
            for h in range(self.nh):
                if h == hub:
                    continue
                if route[-1][0] == hub:
                    r = route[:-1] + ((hub, route[-1][1] + (n,), route[-1][2]), (h, (), (n,)))
                else:
                    r = route + ((hub, (n,), ()), (h, (), (n,)))
                s = self.score(did, r)
                if s is not None and (best is None or s[0] - base > best[0]):
                    best = (s[0] - base, r)
        return best

    def place(self, routes, pool):
        """Insert every order of the pool at its best position. Returns the orders left out."""
        left = []
        for n in pool:
            who = self.owner.get(n)
            best = None
            if not who and self.work > 2 * self.cap:   # out of budget: the order waits for the next tick
                left.append(n)
                continue
            for did in ((who,) if who else routes):
                res = self.best_insert(did, routes[did], n)
                if res and res[0] > 0.0 and (best is None or res[0] > best[0]):
                    best = (res[0], did, res[1])
            if best:
                routes[best[1]] = best[2]
            else:
                left.append(n)
        return left

    def plan_value(self, routes):
        total = 0.0
        for did, r in routes.items():
            s = self.score(did, r)
            total += s[0] if s else -1e9
        return total

    # ------------------------------------------------------------------ search
    def search(self):
        routes = self.routes
        used = set()
        for r in routes.values():
            for _, _, drops in r:
                used.update(drops)
        now = self.now
        waiting = []
        pool = []
        for n in self.visible:
            f = self.info[n]
            if n in used or (f[7] >= 0 and now + 1 + (math.hypot(self.nx[f[7]] - self.nx[n], self.ny[f[7]] - self.ny[n])
                                                      - DROP_R - DOCK_R) / 50.0 > f[3]):
                continue
            (waiting if now - self.refused.get(n, -99) < RETRY else pool).append(n)
        for d in self.drones.values():
            pool += [n for n in d[6] if n not in used]
        info = self.info
        pool.sort(key=lambda n: (-info[n][1], info[n][2], n))
        left = self.place(routes, pool)
        if self.work <= 2 * self.cap:
            for n in left:
                self.refused[n] = now
        left += waiting
        value = self.plan_value(routes)
        rng = self.rng
        nx, ny = self.nx, self.ny
        names = list(routes)
        stale = 0
        while self.work < self.cap and stale < STALE_CAP:
            planned = [n for r in routes.values() for _, _, drops in r for n in drops]
            every = planned + left
            if not every:
                break
            stale += 1
            self.work += 5                            # the bookkeeping of one try costs time too
            seed = every[rng.randrange(len(every))]
            if rng.random() < 0.7:
                sx, sy, sh = nx[seed], ny[seed], info[seed][7]
                near = sorted(every, key=lambda n: (
                    math.hypot(nx[n] - sx, ny[n] - sy) + (0.0 if info[n][7] == sh else 150.0) + 120.0 * rng.random(), n))
                gone = set(near[:rng.randrange(2, 7)])
            else:
                did = names[rng.randrange(len(names))]
                gone = {n for _, _, drops in routes[did] for n in drops}
                gone.add(seed)
            trial = {}
            for did, r in routes.items():
                trial[did] = strip(r, gone)
            broken = False
            for did, r in trial.items():
                if r is not routes[did] and self.score(did, r) is None:
                    broken = True
                    break
            if broken:
                continue
            pool = sorted(gone)
            if rng.random() < 0.5:
                pool.sort(key=lambda n: (-info[n][1], n))
            else:
                rng.shuffle(pool)
            rest = [n for n in left if n not in gone]
            missed = self.place(trial, pool)
            if rest and rng.random() < 0.3:
                rest = self.place(trial, rest)
            new = self.plan_value(trial)
            if new > value + 1.0:
                value = new
                for did in names:
                    routes[did] = trial[did]
                left = rest + missed
                stale = 0

    # ------------------------------------------------------------------ actions
    def emit(self):
        out = []
        for did in self.order_ids:
            if did in self.drones:
                out.append(self.action(did, self.routes[did]))
        self.share_pads(out)
        return out

    def share_pads(self, actions):
        """A drone that only tops up must not take the pad of one that charges for a waiting trip."""
        for h, name in enumerate(self.hubs):
            here = [a for a in actions if a["type"] == "CHARGE" and a["hub_id"] == name]
            extra = len(here) - self.pads[h]
            if extra > 0:
                spare = [a for a in here if a["debug_label"] == "top_up"]
                spare.sort(key=lambda a: -self.drones[a["drone_id"]][3] / self.drones[a["drone_id"]][4])
                for a in spare[:extra]:
                    del a["hub_id"]
                    a["type"] = "IDLE"
                    a["debug_label"] = "wait_for_pad"

    def action(self, did, route):
        c, node, dock, battery, full, _, cargo, kg = self.drones[did]
        plan = self.score(did, route)
        hub, loads, drops = route[0]
        ahead = route[1][0] if len(route) > 1 else -1
        if plan is None:
            return self.emergency(did)
        if dock >= 0:
            name = self.hubs[dock]
            if plan[1] > 0:
                return act("CHARGE", did, "charge_for_trip", hub_id=name)
            if loads:
                return act("LOAD", did, f"load_{len(loads)}", hub_id=name, order_ids=[self.names[n] for n in loads])
            if not drops and ahead < 0:
                if battery < full - 0.01:
                    return act("CHARGE", did, "top_up", hub_id=name)
                return act("IDLE", did, "ready")
        if drops:
            n = drops[0]
            x, y = self.nx[node], self.ny[node]
            gap = math.hypot(self.nx[n] - x, self.ny[n] - y)
            if self.info[n][7] >= 0 and gap <= 19.99 and (
                    gap <= self.radius[n][0] or not self.in_zone(node, n, 0, self.env[self.now][3]
                                                                 + self.env[min(self.end, self.now + 1)][3])):
                return act("DELIVER", did, f"drop_{self.names[n]}", order_id=self.names[n])
            then = drops[1] if len(drops) > 1 else (ahead if ahead >= 0 else plan[2])
            label = f"scan_{self.names[n]}" if self.info[n][7] < 0 else f"to_{self.names[n]}"
            return self.move(did, n, then, label)
        if ahead >= 0:
            then = route[1][2][0] if route[1][2] else ahead
            return self.move(did, ahead, then, f"fetch_{self.hubs[ahead]}")
        return self.move(did, plan[2], plan[2], f"dock_{self.hubs[plan[2]]}")

    def move(self, did, target, then, label):
        """One MOVE toward target. The last step leans toward the following stop inside the allowed radius."""
        c, node = self.drones[did][:2]
        spec = self.cls[c]
        x, y = self.nx[node], self.ny[node]
        tx, ty = self.nx[target], self.ny[target]
        r = self.radius[target][c]
        res = self.leg(c, node, target, self.now)
        if res and res[3]:
            label = "detour_" + label
            aim = res[3]
            if math.hypot(aim[0] - x, aim[1] - y) > 14.0:
                self.detour[did] = aim
                return self.command(did, x, y, aim[0], aim[1], spec, label)
        wx, wy, storms, zones = self.env[self.now]
        s = local_speed(x, y, spec[0], storms, zones)
        if target != then and math.hypot(tx - wx - x, ty - wy - y) <= s + r:
            d = math.hypot(self.nx[then] - tx, self.ny[then] - ty)
            if d > 1.0:
                k = min(r, d) / d
                far = (tx + (self.nx[then] - tx) * k, ty + (self.ny[then] - ty) * k)
                gx, gy = tx - wx - x, ty - wy - y
                g = math.hypot(gx, gy)
                near = (tx, ty) if g <= s else (x + wx + gx / g * s, y + wy + gy / g * s)
                lo, hi = 0.0, 1.0
                for _ in range(8):
                    mid = (lo + hi) / 2.0
                    px = near[0] + (far[0] - near[0]) * mid
                    py = near[1] + (far[1] - near[1]) * mid
                    if math.hypot(px - wx - x, py - wy - y) <= s:
                        lo = mid
                    else:
                        hi = mid
                px = near[0] + (far[0] - near[0]) * lo
                py = near[1] + (far[1] - near[1]) * lo
                bad = any(touches(x, y, px, py, q[0], q[1], q[2]) for q in zones + storms)
                bad = bad or any((px - q[0]) ** 2 + (py - q[1]) ** 2 <= q[2] for q in self.env[min(self.end, self.now + 1)][3])
                if not bad and 0.0 <= px - wx <= 1000.0 and 0.0 <= py - wy <= 1000.0 and 0 <= px <= 1000 and 0 <= py <= 1000:
                    return act("MOVE", did, label, x=px - wx, y=py - wy)
        return self.command(did, x, y, tx, ty, spec, label)

    def command(self, did, x, y, tx, ty, spec, label):
        wx, wy, storms, zones = self.env[self.now]
        s = local_speed(x, y, spec[0], storms, zones)
        gx, gy = tx - x, ty - y
        x2, y2 = step_to(x, y, gx, gy, gx * gx + gy * gy, s, wx, wy)
        return act("MOVE", did, label, x=x2, y=y2)

    def emergency(self, did):
        """No safe plan is known: go to the dock that leaves the most battery."""
        c, node, dock, battery, full, _, _, kg = self.drones[did]
        if dock >= 0:
            return act("CHARGE", did, "hold_safe", hub_id=self.hubs[dock])
        x, y = self.nx[node], self.ny[node]
        for z in self.env[self.now][3]:
            d = math.hypot(x - z[0], y - z[1])
            if d <= z[3]:                              # inside an active zone: leave by the nearest edge
                k = (z[3] + 3.0) / max(d, 0.001)
                ex, ey = z[0] + (x - z[0]) * k, z[1] + (y - z[1]) * k
                if 0.0 <= ex <= 1000.0 and 0.0 <= ey <= 1000.0:
                    return self.command(did, x, y, ex, ey, self.cls[c], "leave_zone")
        best = None
        for h in range(self.nh):
            res = self.leg(c, node, h, self.now)
            if res:
                key = (res[1] + res[2] * kg, h)
                if best is None or key < best:
                    best = key
        if best is None:
            h = min(range(self.nh), key=lambda q: math.hypot(self.nx[q] - x, self.ny[q] - y))
            spec = self.cls[c]
            trip = math.hypot(self.nx[h] - x, self.ny[h] - y)
            need = trip * 0.035 + (trip / (spec[0] - 8.0) + 2.0) * (spec[3] + 0.12 * kg + 6.0)
            soon = self.env[self.now][3] + self.env[min(self.end, self.now + 1)][3]
            if battery > need + RESERVE and not any(touches(x, y, x, y, z[0], z[1], z[2]) for z in soon):
                return act("IDLE", did, "hold_outside")   # wait for the zone to end
        else:
            h = best[1]
        gx, gy = x - self.nx[h], y - self.ny[h]
        d = math.hypot(gx, gy)
        if d <= self.cls[c][0] + DOCK_R:               # last hop: the dock edge is enough and costs less
            k = DOCK_R / max(d, DOCK_R)
            return self.command(did, x, y, self.nx[h] + gx * k, self.ny[h] + gy * k, self.cls[c], f"divert_{self.hubs[h]}")
        return self.move(did, h, h, f"divert_{self.hubs[h]}")


# ---------------------------------------------------------------------- shared helpers
def act(kind, did, label, **fields):
    fields["type"] = kind
    fields["drone_id"] = did
    fields["debug_label"] = label[:32]
    return fields


def alike(a, b):
    """Same weather for planning purposes."""
    if a is None or abs(a[0] - b[0]) > 1e-6 or abs(a[1] - b[1]) > 1e-6 or a[3] != b[3]:
        return False
    return all(abs(p[0] - q[0]) + abs(p[1] - q[1]) + abs(p[3] - q[3]) < 0.3 for p, q in zip(a[2], b[2]))


def local_speed(x, y, speed, storms, zones):
    for c in storms:
        if (x - c[0]) ** 2 + (y - c[1]) ** 2 <= c[2]:
            speed *= 0.55
            break
    for c in zones:
        if (x - c[0]) ** 2 + (y - c[1]) ** 2 <= c[2]:
            speed *= 0.5
            break
    return speed


def step_to(x, y, gx, gy, d2, s, wx, wy):
    """MOVE coordinates that fly straight to the target offset (gx, gy) with the wind compensated."""
    if d2 < 1e-9:
        return x, y
    px = gx - wx
    py = gy - wy
    q = math.sqrt(px * px + py * py)
    if q > s:
        m = math.sqrt(d2) / s                          # crab angle: straight ground track over m ticks
        for _ in range(2):
            px = gx - m * wx
            py = gy - m * wy
            q = math.sqrt(px * px + py * py)
            m = q / s
        if q < 1e-9:
            px, py, q = gx, gy, math.sqrt(d2)
        k = s / q
        px *= k
        py *= k
    cx = x + px
    cy = y + py
    return min(1000.0, max(0.0, cx)), min(1000.0, max(0.0, cy))


def tidy(segments):
    """Drop empty segments. The first one marks where the drone is, so it only goes when the next has the same hub."""
    out = [s for i, s in enumerate(segments) if i == 0 or s[1] or s[2]]
    if len(out) > 1 and not out[0][1] and not out[0][2] and out[1][0] == out[0][0]:
        out.pop(0)
    return tuple(out)


def strip(route, gone):
    """Route without the given orders. Returns the same object when nothing changed."""
    for _, _, drops in route:
        for n in drops:
            if n in gone:
                return tidy([(h, tuple(q for q in a if q not in gone), tuple(q for q in b if q not in gone))
                             for h, a, b in route])
    return route


def draft_fleet(config):
    budget = config["fleet_budget"]
    size = min(14, int(config["max_fleet_size"]))
    kinds = {"S": "SCOUT", "R": "RUNNER", "H": "HEAVY"}
    cost = {k: config["drone_specs"][v]["cost"] for k, v in kinds.items()}
    hubs = sorted(config["hubs"], key=lambda h: (-h["charge_pads"], h["id"]))
    draft = []
    i = 0
    while len(draft) < size:
        k = DRAFT_PATTERN[i % len(DRAFT_PATTERN)]
        if cost[k] > budget:
            k = min(cost, key=lambda q: (cost[q], q))
            if cost[k] > budget:
                break
        budget -= cost[k]
        draft.append({"drone_class": kinds[k], "home_hub": hubs[i % len(hubs)]["id"]})
        i += 1
    return draft or None


def safe_actions(state):
    """Planner-free fallback: finish a drop in range, otherwise fly to the nearest dock and charge."""
    orders = {o["id"]: o for o in state["orders"]}
    wx = DRIFT * state["wind"]["vx"]
    wy = DRIFT * state["wind"]["vy"]
    out = []
    for d in state["drones"]:
        if d["crashed"]:
            continue
        x, y = d["x"], d["y"]
        drop = next((o for o in d["cargo"] if o in orders
                     and math.hypot(orders[o]["x"] - x, orders[o]["y"] - y) <= 19.99), None)
        if drop is not None:
            out.append(act("DELIVER", d["id"], "safe_drop", order_id=drop))
            continue
        hub = min(state["hubs"], key=lambda h: (math.hypot(h["x"] - x, h["y"] - y), h["id"]))
        if math.hypot(hub["x"] - x, hub["y"] - y) <= 24.99:
            out.append(act("CHARGE", d["id"], "safe_dock", hub_id=hub["id"]))
        else:
            out.append(act("MOVE", d["id"], "safe_return",
                           x=min(1000.0, max(0.0, hub["x"] - wx)), y=min(1000.0, max(0.0, hub["y"] - wy))))
    return out
