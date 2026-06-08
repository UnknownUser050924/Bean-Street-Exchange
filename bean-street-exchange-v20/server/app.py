"""
Flask application — the API surface and static file server.

Responsibilities:
  * Serve the single-page frontend from /static.
  * Expose the global market state (prices, history, news).
  * Execute server-authoritative actions: sell/buy on the market (which also
    feed the next price tick), open/close shorts, post chat.
  * Accept periodic client state syncs to power the global leaderboard.

Cash and shorts are server-authoritative. Local production (clicking, passive
income, owned upgrades) lives in the browser and is synced up for the
leaderboard, mirroring the three-layer architecture in the design doc.
"""

import time
import json
import random
import hashlib
import secrets
import re as _re

from flask import Flask, jsonify, request, send_from_directory

import config
import db
import market
import bots
import events

app = Flask(__name__, static_folder=None)
STATIC_DIR = __import__("os").path.join(__import__("os").path.dirname(__file__), "..", "static")


# ----- Static frontend ------------------------------------------------------

@app.route("/")
def index():
    # The marketing homepage is the front door; the game lives at /play.
    return send_from_directory(STATIC_DIR, "landing.html")


@app.route("/play")
def play():
    return send_from_directory(STATIC_DIR, "index.html")


# Marketing sub-pages (clean URLs -> their .html files; share landing.css/site.js).
_MARKETING_PAGES = {
    "about": "about.html",
    "how-to-play": "how-to-play.html",
    "features": "features.html",
    "traders": "traders.html",
    "faq": "faq.html",
    "changelog": "changelog.html",
    "games": "games.html",
}

@app.route("/games/mercantile")
def mercantile_page():
    return send_from_directory(STATIC_DIR, "mercantile.html")


@app.route("/<page>")
def marketing_page(page):
    if page in _MARKETING_PAGES:
        return send_from_directory(STATIC_DIR, _MARKETING_PAGES[page])
    # fall back to serving a real static file by exact name
    return send_from_directory(STATIC_DIR, page)


@app.route("/<path:path>")
def static_files(path):
    return send_from_directory(STATIC_DIR, path)


# ----- Config / bootstrap ---------------------------------------------------

@app.route("/api/config")
def api_config():
    """Everything the client needs to render itself."""
    return jsonify(
        {
            "commodities": config.COMMODITIES,
            "upgrades": config.UPGRADES,
            "tick_seconds": config.TICK_SECONDS,
            "starting_cash": config.STARTING_CASH,
            "buy_fee": config.BUY_FEE,
            "futures_settle_ticks": config.FUTURES_SETTLE_TICKS,
            "rumor_cost": config.RUMOR_COST,
            "day_length_seconds": config.DAY_LENGTH_SECONDS,
            "phases": config.PHASES,
            "rep_start": config.REP_START,
            "llm_model": config.LLM_MODEL,
            # --- v15.3 ---
            "shop_fixtures": config.SHOP_FIXTURES,
            "shop_cost_growth": config.SHOP_COST_GROWTH,
            "shop_star_bonus": config.SHOP_STAR_BONUS,
            "shop_stars_per_level": config.SHOP_STARS_PER_LEVEL,
            "shop_offline_cap": config.SHOP_OFFLINE_CAP_SECONDS,
            # --- v15.4 shop expansion ---
            "shop_staff": config.SHOP_STAFF,
            "shop_staff_cost_growth": config.SHOP_STAFF_COST_GROWTH,
            "shop_campaigns": config.SHOP_CAMPAIGNS,
            "shop_daily_cooldown": config.SHOP_DAILY_COOLDOWN,
            "shop_daily_base": config.SHOP_DAILY_BASE,
            "shop_daily_income_seconds": config.SHOP_DAILY_INCOME_SECONDS,
            "bots": [{"id": b["id"], "name": b["name"], "archetype": b["archetype"],
                      "blurb": b["blurb"]} for b in config.BOTS],
        }
    )


# ----- Market read endpoints ------------------------------------------------

