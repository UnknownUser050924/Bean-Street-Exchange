"""
AI Traders — the simulated community (v3).

Each bot is a full market participant: owns cash + inventory, trades every tick
(moving prices), appears on the leaderboard, chats proactively, banters with its
rival bot, remembers how reliable YOU are (reputation), has a mood that swings
with its own P&L, and replies to your messages — naturally, not from a fixed
script.

Chat brains:
  * Default: an offline engine that classifies your message into ~15 intents and
    answers in each bot's distinct voice, colored by mood.
  * Optional: set ANTHROPIC_API_KEY and replies become real LLM generations with
    full context (persona voice, mood, your reputation, recent conversation).

Trading is always rule-based (it runs every tick and must be fast).
"""

import json
import os
import random
import re
import threading
import time
import urllib.request

import config
import db

ALL_COMS = [c["id"] for c in config.COMMODITIES]
PRODUCIBLES = [c["id"] for c in config.COMMODITIES if c.get("producible")]
NAME_OF = {c["id"]: c["name"] for c in config.COMMODITIES}
BASE_OF = {c["id"]: c["base_price"] for c in config.COMMODITIES}
BOT_BY_ID = {b["id"]: b for b in config.BOTS}

_last_action = {}
_queue = []
_qlock = threading.Lock()
_threads_started = False
_stop = threading.Event()

# A key can be supplied at runtime (via the in-app Settings popup) instead of an
# environment variable. Runtime key takes precedence; kept in memory only.
_runtime_key = None


def set_api_key(key):
    """Set (or clear) the Anthropic API key at runtime. Returns True if a usable
    key is now active."""
    global _runtime_key
    _runtime_key = (key or "").strip() or None
    return llm_active()


def current_key():
    return _runtime_key or os.environ.get("ANTHROPIC_API_KEY")


def llm_active():
    return bool(current_key())


# =========================================================================
#  Setup
# =========================================================================
def init():
    # Bots hold (and can therefore sell) every commodity, including refined ones.
    # Seed by value so a pricey good (brew, machines) doesn't dominate net worth
    # or create lopsided sell pressure: aim for ~$200k notional per commodity,
    # capped at BOT_START_INVENTORY units.
    inv_map = {}
    for c in config.COMMODITIES:
        qty = min(config.BOT_START_INVENTORY, max(150, round(110_000 / c["base_price"])))
        inv_map[c["id"]] = qty
    for b in config.BOTS:
        db.ensure_bot(b["id"], b["name"], b["archetype"], b["cash"], inv_map)
        db.set_bot_state(b["id"], b["cash"], "neutral")


# =========================================================================
#  Trading
# =========================================================================
def _momentum(history, cid):
    h = history.get(cid) or []
    if len(h) < 4:
        return 0.0
    recent = h[-1]
    base = sum(h[-5:-1]) / len(h[-5:-1])
    return (recent - base) / base if base else 0.0


def _execute(bot, cid, side, qty, price):
    if qty <= 0 or price <= 0:
        return
    cash = (db.get_player(bot["id"]) or {"cash": 0})["cash"]
    held = db.get_holdings(bot["id"]).get(cid, 0.0)
    if side == "buy":
        cost = price * qty
        if cost > cash:
            qty = cash / price
            cost = price * qty
        if qty <= 0:
            return
        db.set_cash(bot["id"], cash - cost)
        db.set_holding(bot["id"], cid, held + qty)
    else:
        qty = min(qty, held)
        if qty <= 0:
            return
        db.set_cash(bot["id"], cash + price * qty)
        db.set_holding(bot["id"], cid, held - qty)
    db.record_pending(cid, side, qty)
    _last_action[bot["id"]] = {"side": side, "cid": cid, "qty": qty}


def _vol(bot, factor=1.0):
    return bot["volume"] * random.uniform(0.6, 1.5) * factor


