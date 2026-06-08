"""
SQLite persistence layer.

The design doc suggests Supabase/Firebase. Those are great for a real hosted
multiplayer game, but they require accounts and network setup. SQLite gives you
the exact same shape of data (players, prices, history, transactions) in a
single file with zero configuration, so the project runs the moment you unzip
it. Swapping to Postgres/Supabase later is mostly a matter of changing this file.
"""

import sqlite3
import time
import threading
import os

import config

DB_PATH = os.path.join(os.path.dirname(__file__), "game.db")

# SQLite + a background thread = use a lock to serialize writes.
_lock = threading.Lock()


def _conn():
    c = sqlite3.connect(DB_PATH, timeout=10)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL;")
    return c


def init_db():
    with _lock, _conn() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS players (
                id          TEXT PRIMARY KEY,
                name        TEXT NOT NULL,
                cash        REAL NOT NULL DEFAULT 0,
                net_worth   REAL NOT NULL DEFAULT 0,
                shares      INTEGER NOT NULL DEFAULT 0,
                is_bot      INTEGER NOT NULL DEFAULT 0,
                registered  INTEGER NOT NULL DEFAULT 0,
                archetype   TEXT,
                last_seen   REAL NOT NULL DEFAULT 0,
                created_at  REAL NOT NULL DEFAULT 0
            );

            -- Inventory of goods held by bots (human inventory lives client-side).
            CREATE TABLE IF NOT EXISTS holdings (
                player_id   TEXT NOT NULL,
                commodity   TEXT NOT NULL,
                qty         REAL NOT NULL DEFAULT 0,
                PRIMARY KEY (player_id, commodity)
            );

            CREATE TABLE IF NOT EXISTS commodities (
                id          TEXT PRIMARY KEY,
                name        TEXT NOT NULL,
                price       REAL NOT NULL,
                base_price  REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS price_history (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                commodity   TEXT NOT NULL,
                price       REAL NOT NULL,
                ts          REAL NOT NULL
            );

            -- Transactions accumulated inside the current tick window. The
            -- market engine reads + clears these every tick to set new prices.
            CREATE TABLE IF NOT EXISTS pending (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                commodity   TEXT NOT NULL,
                side        TEXT NOT NULL,   -- 'buy' or 'sell'
                qty         REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS shorts (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                player_id   TEXT NOT NULL,
                commodity   TEXT NOT NULL,
                qty         REAL NOT NULL,
                entry_price REAL NOT NULL,
                status      TEXT NOT NULL DEFAULT 'open',  -- 'open' or 'closed'
                opened_at   REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chat (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT NOT NULL,
                message     TEXT NOT NULL,
                ts          REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS news (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                headline    TEXT NOT NULL,
                commodity   TEXT NOT NULL,
                ts          REAL NOT NULL
            );

            -- Global key/value (used for the master tick counter, season clock).
            CREATE TABLE IF NOT EXISTS meta (
                key   TEXT PRIMARY KEY,
                value REAL NOT NULL
            );

            -- Player reputation from the accuracy of their chat calls.
            CREATE TABLE IF NOT EXISTS reputation (
                player_id TEXT PRIMARY KEY,
                score     REAL NOT NULL,
                hits      INTEGER NOT NULL DEFAULT 0,
                misses    INTEGER NOT NULL DEFAULT 0
            );

            -- Bull/bear calls a human makes in chat, graded after N ticks.
            CREATE TABLE IF NOT EXISTS calls (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                player_id     TEXT NOT NULL,
                name          TEXT NOT NULL,
                commodity     TEXT NOT NULL,
                direction     TEXT NOT NULL,   -- 'bull' or 'bear'
                price_at_call REAL NOT NULL,
                eval_tick     INTEGER NOT NULL,
                status        TEXT NOT NULL DEFAULT 'open'
            );

            -- Futures contracts: locked-in sell price, settled after N ticks.
            CREATE TABLE IF NOT EXISTS futures (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                player_id     TEXT NOT NULL,
                commodity     TEXT NOT NULL,
                qty           REAL NOT NULL,
                locked_price  REAL NOT NULL,
                settle_tick   INTEGER NOT NULL,
                status        TEXT NOT NULL DEFAULT 'open',
                opened_at     REAL NOT NULL
            );

            -- Per-bot rolling state for mood (short-term P&L).
            CREATE TABLE IF NOT EXISTS bot_state (
                bot_id  TEXT PRIMARY KEY,
                last_nw REAL NOT NULL DEFAULT 0,
                mood    TEXT NOT NULL DEFAULT 'neutral'
            );

            -- v15.3: Rival Trader Duels (net-worth race + price-direction wager).
            CREATE TABLE IF NOT EXISTS duels (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                player_id     TEXT NOT NULL,
                bot_id        TEXT NOT NULL,
                kind          TEXT NOT NULL,    -- 'networth' | 'pricedir'
                stake         REAL NOT NULL,
                difficulty    TEXT,             -- networth only
                commodity     TEXT,             -- pricedir only
                direction     TEXT,             -- pricedir: 'up'|'down' (player side)
                start_price   REAL,             -- pricedir
                start_nw      REAL,             -- networth: player's nw at start
                bot_gain      REAL,             -- networth: simulated bot % gain
                settle_tick   INTEGER,          -- pricedir
                end_at        REAL,             -- networth: wall-clock end
                status        TEXT NOT NULL DEFAULT 'open',  -- 'open'|'won'|'lost'|'push'
                result_note   TEXT,
                opened_at     REAL NOT NULL
            );

            -- v15.3: per-player event mission progress (limited-time, from events).
            CREATE TABLE IF NOT EXISTS event_missions (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                player_id     TEXT NOT NULL,
                event_id      TEXT NOT NULL,
                commodity     TEXT NOT NULL,
                qty           REAL NOT NULL,
                progress      REAL NOT NULL DEFAULT 0,
                reward        REAL NOT NULL,
                badge         TEXT,
                status        TEXT NOT NULL DEFAULT 'active', -- 'active'|'done'|'expired'
                expires_at    REAL NOT NULL,
                created_at    REAL NOT NULL
            );
            """
        )
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                email      TEXT PRIMARY KEY,
                player_id  TEXT NOT NULL,
                pw_hash    TEXT NOT NULL,
                salt       TEXT NOT NULL,
                recovery   TEXT NOT NULL,
                created    REAL NOT NULL
            );
            """
        )
        # Cloud saves (v20.2): full client State blob keyed by player_id so a
        # signed-in account carries ALL progress across devices/browsers. We
        # also store net_worth so sign-in can merge by "keep the better save".
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS cloud_saves (
                player_id  TEXT PRIMARY KEY,
                blob       TEXT NOT NULL,
                net_worth  REAL NOT NULL DEFAULT 0,
                updated_at REAL NOT NULL
            );
            """
        )

        # Seed commodities once.
        existing = {r["id"] for r in c.execute("SELECT id FROM commodities")}
        now = time.time()
        for com in config.COMMODITIES:
            if com["id"] not in existing:
                c.execute(
                    "INSERT INTO commodities (id, name, price, base_price) VALUES (?,?,?,?)",
                    (com["id"], com["name"], com["base_price"], com["base_price"]),
                )
                c.execute(
                    "INSERT INTO price_history (commodity, price, ts) VALUES (?,?,?)",
                    (com["id"], com["base_price"], now),
                )

        # Migration: ensure the `registered` column exists on older databases.
        cols = {r[1] for r in c.execute("PRAGMA table_info(players)")}
        if "registered" not in cols:
            c.execute("ALTER TABLE players ADD COLUMN registered INTEGER NOT NULL DEFAULT 0")
        # Backfill: any player_id that already has an account is registered.
        try:
            c.execute(
                "UPDATE players SET registered=1 WHERE id IN (SELECT player_id FROM users)"
            )
        except Exception:
            pass  # users table may not exist yet on a brand-new db; created below/elsewhere


# ----- Players --------------------------------------------------------------

def upsert_player(pid, name, cash, net_worth, shares):
    now = time.time()
    with _lock, _conn() as c:
        row = c.execute("SELECT id FROM players WHERE id=?", (pid,)).fetchone()
        if row:
            c.execute(
                "UPDATE players SET name=?, cash=?, net_worth=?, shares=?, last_seen=? WHERE id=?",
                (name, cash, net_worth, shares, now, pid),
            )
        else:
            c.execute(
                "INSERT INTO players (id, name, cash, net_worth, shares, last_seen, created_at)"
                " VALUES (?,?,?,?,?,?,?)",
                (pid, name, cash, net_worth, shares, now, now),
            )


def get_player(pid):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM players WHERE id=?", (pid,)).fetchone()
        return dict(r) if r else None


def set_cash(pid, cash):
    now = time.time()
    with _lock, _conn() as c:
        cur = c.execute("UPDATE players SET cash=?, last_seen=? WHERE id=?", (cash, now, pid))
        if cur.rowcount == 0:
            c.execute(
                "INSERT INTO players (id, name, cash, net_worth, shares, last_seen, created_at)"
                " VALUES (?, 'Anonymous Trader', ?, 0, 0, ?, ?)",
                (pid, cash, now, now),
            )


def leaderboard(limit=10):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT name, net_worth, shares, is_bot, archetype FROM players"
            " WHERE is_bot=1 OR registered=1"
            " ORDER BY net_worth DESC LIMIT ?",
            (limit,),
        ).fetchall()
        return [dict(r) for r in rows]


def mark_registered(pid):
    """Flag a player as account-backed so they appear on the leaderboard.
    Creates a minimal row if the player hasn't synced yet, so the flag sticks."""
    now = time.time()
    with _lock, _conn() as c:
        cur = c.execute("UPDATE players SET registered=1 WHERE id=?", (pid,))
        if cur.rowcount == 0:
            c.execute(
                "INSERT OR IGNORE INTO players (id, name, cash, net_worth, shares, registered, last_seen, created_at)"
                " VALUES (?, 'Anonymous Trader', 0, 0, 0, 1, ?, ?)",
                (pid, now, now),
            )


# ----- Bots & holdings ------------------------------------------------------

def ensure_bot(pid, name, archetype, cash, inv_map):
    """Create a bot player + seed its inventory, only if it doesn't exist yet.
    inv_map is {commodity_id: starting_qty}."""
    now = time.time()
    with _lock, _conn() as c:
        exists = c.execute("SELECT id FROM players WHERE id=?", (pid,)).fetchone()
        if exists:
            return
        c.execute(
            "INSERT INTO players (id, name, cash, net_worth, shares, is_bot, archetype, last_seen, created_at)"
            " VALUES (?,?,?,?,0,1,?,?,?)",
            (pid, name, cash, cash, archetype, now, now),
        )
        for cid, qty in inv_map.items():
            c.execute(
                "INSERT OR IGNORE INTO holdings (player_id, commodity, qty) VALUES (?,?,?)",
                (pid, cid, qty),
            )


def get_bots():
    with _lock, _conn() as c:
        rows = c.execute("SELECT * FROM players WHERE is_bot=1").fetchall()
        return [dict(r) for r in rows]


def get_holdings(pid):
    with _lock, _conn() as c:
        rows = c.execute("SELECT commodity, qty FROM holdings WHERE player_id=?", (pid,)).fetchall()
        return {r["commodity"]: r["qty"] for r in rows}


def set_holding(pid, commodity, qty):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO holdings (player_id, commodity, qty) VALUES (?,?,?)"
            " ON CONFLICT(player_id, commodity) DO UPDATE SET qty=excluded.qty",
            (pid, commodity, max(0.0, qty)),
        )


def update_net_worth(pid, net_worth):
    with _lock, _conn() as c:
        c.execute("UPDATE players SET net_worth=?, last_seen=? WHERE id=?",
                  (net_worth, time.time(), pid))


# ----- Market ---------------------------------------------------------------

def get_prices():
    with _lock, _conn() as c:
        rows = c.execute("SELECT id, name, price, base_price FROM commodities").fetchall()
        return [dict(r) for r in rows]


def set_price(cid, price):
    with _lock, _conn() as c:
        c.execute("UPDATE commodities SET price=? WHERE id=?", (price, cid))
        c.execute(
            "INSERT INTO price_history (commodity, price, ts) VALUES (?,?,?)",
            (cid, price, time.time()),
        )


def price_history(cid, limit=60):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT price, ts FROM price_history WHERE commodity=? ORDER BY id DESC LIMIT ?",
            (cid, limit),
        ).fetchall()
        return list(reversed([dict(r) for r in rows]))


def record_pending(commodity, side, qty):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO pending (commodity, side, qty) VALUES (?,?,?)",
            (commodity, side, qty),
        )