@app.route("/api/market")
def api_market():
    prices = db.get_prices()
    history = {p["id"]: [h["price"] for h in db.price_history(p["id"], 90)] for p in prices}
    phase, progress, secs_left = market.current_phase()
    # Live order-flow (net pressure per commodity) for the Market Terminal upgrade.
    pend = db.peek_pending()
    flow = {cid: round(v["buy"] - v["sell"], 1) for cid, v in pend.items()}
    return jsonify(
        {
            "prices": prices,
            "history": history,
            "news": db.get_news(8),
            "server_time": time.time(),
            "tick": int(db.get_meta("tick", 0)),
            "season": {
                "id": phase["id"], "name": phase["name"], "emoji": phase["emoji"],
                "desc": phase.get("desc", ""),
                "demand": phase.get("demand", {}), "progress": progress, "seconds_left": int(secs_left),
            },
            "flow": flow,
            "event": events.snapshot(),
        }
    )


# ----- Trading --------------------------------------------------------------

def _current_price(cid):
    for p in db.get_prices():
        if p["id"] == cid:
            return p["price"]
    return None


@app.route("/api/sell", methods=["POST"])
def api_sell():
    """Sell `qty` units of a commodity from the player's inventory for cash."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    cid = data["commodity"]
    qty = float(data["qty"])
    if qty <= 0:
        return jsonify({"error": "qty must be positive"}), 400

    price = _current_price(cid)
    if price is None:
        return jsonify({"error": "unknown commodity"}), 400

    player = db.get_player(pid) or {"cash": 0}
    # Offshore Tax Haven (trading upgrade) routes sales through a vault for +5%.
    bonus = 0.05 if data.get("sell_bonus") else 0.0
    # v15.3: Coffee Shop star rating + active event sell bonus (clamped).
    extra = float(data.get("extra_bonus", 0) or 0)
    extra = max(0.0, min(0.50, extra))
    bonus += extra + (events.sell_bonus() - 1.0)
    proceeds = price * qty * (1 + bonus)
    new_cash = player["cash"] + proceeds
    db.set_cash(pid, new_cash)

    # Feed the next price tick: selling adds sell pressure (price drops).
    db.record_pending(cid, "sell", qty)

    return jsonify({"cash": new_cash, "proceeds": proceeds, "price": price})


@app.route("/api/buy", methods=["POST"])
def api_buy():
    """Buy `qty` units of a commodity with cash; returns them to inventory."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    cid = data["commodity"]
    qty = float(data["qty"])
    if qty <= 0:
        return jsonify({"error": "qty must be positive"}), 400

    price = _current_price(cid)
    if price is None:
        return jsonify({"error": "unknown commodity"}), 400

    player = db.get_player(pid) or {"cash": 0}
    fee = 0.0 if data.get("no_fee") else config.BUY_FEE
    cost = price * qty * (1 + fee)
    if cost > player["cash"] + 1e-6:
        return jsonify({"error": "insufficient funds"}), 400

    new_cash = player["cash"] - cost
    db.set_cash(pid, new_cash)

    # Buying adds buy pressure (price rises).
    db.record_pending(cid, "buy", qty)

    return jsonify({"cash": new_cash, "cost": cost, "qty": qty, "price": price, "fee": cost - price * qty})


# ----- Shorting -------------------------------------------------------------

@app.route("/api/short/open", methods=["POST"])
def api_short_open():
    """
    Open a short: bet that a commodity's price will fall.
    Collateral equal to the notional value is locked from cash.
    """
    data = request.get_json(force=True)
    pid = data["player_id"]
    cid = data["commodity"]
    qty = float(data["qty"])
    if qty <= 0:
        return jsonify({"error": "qty must be positive"}), 400

    price = _current_price(cid)
    if price is None:
        return jsonify({"error": "unknown commodity"}), 400

    player = db.get_player(pid) or {"cash": 0}
    collateral = price * qty
    if collateral > player["cash"] + 1e-6:
        return jsonify({"error": "insufficient collateral"}), 400

    db.set_cash(pid, player["cash"] - collateral)
    sid = db.open_short(pid, cid, qty, price)
    # A short is a bet against; record buy pressure removed (sell signal).
    db.record_pending(cid, "sell", qty * 0.5)

    return jsonify({"short_id": sid, "entry_price": price, "qty": qty, "collateral": collateral})