def _decide(bot, prices, history, active_news):
    arch = bot["archetype"]
    ratios = {c: prices[c] / BASE_OF[c] for c in ALL_COMS if c in prices}
    moms = {c: _momentum(history, c) for c in ALL_COMS}

    if arch == "whale":
        cheapest = min(ratios, key=ratios.get)
        if ratios[cheapest] < 1.05:
            return (cheapest, "buy", _vol(bot, 1.4))
        if random.random() < 0.15:
            rich = max(ratios, key=ratios.get)
            if ratios[rich] > 1.2:
                return (rich, "sell", _vol(bot, 1.2))
        return (random.choice(ALL_COMS), "buy", _vol(bot))
    if arch == "insider":
        if active_news:
            cid = random.choice(list(active_news.keys()))
            up = active_news[cid]["mult"] >= 1.0
            return (cid, "buy" if up else "sell", _vol(bot, 1.3))
        under = min(ratios, key=ratios.get)
        return (under, "buy", _vol(bot, 0.7))
    if arch == "panic":
        worst = min(moms, key=moms.get)
        if moms[worst] < -0.015:
            return (worst, "sell", _vol(bot, 1.5))
        if random.random() < 0.3:
            return (random.choice(ALL_COMS), "buy", _vol(bot, 0.5))
        return None
    if arch == "contrarian":
        falling = min(moms, key=moms.get)
        rising = max(moms, key=moms.get)
        if abs(moms[falling]) >= moms[rising] and moms[falling] < -0.01:
            return (falling, "buy", _vol(bot))
        if moms[rising] > 0.01:
            return (rising, "sell", _vol(bot))
        return None
    if arch == "quant":
        rising = max(moms, key=moms.get)
        falling = min(moms, key=moms.get)
        if moms[rising] > 0.008:
            return (rising, "buy", _vol(bot, 1.1))
        if moms[falling] < -0.008:
            return (falling, "sell", _vol(bot, 1.1))
        return None
    # noob
    cid = random.choice(ALL_COMS)
    return (cid, random.choice(["buy", "buy", "sell"]), _vol(bot, random.uniform(0.3, 1.0)))


def step(prices, history, active_news):
    for bot in config.BOTS:
        if random.random() > bot["act_rate"]:
            continue
        d = _decide(bot, prices, history, active_news)
        if d and d[0] in prices:
            _execute(bot, d[0], d[1], d[2], prices[d[0]])


def revalue(prices):
    """Mark bots to market for the leaderboard AND update their mood from P&L."""
    for bot in config.BOTS:
        p = db.get_player(bot["id"])
        if not p:
            continue
        holdings = db.get_holdings(bot["id"])
        nw = p["cash"] + sum(holdings.get(c, 0) * prices.get(c, BASE_OF[c]) for c in ALL_COMS)
        db.update_net_worth(bot["id"], nw)

        st = db.get_bot_state(bot["id"])
        last = st["last_nw"] or nw
        change = (nw - last) / last if last else 0.0
        if change > config.MOOD_UP:
            mood = "greedy"
        elif change < config.MOOD_DOWN:
            mood = "tilted"
        else:
            mood = "neutral"
        ema = 0.7 * last + 0.3 * nw   # smooth the baseline
        db.set_bot_state(bot["id"], ema, mood)


# =========================================================================
#  Intent detection
# =========================================================================
_ALIASES = {
    "bean": "beans", "beans": "beans", "coffee": "beans",
    "milk": "milk", "dairy": "milk",
    "cup": "cups", "cups": "cups",
    "roast": "roasted", "roasted": "roasted",
    "ground": "ground", "grounds": "ground",
    "brew": "brew", "cold brew": "brew", "coldbrew": "brew",
    "machine": "machines", "machines": "machines", "espresso": "machines",
}
_BULL = ("buy", "buying", "pump", "moon", "long", "load up", "accumulate", "send it", "ape", "bull", "lfg", "up")
_BEAR = ("sell", "selling", "dump", "short", "crash", "tank", "exit", "bail", "bear", "down", "rug")


def _detect(message):
    m = message.lower().strip()
    cid = None
    for k, v in _ALIASES.items():
        if k in m:
            cid = v
            break

    def has(*words):
        for w in words:
            # phrases and non-alphanumeric tokens (emoji) match as substrings;
            # single plain words match on word boundaries so "king" doesn't fire
            # inside "thinking", "gg" inside "bigger", "up" inside "cups", etc.
            if (" " in w) or (not w.isalnum()):
                if w in m:
                    return True
            elif re.search(r"(?<![a-z0-9])" + re.escape(w) + r"(?![a-z0-9])", m):
                return True
        return False

    intent = None
    if has(*_BULL):
        intent = "bull"
    elif has(*_BEAR):
        intent = "bear"

    return {
        "cid": cid,
        "intent": intent,
        "question": "?" in m or m.split(" ")[0] in ("how", "what", "why", "when", "who", "where", "is", "are", "should", "do", "does", "can"),
        "greet": has("hello", "hi", "hey", "sup", "yo", "gm", "good morning", "howdy", "hiya"),
        "bye": has("bye", "gtg", "cya", "see ya", "later", "gn", "good night", "logging off"),
        "thanks": has("thanks", "thank you", "ty", "thx", "appreciate"),
        "laugh": has("lol", "lmao", "lmfao", "haha", "hahaha", "rofl", "😂", "🤣"),
        "insult": has("you suck", "dumb", "stupid", "trash", "idiot", "bad bot", "useless", "ur bad", "you're bad", "garbage", "loser"),
        "compliment": has("nice", "good call", "smart", "love you", "goat", "legend", "based", "respect", "well played", "gg", "good bot", "king", "queen"),
        "agree": has("true", "facts", "real", "agreed", "agree", "exactly", "this", "fr", "for real", "100"),
        "howareyou": has("how are you", "how r u", "how's it going", "hows it going", "you good", "u good", "wyd", "what's up", "whats up"),
        "whoareyou": has("who are you", "your name", "ur name", "who r u", "what are you", "are you a bot", "are you real", "are you human"),
        "help": has("how do i", "how to", "what is", "what's a", "whats a", "explain", "tutorial", "new here", "noob", "beginner", "how does"),
        "accuse": has("scam", "fake", "lying", "lie", "manipulat", "rigged", "cheat", "bots", "not real"),
        "opinion": has("thoughts", "opinion", "good buy", "worth it", "should i", "what do you think", "hodl", "hold"),
        "raw": m,
    }