def drain_pending():
    """Return per-commodity {buys, sells} and clear the window."""
    with _lock, _conn() as c:
        rows = c.execute("SELECT commodity, side, SUM(qty) q FROM pending GROUP BY commodity, side").fetchall()
        c.execute("DELETE FROM pending")
        agg = {}
        for r in rows:
            agg.setdefault(r["commodity"], {"buy": 0.0, "sell": 0.0})
            agg[r["commodity"]][r["side"]] = r["q"]
        return agg


# ----- Shorts ---------------------------------------------------------------

def open_short(pid, commodity, qty, entry_price):
    with _lock, _conn() as c:
        cur = c.execute(
            "INSERT INTO shorts (player_id, commodity, qty, entry_price, status, opened_at)"
            " VALUES (?,?,?,?, 'open', ?)",
            (pid, commodity, qty, entry_price, time.time()),
        )
        return cur.lastrowid


def get_open_shorts(pid):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM shorts WHERE player_id=? AND status='open' ORDER BY id DESC",
            (pid,),
        ).fetchall()
        return [dict(r) for r in rows]


def get_short(short_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM shorts WHERE id=?", (short_id,)).fetchone()
        return dict(r) if r else None


def close_short(short_id):
    with _lock, _conn() as c:
        c.execute("UPDATE shorts SET status='closed' WHERE id=?", (short_id,))


# ----- Chat & news ----------------------------------------------------------

def post_chat(name, message):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO chat (name, message, ts) VALUES (?,?,?)",
            (name[:24], message[:280], time.time()),
        )
        # Keep the log from growing forever.
        c.execute(
            "DELETE FROM chat WHERE id NOT IN (SELECT id FROM chat ORDER BY id DESC LIMIT 200)"
        )