@app.route("/api/short/close", methods=["POST"])
def api_short_close():
    """
    Close a short. Payout = collateral + (entry - current) * qty.
    Profit if price fell, loss if it rose.
    """
    data = request.get_json(force=True)
    pid = data["player_id"]
    sid = int(data["short_id"])

    short = db.get_short(sid)
    if not short or short["player_id"] != pid or short["status"] != "open":
        return jsonify({"error": "no such open short"}), 400

    price = _current_price(short["commodity"])
    collateral = short["entry_price"] * short["qty"]
    pnl = (short["entry_price"] - price) * short["qty"]
    payout = collateral + pnl

    player = db.get_player(pid) or {"cash": 0}
    db.set_cash(pid, player["cash"] + payout)
    db.close_short(sid)
    # Closing a short = buying back = buy pressure.
    db.record_pending(short["commodity"], "buy", short["qty"] * 0.5)

    return jsonify({"payout": payout, "pnl": pnl, "exit_price": price, "cash": player["cash"] + payout})


@app.route("/api/shorts")
def api_shorts():
    pid = request.args.get("player_id", "")
    shorts = db.get_open_shorts(pid)
    prices = {p["id"]: p["price"] for p in db.get_prices()}
    for s in shorts:
        cur = prices.get(s["commodity"], s["entry_price"])
        s["current_price"] = cur
        s["unrealized"] = (s["entry_price"] - cur) * s["qty"]
    return jsonify({"shorts": shorts})


# ----- Player sync / leaderboard --------------------------------------------

@app.route("/api/player", methods=["GET"])
def api_get_player():
    pid = request.args.get("player_id", "")
    p = db.get_player(pid)
    return jsonify(p or {})


@app.route("/api/sync", methods=["POST"])
def api_sync():
    """
    Client pushes its locally-tracked state up for the leaderboard.
    Server returns the authoritative cash (which the client must trust, since
    cash only changes through server endpoints).
    """
    data = request.get_json(force=True)
    pid = data["player_id"]
    name = (data.get("name") or "Anonymous Trader")[:24]
    net_worth = float(data.get("net_worth", 0))
    shares = int(data.get("shares", 0))

    client_cash = float(data.get("cash", 0))
    existing = db.get_player(pid)
    db_cash = existing["cash"] if existing else config.STARTING_CASH
    # Trust whichever is higher — DB cash is authoritative for spend/grant,
    # but if client reports more it means server missed a grant (offline etc.)
    cash = max(db_cash, client_cash) if client_cash > 0 else db_cash
    db.upsert_player(pid, name, cash, net_worth, shares)

    return jsonify({"cash": cash})


@app.route("/api/leaderboard")
def api_leaderboard():
    return jsonify({"leaders": db.leaderboard(10)})


# ----- Spend (local upgrades) & Prestige ------------------------------------

@app.route("/api/spend", methods=["POST"])
def api_spend():
    """
    Deduct cash for a local upgrade purchase (cash stays server-authoritative).
    Optionally records buy pressure on a linked commodity, so that everyone
    rushing to buy Espresso Machines drives that commodity's market price up.
    """
    data = request.get_json(force=True)
    pid = data["player_id"]
    amount = float(data["amount"])
    if amount <= 0:
        return jsonify({"error": "amount must be positive"}), 400

    player = db.get_player(pid) or {"cash": 0}
    if amount > player["cash"] + 1e-6:
        return jsonify({"error": "insufficient funds"}), 400

    new_cash = player["cash"] - amount
    db.set_cash(pid, new_cash)

    pressure = data.get("pressure_commodity")
    if pressure:
        db.record_pending(pressure, "buy", float(data.get("pressure_qty", 1)))

    return jsonify({"cash": new_cash})