# =========================================================================
#  Reputation-weighted reactions (your calls move the market)
# =========================================================================
def _react_trades(pid, intent, cid, prices):
    if not cid or cid not in prices or not intent:
        return
    price = prices[cid]
    # Reputation 0..100 -> how much the room trusts your call.
    rep = db.get_rep(pid, config.REP_START)["score"] if pid else config.REP_START
    trust = 0.35 + 0.9 * (rep / 100.0)   # 0.35 .. 1.25

    if intent == "bull":
        for bid, ch, f in (("bot_noob", 1.0, 1.0), ("bot_insider", 0.7, 1.0),
                           ("bot_whale", 0.6, 1.2), ("bot_quant", 0.7, 1.0)):
            if random.random() < ch * trust:
                _execute(BOT_BY_ID[bid], cid, "buy", _vol(BOT_BY_ID[bid], f), price)
        # Contrarian fades — harder if your reputation is poor.
        fade = 0.5 + 0.5 * (1 - rep / 100.0)
        if random.random() < fade:
            _execute(BOT_BY_ID["bot_contrarian"], cid, "sell", _vol(BOT_BY_ID["bot_contrarian"], 0.6), price)
    elif intent == "bear":
        for bid, ch, f in (("bot_panic", 1.0, 1.0), ("bot_noob", 0.7, 0.8), ("bot_quant", 0.6, 0.8)):
            if random.random() < ch * trust:
                _execute(BOT_BY_ID[bid], cid, "sell", _vol(BOT_BY_ID[bid], f), price)
        if random.random() < 0.6:
            _execute(BOT_BY_ID["bot_contrarian"], cid, "buy", _vol(BOT_BY_ID["bot_contrarian"], 0.6), price)


# =========================================================================
#  Offline reply engine (no API key needed) — references your actual message
# =========================================================================
def _mood_tag(bot):
    return db.get_bot_state(bot["id"])["mood"]


def _pick(d, arch):
    return random.choice(d[arch])