def get_chat(limit=60):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT name, message, ts FROM chat ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
        return list(reversed([dict(r) for r in rows]))


def post_news(headline, commodity):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO news (headline, commodity, ts) VALUES (?,?,?)",
            (headline, commodity, time.time()),
        )
        c.execute(
            "DELETE FROM news WHERE id NOT IN (SELECT id FROM news ORDER BY id DESC LIMIT 50)"
        )


def get_news(limit=15):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT headline, commodity, ts FROM news ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
        return [dict(r) for r in rows]


# ----- Meta / tick clock ----------------------------------------------------

def get_meta(key, default=0.0):
    with _lock, _conn() as c:
        r = c.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return r["value"] if r else default


def set_meta(key, value):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO meta (key, value) VALUES (?,?)"
            " ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )


def incr_tick():
    """Advance and return the global tick counter."""
    with _lock, _conn() as c:
        r = c.execute("SELECT value FROM meta WHERE key='tick'").fetchone()
        t = (r["value"] if r else 0) + 1
        c.execute(
            "INSERT INTO meta (key, value) VALUES ('tick', ?)"
            " ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (t,),
        )
        return int(t)


# ----- Reputation -----------------------------------------------------------

def get_rep(pid, start=50.0):
    with _lock, _conn() as c:
        r = c.execute("SELECT score, hits, misses FROM reputation WHERE player_id=?", (pid,)).fetchone()
        if r:
            return dict(r)
        c.execute("INSERT OR IGNORE INTO reputation (player_id, score, hits, misses) VALUES (?,?,0,0)", (pid, start))
        return {"score": start, "hits": 0, "misses": 0}