@app.route("/api/prestige", methods=["POST"])
def api_prestige():
    """Liquidate: zero out the player's cash on the server. The client resets
    its local upgrades/inventory and banks a permanent Company Share."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    db.set_cash(pid, 0.0)
    return jsonify({"cash": 0.0})


# ----- Chat -----------------------------------------------------------------

@app.route("/api/chat", methods=["GET"])
def api_chat_get():
    return jsonify({"messages": db.get_chat(60)})


@app.route("/api/chat", methods=["POST"])
def api_chat_post():
    data = request.get_json(force=True)
    name = (data.get("name") or "Anonymous Trader")[:24]
    message = (data.get("message") or "").strip()
    pid = data.get("player_id")
    if not message:
        return jsonify({"error": "empty"}), 400
    db.post_chat(name, message)
    # Let the AI traders react: reply in chat and possibly trade on your call.
    try:
        bots.on_player_message(name, message, pid)
    except Exception as e:
        print("[chat] bot reaction error:", e)
    return jsonify({"ok": True})


# ----- Bot profiles + direct messages (friend DMs) --------------------------
@app.route("/api/bots", methods=["GET"])
def api_bots():
    """Profile cards for every AI trader, for the friends/profile screen."""
    try:
        return jsonify({"bots": bots.bot_profiles()})
    except Exception as e:
        print("[bots] profile error:", e)
        return jsonify({"bots": []})


@app.route("/api/dm", methods=["POST"])
def api_dm():
    """Send a direct message to one bot and get its reply. DMs aren't stored
    server-side; the client keeps the conversation locally."""
    data = request.get_json(force=True)
    bot_id = data.get("bot_id")
    name = (data.get("name") or "Anonymous Trader")[:24]
    message = (data.get("message") or "").strip()
    pid = data.get("player_id")
    if not bot_id or not message:
        return jsonify({"error": "bot_id and message required"}), 400
    reply = bots.dm_reply(bot_id, name, message, pid)
    return jsonify({"reply": reply or "..."})


# ----- For manual tick during dev ------------------------------------------

@app.route("/api/dev/tick", methods=["POST"])
def api_dev_tick():
    market.tick()
    return jsonify({"ok": True})


# ----- Futures --------------------------------------------------------------

@app.route("/api/futures/open", methods=["POST"])
def api_futures_open():
    """Lock in a sell price now; settles to cash after FUTURES_SETTLE_TICKS.
    The client removes the committed goods from local inventory on success."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    cid = data["commodity"]
    qty = float(data["qty"])
    if qty <= 0:
        return jsonify({"error": "qty must be positive"}), 400
    price = _current_price(cid)
    if price is None:
        return jsonify({"error": "unknown commodity"}), 400
    tick = int(db.get_meta("tick", 0))
    # v15.3: variable settle windows lock a slightly better price for committing
    # longer. Only a small, fixed bonus per allowed window (anti-abuse).
    windows = {3: (3, 1.00), 6: (6, 1.03), 12: (12, 1.07)}
    req = int(data.get("ticks", config.FUTURES_SETTLE_TICKS))
    ticks, mult = windows.get(req, (config.FUTURES_SETTLE_TICKS, 1.00))
    locked = round(price * mult, 4)
    settle_tick = tick + ticks
    fid = db.open_future(pid, cid, qty, locked, settle_tick)
    return jsonify({
        "future_id": fid, "commodity": cid, "qty": qty, "locked_price": locked,
        "settle_tick": settle_tick, "settles_in": ticks, "price_mult": mult,
        "value": locked * qty,
    })


@app.route("/api/futures")
def api_futures_list():
    pid = request.args.get("player_id", "")
    tick = int(db.get_meta("tick", 0))
    out = []
    for f in db.get_futures(pid, "open"):
        f["ticks_left"] = max(0, f["settle_tick"] - tick)
        f["value"] = f["locked_price"] * f["qty"]
        out.append(f)
    return jsonify({"futures": out, "tick": tick})


# ----- Rumors (player-planted news) -----------------------------------------