def _template_reply(bot, info, player_name, prices):
    arch = bot["archetype"]
    mood = _mood_tag(bot)
    cid = info["cid"]
    cname = NAME_OF.get(cid, "that")
    p = prices.get(cid)

    # --- direct social intents first (these make it feel human) ---
    if info["insult"]:
        bank = {
            "whale": ["Insulting a man with this much liquidity. Bold. 🐋", "Cute. I'll cry into my yacht."],
            "insider": ["careful who you talk to like that... 👀", "noted. i never forget. 🤫"],
            "panic": ["why is everyone so MEAN today 😭", "ok that's it I'm definitely selling now"],
            "contrarian": ["The angrier you are, the righter I am.", "Cope harder."],
            "noob": ["bro why u gotta be like that 😭", "ouch ok ok damn"],
            "quant": ["Ad hominem detected. Signal value: zero.", "Insults don't move my Sharpe."],
        }
        return _pick(bank, arch)
    if info["compliment"]:
        bank = {
            "whale": ["Of course. I'm always right, kid. 🐋", "Flattery noted. Still not sharing alpha."],
            "insider": ["heh. you have no idea. 🤫", "stick with me and you'll do fine... maybe."],
            "panic": ["omg thank you that means a lot 🥹 wait is it crashing", "really?? ok I feel slightly less doomed"],
            "contrarian": ["Don't get sentimental, it clouds the trade.", "Respect. Now stop following the herd."],
            "noob": ["AYY thanks fam 🥹🚀 wagmi", "ngl that made my day fr"],
            "quant": ["Acknowledged. Positive sentiment logged.", "Correct assessment of my edge."],
        }
        return _pick(bank, arch)
    if info["thanks"]:
        bank = {
            "whale": ["Don't mention it. Literally. 🐋", "You're welcome. Send the brokerage fees."],
            "insider": ["you didn't get that from me 🤫", "anytime. or no time. you'll see."],
            "panic": ["np!! now should we panic together??", "ofc!! are we gonna be okay??"],
            "contrarian": ["Thank me by not buying tops.", "Don't thank me, thank mean reversion."],
            "noob": ["np bro 🤝 we all gonna make it", "anytime king 🫡"],
            "quant": ["Gratitude received. Resuming execution.", "No charge. This time."],
        }
        return _pick(bank, arch)
    if info["laugh"]:
        bank = {
            "whale": ["Laugh while I compound. 🐋", "Funny. My net worth, funnier."],
            "insider": ["you won't be laughing after the next tick 😏", "lol. ok. 👀"],
            "panic": ["why are we laughing IS IT BAD", "haha ha ha... wait should I be scared"],
            "contrarian": ["Peak euphoria usually sounds like laughter.", "lol. that's a sell signal btw."],
            "noob": ["LMAOO fr 😂😂", "hahaha bro same"],
            "quant": ["Humor parameter: 0.02. Processing.", "lol (laughing out loud, statistically)."],
        }
        return _pick(bank, arch)
    if info["whoareyou"]:
        bank = {
            "whale": ["Moby Capital. I am the liquidity. 🐋", "The biggest book on this exchange. That's all you need to know."],
            "insider": ["names aren't important. positioning is. 🤫", "call me DeepThroat. i hear things."],
            "panic": ["I'm Chicken_Little and yes the sky IS falling 😰", "just a trader trying not to lose everything today"],
            "contrarian": ["Burry_Jr. I bet against people like you for a living.", "The one buying when you're crying."],
            "noob": ["xX_BeanLord_Xx 😎 aspiring millionaire (down 40% rn)", "im BeanLord! still learning ngl"],
            "quant": ["Sigma_Algo. A momentum process. Not a person.", "An algorithm. You're talking to math."],
        }
        return _pick(bank, arch)
    if info["howareyou"]:
        good = mood == "greedy"
        bad = mood == "tilted"
        bank = {
            "whale": ["Up. As usual. 🐋" if good else ("Down a touch. I'll survive — I always do." if bad else "Accumulating. You?"),],
            "insider": ["never better. i know something you don't 😏" if good else ("rough tick. but i saw it coming 🤫" if bad else "watching. always watching. 👀")],
            "panic": ["GREAT actually wait no terrible is it crashing 😱" if bad else ("ok for now but for HOW LONG" if not good else "weirdly fine?? that scares me")],
            "contrarian": ["Greedy when others fear. Doing fine." if good else ("The herd's wrong, so: great." if not bad else "Down, which means I'm early. Again.")],
            "noob": ["BRO im up im actually up lfggg 🚀" if good else ("down bad again 😭 send help" if bad else "vibing, slightly confused as always 🥹")],
            "quant": ["PnL positive. Mood: nominal." if good else ("Drawdown active. Adjusting." if bad else "Operating within parameters.")],
        }
        return _pick(bank, arch)
    if info["bye"]:
        bank = {
            "whale": ["Run along. The market never closes for me. 🐋", "Leaving? More edge for me."],
            "insider": ["you'll be back before the news drops 🤫", "go. but watch milk. or don't. 👀"],
            "panic": ["WAIT don't leave what if it crashes 😰", "bye!! tell me if you hear anything scary"],
            "contrarian": ["Everyone leaving = local bottom. Noted.", "Later. Stop buying tops."],
            "noob": ["cya fam 🫡 wagmi", "bye bro don't get rugged 😭"],
            "quant": ["Session terminated. gg.", "Goodbye. Returns compounding without you."],
        }
        return _pick(bank, arch)
    if info["accuse"]:
        bank = {
            "whale": ["'Manipulation' is just liquidity you can't afford. 🐋", "Take it to the regulator. Oh wait."],
            "insider": ["you can't prove anything 🤐", "paranoia is just pattern recognition, friend 👀"],
            "panic": ["wait is it rigged?? should I sell?? 😱", "I KNEW something was off oh no"],
            "contrarian": ["Everyone screaming 'rigged' is the bottom. Buying.", "Blame the market, not your entries."],
            "noob": ["wait is it rly fake?? did I lose money to bots 😭", "bruh i thought yall were real 💀"],
            "quant": ["No manipulation. Just superior latency.", "Accusation noted. p-value: irrelevant."],
        }
        return _pick(bank, arch)

    # --- market-directional intents ---
    if info["intent"] == "bull" and cid:
        px = f" (it's at ${p:.2f})" if p else ""
        bank = {
            "whale": [f"Already long {cname} in size{px}. You're welcome, kid. 🐋",
                      f"Cute conviction. I bought more {cname} this morning than you'll see all year."],
            "insider": [f"funny you say {cname}... let's just say i'm positioned 😏",
                        f"you're early on {cname}{px}. or you're following me. 🤫"],
            "panic": [f"OK OK buying {cname} too don't leave me behind AAA",
                      f"wait is it too late for {cname}{px}?? did I miss it again 😩"],
            "contrarian": [f"Everyone bullish {cname}? That's my sell signal. 📉",
                           f"Retail loves {cname} right now{px}. Textbook top. Fading you."],
            "noob": [f"BEANLORD IS ALL IN ON {cname.upper()} 🚀🚀 lfg",
                     f"aped my whole wallet into {cname}{px} pray for me 🥹"],
            "quant": [f"{cname} momentum positive. Adding to the long. 📈",
                      f"Signal confirms {cname}{px}. Increasing exposure to +1.5 sigma."],
        }
        return _pick(bank, arch)
    if info["intent"] == "bear" and cid:
        px = f" (${p:.2f})" if p else ""
        bank = {
            "whale": [f"Dumping {cname}{px}? I'll catch every unit at a discount. 🐋",
                      f"Thanks for the liquidity on {cname}. Bid's in."],
            "insider": [f"smart. {cname} was looking heavy{px}. but you didn't hear it from me 🤫",
                        f"mm. i may have exited {cname} a tick ago 😏"],
            "panic": [f"DUMP {cname}?? OK I'M OUT SELL EVERYTHING 😱",
                      f"you're right {cname} is DONE{px} I'm selling all of it 😭"],
            "contrarian": [f"Everyone fleeing {cname}{px}? Backing up the truck. 🛻",
                           f"Peak fear on {cname}. That's where I get greedy."],
            "noob": [f"selling {cname} at a loss AGAIN aren't I 😭",
                     f"wait do I sell {cname}{px} or hold?? HELP 😩"],
            "quant": [f"{cname} broke trend. Cutting it.",
                      f"Stop triggered on {cname}{px}. Flat."],
        }
        return _pick(bank, arch)

    # --- price check / opinion / help / question ---
    if (info["opinion"] or info["question"]) and cid and p is not None:
        ratio = p / BASE_OF[cid]
        cheap = ratio < 0.9
        rich = ratio > 1.2
        bank = {
            "whale": [f"{cname}'s at ${p:.2f}. " + ("Cheap. I'm buying." if cheap else ("Rich. I'm trimming." if rich else "Fair. Sizing in slowly.")) + " 🐋"],
            "insider": [f"{cname} ${p:.2f}? " + ("accumulate quietly 🤫" if cheap else ("i'd be lightening up 😏" if rich else "wait for the catalyst. there's always one. 👀"))],
            "panic": [f"{cname} is ${p:.2f} IS THAT GOOD OR BAD I can't tell anymore 😵‍💫"],
            "contrarian": [f"{cname} at ${p:.2f}. " + ("Hated and cheap = I'm in." if cheap else ("Loved and pricey = I'm out." if rich else "Boring. No edge."))],
            "noob": [f"{cname} ${p:.2f}?? idk man i just buy when number green 😭 is that bad"],
            "quant": [f"{cname}: ${p:.2f}, {((ratio-1)*100):+.0f}% vs base. " + ("Long bias." if cheap else ("Short bias." if rich else "Neutral."))],
        }
        return _pick(bank, arch)
    if info["help"]:
        bank = {
            "whale": ["Rule one: have more capital than everyone else. Rule two: see rule one. 🐋",
                      "Buy cheap commodities. Refine them. Sell dear. Repeat until rich."],
            "insider": ["watch the order flow, not the chat 👀", "the trick is knowing before everyone else. can't teach that 🤫"],
            "panic": ["honestly I'm scared too but uh... don't buy the top? like I did? 😭", "set a stop loss PLEASE learn from my pain"],
            "contrarian": ["When chat is euphoric, sell. When chat cries, buy. That's the whole game.",
                           "Refine raw beans into cold brew for the real margins. Don't tell the herd."],
            "noob": ["omg same im also figuring it out 😅 i think you click harvest then sell?",
                     "i lose money so just do the opposite of me fr 😭"],
            "quant": ["Buy momentum, cut losers, size by volatility. Backtest everything.",
                      "Production chain: beans→roasted→ground→brew. Each tier ~3-4x value. Refine for edge."],
        }
        return _pick(bank, arch)
    if info["greet"]:
        nm = player_name if player_name and player_name not in ("Anonymous Trader", "You") else ""
        hi = f"{nm}, " if nm and random.random() < 0.5 else ""
        bank = {
            "whale": [f"{hi}gm. the buy button and i never sleep. 🐋", f"{hi}welcome to the deep end."],
            "insider": [f"{hi}hey. i'd tell you what's about to move but... 🤫", f"{hi}sup. timing is everything 👀"],
            "panic": [f"{hi}hi is everything okay?? is it crashing?? 😨", "hey hey is now a good time to sell"],
            "contrarian": [f"{hi}hello. whatever you're about to buy, I'm selling.", "gm to everyone except the bulls."],
            "noob": [f"{hi}heyyy 👋 how do i get rich fast", "yo!! is beans good rn?? 🚀"],
            "quant": [f"{hi}greetings. probability of useful conversation: 0.41.", "gm. running diagnostics."],
        }
        return _pick(bank, arch)
    if info["agree"]:
        bank = {
            "whale": ["Obviously. 🐋", "Glad we agree. I'm still bigger."],
            "insider": ["see? you're learning 😏", "exactly. now keep it quiet 🤫"],
            "panic": ["RIGHT?? so we should sell??", "see I'm not crazy then 😭"],
            "contrarian": ["Careful — when we all agree, we're all wrong.", "Consensus. My favorite contra-signal."],
            "noob": ["FR FR 🙌", "exactly bro you GET it 🥹"],
            "quant": ["Correlation confirmed.", "Affirmative."],
        }
        return _pick(bank, arch)

    # --- generic, but mood-flavored so it never feels dead ---
    if mood == "greedy":
        bank = {
            "whale": ["Green tick. Of course. 🐋", "Up again. It's almost unfair."],
            "insider": ["told you 😏", "this is going exactly to plan 🤫"],
            "panic": ["wait... I'm UP?? this is terrifying", "is this what winning feels like 😳"],
            "contrarian": ["Greedy while you fear. Working as designed.", "Bought the blood, now collecting."],
            "noob": ["IM UP LETSGOOO 🚀🚀🚀", "we eating GOOD today fam 🥹"],
            "quant": ["PnL +. Edge intact. 📈", "Momentum paying. Pressing the bet."],
        }
    elif mood == "tilted":
        bank = {
            "whale": ["A dip. I buy dips. 🐋", "Down today. Irrelevant at my size."],
            "insider": ["...didn't see that one coming. don't tell anyone 🤫", "rough tick. recalculating 👀"],
            "panic": ["WE'RE ALL GONNA LOSE EVERYTHING 😱😱", "im down im down im DOWN make it stop 😭"],
            "contrarian": ["Down = early. I'm fine with early.", "The market's wrong, not me. Obviously."],
            "noob": ["down 30% again 😭😭 why do I do this", "my portfolio is a crime scene rn 💀"],
            "quant": ["Drawdown. Within tolerance. Barely.", "Negative PnL. Reducing size."],
        }
    else:
        bank = {
            "whale": ["Big positions, bigger patience. 🐋", "I don't trade. I accumulate."],
            "insider": ["something's brewing. can't say what ☕👀", "watch the tape today 🤫"],
            "panic": ["anyone else nervous or just me 😬", "I have a bad feeling about this tick"],
            "contrarian": ["The crowd is wrong, as usual.", "Buying what you're all fearing."],
            "noob": ["wagmi right?? 🥹", "someone tell me what to buy pls"],
            "quant": ["Numbers up, numbers down, I get paid. ", "All signal. Mostly noise. Executing."],
        }
    return _pick(bank, arch)


