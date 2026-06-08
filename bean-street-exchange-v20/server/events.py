"""
Seasonal Events — v15.3.

Two layers, surfaced as a single "active event":
  * Rotating events fire on a timer (config.EVENT_PERIOD) and run for
    config.EVENT_DURATION seconds, applying market demand multipliers, a flat
    sell bonus, and a volatility scalar.
  * Real-world events (keyed by today's month/day) override the rotating pick
    for the whole day.

The market tick calls `demand_mult(cid)`, `sell_bonus()` and `volatility()`.
The app exposes `snapshot()` over the API and spawns event missions per player
via `ensure_mission_for(player_id)`.
"""

import time
import random
from datetime import datetime

import config
import db

# Active event: {"ev": <event dict>, "kind": "rotating"|"realworld",
#                "started_at": float, "ends_at": float}
_active = None
_next_rotate_at = 0.0


def _today_realworld():
    now = datetime.now()
    return config.REAL_WORLD_EVENTS.get((now.month, now.day))


def _pick_rotating():
    return random.choice(config.ROTATING_EVENTS)


def _activate(ev, kind, duration):
    global _active
    now = time.time()
    _active = {
        "ev": ev,
        "kind": kind,
        "started_at": now,
        "ends_at": now + duration,
    }


def maybe_rotate():
    """Called each tick. Handles expiry, real-world overlay, and timed rotation."""
    global _active, _next_rotate_at
    now = time.time()

    # Real-world event takes priority and runs all day.
    rw = _today_realworld()
    if rw is not None:
        if not _active or _active["ev"]["id"] != rw["id"]:
            # Real-world events run for a long window (effectively the session).
            _activate(rw, "realworld", config.EVENT_DURATION * 6)
        return

    # Expire the current rotating event.
    if _active and now >= _active["ends_at"]:
        _active = None

    if _active is None:
        if _next_rotate_at == 0.0:
            _next_rotate_at = now + config.EVENT_PERIOD * random.uniform(0.25, 0.6)
        if now >= _next_rotate_at:
            _activate(_pick_rotating(), "rotating", config.EVENT_DURATION)
            _next_rotate_at = now + config.EVENT_PERIOD


def active():
    return _active


def demand_mult(cid):
    if not _active:
        return 1.0
    return _active["ev"].get("demand", {}).get(cid, 1.0)


def sell_bonus():
    if not _active:
        return 1.0
    return _active["ev"].get("sell_bonus", 1.0)


def volatility():
    if not _active:
        return 1.0
    return _active["ev"].get("volatility", 1.0)


def snapshot():
    if not _active:
        return {"active": False}
    ev = _active["ev"]
    now = time.time()
    return {
        "active": True,
        "id": ev["id"],
        "name": ev["name"],
        "emoji": ev.get("emoji", "✨"),
        "blurb": ev.get("blurb", ""),
        "kind": _active["kind"],
        "demand": ev.get("demand", {}),
        "sell_bonus": ev.get("sell_bonus", 1.0),
        "volatility": ev.get("volatility", 1.0),
        "seconds_left": round(max(0.0, _active["ends_at"] - now)),
        "duration": round(_active["ends_at"] - _active["started_at"]),
        "mission": ev.get("mission"),
    }


def ensure_mission_for(player_id):
    """Spawn (once) the active event's mission for this player, return its row."""
    if not _active:
        return None
    ev = _active["ev"]
    spec = ev.get("mission")
    if not spec:
        return None
    db.create_event_mission(
        player_id,
        ev["id"],
        spec["commodity"],
        spec["qty"],
        config.EVENT_MISSION_REWARD,
        ev["id"],  # badge id == event id
        _active["ends_at"],
    )
    return db.active_event_mission(player_id, ev["id"])
