"""
The Global Market — Layer 2.

A background thread re-prices every commodity each TICK_SECONDS using the
design-doc formula:

    new = old * (1 + (buys - sells) / total * SENSITIVITY)

layered with: mean reversion toward a *seasonally-adjusted* fair value, ambient
noise, a simulated crowd, macro news, and player-planted rumors. Each tick it
also settles due futures contracts and grades players' chat calls (reputation).
"""

import random
import threading
import time

import config
import db
import bots
import events

# Active price effects (news + rumors): commodity -> {"mult", "ticks_left"}
_active_news = {}
_thread = None
_stop = threading.Event()

# ----- Leaderboard season (SV3) ---------------------------------------------
SEASON_PERIOD = 1800       # 30 min real-time seasons
_season = {"id": 1, "started_at": 0.0, "podium": []}

def _ensure_season():
    if _season["started_at"] == 0.0:
        _season["started_at"] = time.time()

def _rollover_season_if_due():
    _ensure_season()
    if time.time() - _season["started_at"] < SEASON_PERIOD:
        return
    # snapshot top 3 from leaderboard as the season podium
    try:
        leaders = db.leaderboard(3)
        _season["podium"] = [{"name": l["name"], "net_worth": l["net_worth"]} for l in leaders]
    except Exception:
        _season["podium"] = []
    _season["id"] += 1
    _season["started_at"] = time.time()

def season_snapshot():
    _ensure_season()
    return {
        "id": _season["id"],
        "seconds_left": round(max(0.0, SEASON_PERIOD - (time.time() - _season["started_at"]))),
        "period": SEASON_PERIOD,
        "podium": _season["podium"],
    }



# ----- Seasons / time of day ------------------------------------------------