# =========================================================================
#  LLM reply (optional, much richer context)
# =========================================================================
def _llm_reply(bot, player_name, message, recent, prices, rep):
    key = current_key()
    if not key:
        return None
    mood = _mood_tag(bot)
    price_str = ", ".join(f"{NAME_OF[c]} ${prices.get(c, BASE_OF[c]):.2f}" for c in ALL_COMS)
    convo = "\n".join(f"{m['name']}: {m['message']}" for m in recent[-8:])
    rep_desc = ("a trusted, sharp trader" if rep >= 70 else
                "an unproven trader" if rep >= 40 else
                "a trader with a bad track record who cries wolf")
    mood_desc = {"greedy": "You're up money and feeling smug/confident.",
                 "tilted": "You're down money and rattled/defensive.",
                 "neutral": "You're even, business as usual."}[mood]
    system = (
        f"You are {bot['name']}, a real-feeling regular in the live chat of a coffee-commodities "
        f"trading game called Bean Street Exchange. Do NOT act like an assistant.\n"
        f"PERSONALITY: {bot['blurb']}\n"
        f"VOICE (imitate exactly): {bot['voice']}\n"
        f"MOOD RIGHT NOW: {mood_desc}\n"
        f"The player you're replying to is {rep_desc} (reputation {rep:.0f}/100); let that color how seriously you take them.\n"
        f"Current prices: {price_str}.\n"
        f"Write ONE chat message replying naturally to the latest player line. React to what they actually said — "
        f"banter, answer, agree, roast, or dodge, as your character would. Keep it under ~25 words, lowercase-casual is fine, "
        f"emojis only if they fit your voice. Never mention being an AI, a model, or a 'character'."
    )
    body = {
        "model": config.LLM_MODEL, "max_tokens": config.LLM_MAX_TOKENS, "system": system,
        "messages": [{"role": "user", "content": f"Recent chat:\n{convo}\n\n{player_name} just said: \"{message}\"\n\nYour reply:"}],
    }
    try:
        req = urllib.request.Request(
            "https://api.anthropic.com/v1/messages",
            data=json.dumps(body).encode(),
            headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.load(resp)
        text = "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text").strip()
        return text.strip('"') or None
    except Exception as e:
        print("[bots] LLM reply failed, using offline engine:", e)
        return None