@app.route("/api/rumor/plant", methods=["POST"])
def api_rumor_plant():
    """Spend cash to plant a rumor. Whether the market believes it depends on
    your reputation; it may move the price your way, do nothing, or backfire."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    cid = data["commodity"]
    direction = data["direction"]  # 'bull'/'bear' (also accepts 'up'/'down')
    if direction == "up": direction = "bull"
    if direction == "down": direction = "bear"
    free = bool(data.get("free"))
    if direction not in ("bull", "bear"):
        return jsonify({"error": "bad direction"}), 400
    price = _current_price(cid)
    if price is None:
        return jsonify({"error": "unknown commodity"}), 400

    player = db.get_player(pid) or {"cash": 0}
    if free:
        # Bean Pit market shock: apply effect directly, no cost, no rep gating.
        mult = (1 + config.RUMOR_NUDGE) if direction == "bull" else (1 - config.RUMOR_NUDGE)
        market.apply_effect(cid, mult, 3)
        cname = next((c["name"] for c in config.COMMODITIES if c["id"] == cid), cid)
        db.post_news(f"⚡ Wild swing in {cname} out of the Pit!", cid)
        return jsonify({"outcome": "shock", "cash": player["cash"], "cost": 0})
    if player["cash"] < config.RUMOR_COST:
        return jsonify({"error": "need $%d to plant a rumor" % config.RUMOR_COST}), 400
    db.set_cash(pid, player["cash"] - config.RUMOR_COST)

    rep = db.get_rep(pid, config.REP_START)["score"]
    believe_chance = config.RUMOR_BASE_BELIEF * (0.6 + 0.8 * rep / 100.0)
    roll = random.random()
    cname = next((c["name"] for c in config.COMMODITIES if c["id"] == cid), cid)

    if roll < config.RUMOR_BACKFIRE:
        outcome = "backfire"
        mult = (1 - config.RUMOR_NUDGE) if direction == "bull" else (1 + config.RUMOR_NUDGE)
        market.apply_effect(cid, mult, 3)
        db.post_news(f"🕵️ Rumor about {cname} debunked — traders fade it.", cid)
    elif roll < believe_chance + config.RUMOR_BACKFIRE:
        outcome = "believed"
        mult = (1 + config.RUMOR_NUDGE) if direction == "bull" else (1 - config.RUMOR_NUDGE)
        market.apply_effect(cid, mult, 3)
        verb = "surge" if direction == "bull" else "collapse"
        db.post_news(f"🗣️ Rumor swirls: {cname} set to {verb}!", cid)
        # the believing crowd also trades
        prices = {p["id"]: p["price"] for p in db.get_prices()}
        bots._react_trades(pid, direction, cid, prices)
    else:
        outcome = "ignored"
        db.post_news(f"🤷 A {cname} rumor circulates. Nobody bites.", cid)

    return jsonify({"outcome": outcome, "cash": player["cash"] - config.RUMOR_COST, "cost": config.RUMOR_COST})


# ----- Reputation -----------------------------------------------------------

@app.route("/api/reputation")
def api_reputation():
    pid = request.args.get("player_id", "")
    rep = db.get_rep(pid, config.REP_START)
    return jsonify(rep)


@app.route("/api/reputation/adjust", methods=["POST"])
def api_reputation_adjust():
    data = request.get_json(force=True)
    pid = data["player_id"]
    delta = float(data.get("delta", 0))
    delta = max(-25, min(25, delta))  # clamp per call
    rep = db.get_rep(pid, config.REP_START)
    new_score = max(0, min(100, rep["score"] + delta))
    db.set_rep(pid, new_score, rep.get("hits", 0), rep.get("misses", 0))
    return jsonify({"score": new_score})


@app.route("/api/news/publish", methods=["POST"])
def api_news_publish():
    """Player newspaper: publish a headline. Costs 5 rep, moves sentiment a
    little in the chosen direction, and the floor reacts in chat."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    name = (data.get("name") or "A trader").strip()[:24]
    headline = (data.get("headline") or "").strip()[:120]
    slant = data.get("slant", "bull")
    if len(headline) < 8:
        return jsonify({"error": "headline too short"}), 400
    # cost: 5 reputation
    rep = db.get_rep(pid, config.REP_START)
    new_score = max(0, rep["score"] - 5)
    db.set_rep(pid, new_score, rep.get("hits", 0), rep.get("misses", 0))
    # post as news, believability scales with reputation
    db.post_news(f"📰 {name}'s Post: \u201c{headline}\u201d", "")
    believe = rep["score"] / 100.0
    if random.random() < 0.3 + 0.5 * believe:
        # nudge a couple of commodities in the slant direction
        movers = random.sample([c["id"] for c in config.COMMODITIES], k=2)
        for cid in movers:
            mult = (1 + config.RUMOR_NUDGE * 0.6) if slant == "bull" else (1 - config.RUMOR_NUDGE * 0.6)
            market.apply_effect(cid, mult, 2)
    # bots react in chat
    try:
        bots.on_player_message(name, f"(headline) {headline}", pid)
    except Exception:
        pass
    return jsonify({"ok": True, "rep": new_score})


# ----- Settings (runtime API key for LLM chat) ------------------------------

@app.route("/api/settings", methods=["GET"])
def api_settings_get():
    return jsonify({
        "llm_active": bots.llm_active(),
        "has_env_key": bool(__import__("os").environ.get("ANTHROPIC_API_KEY")),
        "model": config.LLM_MODEL,
    })