def set_rep(pid, score, hits, misses):
    score = max(0.0, min(100.0, score))
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO reputation (player_id, score, hits, misses) VALUES (?,?,?,?)"
            " ON CONFLICT(player_id) DO UPDATE SET score=excluded.score, hits=excluded.hits, misses=excluded.misses",
            (pid, score, hits, misses),
        )


# ----- Calls (for reputation grading) ---------------------------------------

def add_call(pid, name, commodity, direction, price_at_call, eval_tick):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO calls (player_id, name, commodity, direction, price_at_call, eval_tick, status)"
            " VALUES (?,?,?,?,?,?, 'open')",
            (pid, name, commodity, direction, price_at_call, eval_tick),
        )


def due_calls(tick):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM calls WHERE status='open' AND eval_tick<=?", (tick,)
        ).fetchall()
        return [dict(r) for r in rows]


def resolve_call(cid, status):
    with _lock, _conn() as c:
        c.execute("UPDATE calls SET status=? WHERE id=?", (status, cid))


# ----- Futures --------------------------------------------------------------

def open_future(pid, commodity, qty, locked_price, settle_tick):
    with _lock, _conn() as c:
        cur = c.execute(
            "INSERT INTO futures (player_id, commodity, qty, locked_price, settle_tick, status, opened_at)"
            " VALUES (?,?,?,?,?, 'open', ?)",
            (pid, commodity, qty, locked_price, settle_tick, time.time()),
        )
        return cur.lastrowid