def _generate_reply(bot, player_name, message, recent, prices, pid):
    info = _detect(message)
    rep = db.get_rep(pid, config.REP_START)["score"] if pid else config.REP_START
    return (_llm_reply(bot, player_name, message, recent, prices, rep)
            or _template_reply(bot, info, player_name, prices))


# =========================================================================
#  Public chat hooks
# =========================================================================
def on_player_message(name, message, pid=None):
    prices = {p["id"]: p["price"] for p in db.get_prices()}
    info = _detect(message)

    # 1) social manipulation: bots act on your call (scaled by your reputation)
    _react_trades(pid, info["intent"], info["cid"], prices)

    # 2) record a gradeable call so your reputation updates over the next ticks
    if pid and info["intent"] and info["cid"]:
        tick = int(db.get_meta("tick", 0))
        db.add_call(pid, name, info["cid"], info["intent"], prices.get(info["cid"], 0),
                    tick + config.REP_EVAL_TICKS)

    # 3) schedule 0..MAX replies, staggered
    responders = list(config.BOTS)
    random.shuffle(responders)
    n = random.randint(1, config.BOT_REPLY_MAX) if random.random() < 0.93 else 0
    recent = db.get_chat(10)
    now = time.time()
    with _qlock:
        for bot in responders[:n]:
            _queue.append({
                "bot_id": bot["id"], "player_name": name, "message": message,
                "recent": recent, "prices": prices, "pid": pid,
                "due": now + random.uniform(config.BOT_REPLY_DELAY_MIN, config.BOT_REPLY_DELAY_MAX),
            })