def current_phase():
    """Return (phase_dict, progress 0..1, seconds_left) from the wall clock."""
    span = config.DAY_LENGTH_SECONDS
    n = len(config.PHASES)
    seg = span / n
    t = time.time() % span
    idx = int(t // seg)
    if idx >= n:
        idx = n - 1
    into = t - idx * seg
    return config.PHASES[idx], into / seg, seg - into


def _season_demand(cid):
    phase, _, _ = current_phase()
    return phase.get("demand", {}).get(cid, 1.0)


# ----- News + rumors --------------------------------------------------------

def _maybe_fire_news():
    if _active_news:
        return
    if random.random() > config.NEWS_CHANCE:
        return
    ev = random.choice(config.NEWS_EVENTS)
    _active_news[ev["commodity"]] = {"mult": ev["multiplier"], "ticks_left": ev["duration"]}
    db.post_news(ev["headline"], ev["commodity"])


def apply_effect(cid, mult, ticks):
    """Public hook so the rumor endpoint can inject a temporary price effect."""
    _active_news[cid] = {"mult": mult, "ticks_left": ticks}


def _news_target_mult(cid):
    """Return the active event's fair-value multiplier for a commodity, aging the
    effect by one tick. Unlike a per-tick price multiply, this shifts the price
    *target* so the move is dramatic but bounded (no runaway compounding)."""
    eff = _active_news.get(cid)
    if not eff:
        return 1.0
    eff["ticks_left"] -= 1
    if eff["ticks_left"] <= 0:
        del _active_news[cid]
    return eff["mult"]


# While a news/rumor event is active, price pulls toward its shifted target this
# fast (vs the gentle MEAN_REVERSION normally), so shocks land within ~2 ticks.
NEWS_PULL = 0.5


def active_news_snapshot():
    return {cid: dict(v) for cid, v in _active_news.items()}


# ----- Ambient crowd --------------------------------------------------------

def _ambient(agg):
    if config.AMBIENT_CROWD <= 0:
        return
    for com in config.COMMODITIES:
        cid = com["id"]
        agg.setdefault(cid, {"buy": 0.0, "sell": 0.0})
        bias = random.uniform(-0.5, 0.5)
        crowd = config.AMBIENT_CROWD * random.uniform(0.5, 1.5)
        agg[cid]["buy"] += crowd * (0.5 + bias * 0.5)
        agg[cid]["sell"] += crowd * (0.5 - bias * 0.5)


# ----- Settlement: futures + reputation -------------------------------------

def _settle_futures(tick, prices):
    for f in db.due_futures(tick):
        payout = f["locked_price"] * f["qty"]
        db.add_cash(f["player_id"], payout)
        db.settle_future(f["id"])
        # The delivered goods hit the market as sell pressure.
        db.record_pending(f["commodity"], "sell", f["qty"] * 0.3)


def _grade_calls(tick, prices):
    for call in db.due_calls(tick):
        cid = call["commodity"]
        now_price = prices.get(cid)
        if now_price is None:
            db.resolve_call(call["id"], "void")
            continue
        p0 = call["price_at_call"]
        moved = (now_price - p0) / p0 if p0 else 0
        hit = (call["direction"] == "bull" and moved > 0.01) or \
              (call["direction"] == "bear" and moved < -0.01)
        rep = db.get_rep(call["player_id"], config.REP_START)
        if hit:
            rep["score"] += config.REP_HIT
            rep["hits"] += 1
        else:
            rep["score"] -= config.REP_MISS
            rep["misses"] += 1
        db.set_rep(call["player_id"], rep["score"], rep["hits"], rep["misses"])
        db.resolve_call(call["id"], "hit" if hit else "miss")


# ----- The tick -------------------------------------------------------------

def tick():
    """Run one market re-pricing pass. Safe to call manually (used in tests)."""
    t = db.incr_tick()
    _maybe_fire_news()
    _rollover_season_if_due()
    try:
        events.maybe_rotate()
        db.expire_event_missions(time.time())
    except Exception as e:
        print("[market] events error:", e)
    evt_vol = events.volatility()

    prices = {p["id"]: p["price"] for p in db.get_prices()}
    history = {cid: [h["price"] for h in db.price_history(cid, 8)] for cid in prices}

    # AI traders act first so their orders feed this tick's price formula.
    try:
        bots.step(prices, history, _active_news)
    except Exception as e:
        print("[market] bot step error:", e)

    agg = db.drain_pending()
    _ambient(agg)

    new_prices = {}
    for com in config.COMMODITIES:
        cid = com["id"]
        nm = _news_target_mult(cid)               # ages event; 1.0 if none
        em = events.demand_mult(cid)              # seasonal-event demand shift
        base = com["base_price"] * _season_demand(cid) * nm * em  # shifted fair value
        price = prices.get(cid, com["base_price"])

        flow = agg.get(cid, {"buy": 0.0, "sell": 0.0})
        buys, sells = flow["buy"], flow["sell"]
        total = buys + sells
        if total > 0:
            pressure = (buys - sells) / total
            price *= 1 + pressure * config.SENSITIVITY

        # Pull toward fair value: fast while an event is active, gentle otherwise.
        pull = NEWS_PULL if nm != 1.0 else config.MEAN_REVERSION
        price += (base - price) * pull
        noise = config.NOISE * evt_vol           # events can amplify volatility
        price *= 1 + random.uniform(-noise, noise)

        floor = com["base_price"] * config.MIN_PRICE_RATIO
        ceil = com["base_price"] * config.MAX_PRICE_RATIO
        price = max(floor, min(ceil, price))
        price = round(price, 4)
        new_prices[cid] = price
        db.set_price(cid, price)

    try:
        bots.revalue(new_prices)
    except Exception as e:
        print("[market] bot revalue error:", e)

    _settle_futures(t, new_prices)
    _grade_calls(t, new_prices)


def _loop():
    while not _stop.is_set():
        if _stop.wait(config.TICK_SECONDS):
            break
        try:
            tick()
        except Exception as e:
            print("[market] tick error:", e)


def start():
    global _thread
    if _thread and _thread.is_alive():
        return
    _stop.clear()
    _thread = threading.Thread(target=_loop, name="market-engine", daemon=True)
    _thread.start()
    print(f"[market] engine started, ticking every {config.TICK_SECONDS}s")


def stop():
    _stop.set()