def get_futures(pid, status="open"):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM futures WHERE player_id=? AND status=? ORDER BY id DESC", (pid, status)
        ).fetchall()
        return [dict(r) for r in rows]


def due_futures(tick):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM futures WHERE status='open' AND settle_tick<=?", (tick,)
        ).fetchall()
        return [dict(r) for r in rows]


def settle_future(fid):
    with _lock, _conn() as c:
        c.execute("UPDATE futures SET status='settled' WHERE id=?", (fid,))


def add_cash(pid, delta):
    """Atomically add (or subtract) cash; creates the player row if needed."""
    now = time.time()
    with _lock, _conn() as c:
        r = c.execute("SELECT cash FROM players WHERE id=?", (pid,)).fetchone()
        if r:
            c.execute("UPDATE players SET cash=cash+?, last_seen=? WHERE id=?", (delta, now, pid))
            return r["cash"] + delta
        c.execute(
            "INSERT INTO players (id, name, cash, net_worth, shares, last_seen, created_at)"
            " VALUES (?, 'Anonymous Trader', ?, 0, 0, ?, ?)",
            (pid, max(0.0, delta), now, now),
        )
        return max(0.0, delta)


# ----- Bot state (mood) -----------------------------------------------------

def get_bot_state(bot_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT last_nw, mood FROM bot_state WHERE bot_id=?", (bot_id,)).fetchone()
        return dict(r) if r else {"last_nw": 0.0, "mood": "neutral"}


def set_bot_state(bot_id, last_nw, mood):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO bot_state (bot_id, last_nw, mood) VALUES (?,?,?)"
            " ON CONFLICT(bot_id) DO UPDATE SET last_nw=excluded.last_nw, mood=excluded.mood",
            (bot_id, last_nw, mood),
        )


def peek_pending():
    """Read the current (undrained) pending pressure per commodity — used by the
    Market Terminal upgrade to show live order flow before the next tick."""
    with _lock, _conn() as c:
        rows = c.execute("SELECT commodity, side, SUM(qty) q FROM pending GROUP BY commodity, side").fetchall()
        agg = {}
        for r in rows:
            agg.setdefault(r["commodity"], {"buy": 0.0, "sell": 0.0})
            agg[r["commodity"]][r["side"]] = r["q"]
        return agg


# ----- Users / auth ---------------------------------------------------------

def get_user(email):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM users WHERE email=?", (email.lower(),)).fetchone()
        return dict(r) if r else None

def player_has_account(player_id):
    """True if this player_id is bound to a registered account (any email)."""
    with _lock, _conn() as c:
        r = c.execute("SELECT 1 FROM users WHERE player_id=? LIMIT 1", (player_id,)).fetchone()
        return r is not None

def create_user(email, player_id, pw_hash, salt, recovery):
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO users (email, player_id, pw_hash, salt, recovery, created) VALUES (?,?,?,?,?,?)",
            (email.lower(), player_id, pw_hash, salt, recovery, time.time()),
        )

def update_user_password(email, pw_hash, salt):
    with _lock, _conn() as c:
        c.execute("UPDATE users SET pw_hash=?, salt=? WHERE email=?", (pw_hash, salt, email.lower()))


# ----- Cloud saves (v20.2) --------------------------------------------------

def get_cloud_save(player_id):
    """Return {'blob': str, 'net_worth': float, 'updated_at': float} or None."""
    with _lock, _conn() as c:
        r = c.execute("SELECT blob, net_worth, updated_at FROM cloud_saves WHERE player_id=?",
                      (player_id,)).fetchone()
        return dict(r) if r else None