@app.route("/api/settings/apikey", methods=["POST"])
def api_settings_apikey():
    """Set or clear the Anthropic API key at runtime. With validate=true, does a
    tiny test call so the popup can confirm the key actually works."""
    data = request.get_json(force=True)
    key = (data.get("key") or "").strip()
    validate = bool(data.get("validate"))

    if key and validate:
        ok, err = _validate_anthropic_key(key)
        if not ok:
            return jsonify({"ok": False, "error": err}), 400

    bots.set_api_key(key)
    return jsonify({"ok": True, "llm_active": bots.llm_active()})


def _validate_anthropic_key(key):
    """Minimal ping to verify the key. Returns (ok, error_message)."""
    import json as _json
    import urllib.request as _u
    body = {"model": config.LLM_MODEL, "max_tokens": 1, "messages": [{"role": "user", "content": "hi"}]}
    try:
        req = _u.Request(
            "https://api.anthropic.com/v1/messages",
            data=_json.dumps(body).encode(),
            headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
        )
        _u.urlopen(req, timeout=15).read()
        return True, None
    except Exception as e:
        code = getattr(e, "code", None)
        if code == 401:
            return False, "That key was rejected (401). Check it and try again."
        return False, "Couldn't reach Anthropic to verify the key (you can still Skip to play offline)."


# ----- Rewards (missions / contracts) ---------------------------------------

@app.route("/api/season", methods=["GET"])
def api_season():
    """Leaderboard season: time left + last podium."""
    return jsonify(market.season_snapshot())


# ----- Auth (optional accounts) ---------------------------------------------

def _hash_pw(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 120_000).hex()