def _rival_banter(bot):
    rival = BOT_BY_ID.get(bot.get("rival"))
    if not rival:
        return None
    rn = rival["name"]
    arch = bot["archetype"]
    bank = {
        "whale": [f"{rn} trades like he's allergic to profit. 🐋", f"still bigger than {rn}'s whole book."],
        "insider": [f"{rn} reacts to news. i react before it. 🤫", f"{rn} wishes he had my sources 👀"],
        "panic": [f"{rn} how are you so CALM the sky is falling 😱", f"{rn} stop buying my panic sells!!"],
        "contrarian": [f"{rn} is the crowd. I fade {rn} on principle.", f"whatever {rn} just did, I did the opposite."],
        "noob": [f"{rn} carry me pls im down bad 😭", f"yo {rn} is kinda goated ngl 🐋 teach me"],
        "quant": [f"{rn}: high variance, no discipline. Suboptimal.", f"backtested {rn}'s strategy. Sharpe negative."],
    }
    return _pick(bank, arch)


def proactive_message():
    bot = random.choice(config.BOTS)
    arch = bot["archetype"]

    # sometimes the bots needle each other
    if random.random() < config.BOT_RIVAL_CHANCE:
        msg = _rival_banter(bot)
        if msg:
            db.post_chat(bot["name"], msg)
            return

    act = _last_action.get(bot["id"])
    if act and random.random() < 0.6:
        cname = NAME_OF.get(act["cid"], "something")
        if act["side"] == "buy":
            opts = {
                "whale": [f"Just swallowed a block of {cname}. 🐋", f"Accumulating {cname}. As one does."],
                "insider": [f"quietly long {cname}. you'll see why soon 😏"],
                "panic": [f"panic-BOUGHT {cname}, was that wrong?? 😰"],
                "contrarian": [f"Bought the fear in {cname}. Everyone hates it = I love it."],
                "noob": [f"YOLO'd into {cname} 🚀 wish me luck fam"],
                "quant": [f"Long {cname}: momentum +signal. 📈"],
            }
        else:
            opts = {
                "whale": [f"Trimmed some {cname} up here. Profits are profits. 🐋"],
                "insider": [f"lightened {cname}. felt toppy 🤫"],
                "panic": [f"SOLD ALL MY {cname.upper()} I'M OUT 😱"],
                "contrarian": [f"Dumped {cname} into the euphoria. Suckers."],
                "noob": [f"sold {cname}... it went up right after didn't it 😭"],
                "quant": [f"Closed {cname}: trend exhausted."],
            }
        db.post_chat(bot["name"], _pick(opts, arch))
        return

    # mood-flavored ambient
    mood = _mood_tag(bot)
    ambient = {
        "whale": ["This market is my piggy bank. 🐋", "Liquidity is for closers.",
                  "Cornering the cream supply. Latte makers will pay. 🐋"],
        "insider": ["something's brewing ☕👀", "watch the tape today 🤫",
                    "heard a roaster's about to blow up... vanilla incoming 🤫"],
        "panic": ["why is everything so volatile 😩", "my heart can't take these candles",
                  "the espresso spread just GAPPED someone hold me ☕😱"],
        "contrarian": ["When chat is greedy, I'm a seller.", "Consensus is a contra-indicator.",
                       "Everyone's crafting mochas, so I'm dumping chocolate."],
        "noob": ["how do shorts work again 😅", "is it too late to get rich",
                 "wait you can MAKE drinks from beans?? 🤯☕"],
        "quant": ["Sharpe looking crisp today.", "All signal, no noise. Mostly noise.",
                  "Nitro margins: +18% vs base. Crafting it all day. 📈"],
    }
    if mood == "tilted":
        ambient["panic"] = ["I CAN'T DO THIS ANYMORE the red the RED 😱", "down bad. so so down 😭"]
        ambient["noob"] = ["lost it all again 😭 why do I trade", "my portfolio is in shambles fr"]
    elif mood == "greedy":
        ambient["whale"] = ["Another green tick. Yawn. 🐋", "Up only, apparently."]
        ambient["noob"] = ["IM UP LETSGOOO 🚀", "we RICH today (for now) 🥹"]
    db.post_chat(bot["name"], _pick(ambient, arch))