def put_cloud_save(player_id, blob, net_worth):
    """Upsert the player's full state blob. blob is an opaque JSON string."""
    with _lock, _conn() as c:
        c.execute(
            "INSERT INTO cloud_saves (player_id, blob, net_worth, updated_at) VALUES (?,?,?,?) "
            "ON CONFLICT(player_id) DO UPDATE SET blob=excluded.blob, "
            "net_worth=excluded.net_worth, updated_at=excluded.updated_at",
            (player_id, blob, float(net_worth or 0), time.time()),
        )


# ----- Duels (v15.3) --------------------------------------------------------

def create_duel(player_id, bot_id, kind, stake, **kw):
    now = time.time()
    with _lock, _conn() as c:
        cur = c.execute(
            "INSERT INTO duels (player_id, bot_id, kind, stake, difficulty, commodity,"
            " direction, start_price, start_nw, bot_gain, settle_tick, end_at, status, opened_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'open', ?)",
            (player_id, bot_id, kind, stake,
             kw.get("difficulty"), kw.get("commodity"), kw.get("direction"),
             kw.get("start_price"), kw.get("start_nw"), kw.get("bot_gain"),
             kw.get("settle_tick"), kw.get("end_at"), now),
        )
        return cur.lastrowid


def get_duel(duel_id):
    with _lock, _conn() as c:
        r = c.execute("SELECT * FROM duels WHERE id=?", (duel_id,)).fetchone()
        return dict(r) if r else None


def get_open_duels(player_id):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM duels WHERE player_id=? AND status='open' ORDER BY id DESC", (player_id,)
        ).fetchall()
        return [dict(r) for r in rows]


def get_duel_history(player_id, limit=20):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM duels WHERE player_id=? AND status!='open' ORDER BY id DESC LIMIT ?",
            (player_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]


def due_pricedir_duels(tick):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM duels WHERE status='open' AND kind='pricedir' AND settle_tick<=?",
            (tick,),
        ).fetchall()
        return [dict(r) for r in rows]


def resolve_duel(duel_id, status, note=""):
    with _lock, _conn() as c:
        c.execute("UPDATE duels SET status=?, result_note=? WHERE id=?", (status, note, duel_id))


def duel_record(player_id):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT status, COUNT(*) n FROM duels WHERE player_id=? AND status IN ('won','lost','push')"
            " GROUP BY status", (player_id,)
        ).fetchall()
        rec = {"won": 0, "lost": 0, "push": 0}
        for r in rows:
            rec[r["status"]] = r["n"]
        return rec


# ----- Event missions (v15.3) -----------------------------------------------

def active_event_mission(player_id, event_id):
    with _lock, _conn() as c:
        r = c.execute(
            "SELECT * FROM event_missions WHERE player_id=? AND event_id=? AND status='active'"
            " ORDER BY id DESC LIMIT 1", (player_id, event_id)
        ).fetchone()
        return dict(r) if r else None


def create_event_mission(player_id, event_id, commodity, qty, reward, badge, expires_at):
    now = time.time()
    with _lock, _conn() as c:
        # Don't double-create for the same active event.
        r = c.execute(
            "SELECT id FROM event_missions WHERE player_id=? AND event_id=? AND status='active'",
            (player_id, event_id),
        ).fetchone()
        if r:
            return r["id"]
        cur = c.execute(
            "INSERT INTO event_missions (player_id, event_id, commodity, qty, progress, reward, badge,"
            " status, expires_at, created_at) VALUES (?,?,?,?,0,?,?, 'active', ?, ?)",
            (player_id, event_id, commodity, qty, reward, badge, expires_at, now),
        )
        return cur.lastrowid


def get_event_missions(player_id):
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT * FROM event_missions WHERE player_id=? ORDER BY id DESC LIMIT 30", (player_id,)
        ).fetchall()
        return [dict(r) for r in rows]


def set_event_mission(mid, progress=None, status=None):
    with _lock, _conn() as c:
        if progress is not None and status is not None:
            c.execute("UPDATE event_missions SET progress=?, status=? WHERE id=?", (progress, status, mid))
        elif progress is not None:
            c.execute("UPDATE event_missions SET progress=? WHERE id=?", (progress, mid))
        elif status is not None:
            c.execute("UPDATE event_missions SET status=? WHERE id=?", (status, mid))


def expire_event_missions(now):
    with _lock, _conn() as c:
        c.execute(
            "UPDATE event_missions SET status='expired' WHERE status='active' AND expires_at<?",
            (now,),
        )