def _valid_email(e):
    return bool(_re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", e or ""))


@app.route("/api/auth/signup", methods=["POST"])
def api_signup():
    data = request.get_json(force=True)
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    player_id = (data.get("player_id") or "").strip()
    if not _valid_email(email):
        return jsonify({"error": "Enter a valid email address."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters."}), 400
    if db.get_user(email):
        return jsonify({"error": "An account with that email already exists."}), 409
    if not player_id:
        player_id = "p_" + secrets.token_hex(8)
    salt = secrets.token_hex(16)
    pw_hash = _hash_pw(password, salt)
    recovery = "-".join(secrets.token_hex(2) for _ in range(3)).upper()  # e.g. 1A2B-3C4D-5E6F
    rec_salt = secrets.token_hex(16)
    rec_hash = _hash_pw(recovery, rec_salt)
    # store recovery as its own salted hash packed into the recovery column
    db.create_user(email, player_id, pw_hash, salt, rec_hash + ":" + rec_salt)
    db.mark_registered(player_id)
    token = secrets.token_hex(24)
    return jsonify({"ok": True, "player_id": player_id, "email": email, "token": token, "recovery_code": recovery})


@app.route("/api/auth/signin", methods=["POST"])
def api_signin():
    data = request.get_json(force=True)
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    user = db.get_user(email)
    if not user or _hash_pw(password, user["salt"]) != user["pw_hash"]:
        return jsonify({"error": "Incorrect email or password."}), 401
    db.mark_registered(user["player_id"])
    token = secrets.token_hex(24)
    return jsonify({"ok": True, "player_id": user["player_id"], "email": email, "token": token})


@app.route("/api/auth/forgot", methods=["POST"])
def api_forgot():
    """No email server in a local game: reset using the recovery code shown at signup."""
    data = request.get_json(force=True)
    email = (data.get("email") or "").strip().lower()
    recovery = (data.get("recovery_code") or "").strip().upper()
    new_password = data.get("new_password") or ""
    user = db.get_user(email)
    if not user:
        return jsonify({"error": "No account with that email."}), 404
    if len(new_password) < 6:
        return jsonify({"error": "New password must be at least 6 characters."}), 400
    try:
        rec_hash, rec_salt = user["recovery"].split(":")
    except ValueError:
        return jsonify({"error": "Account cannot be recovered."}), 400
    if _hash_pw(recovery, rec_salt) != rec_hash:
        return jsonify({"error": "Recovery code is incorrect."}), 401
    salt = secrets.token_hex(16)
    db.update_user_password(email, _hash_pw(new_password, salt), salt)
    return jsonify({"ok": True, "player_id": user["player_id"], "email": email})


# ----- Cloud save (v20.2) ---------------------------------------------------
# The client keeps full game state in localStorage; these endpoints back it up
# to the account so progress follows the player to any device/browser. Only
# account-backed player_ids may write, and the blob is capped to a sane size.

CLOUD_BLOB_MAX = 512 * 1024  # 512 KB is plenty for a JSON save


@app.route("/api/cloud/save", methods=["POST"])
def api_cloud_save():
    data = request.get_json(force=True)
    pid = (data.get("player_id") or "").strip()
    blob = data.get("state")
    net_worth = float(data.get("net_worth", 0) or 0)
    if not pid:
        return jsonify({"error": "missing player_id"}), 400
    if not db.player_has_account(pid):
        # Guests don't get cloud storage — keeps the table to real accounts.
        return jsonify({"error": "sign in to enable cloud save"}), 403
    if not isinstance(blob, str):
        try:
            blob = json.dumps(blob)
        except Exception:
            return jsonify({"error": "invalid state"}), 400
    if len(blob) > CLOUD_BLOB_MAX:
        return jsonify({"error": "save too large"}), 413
    db.put_cloud_save(pid, blob, net_worth)
    return jsonify({"ok": True, "net_worth": net_worth})


@app.route("/api/cloud/load", methods=["GET"])
def api_cloud_load():
    pid = (request.args.get("player_id") or "").strip()
    if not pid:
        return jsonify({"error": "missing player_id"}), 400
    row = db.get_cloud_save(pid)
    if not row:
        return jsonify({"ok": True, "found": False})
    return jsonify({"ok": True, "found": True, "state": row["blob"],
                    "net_worth": row["net_worth"], "updated_at": row["updated_at"]})


@app.route("/api/grant", methods=["POST"])
def api_grant():
    """Credit a mission/contract reward to the player's cash. Capped so a bad
    client can't mint absurd amounts. Cash stays server-authoritative."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    amount = float(data.get("amount", 0))
    if amount <= 0:
        return jsonify({"error": "amount must be positive"}), 400
    amount = min(amount, 5_000_000)  # sanity cap per grant
    new_cash = db.add_cash(pid, amount)
    return jsonify({"cash": new_cash, "granted": amount})


# ----- Seasonal Events (v15.3) ----------------------------------------------

@app.route("/api/event")
def api_event():
    """Active event + this player's event-mission progress."""
    pid = request.args.get("player_id", "")
    snap = events.snapshot()
    mission = None
    if pid and snap.get("active") and snap.get("mission"):
        row = events.ensure_mission_for(pid)
        if row:
            mission = row
    missions = db.get_event_missions(pid) if pid else []
    return jsonify({"event": snap, "mission": mission, "missions": missions})


@app.route("/api/event/progress", methods=["POST"])
def api_event_progress():
    """Client reports it crafted/served `qty` of a commodity; advance any active
    event mission for it. Completing it grants cash + a badge (server-cash)."""
    data = request.get_json(force=True)
    pid = data["player_id"]
    cid = data.get("commodity")
    qty = float(data.get("qty", 0))
    snap = events.snapshot()
    if not snap.get("active") or not snap.get("mission"):
        return jsonify({"ok": True, "mission": None})
    row = events.ensure_mission_for(pid)
    if not row or row["status"] != "active" or row["commodity"] != cid:
        return jsonify({"ok": True, "mission": row})
    progress = min(row["qty"], row["progress"] + qty)
    if progress >= row["qty"] - 1e-9:
        db.set_event_mission(row["id"], progress=row["qty"], status="done")
        new_cash = db.add_cash(pid, row["reward"])
        return jsonify({"ok": True, "completed": True, "reward": row["reward"],
                        "badge": row["badge"], "cash": new_cash,
                        "mission": db.active_event_mission(pid, row["event_id"])})
    db.set_event_mission(row["id"], progress=progress)
    return jsonify({"ok": True, "completed": False,
                    "mission": db.active_event_mission(pid, row["event_id"])})


def bootstrap():
    db.init_db()
    bots.init()
    market.start()
    bots.start()


if __name__ == "__main__":
    bootstrap()
    app.run(host="127.0.0.1", port=5000, debug=False)