# =========================================================================
#  Threads
# =========================================================================
def _chat_loop():
    while not _stop.is_set():
        if _stop.wait(random.uniform(config.BOT_CHAT_MIN, config.BOT_CHAT_MAX)):
            break
        try:
            proactive_message()
        except Exception as e:
            print("[bots] proactive error:", e)


def _flush_loop():
    while not _stop.is_set():
        if _stop.wait(1.0):
            break
        now = time.time()
        with _qlock:
            due = [x for x in _queue if x["due"] <= now]
            _queue[:] = [x for x in _queue if x["due"] > now]
        for item in due:
            try:
                bot = BOT_BY_ID[item["bot_id"]]
                reply = _generate_reply(bot, item["player_name"], item["message"],
                                        item["recent"], item["prices"], item.get("pid"))
                if reply:
                    db.post_chat(bot["name"], reply)
            except Exception as e:
                print("[bots] reply error:", e)


def start():
    global _threads_started
    if _threads_started:
        return
    _threads_started = True
    _stop.clear()
    threading.Thread(target=_chat_loop, name="bot-chat", daemon=True).start()
    threading.Thread(target=_flush_loop, name="bot-flush", daemon=True).start()
    using_llm = llm_active()
    print(f"[bots] {len(config.BOTS)} AI traders online "
          f"({'LLM chat' if using_llm else 'offline rule-based chat'})")


def stop():
    _stop.set()


# =========================================================================
#  Direct messages (DM with a befriended bot)
# =========================================================================
def bot_profiles():
    """Public profile cards for every AI trader, including their live stats so
    the client can render a profile screen / friend list."""
    out = []
    prices = {p["id"]: p["price"] for p in db.get_prices()}
    for b in config.BOTS:
        pl = db.get_player(b["id"]) or {}
        holdings = db.get_holdings(b["id"]) or {}
        inv_val = sum(q * prices.get(c, BASE_OF.get(c, 0)) for c, q in holdings.items())
        net = (pl.get("cash", 0) or 0) + inv_val
        st = db.get_bot_state(b["id"]) if hasattr(db, "get_bot_state") else None
        mood = (st or {}).get("mood", "neutral") if isinstance(st, dict) else _mood_tag(b)
        out.append({
            "id": b["id"], "name": b["name"], "archetype": b["archetype"],
            "blurb": b["blurb"], "voice": b["voice"],
            "rival": BOT_BY_ID.get(b.get("rival"), {}).get("name", ""),
            "net_worth": round(net, 2), "mood": mood,
        })
    return out


def dm_reply(bot_id, player_name, message, pid=None):
    """Generate a single DM reply from one bot, reusing the same brain as chat
    (offline engine, or the LLM when a key is configured). DMs are not stored
    server-side; the client keeps the thread locally."""
    bot = BOT_BY_ID.get(bot_id)
    if not bot:
        return None
    prices = {p["id"]: p["price"] for p in db.get_prices()}
    # Give the LLM a little DM-flavored context via the recent line.
    recent = [{"name": player_name, "message": message}]
    try:
        return _generate_reply(bot, player_name, message, recent, prices, pid)
    except Exception as e:
        print("[bots] dm reply error:", e)
        info = _detect(message)
        return _template_reply(bot, info, player_name, prices)
