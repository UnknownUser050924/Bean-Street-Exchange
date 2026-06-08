/* =========================================================================
   Bean Street Exchange v3 — client engine

   v3 adds: a beans→roasted→ground→cold-brew production chain (Refinery),
   trading upgrades (Market Terminal order-flow, Broker no-fee), a day/night
   season clock that shifts demand, futures contracts, plant-a-rumor, a
   reputation system, sound effects, animated price ticks, a chat typing
   indicator, and AI traders with moods + rivalries. Also fixes the upgrade
   rate display so owning N generators shows the real combined +N/sec.
   ========================================================================= */

const API = {
  async get(url) {
    const r = await fetch(url);
    if (!r.ok) throw await r.json().catch(() => ({ error: r.statusText }));
    return r.json();
  },
  async post(url, body) {
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw data;
    return data;
  },
};

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const SAVE_KEY = 'bse_save_v6';
// Older keys we'll migrate from, newest first, so upgrading versions never wipes
// a returning player's progress.
const LEGACY_SAVE_KEYS = ['bse_save_v5', 'bse_save_v4', 'bse_save_v3', 'bse_save_v2'];

const State = {
  playerId: null,
  name: 'Anonymous Trader',
  cash: 0,
  shares: 0,
  inventory: {},
  upgrades: {},
  netWorth: 0,
  history: [],
  alerts: [],
  muted: false,
  volume: 1,           // master SFX volume 0–1 (v14)
  apiKey: '',          // Anthropic key for LLM chat (stored locally)
  llmChoiceMade: false, // whether the first-launch popup has been answered
  compactNumbers: true, // 26.7K vs 26,712.50
  onboardingDone: false,
  stats: { clicks: 0, trades: 0, refined: 0, rumors: 0, blackMarket: 0, prestiges: 0 },
  pp: 0,                // prestige points to spend
  perks: { deeproast: 0, bulk: 0, logistics: 0, daytrader: 0, nestegg: 0 },
  missionsClaimed: [],  // ids of claimed missions
  autoTraders: [],      // [{cid}]
  contract: null,       // current exchange contract
  achievements: [],     // unlocked achievement ids
  autoSells: [],        // [{cid, price}] auto-sell triggers
  gender: '',           // optional, shown on profile
  avatar: '',           // dataURL of uploaded profile image
  farmPlots: 0,         // F7 Bean Farm land plots
  options: [],          // F8 open option bets [{id,cid,dir,strike,premium,settleTick}]
  rivalries: {},        // F5 botName -> points (+ally / -rival)
  newsCount: 0,         // F11 headlines published
  musicOn: false,       // F9 dynamic soundtrack toggle
  taOn: false,          // F6 technical-analysis overlay toggle
  account: null,        // {email, token} when signed in (null = anonymous)
  nwHistory: [],        // NF1 net-worth samples [{t, nw}]
  lastSeen: 0,          // NF3 timestamp of last save (for offline income)
  missionToasts: [],    // R1 ids of missions already toasted (avoid spam)
  contractToasted: false, // R1 whether current contract already toasted
  automation: null,     // R2 {on, rules:{}, log:[]} — initialized in load()
  friends: [],          // v15.1 bot ids the player has added as friends
  dms: {},              // v15.1 bot_id -> [{from:'me'|'bot', text, ts}]
  // --- v15.3 ---
  shop: {},             // fixture_id -> owned count (Coffee Shop idle+prestige)
  shopBank: 0,          // accrued (unsynced) shop income buffer for offline calc
  shopStaff: {},        // v15.4 staff_id -> hired level (income multiplier)
  shopCampaign: null,   // v15.4 {id, mult, until} active marketing boost
  shopDailyAt: 0,       // v15.4 timestamp of last claimed daily perk
  shopTips: 0,          // v15.4 lifetime tip-jar collections (stat)
  badges: [],           // earned event/achievement badge ids
  recipeChoice: {},     // station_id -> chosen recipe id (manual craft picker)
  craftCounts: {},      // commodity_id -> total crafted (for missions/stats)
  autoSellRules: [],    // v15.3 per-commodity [{cid, pct}] auto-sell targets
  pitStreak: 0,         // v15.3 Bean Pit hot-streak counter
  pitRisk: 'normal',    // v15.3 Safe/Normal/Degen
  pitHistory: [],       // v15.3 recent roll outcomes
  watchlist: [],        // v17 up to 4 pinned commodity ids for quick buy/sell
  pinnedAch: [],        // v17 up to 3 achievement ids pinned to public profile
  _lastSeasonId: null,  // v17 season badge detection
};

let CONFIG = { commodities: [], upgrades: [], tick_seconds: 10, buy_fee: 0.02, phases: [] };
let MARKET = { prices: [], history: {}, news: [], season: null, flow: {} };
let priceMap = {};
let prevPriceMap = {};
let lastShorts = [];
let lastFutures = [];
let knownFutureIds = new Set();
let selectedCom = 'beans';
let sessionStartNW = null;
let chartGeo = null;
let myRep = { score: 50, hits: 0, misses: 0 };
let typingTimer = null;
let lastChatCount = 0;
let pfDraft = { avatar: '' };

// ---- Save / load -----------------------------------------------------------
function load() {
  let raw = null;
  try {
    raw = localStorage.getItem(SAVE_KEY);
    if (!raw) {
      // First run on this version: migrate the most recent legacy save if any.
      for (const k of LEGACY_SAVE_KEYS) {
        const old = localStorage.getItem(k);
        if (old) { raw = old; break; }
      }
    }
    if (raw) Object.assign(State, JSON.parse(raw));
  } catch (e) {}
  if (!State.playerId) State.playerId = uuid();
  State.inventory = State.inventory || {};
  State.upgrades = State.upgrades || {};
  State.history = State.history || [];
  State.alerts = State.alerts || [];
  // v7 defaults + migration
  State.stats = Object.assign({ clicks: 0, trades: 0, refined: 0, rumors: 0, blackMarket: 0, prestiges: 0 }, State.stats || {});
  State.perks = Object.assign({ deeproast: 0, bulk: 0, logistics: 0, daytrader: 0, nestegg: 0 }, State.perks || {});
  if (typeof State.pp !== 'number') State.pp = 0;
  State.missionsClaimed = State.missionsClaimed || [];
  State.autoTraders = State.autoTraders || [];
  State.achievements = State.achievements || [];
  State.autoSells = State.autoSells || [];
  State.farmPlots = State.farmPlots || 0;
  State.options = State.options || [];
  State.rivalries = State.rivalries || {};
  if (typeof State.newsCount !== 'number') State.newsCount = 0;
  State.musicOn = !!State.musicOn;
  State.taOn = !!State.taOn;
  State.account = State.account || null;
  State.nwHistory = State.nwHistory || [];
  State.friends = State.friends || [];
  State.dms = State.dms || {};
  // --- v15.3 defaults ---
  State.shop = State.shop || {};
  if (typeof State.shopBank !== 'number') State.shopBank = 0;
  State.shopStaff = State.shopStaff || {};
  State.shopCampaign = State.shopCampaign || null;
  if (typeof State.shopDailyAt !== 'number') State.shopDailyAt = 0;
  if (typeof State.shopTips !== 'number') State.shopTips = 0;
  State.badges = State.badges || [];
  State.recipeChoice = State.recipeChoice || {};
  State.craftCounts = State.craftCounts || {};
  State.autoSellRules = State.autoSellRules || [];
  if (typeof State.pitStreak !== 'number') State.pitStreak = 0;
  State.pitRisk = State.pitRisk || 'normal';
  if (!Array.isArray(State.watchlist)) State.watchlist = [];
  if (!Array.isArray(State.pinnedAch)) State.pinnedAch = [];
  if (State._lastSeasonId === undefined) State._lastSeasonId = null;
  State.pitHistory = State.pitHistory || [];
  State.timeline = State.timeline || [];
  State.lastSeen = State.lastSeen || 0;
  State.missionToasts = State.missionToasts || [];
  if (typeof State.contractToasted !== 'boolean') State.contractToasted = false;
  State.automation = Object.assign({
    on: false,
    rules: { claimMissions: true, buyGenerators: false, sellHigh: false, refine: false, fulfillContracts: false,
             autoPrestige: false, autoHire: false, autoCollect: false, autoClick: false, autoBuyBlackMarket: false,
             autoBuyFarm: false, autoBuyTrading: false,
             // --- v15.3: 6 new rules ---
             autoUpgradeRefiners: false, autoManageShorts: false, autoPlantRumors: false,
             autoSellPerCommodity: false, autoCraftDrinks: false, scheduleByPhase: false,
             // --- v20: 7 new rules + 3 locked v21 placeholders ---
             autoNewsReact: false, autoHedgeWarning: false, autoRebalance: false,
             autoRouteManage: false, autoTipJarAll: false, autoExpandLocation: false, autoResearch: false,
             autoEarnInsight: false, autoReduceLeverage: false, autoIPOTargets: false },
    sellThreshold: 8, // % above baseline to auto-sell
    lastPrestigePoints: 0, // smart auto-prestige: hold for a bigger payout
    activePhases: { morning: true, midday: true, evening: true, night: true }, // v15.3 scheduler
    rumorRepMin: 65,  // v15.3 only plant rumors above this rep
    log: [],
  }, State.automation || {});
  if (!State.automation.rules) State.automation.rules = { claimMissions: true, buyGenerators: false, sellHigh: false, refine: false, fulfillContracts: false, autoPrestige: false, autoHire: false, autoCollect: false };
  // ensure newer rule keys exist for returning v13 players
  const _rd = { autoPrestige: false, autoHire: false, autoCollect: false, autoClick: false, autoBuyBlackMarket: false, autoBuyFarm: false, autoBuyTrading: false, autoUpgradeRefiners: false, autoManageShorts: false, autoPlantRumors: false, autoSellPerCommodity: false, autoCraftDrinks: false, scheduleByPhase: false, autoNewsReact: false, autoHedgeWarning: false, autoRebalance: false, autoRouteManage: false, autoTipJarAll: false, autoExpandLocation: false, autoResearch: false, autoEarnInsight: false, autoReduceLeverage: false, autoIPOTargets: false };
  for (const k in _rd) if (State.automation.rules[k] === undefined) State.automation.rules[k] = _rd[k];
  if (State.automation.lastPrestigePoints === undefined) State.automation.lastPrestigePoints = 0;
  if (!State.automation.activePhases) State.automation.activePhases = { morning: true, midday: true, evening: true, night: true };
  if (typeof State.automation.rumorRepMin !== 'number') State.automation.rumorRepMin = 65;
  State.automation.log = State.automation.log || [];
  if (State.compactNumbers === undefined) State.compactNumbers = true;
  if (State.volume === undefined) State.volume = 1;
  // v18 — new preference toggles (sensible defaults preserve old behaviour)
  State.prefs = Object.assign({
    tierUpPopup: true,      // show the big Tier-Up celebration modal
    dailyCafeBonus: true,   // show/enable the Daily Café Bonus reward
    toasts: true,           // pop-up toast notifications
    confirmPrestige: true,  // ask before prestiging
    reduceMotion: false,    // dampen animations & pulses
    highContrast: false,    // stronger text contrast
  }, State.prefs || {});
  // ============================================================
  //  v20 — new state for the nine-feature update
  // ============================================================
  State.newsLog = Array.isArray(State.newsLog) ? State.newsLog : [];
  State.marketShock = State.marketShock || null; // {cid, kind, ticksLeft, mult}
  State.priceTrail = State.priceTrail || {};
  if (!Array.isArray(State.locations) || !State.locations.length) {
    State.locations = [{ id: 'home', district: 'beanstreet', name: 'Bean Street Café',
      shop: State.shop || {}, shopBank: State.shopBank || 0,
      shopStaff: State.shopStaff || {}, shopCampaign: State.shopCampaign || null }];
  }
  State.activeLocation = State.activeLocation || State.locations[0].id;
  State.seasonalCrafted = State.seasonalCrafted || {};
  State.tradeRoutes = Array.isArray(State.tradeRoutes) ? State.tradeRoutes : [];
  if (typeof State.insight !== 'number') State.insight = 0;
  State.researchUnlocked = Array.isArray(State.researchUnlocked) ? State.researchUnlocked : [];
  State.journalSeen = Array.isArray(State.journalSeen) ? State.journalSeen : [];
  State.ipo = State.ipo || null;
  // legacy: old saves used `shares` for +10% production each. Carry that value
  // into the new Deep Roast perk so returning players keep their production.
  if (!State._migratedV7 && (State.shares || 0) > 0 && State.perks.deeproast === 0) {
    State.perks.deeproast = State.shares;
  }
  State._migratedV7 = true;
  save(); // write under the current key right away (finalizes any migration)
}
function buildSaveBlob() {
  if (typeof flushActiveLocation === 'function') flushActiveLocation();
  return JSON.stringify(buildSaveObj());
}
function buildSaveObj() {
  return {
      playerId: State.playerId, name: State.name, cash: State.cash, shares: State.shares,
      inventory: State.inventory, upgrades: State.upgrades,
      history: State.history.slice(0, 60), alerts: State.alerts, muted: State.muted,
      volume: State.volume,
      apiKey: State.apiKey, llmChoiceMade: State.llmChoiceMade,
      compactNumbers: State.compactNumbers, onboardingDone: State.onboardingDone,
      stats: State.stats, pp: State.pp, perks: State.perks,
      missionsClaimed: State.missionsClaimed, autoTraders: State.autoTraders,
      contract: State.contract, _migratedV7: State._migratedV7,
      achievements: State.achievements, autoSells: State.autoSells,
      gender: State.gender, avatar: State.avatar,
      farmPlots: State.farmPlots, options: State.options, rivalries: State.rivalries,
      newsCount: State.newsCount, musicOn: State.musicOn, taOn: State.taOn,
      account: State.account, nwHistory: State.nwHistory.slice(-200), lastSeen: Date.now(),
      missionToasts: State.missionToasts, automation: State.automation,
      friends: State.friends, dms: State.dms,
      shop: State.shop, shopBank: State.shopBank, badges: State.badges,
      shopStaff: State.shopStaff, shopCampaign: State.shopCampaign,
      shopDailyAt: State.shopDailyAt, shopTips: State.shopTips,
      recipeChoice: State.recipeChoice,
      craftCounts: State.craftCounts, autoSellRules: State.autoSellRules,
      pitStreak: State.pitStreak, pitRisk: State.pitRisk, pitHistory: State.pitHistory.slice(-12),
      watchlist: State.watchlist, pinnedAch: State.pinnedAch, _lastSeasonId: State._lastSeasonId,
      timeline: State.timeline.slice(-40),
      prefs: State.prefs,
      newsLog: State.newsLog.slice(-60), marketShock: State.marketShock,
      priceTrail: State.priceTrail, locations: State.locations,
      activeLocation: State.activeLocation, seasonalCrafted: State.seasonalCrafted,
      tradeRoutes: State.tradeRoutes, insight: State.insight,
      researchUnlocked: State.researchUnlocked, journalSeen: State.journalSeen,
      ipo: State.ipo,
  };
}
function save() {
  try {
    localStorage.setItem(SAVE_KEY, buildSaveBlob());
    scheduleCloudSave();
  } catch (e) {}
}

// ---- Sound effects (Web Audio, no files) -----------------------------------
let audioCtx = null;
function ac() {
  if (!audioCtx) { try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
  return audioCtx;
}
function tone(freq, dur, type, gain, when) {
  if (State.muted) return;
  const c = ac(); if (!c) return;
  const t = c.currentTime + (when || 0);
  const o = c.createOscillator(); const g = c.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
  const vol = (State.volume === undefined ? 1 : State.volume);
  g.gain.setValueAtTime((gain || 0.05) * vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g); g.connect(c.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
const sfx = {
  click() { tone(520 + Math.random() * 60, 0.05, 'square', 0.03); },
  harvest() { tone(740, 0.06, 'triangle', 0.04); tone(990, 0.05, 'sine', 0.03, 0.03); },
  sell() { tone(660, 0.07, 'sine', 0.05); tone(880, 0.09, 'sine', 0.05, 0.06); },
  buy() { tone(440, 0.07, 'sine', 0.05); tone(330, 0.08, 'sine', 0.04, 0.05); },
  alert() { tone(1040, 0.09, 'square', 0.05); tone(1040, 0.09, 'square', 0.05, 0.14); },
  error() { tone(180, 0.18, 'sawtooth', 0.05); },
  prestige() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 'triangle', 0.05, i * 0.09)); },
  bot() { tone(300, 0.05, 'sine', 0.025); },
  rumor() { tone(420, 0.1, 'sawtooth', 0.04); tone(560, 0.12, 'sawtooth', 0.04, 0.08); },
};

// ---- Helpers ---------------------------------------------------------------
function fmt(n) {
  if (n === undefined || n === null || isNaN(n)) return '0';
  const a = Math.abs(n);
  if (a >= 1e12) return (n / 1e12).toFixed(2) + 'T';
  if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  if (a >= 1) return n.toFixed(0);
  return n.toFixed(2);
}
function fmtFull(n) {
  if (n === undefined || n === null || isNaN(n)) return '0';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}
// money() respects the compact-numbers setting; money2() is always 2dp (prices).
function money(n) {
  const v = State.compactNumbers ? fmt(Math.abs(n)) : fmtFull(Math.abs(n));
  return (n < 0 ? '-$' : '$') + v;
}
function money2(n) { return '$' + (n || 0).toFixed(2); }
function prodMultiplier() { return (1 + 0.12 * (State.perks.deeproast || 0)) * (1 + (typeof shopGlobalBonus === 'function' ? shopGlobalBonus() : 0)); }
function clickPower() {
  let clickUpgrades = 0;
  for (const up of CONFIG.upgrades) {
    if (up.kind === 'clicker') clickUpgrades += up.rate * owned(up.id);
  }
  return prodMultiplier() + 2 * (State.perks.bulk || 0) + clickUpgrades;
}
// True beans/sec entering the warehouse — this is the single source of truth for
// BOTH the "+N/sec" readout and the actual amount credited to the warehouse each
// second (see gameLoop). It is the literal sum of every passive bean source:
//   • passive generators (their beans/sec)
//   • bean-farm yield
//   • your CLICK POWER — counted once per second so your upgraded taps always
//     contribute to the rate (request #1), even when you're not manually clicking
//   • the auto-click rule's extra 20×/sec burst when that rule is running
// Because the loop credits exactly this number every whole second, the big bean
// counter visibly jumps by the displayed +/sec total instead of "speeding up".
function beanRatePerSec(rates) {
  let r = (rates && rates[MAIN_COMMODITY]) || 0;
  if (State.farmPlots > 0) r += farmYieldPerSec();
  r += clickPower(); // click power is always part of your per-second total
  const a = State.automation;
  if (a && a.on && a.rules && a.rules.autoClick) r += clickPower() * (AUTOCLICK_HZ - 1);
  return r;
}
function refinerSpeed() { return 1 + 0.25 * (State.perks.logistics || 0); }
function commodityById(id) { return CONFIG.commodities.find((x) => x.id === id); }
function commodityName(id) { const c = commodityById(id); return c ? c.name : id; }
const COMMODITY_ICONS = {
  beans: '🫘', milk: '🥛', cups: '🥤', roasted: '🔥', ground: '☕',
  brew: '🧊', machines: '⚙️', merch: '🧢', water: '💧', sugar: '🍬',
};
function commodityIcon(id) { return COMMODITY_ICONS[id] || '📦'; }
function upgradeCost(up) { return Math.ceil(up.base_cost * Math.pow(1.15, State.upgrades[up.id] || 0)); }
function owned(id) { return State.upgrades[id] || 0; }
function hasUpgrade(id) { return owned(id) > 0; }
function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return Math.floor(s) + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  return Math.floor(s / 3600) + 'h ago';
}

// Generators only contribute to per-second commodity production.
function ratePerCommodity() {
  const rates = {};
  for (const up of CONFIG.upgrades) {
    if (up.kind !== 'generator') continue;
    const n = owned(up.id);
    if (n) rates[up.yield_of] = (rates[up.yield_of] || 0) + up.rate * n;
  }
  const m = prodMultiplier();
  for (const k in rates) rates[k] *= m;
  return rates;
}
function inWarehouse(c) { return c.producible || c.craftable; }

// NF3 — when returning after time away, credit capped offline production from
// generators and the Bean Farm. Cap keeps it a nice bonus, not a runaway.
const OFFLINE_CAP_SECONDS = 8 * 3600; // up to 8h of accumulation
function applyOfflineIncome() {
  if (!State.lastSeen) return; // first ever launch — nothing to catch up
  const elapsed = Math.floor((Date.now() - State.lastSeen) / 1000);
  if (elapsed < 60) return; // ignore brief reloads (< 1 min)
  const secs = Math.min(elapsed, OFFLINE_CAP_SECONDS);
  const rates = ratePerCommodity();
  let beansGained = 0, anything = false;
  for (const cid in rates) {
    const gain = rates[cid] * secs;
    if (gain > 0) { State.inventory[cid] = (State.inventory[cid] || 0) + gain; anything = true; if (cid === 'beans') beansGained += gain; }
  }
  if (State.farmPlots > 0) { const fg = farmYieldPerSec() * secs; State.inventory.beans = (State.inventory.beans || 0) + fg; beansGained += fg; anything = true; }
  // v15.3: Coffee Shop passive cash income accrues offline too (capped 8h).
  let shopCash = 0;
  if (typeof shopIncomePerSec === 'function') {
    const shopSecs = Math.min(elapsed, (CONFIG.shop_offline_cap || OFFLINE_CAP_SECONDS));
    shopCash = shopIncomePerSec() * shopSecs;
    if (shopCash > 0) {
      anything = true;
      API.post('/api/grant', { player_id: State.playerId, amount: shopCash }).then((r) => { if (r && typeof r.cash === 'number') { State.cash = r.cash; renderWallet(); } }).catch(() => {});
    }
  }
  if (!anything) return;
  save();
  const mins = Math.round(secs / 60);
  const timeTxt = mins >= 120 ? `${(mins / 60).toFixed(1)}h` : `${mins} min`;
  const capped = elapsed > OFFLINE_CAP_SECONDS ? ' (capped at 8h)' : '';
  const shopTxt = shopCash > 0 ? ` Your café earned ${money(shopCash)}.` : '';
  setTimeout(() => toast(`👋 Welcome back! Your operation ran for ${timeTxt}${capped} and produced ${fmt(beansGained)} beans while away.${shopTxt}`), 800);
}

function inventoryValue() {
  let v = 0;
  for (const c of CONFIG.commodities) v += (State.inventory[c.id] || 0) * (priceMap[c.id] || c.base_price);
  return v;
}
function shortEquity() {
  return lastShorts.reduce((s, x) => s + (x.entry_price * x.qty) + (x.unrealized || 0), 0);
}
function futuresEquity() {
  return lastFutures.reduce((s, f) => s + (f.locked_price * f.qty), 0);
}
function computeNetWorth() {
  State.netWorth = State.cash + inventoryValue() + shortEquity() + futuresEquity();
  return State.netWorth;
}

let toastTimer;
function toast(msg, isErr, opts) {
  // opts: { onClick, duration, actionLabel }
  // v18 — respect the notifications preference (errors always show).
  if (!isErr && State.prefs && State.prefs.toasts === false) return;
  const t = document.getElementById('toast');
  opts = opts || {};
  t.innerHTML = '';
  const span = document.createElement('span');
  span.className = 'toast-msg';
  span.textContent = msg;
  t.appendChild(span);
  if (opts.actionLabel) {
    const a = document.createElement('span');
    a.className = 'toast-action';
    a.textContent = opts.actionLabel;
    t.appendChild(a);
  }
  t.className = 'show' + (isErr ? ' err' : '') + (opts.onClick ? ' clickable' : '');
  // replace any prior click handler
  t.onclick = opts.onClick ? () => { try { opts.onClick(); } finally { t.className = ''; t.onclick = null; } } : null;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; t.onclick = null; }, opts.duration || 2800);
}

// ---- Trade history ---------------------------------------------------------
function pushHistory(side, cid, qty, price) {
  State.history.unshift({ ts: Date.now(), side, cid, qty, price });
  State.history = State.history.slice(0, 60);
  save();
  if (isActive('portfolio')) renderHistory();
}
function renderHistory() {
  const host = document.getElementById('history-list');
  if (!State.history.length) { host.innerHTML = '<div class="empty">No trades yet.</div>'; return; }
  host.innerHTML = State.history.map((h) => `
    <div class="hist-row">
      <div><span class="side-${h.side}">${h.side.toUpperCase()}</span> ${fmt(h.qty)} ${commodityName(h.cid)}</div>
      <div style="text-align:right;">@ ${money2(h.price)}<div class="t">${timeAgo(h.ts)}</div></div>
    </div>`).join('');
}

// =========================================================================
//  LOCAL LOOP
// =========================================================================
const MAIN_COMMODITY = 'beans';
const AUTOCLICK_HZ = 20; // auto-click rule fires 20×/sec (50ms loop)
let lastFrame = performance.now();
let prodAccum = 0; // seconds of passive production not yet applied (1s batching)
let shopFlushAccum = 0; // seconds since last Coffee Shop cash flush to server
let otherLocBank = 0, otherLocFlushAccum = 0; // v20 — non-active café auto-deposit buffer
function gameLoop(now) {
  const dt = Math.min((now - lastFrame) / 1000, 1);
  lastFrame = now;

  const rates = ratePerCommodity();
  const beanRate = beanRatePerSec(rates); // single source of truth (incl. click power)
  // Step passive production once per whole second so the counter visibly JUMPS by
  // the full per-second total (request #1) — e.g. +1.79K at a time — instead of
  // creeping up ever-faster. Beans are credited at exactly the displayed +/sec
  // rate; other commodities use their generator rates. Manual clicks remain instant.
  prodAccum += dt;
  if (prodAccum >= 1) {
    const steps = Math.floor(prodAccum);
    prodAccum -= steps;
    for (const cid in rates) {
      if (cid === MAIN_COMMODITY) continue; // beans handled below at the true combined rate
      State.inventory[cid] = (State.inventory[cid] || 0) + rates[cid] * steps;
    }
    // Beans: credit the exact +/sec the player sees (generators + farm + click power).
    State.inventory.beans = (State.inventory.beans || 0) + beanRate * steps;
    runAutoRefine(steps); // refine in matching whole-second batches
    // v15.3: Coffee Shop passive cash. Active café fills the tip jar (manual collect);
    // v20: every OTHER café auto-credits its income to the bank flush.
    const shopPerSec = (typeof shopIncomePerSec === 'function') ? shopIncomePerSec() : 0;
    if (shopPerSec > 0) {
      State.shopBank += shopPerSec * steps; // active café → tip jar
      shopFlushAccum += steps;
      if (shopFlushAccum >= 10 && State.shopBank > 0) {
        shopFlushAccum = 0;
        const amt = State.shopBank; State.shopBank = 0;
        API.post('/api/grant', { player_id: State.playerId, amount: amt }).then((r) => { if (r && typeof r.cash === 'number') State.cash = r.cash; }).catch(() => { State.shopBank += amt; });
      }
    }
    // Other locations auto-deposit (no tip jar) — keeps the empire earning hands-off.
    if (typeof allLocationsIncomePerSec === 'function' && (State.locations || []).length > 1) {
      const otherPerSec = Math.max(0, allLocationsIncomePerSec() - shopPerSec);
      if (otherPerSec > 0) {
        otherLocBank += otherPerSec * steps;
        otherLocFlushAccum += steps;
        if (otherLocFlushAccum >= 10 && otherLocBank > 0) {
          otherLocFlushAccum = 0;
          const amt2 = otherLocBank; otherLocBank = 0;
          API.post('/api/grant', { player_id: State.playerId, amount: amt2 }).then((r) => { if (r && typeof r.cash === 'number') State.cash = r.cash; }).catch(() => { otherLocBank += amt2; });
        }
      }
    }
  }

  document.getElementById('bean-count').textContent = fmt(Math.floor(State.inventory[MAIN_COMMODITY] || 0));
  // True combined bean rate: passive generators + bean farm + (auto-click contribution
  // when the auto-click rule is running). This is the real beans/sec flowing in, so it
  // stays a steady number instead of just animating faster.
  document.getElementById('bean-rate').textContent = '+' + fmt(beanRate) + ' / sec';
  // harvest-card stat strip (keeps the card full instead of leaving blank space)
  const cp = document.getElementById('click-power');
  if (cp) cp.textContent = '+' + fmt(clickPower());
  const gc = document.getElementById('gen-count');
  if (gc) gc.textContent = CONFIG.upgrades.filter((u) => u.kind === 'generator').reduce((s, u) => s + owned(u.id), 0);
  const wv = document.getElementById('wh-value');
  if (wv) wv.textContent = money(inventoryValue());
  const hi = document.getElementById('harvest-income');
  if (hi) hi.textContent = money2(passiveIncomePerSec(rates)) + '/sec';
  refreshUpgradeButtons();
  renderInventory(rates);
  refreshRefineButtons();
  renderFlowStrip(rates);
  renderSeasonHot();
  computeNetWorth();
  if (sessionStartNW === null) sessionStartNW = State.netWorth;
  renderWallet();
  requestAnimationFrame(gameLoop);
}
function renderWallet() {
  document.getElementById('w-cash').textContent = money2(State.cash);
  document.getElementById('w-networth').textContent = money(State.netWorth);
  const sEl = document.getElementById('w-session');
  if (sEl) {
    const sess = State.netWorth - (sessionStartNW ?? State.netWorth);
    sEl.textContent = (sess >= 0 ? '+' : '') + money(sess);
    sEl.style.color = sess >= 0 ? 'var(--green)' : 'var(--red)';
  }
  const nm = (State.name && State.name !== 'Anonymous Trader') ? State.name : 'Anonymous Trader';
  const an = document.getElementById('avatar-name'); if (an) an.textContent = nm;
  const ad = document.getElementById('avatar-dot');
  if (ad) {
    if (State.avatar) ad.innerHTML = `<img src="${State.avatar}" alt="">`;
    else ad.textContent = nm === 'Anonymous Trader' ? 'AT' : nm.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  }
  const sc = document.getElementById('prestige-share-count');
  if (sc) sc.textContent = State.shares + ' Share' + (State.shares === 1 ? '' : 's');
  const ppc = document.getElementById('pp-count');
  if (ppc) ppc.textContent = State.pp;
  const pb = document.getElementById('prestige-btn');
  if (pb) {
    pb.disabled = State.netWorth < 1_000_000;
    pb.textContent = State.netWorth >= 1_000_000 ? `Liquidate for +${prestigePointsFor(State.netWorth)} PP` : 'Liquidate Company';
  }
  // $/sec readout: shop passive + production auto-income
  const wps = document.getElementById('w-per-sec');
  if (wps) {
    const shopPs = (typeof shopIncomePerSec === 'function') ? shopIncomePerSec() : 0;
    let prodPs = 0;
    if (typeof State.upgrades !== 'undefined') {
      for (const up of Object.values(State.upgrades || {})) {
        if (!up || !up.qty || up.qty <= 0) continue;
        if (up.kind === 'generator') {
          prodPs += up.rate * up.qty * (typeof prodMultiplier === 'function' ? prodMultiplier() : 1) * (priceMap[up.yield_of] || (typeof BASE_OF === 'function' ? BASE_OF(up.yield_of) : 1));
        } else if (up.kind === 'refiner') {
          const inC = Object.entries(up.consumes || {}).reduce((s, [c, q]) => s + q * (priceMap[c] || (typeof BASE_OF === 'function' ? BASE_OF(c) : 1)), 0);
          const outV = Object.entries(up.produces || {}).reduce((s, [c, q]) => s + q * (priceMap[c] || (typeof BASE_OF === 'function' ? BASE_OF(c) : 1)), 0);
          const margin = outV - inC;
          if (margin > 0) prodPs += up.rate * up.qty * (typeof prodMultiplier === 'function' ? prodMultiplier() : 1) * (typeof refinerSpeed === 'function' ? refinerSpeed() : 1) * margin;
        }
      }
    }
    const total = shopPs + prodPs;
    wps.textContent = money2(total) + '/s';
    wps.style.color = total > 0 ? 'var(--green)' : 'var(--ink-dim)';
  }
  // v17 retention: tier progress strip (also detects tier-ups) + daily badge.
  if (typeof renderTierStrip === 'function') renderTierStrip();
  if (typeof renderDaily === 'function' && State.daily) renderDaily();
  // watchlist panel
  if (typeof renderWatchlist === 'function') renderWatchlist();
}

function setupHarvest() {
  const btn = document.getElementById('harvest');
  btn.addEventListener('click', () => {
    const gain = clickPower();
    State.inventory[MAIN_COMMODITY] = (State.inventory[MAIN_COMMODITY] || 0) + gain;
    State.stats.clicks = (State.stats.clicks || 0) + 1;
    sfx.harvest();
  });
}

// =========================================================================
//  UPGRADES (grouped: generators / refiners / trading)  + RATE BUG FIX
// =========================================================================
// Per-upgrade emoji icon for the card layout.
const UPGRADE_ICONS = {
  machine: '☕', grinder: '⚙️', dairy: '🥛', papermill: '📄', franchise: '🏪',
  roaster_st: '🔥', grinder_st: '🌀', brewlab: '🧪', terminal: '📟', broker: '📈',
};
function upIcon(up) { return UPGRADE_ICONS[up.id] || (up.kind === 'refiner' ? '⚗️' : up.kind === 'trading' ? '📊' : '🏭'); }

function upgradeMeta(up) {
  const n = owned(up.id);
  if (up.kind === 'clicker') {
    return `+${fmt(up.rate)} bean per click each${n > 0 ? ` · <span data-rate="${up.id}" style="color:var(--green)">+${fmt(up.rate * n)} total</span>` : ''}`;
  }
  if (up.kind === 'generator') {
    const per = up.rate;
    if (n > 0) {
      const total = per * n * prodMultiplier();
      return `<span data-rate="${up.id}">+${fmt(total)} ${commodityName(up.yield_of)}/sec</span> · ${fmt(per)} each`;
    }
    return `+${fmt(per)} ${commodityName(up.yield_of)}/sec each`;
  }
  if (up.kind === 'refiner') {
    const ins = Object.entries(up.consumes).map(([k, v]) => `${v} ${commodityName(k)}`).join(' + ');
    const outs = Object.entries(up.produces).map(([k, v]) => `${v} ${commodityName(k)}`).join(' + ');
    const auto = n > 0 ? ` · <span data-rate="${up.id}" style="color:var(--green)">auto ${fmt(up.rate * n * prodMultiplier() * refinerSpeed())}/sec</span>` : '';
    return `${ins} → ${outs}${auto}`;
  }
  return `${up.desc || ''} ${n > 0 ? '· <b style="color:var(--green)">ACTIVE</b>' : ''}`;
}

function renderUpgradeGroups() {
  const groups = { clicker: 'upgrade-clicker', generator: 'upgrade-generators', refiner: 'upgrade-refiners', trading: 'upgrade-trading' };
  for (const kind in groups) {
    const host = document.getElementById(groups[kind]);
    host.innerHTML = '';
    for (const up of CONFIG.upgrades) {
      if ((up.kind || 'generator') !== kind) continue;
      const row = document.createElement('div');
      row.className = 'up-row';
      const buyLabel = (up.kind === 'trading' && hasUpgrade(up.id)) ? 'Owned' : money2(upgradeCost(up));
      // Click Power gets a "Max" button (request #5): buys as many levels as you
      // can afford in one tap, and shows the TOTAL cash needed for the whole batch.
      const maxBtn = up.kind === 'clicker'
        ? `<button class="btn sm ghost up-max" data-buymax="${up.id}" title="Buy as many as you can afford">Max</button>` : '';
      row.innerHTML = `
        <div class="up-body">
          <div class="up-name">${up.name} <span class="owned-badge" data-owned="${up.id}" ${owned(up.id) > 0 ? '' : 'hidden'}>×${owned(up.id)}</span></div>
          <div class="meta" data-meta="${up.id}">${upgradeMeta(up)}</div>
          ${up.kind !== 'trading' ? `<div class="be" data-be="${up.id}"></div>` : ''}
        </div>
        <div class="up-buy-col">
          <button class="btn sm up-buy" data-buy="${up.id}">${buyLabel}</button>
          ${maxBtn}
        </div>`;
      host.appendChild(row);
    }
    host.querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', () => buyUpgrade(b.dataset.buy)));
    host.querySelectorAll('[data-buymax]').forEach((b) => b.addEventListener('click', () => buyUpgradeMax(b.dataset.buymax)));
  }
  refreshUpgradeButtons();
}
// How many levels of `up` you can afford right now, and the total cost of that batch.
function maxAffordable(up) {
  let owned0 = State.upgrades[up.id] || 0;
  let budget = State.cash, count = 0, total = 0;
  while (count < 100000) {
    const cost = Math.ceil(up.base_cost * Math.pow(1.15, owned0 + count));
    if (cost > budget) break;
    budget -= cost; total += cost; count++;
  }
  return { count, total };
}
async function buyUpgradeMax(id) {
  const up = CONFIG.upgrades.find((u) => u.id === id);
  if (!up) return;
  const { count, total } = maxAffordable(up);
  if (count <= 0) { toast('Not enough cash for even one level — sell some goods first.', true); sfx.error(); return; }
  try {
    const res = await API.post('/api/spend', { player_id: State.playerId, amount: total });
    State.cash = res.cash;
    State.upgrades[id] = (State.upgrades[id] || 0) + count;
    sfx.buy();
    save(); renderUpgradeGroups(); renderWallet();
    toast(`Maxed ${up.name}: +${count} level${count === 1 ? '' : 's'} for ${money(total)}.`);
  } catch (e) { toast(e.error || 'Max purchase failed', true); sfx.error(); }
}
function refreshUpgradeButtons() {
  for (const up of CONFIG.upgrades) {
    const btn = document.querySelector(`[data-buy="${up.id}"]`);
    if (!btn) continue;
    const isOwnedTrading = up.kind === 'trading' && hasUpgrade(up.id);
    const cost = upgradeCost(up);
    const n = owned(up.id);
    if (isOwnedTrading) { btn.textContent = 'Owned'; btn.disabled = true; btn.classList.remove('affordable'); }
    else {
      btn.textContent = money2(cost);
      const afford = State.cash >= cost;
      btn.disabled = !afford;
      btn.classList.toggle('affordable', afford);
    }
    // live total-cost label on the Max button (request #5)
    const maxBtn = document.querySelector(`[data-buymax="${up.id}"]`);
    if (maxBtn) {
      const { count, total } = maxAffordable(up);
      if (count > 0) {
        maxBtn.innerHTML = `Max <span class="up-max-n">×${count}</span><span class="up-max-cost">${money(total)}</span>`;
        maxBtn.disabled = false;
        maxBtn.classList.add('affordable');
      } else {
        maxBtn.innerHTML = `Max <span class="up-max-cost">—</span>`;
        maxBtn.disabled = true;
        maxBtn.classList.remove('affordable');
      }
    }
    // owned badge (inline ×N)
    const ownedBadge = document.querySelector(`.owned-badge[data-owned="${up.id}"]`);
    if (ownedBadge) {
      ownedBadge.textContent = up.kind === 'trading' ? 'OWNED' : '×' + n;
      ownedBadge.hidden = n <= 0;
    }
    // live-update the rate text (bug fix: scales with `owned`)
    const meta = document.querySelector(`[data-meta="${up.id}"]`);
    if (meta) {
      const rateSpan = meta.querySelector(`[data-rate="${up.id}"]`);
      if (up.kind === 'generator') {
        if (rateSpan && n > 0) rateSpan.textContent = `+${fmt(up.rate * n * prodMultiplier())} ${commodityName(up.yield_of)}/sec`;
        else if (!rateSpan && n > 0) meta.innerHTML = upgradeMeta(up);
      } else if (up.kind === 'refiner') {
        if (rateSpan) rateSpan.textContent = `auto ${fmt(up.rate * n * prodMultiplier() * refinerSpeed())}/sec`;
        if (!rateSpan && n > 0) meta.innerHTML = upgradeMeta(up);
      }
    }
    const beEl = document.querySelector(`[data-be="${up.id}"]`);
    if (beEl) beEl.innerHTML = breakEvenText(up, cost);
  }
}
// Estimated payback time for the *next* unit at current market prices.
function breakEvenText(up, cost) {
  let perSec = 0;
  if (up.kind === 'clicker') {
    return `+${fmt(up.rate)} beans per click · worth ${money2(up.rate * (priceMap.beans || BASE_OF('beans')))}/click`;
  }
  if (up.kind === 'generator') {
    perSec = up.rate * prodMultiplier() * (priceMap[up.yield_of] || BASE_OF(up.yield_of));
  } else if (up.kind === 'refiner') {
    const inCost = Object.entries(up.consumes).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
    const outVal = Object.entries(up.produces).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
    perSec = up.rate * prodMultiplier() * refinerSpeed() * (outVal - inCost);
  }
  if (perSec <= 0) return `<span style="color:var(--ink-dim)">no margin at current prices</span>`;
  const secs = cost / perSec;
  return `pays back in <b>${humanizeSecs(secs)}</b> · ${money2(perSec)}/sec`;
}
function BASE_OF(cid) { const c = commodityById(cid); return c ? c.base_price : 1; }
function humanizeSecs(s) {
  if (s < 90) return Math.max(1, Math.round(s)) + 's';
  if (s < 5400) return Math.round(s / 60) + 'm';
  if (s < 129600) return (s / 3600).toFixed(1) + 'h';
  return (s / 86400).toFixed(1) + 'd';
}
async function buyUpgrade(id) {
  const up = CONFIG.upgrades.find((u) => u.id === id);
  if (up.kind === 'trading' && hasUpgrade(id)) return;
  const cost = upgradeCost(up);
  if (State.cash < cost) { toast('Not enough cash — sell some goods first.', true); sfx.error(); return; }
  try {
    const body = { player_id: State.playerId, amount: cost };
    if (up.kind === 'generator' && up.yield_of === 'beans' && up.base_cost >= 50) { body.pressure_commodity = 'machines'; body.pressure_qty = 1; }
    const res = await API.post('/api/spend', body);
    State.cash = res.cash;
    State.upgrades[id] = (State.upgrades[id] || 0) + 1;
    sfx.buy();
    save(); renderUpgradeGroups(); renderRefinery(); renderWallet();
    if (up.kind === 'trading') { toast(`${up.name} activated.`); updateTerminalUI(); }
  } catch (e) { toast(e.error || 'Purchase failed', true); sfx.error(); }
}

function renderInventory(rates) {
  const host = document.getElementById('inventory');
  const want = CONFIG.commodities.filter(inWarehouse).length;
  if (host.childElementCount !== want) {
    host.innerHTML = '';
    for (const c of CONFIG.commodities) {
      if (!inWarehouse(c)) continue;
      const chip = document.createElement('div');
      chip.className = 'wchip';
      chip.innerHTML = `
        <span class="wchip-name">${c.name}</span>
        <span class="wchip-hot" data-hot="${c.id}" hidden title="Trading above its usual price — good time to sell">↑</span>
        <span class="wchip-qty" data-inv="${c.id}">0</span>
        <button class="qsell" data-qsell="${c.id}" title="Sell all on the market">Sell</button>`;
      host.appendChild(chip);
    }
    host.querySelectorAll('[data-qsell]').forEach((b) => b.addEventListener('click', () => sellAll(b.dataset.qsell)));
  }
  for (const c of CONFIG.commodities) {
    if (!inWarehouse(c)) continue;
    const el = host.querySelector(`[data-inv="${c.id}"]`);
    if (el) el.textContent = fmt(State.inventory[c.id] || 0);
    const qb = host.querySelector(`[data-qsell="${c.id}"]`);
    if (qb) qb.disabled = (State.inventory[c.id] || 0) < 0.01;
    // H4 — smart-sell indicator when price is meaningfully above baseline
    const hot = host.querySelector(`[data-hot="${c.id}"]`);
    if (hot) {
      const above = pctAboveBaseline(c.id);
      const show = above >= 6 && (State.inventory[c.id] || 0) >= 1;
      hot.hidden = !show;
      if (show) hot.textContent = `↑ +${above.toFixed(0)}%`;
    }
  }
}

// =========================================================================
//  REFINERY (production chain)
// =========================================================================
function refiners() { return CONFIG.upgrades.filter((u) => u.kind === 'refiner'); }

// Estimated passive $/sec: net value created per second by generators + refiners
// at current market prices (refiner value = output value minus input value).
function passiveIncomePerSec(rates) {
  let v = 0;
  for (const cid in rates) v += rates[cid] * (priceMap[cid] || BASE_OF(cid));
  for (const up of refiners()) {
    const n = owned(up.id); if (!n) continue;
    const tput = up.rate * n * prodMultiplier() * refinerSpeed();
    const inCost = Object.entries(up.consumes).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
    const outVal = Object.entries(up.produces).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
    v += tput * (outVal - inCost);
  }
  return v;
}

// Live production-chain throughput strip: Beans → Roasted → Ground → Cold Brew.
function renderFlowStrip(rates) {
  const host = document.getElementById('flow-strip');
  if (!host) return;
  const chain = ['beans', 'roasted', 'ground', 'brew', 'espresso', 'latte', 'signature'];
  const tputOut = {}; // units/sec each refiner produces of its output
  for (const up of refiners()) {
    const n = owned(up.id); if (!n) continue;
    const t = up.rate * n * prodMultiplier() * refinerSpeed();
    for (const [c, q] of Object.entries(up.produces)) tputOut[c] = (tputOut[c] || 0) + q * t;
  }
  const beanGen = (rates && rates.beans) || 0;
  const flowOf = (cid) => cid === 'beans' ? beanGen : (tputOut[cid] || 0);
  host.innerHTML = chain.map((cid, i) => {
    const have = Math.floor(State.inventory[cid] || 0);
    const f = flowOf(cid);
    const active = f > 0 || have > 0;
    const node = `<div class="flow-node ${active ? 'on' : ''}">
        <div class="fn-name">${commodityName(cid)}</div>
        <div class="fn-have">${fmt(have)}</div>
        <div class="fn-rate">${f > 0 ? '+' + fmt(f) + '/s' : '—'}</div>
      </div>`;
    const arrow = i < chain.length - 1 ? `<div class="flow-arrow ${tputOut[chain[i + 1]] > 0 ? 'on' : ''}">→</div>` : '';
    return node + arrow;
  }).join('');
}

// Show which commodities are in higher demand this time of day.
function renderSeasonHot() {
  const host = document.getElementById('season-hot');
  if (!host || !MARKET.season) return;
  const demand = MARKET.season.demand || {};
  const hot = Object.keys(demand).filter((k) => demand[k] > 1)
    .sort((a, b) => demand[b] - demand[a]);
  const label = `<span class="sh-label"><span class="sh-emoji">${MARKET.season.emoji}</span> HOT NOW</span>`;
  if (!hot.length) {
    host.innerHTML = `${label}<span class="sh-steady">${MARKET.season.name} · demand steady</span>`;
    return;
  }
  const pills = hot.map((k) => {
    const pct = Math.round((demand[k] - 1) * 100);
    const tier = pct >= 40 ? 'p3' : pct >= 20 ? 'p2' : 'p1';
    return `<span class="hot-pill ${tier}"><span class="hp-ico">${commodityIcon(k)}</span>${commodityName(k)}<b>+${pct}%</b></span>`;
  }).join('');
  host.innerHTML = `${label}<span class="hot-pills">${pills}</span>`;
}


// v15.3: a station may offer several recipes. The chosen one (recipeChoice) is
// used for the manual craft buttons; auto-refine always uses the default
// (consumes/produces) so passive output is predictable.
function stationRecipes(up) {
  if (up.recipes) return up.recipes;
  // legacy single-recipe stations
  const out = Object.keys(up.produces)[0];
  return { [out]: up.consumes };
}
function activeRecipeId(up) {
  const recs = stationRecipes(up);
  const chosen = State.recipeChoice[up.id];
  if (chosen && recs[chosen]) return chosen;
  // default to the station's auto recipe (first produces key)
  const def = Object.keys(up.produces)[0];
  return recs[def] ? def : Object.keys(recs)[0];
}
function recipeConsumes(up, recipeId) {
  return stationRecipes(up)[recipeId] || up.consumes;
}
function canConvertCount(up, recipeId) {
  const cons = recipeId ? recipeConsumes(up, recipeId) : up.consumes;
  let max = Infinity;
  for (const [cid, need] of Object.entries(cons)) {
    max = Math.min(max, (State.inventory[cid] || 0) / need);
  }
  return max;
}
function doConvert(up, count, recipeId) {
  if (count <= 0) return 0;
  count = Math.min(count, canConvertCount(up, recipeId));
  if (count <= 0) return 0;
  const cons = recipeId ? recipeConsumes(up, recipeId) : up.consumes;
  const prod = recipeId ? { [recipeId]: 1 } : up.produces;
  for (const [cid, need] of Object.entries(cons)) State.inventory[cid] = (State.inventory[cid] || 0) - need * count;
  for (const [cid, out] of Object.entries(prod)) {
    State.inventory[cid] = (State.inventory[cid] || 0) + out * count;
    State.craftCounts[cid] = (State.craftCounts[cid] || 0) + out * count;
    reportCraftProgress(cid, out * count);
  }
  return count;
}
function runAutoRefine(dt) {
  const m = prodMultiplier() * refinerSpeed();
  for (const up of refiners()) {
    const n = owned(up.id);
    if (!n) continue;
    const made = doConvert(up, up.rate * n * m * dt);
    if (made > 0) {
      const outUnits = Object.values(up.produces).reduce((s, v) => s + v * made, 0);
      State.stats.refined = (State.stats.refined || 0) + outUnits;
    }
  }
}
function manualRefine(id, amount) {
  const up = CONFIG.upgrades.find((u) => u.id === id);
  if (!hasUpgrade(id)) { toast(`Buy a ${up.name} first.`, true); sfx.error(); return; }
  const recipeId = activeRecipeId(up);
  let count = amount === 'max' ? Math.floor(canConvertCount(up, recipeId)) : amount;
  count = Math.min(count, Math.floor(canConvertCount(up, recipeId)));
  if (count <= 0) {
    const missing = Object.keys(recipeConsumes(up, recipeId)).map(commodityName).join(', ');
    toast(`Not enough inputs (${missing}).`, true); sfx.error(); return;
  }
  doConvert(up, count, recipeId);
  State.stats.refined = (State.stats.refined || 0) + count;
  sfx.buy();
  toast(`Refined → ${fmt(count)} ${commodityName(recipeId)}`);
  save();
}
function refinerTier(up) {
  // Tier of the station = tier of its primary output commodity.
  const out = Object.keys(up.produces)[0];
  const c = commodityById(out);
  return c ? c.tier : 1;
}
function renderRefinery() {
  const host = document.getElementById('refinery-list');
  host.innerHTML = '';
  // Group stations by output tier for the tiered refinery view.
  const groups = {};
  for (const up of refiners()) {
    const t = refinerTier(up);
    (groups[t] = groups[t] || []).push(up);
  }
  const tierNames = { 1: 'Roasting', 2: 'Grinding', 3: 'Cold Brew', 4: 'Café Menu · Tier 1', 5: 'Café Menu · Tier 2', 6: 'Café Menu · Signature' };
  Object.keys(groups).sort((a, b) => a - b).forEach((t) => {
    const label = document.createElement('div');
    label.className = 'refine-tier-label';
    label.textContent = tierNames[t] || `Tier ${t}`;
    host.appendChild(label);
    for (const up of groups[t]) host.appendChild(refineRow(up));
  });
  host.querySelectorAll('[data-refine]').forEach((b) => b.addEventListener('click', () => {
    const amt = b.dataset.amt === 'max' ? 'max' : parseInt(b.dataset.amt);
    manualRefine(b.dataset.refine, amt);
  }));
  host.querySelectorAll('[data-recipe-sel]').forEach((sel) => sel.addEventListener('change', () => {
    State.recipeChoice[sel.dataset.recipeSel] = sel.value;
    save(); renderRefinery();
  }));
  refreshRefineButtons();
}
function refineRow(up) {
  const unlocked = hasUpgrade(up.id);
  const recs = stationRecipes(up);
  const multi = Object.keys(recs).length > 1;
  const activeId = activeRecipeId(up);
  const cons = recipeConsumes(up, activeId);
  const ins = Object.entries(cons).map(([k, v]) => `${v} ${commodityName(k)}`).join(' + ');
  const out = `1 ${commodityName(activeId)}`;
  const row = document.createElement('div');
  row.className = 'refine-row' + (unlocked ? '' : ' locked');
  let picker = '';
  if (multi && unlocked) {
    const opts = Object.keys(recs).map((rid) => `<option value="${rid}" ${rid === activeId ? 'selected' : ''}>${commodityName(rid)}</option>`).join('');
    picker = `<select class="recipe-sel" data-recipe-sel="${up.id}">${opts}</select>`;
  }
  row.innerHTML = `
    <div class="refine-info">
      <div class="recipe">${ins} → <b>${out}</b></div>
      <div class="flowtxt">via ${up.name}${picker}</div>
      <div class="auto" data-auto="${up.id}"></div>
    </div>
    ${unlocked ? `
    <div class="refine-btns">
      <button class="btn sm" data-refine="${up.id}" data-amt="1">×1</button>
      <button class="btn sm" data-refine="${up.id}" data-amt="10">×10</button>
      <button class="btn green sm" data-refine="${up.id}" data-amt="max">Max</button>
    </div>` : `<span class="lock-tag">🔒 buy ${up.name} to unlock</span>`}`;
  return row;
}
function refreshRefineButtons() {
  for (const up of refiners()) {
    const n = owned(up.id);
    const activeId = activeRecipeId(up);
    const autoEl = document.querySelector(`[data-auto="${up.id}"]`);
    if (autoEl) autoEl.textContent = n > 0 ? `auto-refining ${fmt(up.rate * n * prodMultiplier() * refinerSpeed())}/sec · can make ${fmt(Math.floor(canConvertCount(up, activeId)))} now` : '';
    document.querySelectorAll(`[data-refine="${up.id}"]`).forEach((b) => { b.disabled = canConvertCount(up, activeId) < 1; });
  }
}
// Report event-mission progress when the player crafts the targeted drink.
function reportCraftProgress(cid, qty) {
  if (!State._activeEvent || !State._activeEvent.mission) return;
  if (State._activeEvent.mission.commodity !== cid) return;
  API.post('/api/event/progress', { player_id: State.playerId, commodity: cid, qty })
    .then((r) => {
      if (r && r.completed) {
        if (typeof r.cash === 'number') State.cash = r.cash;
        if (r.badge && !State.badges.includes(r.badge)) { State.badges.push(r.badge); addTimeline('🎖️', `Earned the ${r.badge} event badge`); }
        toast(`🎉 Event mission complete! +${money(r.reward)}`);
        save(); renderWallet();
      }
      refreshEvent();
    }).catch(() => {});
}

// =========================================================================
//  MARKET
// =========================================================================
async function refreshMarket() {
  try {
    MARKET = await API.get('/api/market');
    prevPriceMap = { ...priceMap };
    priceMap = {};
    for (const p of MARKET.prices) priceMap[p.id] = p.price;
    runShockEngine();      // v20 #4 — apply/advance crash & boom shocks to priceMap
    recordPriceTrail();    // v20 #7 — 10-tick rolling price history
    maybeGenerateNews();   // v20 #1 — client news catalysts
    if (MARKET.season) noteSeasonLeft(MARKET.season.seconds_left);
    renderSeason();
    renderCommodities();
    renderMarketDash();
    renderBigChart();
    renderNews();
    renderNewsFeed();      // v20 #1 — rich client news panel
    renderTape();
    checkAlerts();
    processAutoSells();
    if (isActive('portfolio')) { renderPortfolio(); renderRiskDash(); }
  } catch (e) {}
}

// ---- v20 #1 News Feed + #4 Crash/Boom engine -------------------------------
function pushNews(kind, txt, cid) {
  State.newsLog = State.newsLog || [];
  State.newsLog.unshift({ kind, txt, cid: cid || null, at: Date.now() });
  if (State.newsLog.length > 60) State.newsLog.length = 60;
}
function recordPriceTrail() {
  State.priceTrail = State.priceTrail || {};
  for (const c of CONFIG.commodities) {
    const arr = State.priceTrail[c.id] || (State.priceTrail[c.id] = []);
    arr.push(priceMap[c.id] || c.base_price);
    if (arr.length > 10) arr.shift();
  }
}
function runShockEngine() {
  const sh = State.marketShock;
  if (sh && sh.ticksLeft > 0) {
    // apply multiplier to affected commodity (or all)
    for (const c of CONFIG.commodities) {
      if (!sh.cid || sh.cid === c.id) priceMap[c.id] = Math.max(1, Math.round((priceMap[c.id] || c.base_price) * sh.mult));
    }
    sh.ticksLeft--;
    if (sh.ticksLeft <= 0) {
      const k = SHOCK_KINDS[sh.kind];
      pushNews(sh.kind === 'crash' ? 'bull' : 'bear', `${k ? k.emoji : ''} The ${k ? k.label : 'shock'} has passed \u2014 prices stabilizing.`, sh.cid);
      State.marketShock = null;
    }
    return;
  }
  // chance to schedule a new shock (warn 1 tick early via newsLog)
  if (!sh && Math.random() < 0.06) {
    const kind = Math.random() < 0.5 ? 'crash' : 'boom';
    const k = SHOCK_KINDS[kind];
    const c = CONFIG.commodities[Math.floor(Math.random() * CONFIG.commodities.length)];
    const cid = Math.random() < 0.5 ? c.id : null;
    State.marketShock = { kind, cid, ticksLeft: k.ticks, mult: kind === 'crash' ? k.mult : k.mult };
    pushNews('shock', `${k.warn}${cid ? ' (' + commodityName(cid) + ')' : ''}`, cid);
    if (typeof addTimeline === 'function') addTimeline(k.emoji, `${k.label} incoming${cid ? ' · ' + commodityName(cid) : ''}`);
    if (typeof toast === 'function') toast(`${k.emoji} ${k.label} warning!`);
  }
}
function maybeGenerateNews() {
  if (Math.random() < 0.25) {
    const n = NEWS_CATALYSTS[Math.floor(Math.random() * NEWS_CATALYSTS.length)];
    pushNews(n.kind, n.txt, n.cid);
  }
}
function renderNewsFeed() {
  const host = document.getElementById('news-feed-list');
  if (!host) return;
  const log = State.newsLog || [];
  if (!log.length) { host.innerHTML = '<div class="nf-item nf-calm">\ud83d\udcf0 No dispatches yet. Watch this space.</div>'; return; }
  const ic = { bull:'\ud83d\udfe2', bear:'\ud83d\udd34', shock:'\u26a0\ufe0f', cafe:'\u2615' };
  host.innerHTML = log.slice(0, 18).map(n => {
    const ago = Math.max(0, Math.round((Date.now() - n.at) / 1000));
    const t = ago < 60 ? ago + 's ago' : Math.round(ago / 60) + 'm ago';
    return `<div class="nf-item nf-${n.kind}"><span class="nf-dot"></span><span class="nf-ico">${ic[n.kind] || '\ud83d\udcf0'}</span><span class="nf-txt">${n.txt}</span><span class="nf-time">${t}</span></div>`;
  }).join('');
  updateIntelBadge();
}

// Market Intel panel — collapse toggle, tabs, and a live unread-style badge.
function updateIntelBadge() {
  const badge = document.getElementById('intel-badge');
  if (!badge) return;
  const ev = (MARKET.news || []).length;
  const wire = (State.newsLog || []).length;
  const total = ev + wire;
  badge.textContent = total > 99 ? '99+' : String(total);
  badge.classList.toggle('hot', !!(State.marketShock));
  badge.style.display = total ? '' : 'none';
}
function setupIntelPanel() {
  const panel = document.getElementById('intel-panel');
  const toggle = document.getElementById('intel-toggle');
  if (!panel || !toggle || panel.dataset.wired) return;
  panel.dataset.wired = '1';
  // restore persisted open/closed state (default collapsed)
  const open = localStorage.getItem('bse_intel_open') === '1';
  panel.classList.toggle('collapsed', !open);
  toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  toggle.addEventListener('click', () => {
    const nowOpen = panel.classList.toggle('collapsed') === false;
    toggle.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
    localStorage.setItem('bse_intel_open', nowOpen ? '1' : '0');
  });
  panel.querySelectorAll('.intel-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const which = tab.dataset.itab;
      panel.querySelectorAll('.intel-tab').forEach((t) => t.classList.toggle('active', t === tab));
      panel.querySelectorAll('.intel-pane').forEach((p) => p.classList.toggle('active', p.dataset.ipane === which));
    });
  });
}

function renderMarketDash() {
  const host = document.getElementById('market-dash');
  if (!host || !MARKET.prices.length) return;
  let topHold = null, topVal = 0;
  for (const c of CONFIG.commodities) {
    const v = (State.inventory[c.id] || 0) * (priceMap[c.id] || c.base_price);
    if (v > topVal) { topVal = v; topHold = c; }
  }
  const moms = MARKET.prices.map((p) => ({ id: p.id, name: p.name, m: momentumOf(p.id) }));
  const best = moms.reduce((a, b) => (b.m > a.m ? b : a), moms[0]);
  const worst = moms.reduce((a, b) => (b.m < a.m ? b : a), moms[0]);
  const card = (k, v, sub, cls) => `<div class="dash-card"><div class="k">${k}</div><div class="v ${cls || ''}">${v}</div><div class="vsub">${sub}</div></div>`;
  host.innerHTML =
    card('Your Cash', money(State.cash), 'available to trade', 'cash') +
    card('Top Holding', topHold ? topHold.name : '—', topHold ? money(topVal) + ' value' : 'nothing yet') +
    card('Top Mover', best ? best.name : '—', best ? (best.m >= 0 ? '+' : '') + (best.m * 100).toFixed(1) + '% trend' : '', best && best.m >= 0 ? 'up-c' : 'down-c') +
    card('Biggest Faller', worst ? worst.name : '—', worst ? (worst.m * 100).toFixed(1) + '% trend' : '', 'down-c');
}

function renderSeason() {
  const s = MARKET.season; if (!s) return;
  document.getElementById('season-emoji').textContent = s.emoji;
  document.getElementById('season-name').textContent = s.name;
  document.getElementById('season-fill').style.width = Math.round((s.progress || 0) * 100) + '%';
  const clock = document.getElementById('season-clock');
  const hot = Object.keys(s.demand || {}).filter((k) => s.demand[k] > 1).map(commodityName);
  const base = s.desc ? `${s.name} — ${s.desc}` : s.name;
  clock.title = hot.length ? `${base} (higher demand: ${hot.join(', ')})` : base;
  const nameEl = document.getElementById('season-name');
  if (nameEl && s.desc) nameEl.title = s.desc;

  // v14 — live countdown + next-phase preview
  const cd = document.getElementById('season-countdown');
  const nx = document.getElementById('season-next');
  const phases = (CONFIG.phases && CONFIG.phases.length) ? CONFIG.phases : null;
  if (cd) {
    const left = Math.max(0, Math.round(seasonSecsLeft()));
    const mm = Math.floor(left / 60), ss = left % 60;
    cd.textContent = left > 0 ? `${mm}:${String(ss).padStart(2, '0')}` : '';
  }
  if (nx && phases) {
    const idx = phases.findIndex((p) => p.id === s.id);
    const next = phases[(idx + 1) % phases.length];
    if (next) { nx.textContent = `Next: ${next.emoji} ${next.name}`; nx.title = next.desc || ''; }
  }
}

// Track the season seconds_left from the last /api/market and tick it down locally
// so the countdown is smooth between server polls.
let _seasonLeft = 0, _seasonLeftAt = 0;
function noteSeasonLeft(secs) { _seasonLeft = secs || 0; _seasonLeftAt = Date.now(); }
function seasonSecsLeft() {
  const elapsed = (Date.now() - _seasonLeftAt) / 1000;
  return Math.max(0, _seasonLeft - elapsed);
}

// Real local-time clock + period label (independent of the in-game season).
function realClockPeriod(h) {
  if (h >= 5 && h < 12) return { name: 'Morning', emoji: '🌅' };
  if (h >= 12 && h < 17) return { name: 'Afternoon', emoji: '☀️' };
  if (h >= 17 && h < 21) return { name: 'Evening', emoji: '🌆' };
  return { name: 'Night', emoji: '🌙' };
}
function renderRealClock() {
  const now = new Date();
  const h = now.getHours(), m = now.getMinutes();
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const tEl = document.getElementById('rc-time');
  if (tEl) tEl.textContent = `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
  const p = realClockPeriod(h);
  const pe = document.getElementById('rc-period'); if (pe) pe.textContent = p.name;
  const ee = document.getElementById('rc-emoji'); if (ee) ee.textContent = p.emoji;
}

function priceFlash(diff) { return diff > 0 ? 'flash-up' : diff < 0 ? 'flash-down' : ''; }

function sparkline(arr) {
  if (!arr || arr.length < 2) return '';
  const w = 120, h = 38, pad = 3;
  const min = Math.min(...arr), max = Math.max(...arr), range = (max - min) || 1;
  const step = (w - pad * 2) / (arr.length - 1);
  const pts = arr.map((v, i) => `${(pad + i * step).toFixed(1)},${(pad + (h - pad * 2) * (1 - (v - min) / range)).toFixed(1)}`).join(' ');
  const rising = arr[arr.length - 1] >= arr[0];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${rising ? 'var(--green)' : 'var(--red)'}" stroke-width="1.6"/></svg>`;
}

// Previous *tick* close from history (stable between polls) so the % reflects
// real movement and doesn't flicker to +0.00% every poll within a tick.
function prevCloseOf(cid, fallback) {
  const h = MARKET.history && MARKET.history[cid];
  if (h && h.length >= 2) return h[h.length - 2];
  return (fallback !== undefined ? fallback : (prevPriceMap[cid] ?? priceMap[cid]));
}
// Build the colored delta markup; returns '' of just a neutral dot when flat.
function deltaHtml(cur, prevClose, extraClass) {
  const diff = cur - prevClose;
  const pct = prevClose ? (diff / prevClose) * 100 : 0;
  if (Math.abs(pct) < 0.005) return `<div class="delta neutral ${extraClass || ''}">·</div>`;
  const cls = diff > 0 ? 'up-c' : 'down-c';
  const arrow = diff > 0 ? '▲' : '▼';
  const sign = pct > 0 ? '+' : '';
  return `<div class="delta ${cls} ${extraClass || ''}">${arrow} ${sign}${pct.toFixed(2)}%</div>`;
}

// Short-term momentum from history (last ~5 ticks), as a fraction.
function momentumOf(cid) {
  const h = MARKET.history && MARKET.history[cid];
  if (!h || h.length < 3) return 0;
  const recent = h[h.length - 1];
  const past = h[Math.max(0, h.length - 6)];
  return past ? (recent - past) / past : 0;
}
function momentumChip(cid) {
  const m = momentumOf(cid);
  const pct = (m * 100);
  if (Math.abs(pct) < 0.3) return `<span class="mom flat" title="flat over recent ticks">→ ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</span>`;
  const up = m > 0;
  return `<span class="mom ${up ? 'up' : 'down'}" title="trend over recent ticks">${up ? '↗' : '↘'} ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</span>`;
}

const VISIBLE_COM_LIMIT = 7;
let visibleComIds = null; // ordered list of commodity ids shown in the list
function ensureVisibleComIds() {
  const all = MARKET.prices.map((c) => c.id);
  if (!visibleComIds) { visibleComIds = all.slice(0, VISIBLE_COM_LIMIT); }
  // drop any ids no longer in the market
  visibleComIds = visibleComIds.filter((id) => all.includes(id));
  // backfill up to the limit with not-yet-shown ids
  for (const id of all) {
    if (visibleComIds.length >= VISIBLE_COM_LIMIT) break;
    if (!visibleComIds.includes(id)) visibleComIds.push(id);
  }
  // make sure the selected commodity is visible — pin it in, swapping out the
  // oldest non-selected slot if the list is full.
  if (selectedCom && all.includes(selectedCom) && !visibleComIds.includes(selectedCom)) {
    const idx = visibleComIds.findIndex((id) => id !== selectedCom);
    if (idx >= 0) visibleComIds.splice(idx, 1);
    visibleComIds.push(selectedCom);
    if (visibleComIds.length > VISIBLE_COM_LIMIT) visibleComIds = visibleComIds.slice(-VISIBLE_COM_LIMIT);
  }
}
function renderCommodities() {
  const host = document.getElementById('commodity-list');
  const showFlow = hasUpgrade('terminal');
  host.innerHTML = '';
  ensureVisibleComIds();
  const visible = MARKET.prices.filter((c) => visibleComIds.includes(c.id));
  for (const c of visible) {
    const prevClose = prevCloseOf(c.id, c.price);        // for the % (tick-over-tick)
    const flashDiff = c.price - (prevPriceMap[c.id] ?? c.price); // for the flash (poll-to-poll)
    const held = State.inventory[c.id] || 0;
    const flowVal = (MARKET.flow || {})[c.id] || 0;
    const flowHtml = showFlow
      ? `<span class="flow-cell ${flowVal > 0 ? 'pos' : flowVal < 0 ? 'neg' : ''}" title="net order flow this tick">flow ${flowVal > 0 ? '+' : ''}${fmt(flowVal)}</span>` : '';
    const row = document.createElement('div');
    row.className = 'commodity' + (c.id === selectedCom ? ' selected' : '') + ' ' + priceFlash(flashDiff);
    row.dataset.select = c.id;
    row.innerHTML = `
      <div>
        <div class="nm">${c.name} ${momentumChip(c.id)} ${flowHtml}</div>
        <div class="px">${money2(c.price)}</div>
        ${deltaHtml(c.price, prevClose)}
      </div>
      ${sparkline(MARKET.history[c.id])}
      <div class="trade-row">
        <input class="qty" type="number" min="1" value="10" id="q-${c.id}" />
        <button class="btn green sm" data-sell="${c.id}">Sell</button>
        <button class="btn all sm" data-all="${c.id}">All</button>
        <button class="btn sm" data-buy-com="${c.id}">Buy</button>
        <span class="held">Holding: ${fmt(held)}</span>
        <button class="wl-pin-btn" title="Toggle watchlist" onclick="toggleWatchlist('${c.id}')">${State.watchlist.includes(c.id) ? '★' : '☆'}</button>
      </div>`;
    host.appendChild(row);
  }
  host.querySelectorAll('[data-select]').forEach((row) => row.addEventListener('click', (e) => {
    if (e.target.closest('.trade-row')) return;
    selectedCom = row.dataset.select;
    renderCommodities(); renderBigChart();
  }));
  host.querySelectorAll('[data-sell]').forEach((b) => b.addEventListener('click', () => sell(b.dataset.sell)));
  host.querySelectorAll('[data-all]').forEach((b) => b.addEventListener('click', () => sellAll(b.dataset.all)));
  host.querySelectorAll('[data-buy-com]').forEach((b) => b.addEventListener('click', () => buyCommodity(b.dataset.buyCom)));

  // Remaining commodities live in a dropdown. Picking one charts it and pins
  // it into the visible 7 (swapping out the oldest non-selected slot).
  const row = document.getElementById('more-com-row');
  const sel = document.getElementById('more-commodities');
  if (row && sel) {
    const hidden = MARKET.prices.filter((c) => !visibleComIds.includes(c.id));
    if (hidden.length) {
      row.hidden = false;
      sel.innerHTML = `<option value="">More commodities… (${hidden.length})</option>`
        + hidden.map((c) => `<option value="${c.id}">${c.name} · ${money2(c.price)}</option>`).join('');
      sel.value = '';
      sel.onchange = () => {
        const id = sel.value;
        if (!id) return;
        selectedCom = id;
        renderCommodities(); renderBigChart();
      };
    } else {
      row.hidden = true;
      sel.innerHTML = '';
    }
  }
}

function updateTerminalUI() {
  document.getElementById('flow-badge').hidden = !hasUpgrade('terminal');
}

// ---- Big chart with hover --------------------------------------------------
function renderBigChart() {
  const svg = document.getElementById('big-chart');
  let arr = (MARKET.history[selectedCom] || []).slice();
  const price = priceMap[selectedCom] ?? 0;
  if (arr.length < 2) arr = [price || 1, price || 1];
  const W = 720, H = 280, padL = 8, padR = 46, padT = 14, padB = 14;
  const min = Math.min(...arr), max = Math.max(...arr);
  const span = (max - min) || (max || 1) * 0.1;
  const lo = min - span * 0.12, hi = max + span * 0.12, range = hi - lo;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const xOf = (i) => padL + (plotW * i) / (arr.length - 1);
  const yOf = (v) => padT + plotH * (1 - (v - lo) / range);

  const linePts = arr.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');
  const areaPts = `${padL},${(padT + plotH).toFixed(1)} ${linePts} ${(padL + plotW).toFixed(1)},${(padT + plotH).toFixed(1)}`;
  const rising = arr[arr.length - 1] >= arr[0];
  const stroke = rising ? 'var(--green)' : 'var(--red)';

  let grid = '';
  for (let g = 0; g <= 4; g++) {
    const y = padT + (plotH * g) / 4;
    const val = hi - (range * g) / 4;
    grid += `<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="var(--line)" stroke-width="0.5"/>`;
    grid += `<text x="${padL + plotW + 5}" y="${y + 3}" text-anchor="start" fill="var(--ink-dim)" font-size="9" font-family="monospace">${val.toFixed(2)}</text>`;
  }

  // F6 — technical-analysis overlay: simple moving average + ±1σ bands
  let taLayer = '';
  if (State.taOn && arr.length >= 4) {
    const win = Math.min(5, arr.length);
    const maPts = [], upPts = [], dnPts = [];
    for (let i = 0; i < arr.length; i++) {
      const s = Math.max(0, i - win + 1);
      const slice = arr.slice(s, i + 1);
      const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
      const sd = Math.sqrt(slice.reduce((a, b) => a + (b - mean) ** 2, 0) / slice.length);
      maPts.push(`${xOf(i).toFixed(1)},${yOf(mean).toFixed(1)}`);
      upPts.push(`${xOf(i).toFixed(1)},${yOf(mean + sd).toFixed(1)}`);
      dnPts.push(`${xOf(i).toFixed(1)},${yOf(mean - sd).toFixed(1)}`);
    }
    const bandArea = `${upPts.join(' ')} ${dnPts.slice().reverse().join(' ')}`;
    taLayer = `
      <polygon points="${bandArea}" fill="rgba(111,183,255,.10)"/>
      <polyline points="${upPts.join(' ')}" fill="none" stroke="rgba(111,183,255,.5)" stroke-width="1" stroke-dasharray="3 3"/>
      <polyline points="${dnPts.join(' ')}" fill="none" stroke="rgba(111,183,255,.5)" stroke-width="1" stroke-dasharray="3 3"/>
      <polyline points="${maPts.join(' ')}" fill="none" stroke="var(--blue)" stroke-width="1.5"/>`;
  }

  svg.innerHTML = `
    <defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${rising ? 'rgba(95,227,154,.28)' : 'rgba(255,107,107,.28)'}"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0)"/>
    </linearGradient></defs>
    ${grid}
    <polygon points="${areaPts}" fill="url(#ag)"/>
    ${taLayer}
    <polyline points="${linePts}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
    <line id="cross" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--accent)" stroke-width="1" opacity="0"/>
    <circle id="dot" r="3.5" fill="var(--accent-hot)" opacity="0"/>`;

  chartGeo = { arr, xOf, yOf, W, H, padL, plotW, padT, plotH };

  const prevP = arr.length >= 2 ? arr[arr.length - 2] : price;
  const diff = price - prevP, pct = prevP ? (diff / prevP) * 100 : 0;
  document.getElementById('chart-name').textContent = commodityName(selectedCom);
  const cpEl = document.getElementById('chart-price');
  cpEl.textContent = money2(price);
  cpEl.classList.remove('px-up', 'px-down');
  if (diff > 0) cpEl.classList.add('px-up'); else if (diff < 0) cpEl.classList.add('px-down');
  setTimeout(() => cpEl.classList.remove('px-up', 'px-down'), 700);
  const d = document.getElementById('chart-delta');
  if (Math.abs(pct) < 0.005) {
    d.textContent = '·';
    d.className = 'chart-delta neutral';
  } else {
    d.textContent = (diff > 0 ? '▲ +' : '▼ ') + pct.toFixed(2) + '%';
    d.className = 'chart-delta ' + (diff > 0 ? 'up-c' : 'down-c');
  }
  document.getElementById('chart-high').textContent = money2(max);
  document.getElementById('chart-low').textContent = money2(min);

  // Quant Signal Desk (trading upgrade): a momentum forecast + volatility read.
  const fc = document.getElementById('chart-forecast');
  if (fc) {
    if (hasUpgrade('signaldesk') && arr.length >= 6) {
      const recent = arr.slice(-5);
      const mean = recent.reduce((s, v) => s + v, 0) / recent.length;
      const mom = (price - mean) / (mean || 1); // short-term momentum
      const variance = recent.reduce((s, v) => s + (v - mean) ** 2, 0) / recent.length;
      const vol = Math.sqrt(variance) / (mean || 1); // relative volatility
      const dir = mom > 0.004 ? { t: '▲ Bullish', c: 'up-c' } : mom < -0.004 ? { t: '▼ Bearish', c: 'down-c' } : { t: '→ Neutral', c: 'neutral' };
      const volTxt = vol > 0.04 ? 'high' : vol > 0.015 ? 'moderate' : 'low';
      fc.hidden = false;
      fc.className = 'chart-forecast ' + dir.c;
      fc.innerHTML = `<span class="fc-tag">SIGNAL</span> ${dir.t} · vol ${volTxt}`;
    } else {
      fc.hidden = true;
    }
  }
}

function setupChartHover() {
  const wrap = document.getElementById('chart-wrap');
  const svg = document.getElementById('big-chart');
  const tip = document.getElementById('chart-tip');
  wrap.addEventListener('mousemove', (e) => {
    if (!chartGeo) return;
    const g = chartGeo;
    const rect = svg.getBoundingClientRect();
    // Cursor position as a 0..1 ratio across the rendered SVG width.
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    // Crosshair sits EXACTLY under the cursor in SVG x-units (1:1 tracking).
    // With preserveAspectRatio="none" the SVG x-axis stretches across the full
    // width, so xSvg = ratio * total SVG width keeps the line under the pointer.
    const xSvg = ratio * g.W;
    const cross0 = svg.querySelector('#cross');
    const dot0 = svg.querySelector('#dot');
    // Only show the crosshair/tooltip when the cursor is actually over the
    // plotted line area — not the right-hand price-axis gutter or left margin.
    if (xSvg < g.padL || xSvg > g.padL + g.plotW) {
      tip.style.opacity = '0';
      if (cross0) cross0.setAttribute('opacity', '0');
      if (dot0) dot0.setAttribute('opacity', '0');
      return;
    }
    // Map that cursor x into the plot range to sample the line value beneath it.
    const plotRatio = Math.min(1, Math.max(0, (xSvg - g.padL) / g.plotW));
    const fi = plotRatio * (g.arr.length - 1);
    const i0 = Math.floor(fi), i1 = Math.min(g.arr.length - 1, i0 + 1);
    const frac = fi - i0;
    const v = g.arr[i0] + (g.arr[i1] - g.arr[i0]) * frac; // value of the line under the cursor
    const y = g.yOf(v);
    const cross = svg.querySelector('#cross');
    const dot = svg.querySelector('#dot');
    cross.setAttribute('x1', xSvg); cross.setAttribute('x2', xSvg); cross.setAttribute('opacity', '0.6');
    dot.setAttribute('cx', xSvg); dot.setAttribute('cy', y); dot.setAttribute('opacity', '1');
    const pxX = ratio * rect.width;
    const pxY = (y / g.H) * rect.height;
    const secsAgo = Math.round((g.arr.length - 1 - fi) * (CONFIG.tick_seconds || 10));
    tip.style.left = pxX + 'px';
    tip.style.top = pxY + 'px';
    tip.style.opacity = '1';
    tip.innerHTML = `<b>${money2(v)}</b><span>${secsAgo <= 0 ? 'now' : timeAgo(Date.now() - secsAgo * 1000)}</span>`;
  });
  wrap.addEventListener('mouseleave', () => {
    tip.style.opacity = '0';
    const c = svg.querySelector('#cross'); const d = svg.querySelector('#dot');
    if (c) c.setAttribute('opacity', '0'); if (d) d.setAttribute('opacity', '0');
  });
}

function qtyOf(id) { const el = document.getElementById('q-' + id); const v = parseFloat(el && el.value); return isNaN(v) || v <= 0 ? 0 : v; }

async function sell(cid, qtyOverride) {
  const qty = qtyOverride || qtyOf(cid);
  if (!qty) { toast('Enter a quantity to sell.', true); return; }
  const held = State.inventory[cid] || 0;
  if (qty > held + 1e-6) { toast("You don't hold that many.", true); sfx.error(); return; }
  try {
    const res = await API.post('/api/sell', { player_id: State.playerId, commodity: cid, qty, sell_bonus: hasUpgrade('taxhaven'), extra_bonus: shopGlobalBonus() });
    State.inventory[cid] = held - qty;
    State.cash = res.cash; State.stats.trades = (State.stats.trades || 0) + 1; save();
    sfx.sell();
    pushHistory('sell', cid, qty, res.price);
    recordRivalry(cid, 'sell');
    toast(`Sold ${fmt(qty)} ${commodityName(cid)} for ${money2(res.proceeds)}`);
    renderWallet();
  } catch (e) { toast(e.error || 'Sell failed', true); sfx.error(); }
}
function sellAll(cid) {
  const held = State.inventory[cid] || 0;
  if (held <= 0) { toast('Nothing to sell.', true); sfx.error(); return; }
  sell(cid, held);
}
async function buyCommodity(cid) {
  const qty = qtyOf(cid);
  if (!qty) { toast('Enter a quantity to buy.', true); return; }
  try {
    const body = { player_id: State.playerId, commodity: cid, qty };
    if (hasUpgrade('broker')) body.no_fee = true;
    const res = await API.post('/api/buy', body);
    State.inventory[cid] = (State.inventory[cid] || 0) + qty;
    State.cash = res.cash; State.stats.trades = (State.stats.trades || 0) + 1; save();
    sfx.buy();
    pushHistory('buy', cid, qty, res.price);
    recordRivalry(cid, 'buy');
    const feeTxt = res.fee > 0.005 ? ` (incl. ${money2(res.fee)} fee)` : (hasUpgrade('broker') ? ' (no fee)' : '');
    toast(`Bought ${fmt(qty)} ${commodityName(cid)} for ${money2(res.cost)}${feeTxt}`);
    renderWallet();
  } catch (e) { toast(e.error || 'Buy failed', true); sfx.error(); }
}

function renderNews() {
  const host = document.getElementById('news-list');
  if (!MARKET.news || !MARKET.news.length) { host.innerHTML = '<div class="newsitem" style="color:var(--ink-dim)">Markets calm. No major events.</div>'; return; }
  host.innerHTML = MARKET.news.map((n) => {
    const t = new Date(n.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `<div class="newsitem"><span class="tag">[${commodityName(n.commodity)}]</span> ${escapeHtml(n.headline)} <span style="color:var(--ink-dim);font-size:10px;">${t}</span></div>`;
  }).join('');
  updateIntelBadge();
}
function renderTape() {
  const host = document.getElementById('tape');
  if (!MARKET.prices.length) return;
  const one = MARKET.prices.map((c) => {
    const prevClose = prevCloseOf(c.id, c.price);
    const diff = c.price - prevClose;
    const flashDiff = c.price - (prevPriceMap[c.id] ?? c.price);
    const arrow = diff > 0 ? '▲' : diff < 0 ? '▼' : '·';
    const col = diff > 0 ? 'var(--green)' : diff < 0 ? 'var(--red)' : 'var(--ink-dim)';
    const fl = priceFlash(flashDiff);
    return `<span class="tape-item ${fl}"><b>${c.name.toUpperCase()}</b> ${money2(c.price)} <span style="color:${col}">${arrow}</span></span>`;
  }).join('');
  host.innerHTML = one + one;
}

// =========================================================================
//  PRICE ALERTS
// =========================================================================
function fillAlertDropdown() {
  document.getElementById('alert-com').innerHTML = CONFIG.commodities.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  const as = document.getElementById('autosell-com');
  if (as) as.innerHTML = CONFIG.commodities.filter(inWarehouse).map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
}
function addAutoSell() {
  const cid = document.getElementById('autosell-com').value;
  const price = parseFloat(document.getElementById('autosell-price').value);
  if (isNaN(price) || price <= 0) { toast('Enter a target price.', true); return; }
  State.autoSells = State.autoSells.filter((t) => t.cid !== cid); // one per commodity
  State.autoSells.push({ cid, price });
  save(); renderAutoSells();
  document.getElementById('autosell-price').value = '';
  toast(`Auto-sell armed: ${commodityName(cid)} at ≥ ${money2(price)}`);
}
function renderAutoSells() {
  const host = document.getElementById('autosell-list');
  if (!host) return;
  if (!State.autoSells.length) { host.innerHTML = '<div class="empty">No auto-sell rules.</div>'; return; }
  host.innerHTML = '';
  for (const t of State.autoSells) {
    const row = document.createElement('div');
    row.className = 'alert-row';
    row.innerHTML = `<span>Sell all <b>${commodityName(t.cid)}</b> at ≥ ${money2(t.price)}</span><button class="x" data-asdel="${t.cid}">✕</button>`;
    host.appendChild(row);
  }
  host.querySelectorAll('[data-asdel]').forEach((b) => b.addEventListener('click', () => {
    State.autoSells = State.autoSells.filter((t) => t.cid !== b.dataset.asdel); save(); renderAutoSells();
  }));
}
function addAlert() {
  const cid = document.getElementById('alert-com').value;
  const dir = document.getElementById('alert-dir').value;
  const price = parseFloat(document.getElementById('alert-price').value);
  if (isNaN(price) || price <= 0) { toast('Enter a target price.', true); return; }
  const repeat = !!document.getElementById('alert-repeat')?.checked;
  State.alerts.push({ id: uuid(), cid, dir, price, triggered: false, repeat });
  save(); renderAlerts();
  document.getElementById('alert-price').value = '';
}
function renderAlerts() {
  const host = document.getElementById('alert-list');
  if (!State.alerts.length) { host.innerHTML = '<div class="empty">No alerts set.</div>'; return; }
  host.innerHTML = '';
  for (const a of State.alerts) {
    const row = document.createElement('div');
    row.className = 'alert-row' + (a.triggered ? ' triggered' : '');
    row.innerHTML = `<span>${commodityName(a.cid)} ${a.dir === 'above' ? '≥' : '≤'} ${money2(a.price)}${a.repeat ? ' · 🔁' : ''}${a.triggered && !a.repeat ? ' · hit ✓' : ''}</span><button class="x" data-del="${a.id}">✕</button>`;
    host.appendChild(row);
  }
  host.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    State.alerts = State.alerts.filter((a) => a.id !== b.dataset.del); save(); renderAlerts();
  }));
}
function checkAlerts() {
  let changed = false;
  for (const a of State.alerts) {
    if (a.triggered) continue;
    const p = priceMap[a.cid];
    if (p === undefined) continue;
    if ((a.dir === 'above' && p >= a.price) || (a.dir === 'below' && p <= a.price)) {
      changed = true;
      sfx.alert();
      toast(`🔔 ${commodityName(a.cid)} ${a.dir === 'above' ? 'hit' : 'fell to'} ${money2(p)}`);
      if (a.repeat) {
        // re-arm: require the price to move back across the threshold before firing again
        a.triggered = true;
        a._rearm = true;
      } else {
        a.triggered = true;
      }
    }
  }
  // re-arm repeating alerts once price moves back to the other side of the target
  for (const a of State.alerts) {
    if (a.repeat && a.triggered && a._rearm) {
      const p = priceMap[a.cid];
      if (p === undefined) continue;
      if ((a.dir === 'above' && p < a.price) || (a.dir === 'below' && p > a.price)) {
        a.triggered = false; a._rearm = false; changed = true;
      }
    }
  }
  if (changed) { save(); if (isActive('market')) renderAlerts(); }
}

// Auto-sell: when a commodity's price rises to/above the set target, sell the
// whole holding automatically. Unlike alerts (which only notify), these ACT.
async function processAutoSells() {
  if (!State.autoSells || !State.autoSells.length) return;
  for (const t of State.autoSells) {
    const p = priceMap[t.cid];
    const held = State.inventory[t.cid] || 0;
    if (p === undefined || held < 1) continue;
    if (p >= t.price) {
      try {
        const res = await API.post('/api/sell', { player_id: State.playerId, commodity: t.cid, qty: held, sell_bonus: hasUpgrade('taxhaven'), extra_bonus: shopGlobalBonus() });
        State.inventory[t.cid] = 0; State.cash = res.cash;
        State.stats.trades = (State.stats.trades || 0) + 1; save();
        sfx.sell();
        toast(`🤑 Auto-sold ${fmt(held)} ${commodityName(t.cid)} at ${money2(p)} (≥ ${money2(t.price)})`);
        renderWallet();
      } catch (e) {}
    }
  }
}

// =========================================================================
//  RUMORS
// =========================================================================
function fillRumorDropdown() {
  document.getElementById('rumor-com').innerHTML = CONFIG.commodities.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  document.getElementById('rumor-cost').textContent = fmt(CONFIG.rumor_cost || 5000);
}
async function plantRumor() {
  const cid = document.getElementById('rumor-com').value;
  const dir = document.getElementById('rumor-dir').value;
  if (State.cash < (CONFIG.rumor_cost || 5000)) { toast(`You need $${fmt(CONFIG.rumor_cost)} to plant a rumor.`, true); sfx.error(); return; }
  try {
    const res = await API.post('/api/rumor/plant', { player_id: State.playerId, commodity: cid, direction: dir });
    State.cash = res.cash; State.stats.rumors = (State.stats.rumors || 0) + 1; save(); renderWallet();
    sfx.rumor();
    const msg = res.outcome === 'believed' ? `🗣️ The market bought your ${commodityName(cid)} rumor!`
      : res.outcome === 'backfire' ? `🔥 Backfired — traders faded your ${commodityName(cid)} rumor.`
      : `🤷 Your ${commodityName(cid)} rumor fizzled. (-$${fmt(res.cost)})`;
    toast(msg, res.outcome !== 'believed');
    refreshMarket();
  } catch (e) { toast(e.error || 'Could not plant rumor', true); sfx.error(); }
}

// =========================================================================
//  FUTURES
// =========================================================================
const FUT_WINDOWS = { 3: 1.00, 6: 1.03, 12: 1.07 };
function fillFuturesDropdown() {
  document.getElementById('fut-com').innerHTML = CONFIG.commodities.filter(inWarehouse).map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  const ft = document.getElementById('fut-ticks'); if (ft) ft.textContent = CONFIG.futures_settle_ticks || 3;
  renderFuturesPreview();
}
function renderFuturesPreview() {
  const host = document.getElementById('fut-preview');
  if (!host) return;
  const cid = (document.getElementById('fut-com') || {}).value;
  const qty = parseFloat((document.getElementById('fut-qty') || {}).value) || 0;
  const win = parseInt((document.getElementById('fut-window') || {}).value) || 3;
  if (!cid || !qty) { host.innerHTML = ''; return; }
  const price = priceMap[cid] || BASE_OF(cid);
  const locked = price * (FUT_WINDOWS[win] || 1);
  const mark = price * qty;
  const lockedVal = locked * qty;
  host.innerHTML = `Lock <b>${money2(locked)}</b>/unit (now ${money2(price)}) · settles in <b>${win} ticks</b> for <b class="win">${money(lockedVal)}</b> · mark-to-market now ${money(mark)}.`;
}
async function openFuture() {
  const cid = document.getElementById('fut-com').value;
  const qty = parseFloat(document.getElementById('fut-qty').value);
  const ticks = parseInt(document.getElementById('fut-window').value) || 3;
  if (isNaN(qty) || qty <= 0) { toast('Enter a quantity.', true); return; }
  if ((State.inventory[cid] || 0) < qty) { toast(`You only hold ${fmt(State.inventory[cid] || 0)} ${commodityName(cid)}.`, true); sfx.error(); return; }
  try {
    const res = await API.post('/api/futures/open', { player_id: State.playerId, commodity: cid, qty, ticks });
    State.inventory[cid] -= qty;     // goods committed to the contract
    knownFutureIds.add(res.future_id);
    save(); sfx.buy();
    toast(`Locked ${fmt(qty)} ${commodityName(cid)} @ ${money2(res.locked_price)} — settles in ${res.settles_in} ticks for ${money2(res.value)}.`);
    refreshFutures();
  } catch (e) { toast(e.error || 'Could not open future', true); sfx.error(); }
}
async function refreshFutures() {
  let data; try { data = await API.get('/api/futures?player_id=' + State.playerId); } catch (e) { return; }
  // detect settlements: ids we knew that are gone now -> settled (cash arrives via sync)
  const liveIds = new Set(data.futures.map((f) => f.future_id ?? f.id));
  for (const id of knownFutureIds) {
    if (!liveIds.has(id)) {
      knownFutureIds.delete(id);
      sfx.sell();
      toast('📜 A futures contract settled — cash delivered to your account.');
    }
  }
  data.futures.forEach((f) => knownFutureIds.add(f.future_id ?? f.id));
  lastFutures = data.futures;
  renderFutures();
}
function renderFutures() {
  const host = document.getElementById('futures-list');
  if (!host) return;
  if (!lastFutures.length) { host.innerHTML = '<div class="empty">No open contracts.</div>'; return; }
  host.innerHTML = '';
  for (const f of lastFutures) {
    const ready = f.ticks_left <= 0;
    // Mark-to-market: was locking in smart? Compare locked vs current market.
    const cur = priceMap[f.commodity] || f.locked_price;
    const edge = (f.locked_price - cur) * f.qty;  // +ve = lock beat the market
    const edgeTxt = `<span class="${edge >= 0 ? 'win' : 'loss'}">${edge >= 0 ? '▲ +' : '▼ '}${money(Math.abs(edge))} vs market</span>`;
    const row = document.createElement('div');
    row.className = 'fut-item';
    row.innerHTML = `
      <div class="fmeta">${fmt(f.qty)} ${commodityName(f.commodity)} @ ${money2(f.locked_price)}
        <small>settles for ${money2(f.value)} · ${edgeTxt}</small></div>
      <div class="fut-countdown ${ready ? 'ready' : ''}">${ready ? 'settling…' : f.ticks_left + ' tick' + (f.ticks_left === 1 ? '' : 's')}</div>`;
    host.appendChild(row);
  }
}

// =========================================================================
//  SHORTING
// =========================================================================
function fillShortDropdown() {
  document.getElementById('short-com').innerHTML = CONFIG.commodities.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
}
async function openShort() {
  const cid = document.getElementById('short-com').value;
  const qty = parseFloat(document.getElementById('short-qty').value);
  if (isNaN(qty) || qty <= 0) { toast('Enter a quantity.', true); return; }
  try {
    const res = await API.post('/api/short/open', { player_id: State.playerId, commodity: cid, qty });
    State.cash -= res.collateral; save();
    sfx.buy();
    pushHistory('short', cid, qty, res.entry_price);
    toast(`Opened short: ${fmt(qty)} ${commodityName(cid)} @ ${money2(res.entry_price)}`);
    renderWallet(); refreshShorts();
  } catch (e) { toast(e.error || 'Could not open short', true); sfx.error(); }
}
async function refreshShorts() {
  try { const data = await API.get('/api/shorts?player_id=' + State.playerId); lastShorts = data.shorts; }
  catch (e) { return; }
  renderShortList('short-list');
  if (isActive('portfolio')) renderShortList('port-shorts');
}
function renderShortList(hostId) {
  const host = document.getElementById(hostId);
  if (!host) return;
  if (!lastShorts.length) { host.innerHTML = '<div class="empty">No open shorts.</div>'; return; }
  host.innerHTML = '';
  for (const s of lastShorts) {
    const cls = s.unrealized >= 0 ? 'up-c' : 'down-c';
    const row = document.createElement('div');
    row.className = 'short-row';
    row.innerHTML = `
      <div><b>${commodityName(s.commodity)}</b> ×${fmt(s.qty)}<br>
        <span style="color:var(--ink-dim);font-size:11px;">entry ${money2(s.entry_price)} · now ${money2(s.current_price)}</span></div>
      <div style="text-align:right;"><span class="${cls}">${money(s.unrealized)}</span><br>
        <button class="btn sm" data-close="${s.id}">Close</button></div>`;
    host.appendChild(row);
  }
  host.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeShort(parseInt(b.dataset.close))));
}
async function closeShort(sid) {
  try {
    const res = await API.post('/api/short/close', { player_id: State.playerId, short_id: sid });
    State.cash = res.cash; save();
    res.pnl >= 0 ? sfx.sell() : sfx.error();
    toast(`Closed short. P&L ${money(res.pnl)} @ ${money2(res.exit_price)}`, res.pnl < 0);
    renderWallet(); refreshShorts();
  } catch (e) { toast(e.error || 'Could not close', true); }
}

// =========================================================================
//  REPUTATION
// =========================================================================
function repLabel(score) {
  if (score >= 70) return { txt: 'Trusted', cls: 'good' };
  if (score >= 40) return { txt: 'Unproven', cls: 'mid' };
  return { txt: 'Cries Wolf', cls: 'bad' };
}
async function refreshReputation() {
  try { myRep = await API.get('/api/reputation?player_id=' + State.playerId); } catch (e) { return; }
  const lab = repLabel(myRep.score);
  document.getElementById('w-rep').textContent = Math.round(myRep.score);
  const pEl = document.getElementById('p-rep');
  if (pEl) pEl.innerHTML = `${Math.round(myRep.score)} <span class="rep-pill ${lab.cls}">${lab.txt}</span>`;
  const note = document.getElementById('rep-note');
  if (note) note.innerHTML = `Calls graded: <b>${myRep.hits}</b> hits · <b>${myRep.misses}</b> misses. ` +
    `Make accurate bull/bear calls in chat to climb — the more trusted you are, the harder the AI traders follow your calls (and believe your rumors).`;
  if (isActive('account')) renderAccount();
}

// =========================================================================
//  PORTFOLIO
// =========================================================================
function renderPortfolio() {
  document.getElementById('p-cash').textContent = money2(State.cash);
  document.getElementById('p-inv').textContent = money(inventoryValue());
  document.getElementById('p-short').textContent = money(shortEquity());
  document.getElementById('p-net').textContent = money(computeNetWorth());
  const sess = State.netWorth - (sessionStartNW ?? State.netWorth);
  const sEl = document.getElementById('p-session');
  sEl.textContent = (sess >= 0 ? '+' : '') + money(sess);
  sEl.style.color = sess >= 0 ? 'var(--green)' : 'var(--red)';

  const tb = document.getElementById('holdings-table');
  const rows = CONFIG.commodities.map((c) => {
    const qty = State.inventory[c.id] || 0;
    const price = priceMap[c.id] || c.base_price;
    return { name: c.name, qty, price, value: qty * price };
  }).filter((r) => r.qty > 0.01);
  tb.innerHTML = rows.length
    ? rows.map((r) => `<tr><td>${r.name}</td><td style="text-align:right;">${fmt(r.qty)}</td><td style="text-align:right;">${money2(r.price)}</td><td class="nw">${money(r.value)}</td></tr>`).join('')
    : '<tr><td colspan="4" style="color:var(--ink-dim)">No holdings — go harvest some beans.</td></tr>';

  renderShortList('port-shorts');
  renderFutures();
  renderHistory();
  renderNwChart();
  renderRiskDash();
}

// ---- v20 #7 Portfolio Risk Dashboard ---------------------------------------
function stdevPct(arr) {
  if (!arr || arr.length < 2) return 0;
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  if (!mean) return 0;
  const v = arr.reduce((a, b) => a + (b - mean) * (b - mean), 0) / arr.length;
  return Math.sqrt(v) / mean * 100;
}
function renderRiskDash() {
  const host = document.getElementById('risk-dash');
  if (!host) return;
  const invVal = inventoryValue();
  // Concentration: largest single holding as % of inventory value
  let topVal = 0;
  for (const c of CONFIG.commodities) topVal = Math.max(topVal, (State.inventory[c.id] || 0) * (priceMap[c.id] || c.base_price));
  const conc = invVal > 0 ? (topVal / invVal) * 100 : 0;
  // Leverage: short equity vs net worth
  const nw = computeNetWorth() || 1;
  const lev = (shortEquity() / nw) * 100;
  // Volatility: avg stdev of price trails
  const trails = State.priceTrail || {};
  const vols = Object.values(trails).map(stdevPct).filter(v => v > 0);
  const vol = vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
  const band = (v, lo, hi) => v < lo ? 'risk-good' : v < hi ? 'risk-warn' : 'risk-bad';
  const label = (v, lo, hi) => v < lo ? 'Low' : v < hi ? 'Moderate' : 'High';
  const cells = [
    { k: 'Concentration', v: conc, lo: 40, hi: 70, hint: 'Largest single holding share' },
    { k: 'Leverage', v: lev, lo: 25, hi: 60, hint: 'Short exposure vs net worth' },
    { k: 'Volatility', v: vol, lo: 4, hi: 9, hint: 'Avg 10-tick price swing' },
  ];
  let html = cells.map(c => {
    const cls = band(c.v, c.lo, c.hi);
    return `<div class="risk-cell ${cls}"><div class="risk-k">${c.k}</div><div class="risk-v">${c.v.toFixed(1)}%</div><div class="risk-tag">${label(c.v, c.lo, c.hi)}</div><div class="risk-hint">${c.hint}</div></div>`;
  }).join('');
  if (researchHas('algo2')) {
    const fc = vol < 4 ? 'Calm waters ahead.' : vol < 9 ? 'Choppy — stay nimble.' : 'Storm brewing — hedge up.';
    html += `<div class="risk-cell risk-forecast"><div class="risk-k">🔮 Quant Forecast</div><div class="risk-fc">${fc}</div></div>`;
  }
  host.innerHTML = html;
}

// NF1 — net-worth line chart (SVG) from sampled history.
function renderNwChart() {
  const svg = document.getElementById('nw-chart');
  const empty = document.getElementById('nw-empty');
  if (!svg) return;
  const data = State.nwHistory;
  if (!data || data.length < 2) {
    svg.innerHTML = ''; if (empty) empty.style.display = 'flex';
    const rl = document.getElementById('nw-chart-range'); if (rl) rl.textContent = '';
    return;
  }
  if (empty) empty.style.display = 'none';
  const W = 720, H = 240, padL = 8, padR = 52, padT = 16, padB = 16;
  const vals = data.map((d) => d.nw);
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = (max - min) || (max || 1) * 0.1;
  const lo = min - span * 0.12, hi = max + span * 0.12, range = hi - lo || 1;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const xOf = (i) => padL + (plotW * i) / (data.length - 1);
  const yOf = (v) => padT + plotH * (1 - (v - lo) / range);
  const line = data.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.nw).toFixed(1)}`).join(' ');
  const area = `${padL},${(padT + plotH).toFixed(1)} ${line} ${(padL + plotW).toFixed(1)},${(padT + plotH).toFixed(1)}`;
  const rising = vals[vals.length - 1] >= vals[0];
  const stroke = rising ? 'var(--green)' : 'var(--red)';
  let grid = '';
  for (let g = 0; g <= 4; g++) {
    const y = padT + (plotH * g) / 4;
    const val = hi - (range * g) / 4;
    grid += `<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="var(--line)" stroke-width="0.5"/>`;
    grid += `<text x="${padL + plotW + 5}" y="${y + 3}" text-anchor="start" fill="var(--ink-dim)" font-size="9" font-family="monospace">${money(val)}</text>`;
  }
  svg.innerHTML = `
    <defs><linearGradient id="nwg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${rising ? 'rgba(74,222,128,.25)' : 'rgba(248,113,113,.25)'}"/>
      <stop offset="100%" stop-color="rgba(245,236,221,0)"/>
    </linearGradient></defs>
    ${grid}
    <polygon points="${area}" fill="url(#nwg)"/>
    <polyline points="${line}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>
    <line id="nw-cross" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--accent)" stroke-width="1" opacity="0"/>
    <circle id="nw-dot" r="3.5" fill="var(--accent-hot)" opacity="0"/>`;
  // Store geometry + the first sample so hover can show the value AND the
  // gain/loss versus the start of the window (red below, green above).
  nwChartGeo = { data, xOf, yOf, W, H, padL, plotW, padT, plotH, first: vals[0] };
  const span_min = Math.round((data[data.length - 1].t - data[0].t) / 60000);
  const rl = document.getElementById('nw-chart-range');
  if (rl) rl.textContent = span_min >= 1 ? `last ${span_min} min` : 'last minute';
}

// NF1b — hover the net-worth chart to read the value at any point in time.
// The tooltip colors green/red depending on whether you were up or down vs the
// start of the window at that moment.
let nwChartGeo = null;
function setupNwChartHover() {
  const wrap = document.getElementById('nw-chart-wrap');
  const svg = document.getElementById('nw-chart');
  const tip = document.getElementById('nw-tip');
  if (!wrap || !svg || !tip) return;
  const move = (clientX) => {
    if (!nwChartGeo || !nwChartGeo.data || nwChartGeo.data.length < 2) return;
    const g = nwChartGeo;
    const rect = svg.getBoundingClientRect();
    // Track the cursor exactly by interpolating between the two nearest samples
    // (request #3) — the crosshair, dot and tooltip now sit under the mouse.
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    // Crosshair sits exactly under the cursor in SVG x-units (1:1 tracking).
    const xSvg = ratio * g.W;
    const cross0 = svg.querySelector('#nw-cross');
    const dot0 = svg.querySelector('#nw-dot');
    // Only react when the cursor is over the plotted line, not the axis gutter.
    if (xSvg < g.padL || xSvg > g.padL + g.plotW) {
      tip.style.opacity = '0';
      if (cross0) cross0.setAttribute('opacity', '0');
      if (dot0) dot0.setAttribute('opacity', '0');
      return;
    }
    const plotRatio = Math.min(1, Math.max(0, (xSvg - g.padL) / g.plotW));
    const fi = plotRatio * (g.data.length - 1);
    const i0 = Math.floor(fi), i1 = Math.min(g.data.length - 1, i0 + 1);
    const frac = fi - i0;
    const a = g.data[i0], b = g.data[i1];
    if (!a || !b) return;
    const nw = a.nw + (b.nw - a.nw) * frac;
    const t = a.t + (b.t - a.t) * frac;
    const cross = svg.querySelector('#nw-cross');
    const dot = svg.querySelector('#nw-dot');
    const y = g.yOf(nw);
    if (cross) { cross.setAttribute('x1', xSvg); cross.setAttribute('x2', xSvg); cross.setAttribute('opacity', '0.6'); }
    if (dot) { dot.setAttribute('cx', xSvg); dot.setAttribute('cy', y); dot.setAttribute('opacity', '1'); }
    const pxX = ratio * rect.width;
    const pxY = (y / g.H) * rect.height;
    const pt = { nw, t };
    const delta = pt.nw - g.first;
    const up = delta >= 0;
    const ago = Date.now() - pt.t;
    const when = ago < 4000 ? 'now' : timeAgo(pt.t);
    // tip is positioned relative to wrap; svg fills wrap so pxX/pxY already
    // match. Clamp so tooltip stays within the chart horizontally.
    // tip is position:absolute inside wrap (position:relative); CSS transform
    // handles centering and upward offset, so just set left/top to the plot point.
    tip.style.left = pxX + 'px';
    tip.style.top = pxY + 'px';
    tip.style.opacity = '1';
    tip.innerHTML = `<b>${money(pt.nw)}</b>`
      + `<span style="color:${up ? 'var(--green)' : 'var(--red)'}">${up ? '▲ +' : '▼ '}${money(delta)}</span>`
      + `<span>${when}</span>`;
  };
  wrap.addEventListener('mousemove', (e) => move(e.clientX));
  wrap.addEventListener('touchstart', (e) => { if (e.touches[0]) move(e.touches[0].clientX); }, { passive: true });
  wrap.addEventListener('touchmove', (e) => { if (e.touches[0]) move(e.touches[0].clientX); }, { passive: true });
  const leave = () => {
    tip.style.opacity = '0';
    const c = svg.querySelector('#nw-cross'); const d = svg.querySelector('#nw-dot');
    if (c) c.setAttribute('opacity', '0'); if (d) d.setAttribute('opacity', '0');
  };
  wrap.addEventListener('mouseleave', leave);
  wrap.addEventListener('touchend', leave);
}

// =========================================================================
//  CHAT + LEADERBOARD
// =========================================================================
// Each AI trader gets a distinct name color so chat is easy to scan.
const BOT_COLORS = {
  'Moby Capital': '#6fb7ff',
  'DeepThroat': '#b89cff',
  'Chicken_Little': '#ff6b6b',
  'Burry_Jr': '#5fe39a',
  'xX_BeanLord_Xx': '#ffc15e',
  'Sigma_Algo': '#7ad7d0',
};
function whoColor(name) {
  if (name === State.name) return 'var(--accent)';
  return BOT_COLORS[name] || 'var(--ink-dim)';
}
async function refreshChat() {
  let data; try { data = await API.get('/api/chat'); } catch (e) { return; }
  const log = document.getElementById('chatlog');
  // Minecraft-style chat: pinned to the bottom (newest at the very bottom edge).
  // We only "follow" if the player is already near the bottom; if they've
  // scrolled UP to read history we leave their scroll position alone.
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const msgs = data.messages;
  const hasNew = msgs.length > lastChatCount;
  if (hasNew) {
    const newest = msgs[msgs.length - 1];
    if (newest && newest.name !== State.name) { hideTyping(); sfx.bot(); }
  }
  lastChatCount = msgs.length;
  log.innerHTML = msgs.map((m, i) => {
    const t = new Date(m.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const fresh = i >= msgs.length - 1 && m.name !== State.name ? ' fresh' : '';
    const myname = (State.name || '').trim().toLowerCase();
    const mention = (m.name !== State.name && myname && myname !== 'anonymous trader'
      && m.message.toLowerCase().includes(myname)) ? ' mention' : '';
    const mine = m.name === State.name ? ' mine' : '';
    const nw = (m.name === State.name) ? computeNetWorth() : nameNetWorth[m.name];
    let badge = '';
    if (nw !== undefined) { const ti = traderTitle(nw); badge = `<span class="rank-badge" style="color:${rankColor(ti)}">${ti}</span>`; }
    return `<div class="msg chat-msg${fresh}${mention}${mine}"><span class="who" style="color:${whoColor(m.name)}">${escapeHtml(m.name)}</span>${badge}<span class="t">${t}</span><div class="msg-body">${escapeHtml(m.message)}</div></div>`;
  }).join('');
  // Stay pinned to the newest message (Minecraft chat): snap to the bottom when
  // a new message arrives or when we were already at the bottom. The first paint
  // (lastChatCount was 0) always snaps so you open at the latest line.
  if (hasNew || atBottom || _firstChatPaint) { log.scrollTop = log.scrollHeight; _firstChatPaint = false; }
}
let _firstChatPaint = true;
function showTyping() {
  const el = document.getElementById('typing');
  if (el) el.hidden = false;
  clearTimeout(typingTimer);
  typingTimer = setTimeout(hideTyping, 8000);
}
function hideTyping() {
  const el = document.getElementById('typing');
  if (el) el.hidden = true;
  clearTimeout(typingTimer);
}
async function sendChat() {
  const input = document.getElementById('chat-input');
  const message = input.value.trim();
  if (!message) return;
  try {
    await API.post('/api/chat', { name: State.name, message, player_id: State.playerId });
    input.value = '';
    sfx.click();
    showTyping();
    refreshChat();
    setTimeout(refreshReputation, 1000);
  } catch (e) { toast('Message failed', true); }
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

let lastLbRanks = {}; // name -> previous rank index
let nameNetWorth = {}; // name -> net worth (for chat rank badges)
// v17 — player tier by net worth. 9 tiers, each grants a permanent global bonus (perk).
// Ordered high→low for playerTier() lookup; index helpers count low→high.
const PLAYER_TIERS = [
  { min: 1_000_000_000, name: 'Coffee Baron', cls: 'tier-baron',   bonus: 0.40, perk: '+40% global output' },
  { min: 250_000_000,   name: 'Tycoon',       cls: 'tier-tycoon',  bonus: 0.30, perk: '+30% global output' },
  { min: 50_000_000,    name: 'Magnate',      cls: 'tier-magnate', bonus: 0.22, perk: '+22% global output' },
  { min: 10_000_000,    name: 'Whale',        cls: 'tier-whale',   bonus: 0.15, perk: '+15% global output' },
  { min: 2_000_000,     name: 'Roaster',      cls: 'tier-roaster', bonus: 0.10, perk: '+10% global output' },
  { min: 400_000,       name: 'Broker',       cls: 'tier-broker',  bonus: 0.06, perk: '+6% global output' },
  { min: 75_000,        name: 'Trader',       cls: 'tier-trader',  bonus: 0.03, perk: '+3% global output' },
  { min: 10_000,        name: 'Barista',      cls: 'tier-barista', bonus: 0.01, perk: '+1% global output' },
  { min: 0,             name: 'Intern',       cls: 'tier-intern',  bonus: 0,    perk: 'No bonus yet — keep grinding' },
];
function playerTier(netWorth) {
  for (const t of PLAYER_TIERS) { if (netWorth >= t.min) return t; }
  return PLAYER_TIERS[PLAYER_TIERS.length - 1];
}
// Index counting from lowest tier (Intern=0) to highest (Coffee Baron=8). Higher = better.
function playerTierIndex(netWorth) {
  const t = playerTier(netWorth);
  return (PLAYER_TIERS.length - 1) - PLAYER_TIERS.indexOf(t);
}
// Permanent global output bonus from the current net-worth tier.
function tierBonus() { return playerTier(State.netWorth || 0).bonus || 0; }
// Next tier up (or null if maxed), for progress UI.
function nextTier(netWorth) {
  const i = PLAYER_TIERS.indexOf(playerTier(netWorth));
  return i > 0 ? PLAYER_TIERS[i - 1] : null;
}

// ============================================================================
// v17 — TIER PROGRESS BAR + TIER-UP CELEBRATION
// ============================================================================
// Renders the topbar + Account tier strip and detects a tier promotion across
// frames (State._lastTier), firing a toast + celebration modal + jingle.
function renderTierStrip() {
  const nw = State.netWorth || 0;
  const t = playerTier(nw);
  const idx = playerTierIndex(nw);
  const nt = nextTier(nw);
  // progress through the current tier band (t.min → next.min)
  let pct = 100, label;
  if (nt) {
    const span = nt.min - t.min;
    pct = span > 0 ? Math.max(0, Math.min(100, ((nw - t.min) / span) * 100)) : 0;
    label = `${money(Math.max(0, nt.min - nw))} to ${nt.name}`;
  } else {
    label = 'Max tier — Coffee Baron';
  }
  // topbar mini-bar
  const tb = document.getElementById('tier-strip');
  if (tb) {
    const nm = document.getElementById('tier-strip-name');
    const fill = document.getElementById('tier-strip-fill');
    const bonusEl = document.getElementById('tier-strip-bonus');
    if (nm) { nm.textContent = t.name; nm.className = 'tier-strip-name ' + t.cls; }
    if (fill) fill.style.width = pct + '%';
    if (bonusEl) bonusEl.textContent = t.bonus > 0 ? `+${(t.bonus * 100).toFixed(0)}%` : '';
    tb.title = `${t.name} · ${t.perk} · ${label}`;
  }
  // Account tab detailed block
  const an = document.getElementById('acct-tier-name');
  if (an) { an.textContent = t.name; an.className = 'acct-tier-name ' + t.cls; }
  const aperk = document.getElementById('acct-tier-perk');
  if (aperk) aperk.textContent = t.perk;
  const afill = document.getElementById('acct-tier-fill');
  if (afill) afill.style.width = pct + '%';
  const anote = document.getElementById('acct-tier-note');
  if (anote) anote.textContent = label;
  const aladder = document.getElementById('acct-tier-ladder');
  if (aladder && !aladder.dataset.built) {
    aladder.dataset.built = '1';
    aladder.innerHTML = PLAYER_TIERS.slice().reverse().map((tt, i) => {
      return `<div class="tier-rung" data-cls="${tt.cls}"><span class="tr-name ${tt.cls}">${tt.name}</span><span class="tr-min">${tt.min === 0 ? 'start' : money(tt.min)}</span><span class="tr-perk">${tt.bonus > 0 ? '+' + (tt.bonus * 100).toFixed(0) + '%' : '—'}</span></div>`;
    }).join('');
  }
  if (aladder) {
    aladder.querySelectorAll('.tier-rung').forEach((r) => {
      r.classList.toggle('cur', r.dataset.cls === t.cls);
    });
  }
  // tier-up detection
  if (State._lastTier === undefined) { State._lastTier = idx; return; }
  if (idx > State._lastTier) {
    const prevName = State._lastTier;
    State._lastTier = idx;
    celebrateTierUp(t);
  } else if (idx < State._lastTier) {
    State._lastTier = idx; // demotion (e.g. after prestige) — no celebration
  }
}
function celebrateTierUp(t) {
  try { sfx.prestige(); } catch (e) {}
  toast(`🎉 Promoted to ${t.name}! Permanent perk: ${t.perk}.`);
  if (typeof addTimeline === 'function') addTimeline('🏆', `Reached the ${t.name} tier`);
  // v18 — the celebration modal can be turned off in Settings.
  if (State.prefs && State.prefs.tierUpPopup === false) return;
  const m = document.getElementById('tierup-modal');
  if (!m) return;
  document.getElementById('tierup-name').textContent = t.name;
  document.getElementById('tierup-name').className = 'tierup-name ' + t.cls;
  document.getElementById('tierup-perk').textContent = t.perk;
  m.classList.add('show');
  clearTimeout(celebrateTierUp._t);
  celebrateTierUp._t = setTimeout(() => m.classList.remove('show'), 6000);
}

// ============================================================================
// v17 — DAILY CHALLENGE (rotating goal, reward, streak)
// ============================================================================
const DAILY_GOALS = [
  { id: 'clicks',  icon: '👆', verb: 'Hand-harvest', target: 250, unit: 'beans by clicking', stat: 'clicks',  reward: 25_000 },
  { id: 'trades',  icon: '📈', verb: 'Make',         target: 30,  unit: 'market trades',      stat: 'trades',  reward: 40_000 },
  { id: 'refined', icon: '⚗️', verb: 'Refine',       target: 500, unit: 'units of goods',     stat: 'refined', reward: 35_000 },
  { id: 'rumors',  icon: '🕵️', verb: 'Plant',        target: 3,   unit: 'market rumors',      stat: 'rumors',  reward: 30_000 },
  { id: 'networth',icon: '💰', verb: 'Grow net worth by', target: 100_000, unit: '', stat: '_nw', reward: 50_000 },
];
function todayKey() { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; }
function dayNumber() { return Math.floor(Date.now() / 86_400_000); }
function loadDaily() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem('bse_daily') || 'null'); } catch (e) {}
  const today = todayKey();
  if (!d || d.date !== today) {
    // roll a new challenge, seeded by the day number for a stable rotation
    const goal = DAILY_GOALS[dayNumber() % DAILY_GOALS.length];
    // streak: continues if yesterday was claimed, else resets
    let streak = d && d.streak ? d.streak : 0;
    if (d && d.claimed && d.date) {
      const prev = new Date(d.date); const now = new Date(today);
      const diff = Math.round((now - prev) / 86_400_000);
      if (diff !== 1) streak = 0; // missed a day
    } else if (d && !d.claimed) {
      streak = 0; // didn't claim yesterday
    }
    const baseStat = goal.stat === '_nw' ? (State.netWorth || 0) : (State.stats[goal.stat] || 0);
    d = { date: today, goalId: goal.id, base: baseStat, claimed: false, streak };
    saveDaily(d);
  }
  State.daily = d;
  return d;
}
function saveDaily(d) { try { localStorage.setItem('bse_daily', JSON.stringify(d)); } catch (e) {} }
function dailyGoal() { return DAILY_GOALS.find((g) => g.id === (State.daily && State.daily.goalId)) || DAILY_GOALS[0]; }
function dailyProgress() {
  const d = State.daily; if (!d) return 0;
  const g = dailyGoal();
  const cur = g.stat === '_nw' ? (State.netWorth || 0) : (State.stats[g.stat] || 0);
  return Math.max(0, cur - (d.base || 0));
}
// Use a small epsilon so a goal that displays as complete (e.g. progress 99,999.9
// shown as "$100.00K") is also treated as complete — fixes the Claim button
// staying disabled when the bar already reads 100%.
function dailyDone() { const t = dailyGoal().target; return dailyProgress() >= t - Math.max(0.5, t * 0.0005); }
function streakBonus(streak) { return Math.min(5, streak) * 5000; } // +5k per day, cap +25k
var _claimingDaily = false;
async function claimDaily() {
  const d = State.daily; if (!d || d.claimed || !dailyDone() || _claimingDaily) return;
  _claimingDaily = true;
  // Optimistically mark claimed so re-renders during the await don't re-enable the button
  d.claimed = true;
  const g = dailyGoal();
  const newStreak = (d.streak || 0) + 1;
  d.streak = newStreak;
  saveDaily(d);
  renderDaily(); // update button to "✓ Claimed" immediately
  const reward = g.reward + streakBonus(newStreak);
  try {
    const r = await API.post('/api/grant', { player_id: State.playerId, amount: reward });
    if (r && typeof r.cash === 'number') State.cash = r.cash; else State.cash += reward;
  } catch (e) { State.cash += reward; }
  _claimingDaily = false;
  try { sfx.prestige(); } catch (e) {}
  toast(`✅ Daily challenge complete! +${money(reward)} (🔥 ${newStreak}-day streak).`);
  if (typeof addTimeline === 'function') addTimeline('🔥', `Daily challenge done · ${newStreak}-day streak`);
  renderWallet(); updateQuestsBadge();
}
function renderDaily() {
  const d = State.daily || loadDaily();
  const g = dailyGoal();
  const prog = Math.min(dailyProgress(), g.target);
  const pct = Math.min(100, (prog / g.target) * 100);
  const done = dailyDone();
  const targetTxt = g.stat === '_nw' ? money(g.target) : fmt(g.target);
  const progTxt = g.stat === '_nw' ? money(prog) : fmt(prog);
  const host = document.getElementById('daily-card');
  if (host) {
    // Build the static structure ONCE. Re-rendering the whole card every frame
    // (it's called from the wallet loop) was recreating the Claim button mid-click,
    // so the click never landed. Now we update text/width/disabled in place.
    if (host.dataset.built !== '1') {
      host.dataset.built = '1';
      host.innerHTML = `
        <div class="daily-head">
          <span class="daily-icon" id="daily-icon">${g.icon}</span>
          <div class="daily-task">
            <b id="daily-goal-txt"></b>
            <span class="daily-streak" id="daily-streak"></span>
          </div>
          <span class="daily-reward" id="daily-reward"></span>
        </div>
        <div class="daily-bar"><i id="daily-fill"></i></div>
        <div class="daily-foot">
          <span class="daily-prog" id="daily-prog"></span>
          <button class="btn sm" id="daily-claim">In progress</button>
        </div>`;
      const cb = document.getElementById('daily-claim');
      if (cb) cb.addEventListener('click', claimDaily);
    }
    const set = (id, v) => { const e = document.getElementById(id); if (e && e.textContent !== v) e.textContent = v; };
    set('daily-icon', g.icon);
    set('daily-goal-txt', `${g.verb} ${g.stat === '_nw' ? targetTxt : g.target.toLocaleString()} ${g.unit}`);
    set('daily-streak', `🔥 ${d.streak || 0}-day streak · resets at midnight`);
    set('daily-reward', `+${money(g.reward + streakBonus(d.claimed ? (d.streak || 0) : (d.streak || 0) + 1))}`);
    const fill = document.getElementById('daily-fill'); if (fill) fill.style.width = pct + '%';
    set('daily-prog', `${progTxt} / ${targetTxt}`);
    const cb = document.getElementById('daily-claim');
    if (cb) {
      const canClaim = done && !d.claimed;
      cb.disabled = !canClaim;
      cb.classList.toggle('green', canClaim);
      cb.classList.toggle('affordable', canClaim); // gentle pulse to draw the eye
      const label = d.claimed ? '✓ Claimed — back tomorrow' : (done ? '🎁 Claim reward' : 'In progress');
      if (cb.textContent !== label) cb.textContent = label;
    }
  }
  // topbar badge
  const badge = document.getElementById('daily-badge');
  if (badge) {
    if (done && !d.claimed) { badge.hidden = false; badge.textContent = '!'; }
    else badge.hidden = true;
  }
}

// ============================================================================
// v17 — COMMODITY WATCHLIST
// ============================================================================
// Up to 4 pinned commodities shown in a mini quick-trade panel.
function toggleWatchlist(cid) {
  if (!Array.isArray(State.watchlist)) State.watchlist = [];
  const idx = State.watchlist.indexOf(cid);
  if (idx >= 0) {
    State.watchlist.splice(idx, 1);
    toast(`Removed ${commodityName(cid)} from watchlist.`);
  } else {
    if (State.watchlist.length >= 4) { toast('Watchlist full — unpin one first.'); return; }
    State.watchlist.push(cid);
    toast(`Pinned ${commodityName(cid)} to watchlist.`);
  }
  save();
  renderWatchlist();
  renderCommodities(); // refresh ☆ buttons
}

function renderWatchlist() {
  const host = document.getElementById('watchlist-panel');
  if (!host) return;
  const wl = State.watchlist || [];
  if (!wl.length) { host.hidden = true; return; }
  host.hidden = false;
  host.innerHTML = wl.map((cid) => {
    const p = priceMap[cid] || 0;
    const prev = prevPriceMap[cid] || p;
    const dir = p > prev ? 'up' : p < prev ? 'dn' : '';
    const held = (State.inventory[cid] || 0);
    return `<div class="wl-row">
      <span class="wl-name">${commodityName(cid)}</span>
      <span class="wl-price ${dir}">${money(p)}</span>
      <button class="btn sm" onclick="(async()=>{const r=await API.post('/api/buy',{player_id:State.playerId,commodity:'${cid}',qty:1});if(r&&typeof r.cash==='number')State.cash=r.cash;sfx.buy();renderWallet();renderWatchlist();toast('Bought 1 ${commodityName(cid)}');})()">Buy 1</button>
      <button class="btn sm ghost" ${!held ? 'disabled' : ''} onclick="(async()=>{if(!(State.inventory['${cid}']>0))return;const r=await API.post('/api/sell',{player_id:State.playerId,commodity:'${cid}',qty:State.inventory['${cid}'],sell_bonus:hasUpgrade('taxhaven'),extra_bonus:shopGlobalBonus()});if(r&&typeof r.cash==='number')State.cash=r.cash;State.inventory['${cid}']=0;sfx.sell();renderWallet();renderWatchlist();toast('Sold all ${commodityName(cid)}');})()">Sell${held ? ' '+fmt(held) : ''}</button>
      <button class="btn sm ghost wl-unpin" title="Unpin" onclick="toggleWatchlist('${cid}')">✕</button>
    </div>`;
  }).join('');
}

// ============================================================================
// v17 — ACHIEVEMENT SHOWCASE (pin up to 3 to public profile)
// ============================================================================
function renderShowcase() {
  const host = document.getElementById('ach-showcase');
  if (!host) return;
  const pinned = State.pinnedAch || [];
  const unlocked = new Set(State.achievements || []);
  host.innerHTML = [0, 1, 2].map((slot) => {
    const id = pinned[slot];
    const a = id ? ACHIEVEMENTS.find((x) => x.id === id) : null;
    return `<button class="ach-slot ${a ? 'filled' : 'empty'}" onclick="openShowcasePicker(${slot})" title="${a ? a.name + ' — click to change' : 'Click to pin an achievement'}">
      ${a ? `<div class="ach-slot-icon">${a.icon}</div><div class="ach-slot-name">${a.name}</div>` : `<div class="ach-slot-icon">＋</div><div class="ach-slot-name">Pin one</div>`}
    </button>`;
  }).join('');
}

function openShowcasePicker(slot) {
  const unlocked = (State.achievements || []).map((id) => ACHIEVEMENTS.find((a) => a.id === id)).filter(Boolean);
  if (!unlocked.length) { toast('Unlock achievements first!'); return; }
  let picker = document.getElementById('showcase-picker');
  if (!picker) {
    picker = document.createElement('div');
    picker.id = 'showcase-picker';
    picker.className = 'showcase-picker-overlay';
    picker.innerHTML = `<div class="showcase-picker-box">
      <div class="showcase-picker-head">Pick an achievement for slot ${slot + 1} <button class="lp-modal-x" onclick="document.getElementById('showcase-picker').remove()">✕</button></div>
      <div class="showcase-picker-grid" id="showcase-picker-grid"></div>
    </div>`;
    document.body.appendChild(picker);
  } else {
    picker.querySelector('.showcase-picker-head').childNodes[0].textContent = `Pick an achievement for slot ${slot + 1} `;
  }
  picker.querySelector('#showcase-picker-grid').innerHTML = unlocked.map((a) => {
    const active = (State.pinnedAch || [])[slot] === a.id ? ' active' : '';
    return `<button class="ach-slot filled sm${active}" onclick="pinAch(${slot},'${a.id}')" title="${a.desc}">
      <div class="ach-slot-icon">${a.icon}</div><div class="ach-slot-name">${a.name}</div>
    </button>`;
  }).join('');
  picker.addEventListener('click', (e) => { if (e.target === picker) picker.remove(); });
}

function pinAch(slot, id) {
  if (!Array.isArray(State.pinnedAch)) State.pinnedAch = [];
  State.pinnedAch[slot] = id;
  // trim trailing undefineds
  while (State.pinnedAch.length && State.pinnedAch[State.pinnedAch.length - 1] === undefined) State.pinnedAch.pop();
  save();
  const picker = document.getElementById('showcase-picker');
  if (picker) picker.remove();
  renderShowcase();
  toast('Achievement showcase updated!');
}

// ============================================================================
// v17 — SEASON BADGE DETECTION
// ============================================================================
// When season rolls over, check if player was in top-3 — if so, drop a badge.
function checkSeasonBadge(podium, seasonId) {
  if (!podium || !podium.length || !State.name) return;
  const medals = ['gold', 'silver', 'bronze'];
  podium.slice(0, 3).forEach((entry, i) => {
    if (entry.name !== State.name) return;
    const key = `s${seasonId}_${medals[i]}`;
    if (State.badges.includes(key)) return;
    State.badges.push(key);
    save();
    const label = ['Season Champion 🥇', 'Season Runner-up 🥈', 'Season Bronze 🥉'][i];
    toast(`🏆 ${label} — Season ${seasonId} badge earned!`);
    if (typeof addTimeline === 'function') addTimeline('🏆', `Season ${seasonId} ${medals[i]} finish`);
  });
}

// Extend BADGE_INFO to handle season badge keys (s{N}_gold/silver/bronze)
const _origBadgeInfo = typeof BADGE_INFO !== 'undefined' ? BADGE_INFO : {};
function resolveBadgeInfo(key) {
  if (_origBadgeInfo[key]) return _origBadgeInfo[key];
  const m = key.match(/^s(\d+)_(gold|silver|bronze)$/);
  if (m) {
    const icons = { gold: '🥇', silver: '🥈', bronze: '🥉' };
    const labels = { gold: 'Champion', silver: 'Runner-up', bronze: 'Bronze' };
    return { emoji: icons[m[2]], name: `S${m[1]} ${labels[m[2]]}` };
  }
  return { emoji: '🎖️', name: key };
}

async function refreshLeaderboard() {
  let data; try { data = await API.get('/api/leaderboard'); } catch (e) { return; }
  data.leaders.forEach((l) => { nameNetWorth[l.name] = l.net_worth; });

  // season badge detection: fire when season id advances
  if (data.season && data.season.id != null) {
    if (State._lastSeasonId !== null && data.season.id !== State._lastSeasonId) {
      // season just rolled — check last podium stored in season.podium
      if (data.season.podium && data.season.podium.length) {
        checkSeasonBadge(data.season.podium, State._lastSeasonId);
      }
    }
    State._lastSeasonId = data.season.id;
    save();
  }

  const host = document.getElementById('leaderboard');
  const medals = ['🥇', '🥈', '🥉'];
  const newRanks = {};
  host.innerHTML = data.leaders.map((l, i) => {
    newRanks[l.name] = i;
    // Only highlight the player's own row when they have an account (not guest)
    const me = !l.is_bot && State.account !== null && l.name === State.name;
    const rank = medals[i] || (i + 1);
    const tag = l.is_bot ? `<span class="lb-tag ${l.archetype || ''}">${l.archetype || 'bot'}</span>` : '';
    const star = l.shares ? `<span class="lb-star">★${l.shares}</span>` : '';
    let tierTag = '';
    if (me) { const t = playerTier(l.net_worth); tierTag = `<span class="lb-tier ${t.cls}">${t.name}</span>`; }
    // pinned achievement icons for the player's own row
    let achPins = '';
    if (me && State.pinnedAch && State.pinnedAch.length) {
      achPins = State.pinnedAch.filter(Boolean).map((id) => {
        const a = ACHIEVEMENTS.find((x) => x.id === id);
        return a ? `<span class="lb-ach-pin" title="${a.name}">${a.icon}</span>` : '';
      }).join('');
    }
    // movement vs last refresh: lower index = higher rank
    let mv = '';
    if (l.name in lastLbRanks) {
      const d = lastLbRanks[l.name] - i;
      if (d > 0) mv = `<span class="lb-move up" title="up ${d}">▲${d}</span>`;
      else if (d < 0) mv = `<span class="lb-move down" title="down ${-d}">▼${-d}</span>`;
      else mv = `<span class="lb-move flat" title="no change">–</span>`;
    }
    return `<div class="lb-row ${me ? 'you' : ''}">
      <span class="lb-rank">${rank}</span>
      <span class="lb-trader"><span class="lb-name">${escapeHtml(l.name)}</span>${tag}${tierTag}${star}${achPins}</span>
      <span class="lb-move-wrap">${mv}</span>
      <span class="lb-nw">${money(l.net_worth)}</span>
    </div>`;
  }).join('') || '<div class="empty">No traders yet.</div>';
  lastLbRanks = newRanks;
  renderRival(data.leaders);
}

// "Next rival" framing: who's just above you, and the gap to close.
function renderRival(leaders) {
  const el = document.getElementById('rival-line');
  if (!el) return;
  const mine = computeNetWorth();
  // everyone above me by net worth
  const above = leaders.filter((l) => l.net_worth > mine).sort((a, b) => a.net_worth - b.net_worth);
  if (!above.length) {
    el.innerHTML = `🏆 You're <b>#1</b> on the board — net worth <b class="up-c">${money(mine)}</b>. Don't let the whales catch up.`;
    return;
  }
  const next = above[0];
  const gap = next.net_worth - mine;
  el.innerHTML = `Next rival: <b>${escapeHtml(next.name)}</b> at <b>${money(next.net_worth)}</b>. ` +
    `You're <b class="down-c">${money(gap)}</b> behind — keep grinding.`;
}

// ---- Prestige tree ----
var PERKS = [
  { id: 'deeproast', icon: '🔥', name: 'Deep Roast', max: 10, baseCost: 1,
    blurb: (l) => `+12% production per level (now +${12 * l}%).` },
  { id: 'bulk', icon: '💪', name: 'Bulk Harvest', max: 5, baseCost: 1,
    blurb: (l) => `+2 beans per click (now +${2 * l}).` },
  { id: 'logistics', icon: '⚙️', name: 'Logistics', max: 4, baseCost: 2,
    blurb: (l) => `+25% refinery speed per level (now +${25 * l}%).` },
  { id: 'daytrader', icon: '⚡', name: 'Day Trader', max: 3, baseCost: 2,
    blurb: (l) => `Market & UI refresh faster (level ${l}/3).` },
  { id: 'nestegg', icon: '🪺', name: 'Nest Egg', max: 4, baseCost: 3,
    blurb: (l) => `Start each prestige with $${fmt(25000 * l)} cash.` },
];
function perkCost(p) { return p.baseCost * ((State.perks[p.id] || 0) + 1); }
function prestigePointsFor(nw) { return Math.max(1, Math.floor(nw / 2_000_000)); }

function renderPrestige() {
  document.getElementById('prestige-share-count').textContent = State.shares + ' Prestige' + (State.shares === 1 ? '' : 's');
  document.getElementById('pp-count').textContent = State.pp;
  document.getElementById('prestige-btn').disabled = State.netWorth < 1_000_000;
  document.getElementById('prestige-btn').textContent = State.netWorth >= 1_000_000
    ? `Liquidate for +${prestigePointsFor(State.netWorth)} PP` : 'Liquidate at $1M net worth';
  const host = document.getElementById('ptree');
  if (!host) return;
  host.innerHTML = PERKS.map((p) => {
    const lvl = State.perks[p.id] || 0;
    const maxed = lvl >= p.max;
    const cost = perkCost(p);
    const btn = maxed ? `<span class="claimed-tag">MAX</span>`
      : `<button class="btn sm" data-perk="${p.id}" ${State.pp < cost ? 'disabled' : ''}>${cost} PP</button>`;
    return `<div class="perk ${maxed ? 'maxed' : ''}">
      <span class="icon">${p.icon}</span>
      <span class="body"><span class="name">${p.name}</span> <span class="lvl">Lv ${lvl}/${p.max}</span>
        <div class="blurb">${p.blurb(lvl)}</div></span>
      ${btn}</div>`;
  }).join('');
  host.querySelectorAll('[data-perk]').forEach((b) => b.addEventListener('click', () => buyPerk(b.dataset.perk)));
}
function buyPerk(id) {
  const p = PERKS.find((x) => x.id === id);
  const lvl = State.perks[id] || 0;
  if (lvl >= p.max) return;
  const cost = perkCost(p);
  if (State.pp < cost) { toast('Not enough Prestige Points.', true); sfx.error(); return; }
  State.pp -= cost; State.perks[id] = lvl + 1; save();
  sfx.prestige(); renderPrestige(); renderWallet();
  toast(`${p.name} → Lv ${State.perks[id]}`);
  applyDayTrader();
}

// Generic promise-based confirm modal (v15.2) — replaces native confirm().
// opts: { title, body (HTML), okText, cancelText, danger }
function confirmModal(opts = {}) {
  return new Promise((resolve) => {
    const ov = document.getElementById('confirm-modal');
    const okBtn = document.getElementById('confirm-ok');
    const cancelBtn = document.getElementById('confirm-cancel');
    document.getElementById('confirm-title').textContent = opts.title || 'Are you sure?';
    document.getElementById('confirm-body').innerHTML = opts.body || '';
    okBtn.textContent = opts.okText || 'Confirm';
    cancelBtn.textContent = opts.cancelText || 'Cancel';
    okBtn.classList.toggle('danger', !!opts.danger);
    ov.hidden = false;
    const cleanup = (val) => {
      ov.hidden = true;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      ov.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      resolve(val);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    const onBackdrop = (e) => { if (e.target === ov) cleanup(false); };
    const onKey = (e) => { if (e.key === 'Escape') cleanup(false); if (e.key === 'Enter') cleanup(true); };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    ov.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
  });
}
async function doPrestige() {
  if (computeNetWorth() < 1_000_000) return;
  const pts = prestigePointsFor(State.netWorth);
  // v18 — confirmation can be skipped via Settings.
  if (!State.prefs || State.prefs.confirmPrestige !== false) {
    const ok = await confirmModal({
      title: '✨ Liquidate your company?',
      body: `<p>You'll bank <b>${pts} Prestige Point${pts === 1 ? '' : 's'}</b>.</p>
        <p class="cf-warn">You lose your cash, inventory, generators and upgrades.</p>
        <p>You keep your prestige perks and can spend the points on the tree.</p>`,
      okText: `Liquidate for +${pts} PP`,
      cancelText: 'Keep building',
      danger: true,
    });
    if (!ok) return;
  }
  try { await API.post('/api/prestige', { player_id: State.playerId }); } catch (e) {}
  State.shares += 1; State.pp += pts; State.stats.prestiges = (State.stats.prestiges || 0) + 1;
  addTimeline('🏛️', `Prestiged for +${pts} PP (run #${State.stats.prestiges})`);
  State.cash = 0; State.inventory = {}; State.upgrades = {}; State.autoTraders = [];
  // Nest Egg seed cash
  const seed = 25000 * (State.perks.nestegg || 0);
  save(); renderUpgradeGroups(); renderRefinery(); updateTerminalUI(); renderPrestige(); renderWallet();
  sfx.prestige();
  if (seed > 0) { try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: seed }); State.cash = r.cash; save(); renderWallet(); } catch (e) {} }
  toast(`Liquidated! +${pts} PP banked.` + (seed > 0 ? ` Nest Egg paid out ${money(seed)}.` : ''));
}

// Automation variant of doPrestige — no confirm() dialog, used by Auto-Prestige.
async function doPrestigeSilent(pts) {
  if (computeNetWorth() < 1_000_000) return;
  try { await API.post('/api/prestige', { player_id: State.playerId }); } catch (e) {}
  State.shares += 1; State.pp += pts; State.stats.prestiges = (State.stats.prestiges || 0) + 1;
  addTimeline('🏛️', `Prestiged for +${pts} PP (run #${State.stats.prestiges})`);
  State.cash = 0; State.inventory = {}; State.upgrades = {}; State.autoTraders = [];
  const seed = 25000 * (State.perks.nestegg || 0);
  save(); renderUpgradeGroups(); renderRefinery(); updateTerminalUI(); renderPrestige(); renderWallet();
  sfx.prestige();
  if (seed > 0) { try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: seed }); State.cash = r.cash; save(); renderWallet(); } catch (e) {} }
  toast(`🤖 Auto-prestiged! +${pts} PP banked.` + (seed > 0 ? ` Nest Egg: ${money(seed)}.` : ''));
}

// =========================================================================
//  SYNC
// =========================================================================
async function sync() {
  try {
    const res = await API.post('/api/sync', { player_id: State.playerId, name: State.name, net_worth: computeNetWorth(), shares: State.shares, cash: State.cash });
    // Only accept server cash if it's strictly higher — never let a stale DB value
    // silently clobber cash the player legitimately earned this session.
    if (typeof res.cash === 'number' && res.cash > State.cash) State.cash = res.cash;
  } catch (e) {}
  sampleNetWorth();
}

// NF1 — record a net-worth sample at most once every ~15s for the history chart.
function sampleNetWorth() {
  const now = Date.now();
  const nw = computeNetWorth();
  const last = State.nwHistory[State.nwHistory.length - 1];
  if (!last || now - last.t >= 15000) {
    State.nwHistory.push({ t: now, nw });
    if (State.nwHistory.length > 200) State.nwHistory = State.nwHistory.slice(-200);
    if (isActive('portfolio')) renderNwChart();
  }
}

// =========================================================================
//  ACHIEVEMENTS (surprise pop-ups, separate from missions)
// =========================================================================
function sumGenerators() { return CONFIG.upgrades.filter((u) => u.kind === 'generator').reduce((s, u) => s + owned(u.id), 0); }
function refinersOwned() { return refiners().reduce((s, u) => s + owned(u.id), 0); }

// Each achievement carries a `desc` (what it celebrates) and a `hint` (how to
// earn it, shown while still locked) plus a `tier` for the detail modal.
const ACHIEVEMENTS = [
  { id: 'first_blood', icon: '🩸', name: 'First Blood',      tier: 'Starter',  desc: 'You harvested your very first bean. The empire begins with a single click.', hint: 'Click the harvest button once.', when: () => (State.stats.clicks || 0) >= 1 },
  { id: 'clicker',     icon: '👆', name: 'Trigger Finger',   tier: 'Clicking', desc: 'Racked up 250 harvest clicks. Your finger is getting a workout.', hint: 'Reach 250 total harvest clicks.', when: () => (State.stats.clicks || 0) >= 250 },
  { id: 'click_5k',    icon: '🖱️', name: 'Click Machine',    tier: 'Clicking', desc: '5,000 clicks deep. Maybe it\u2019s time to flip on Auto-click.', hint: 'Reach 5,000 total harvest clicks.', when: () => (State.stats.clicks || 0) >= 5000 },
  { id: 'click_50k',   icon: '⚡', name: 'Carpal Tunnel',    tier: 'Clicking', desc: '50,000 clicks. Your wrist files a formal complaint.', hint: 'Reach 50,000 total harvest clicks.', when: () => (State.stats.clicks || 0) >= 50000 },
  { id: 'first_sale',  icon: '💵', name: 'Open for Business', tier: 'Trading', desc: 'Closed your first trade on the exchange. Cha-ching.', hint: 'Sell a commodity at least once.', when: () => (State.stats.trades || 0) >= 1 },
  { id: 'trader_100',  icon: '📈', name: 'Floor Trader',     tier: 'Trading', desc: '100 trades executed. The exchange knows your name.', hint: 'Execute 100 total trades.', when: () => (State.stats.trades || 0) >= 100 },
  { id: 'first_gen',   icon: '🏭', name: 'Industrialist',    tier: 'Building', desc: 'Bought your first generator — passive income unlocked.', hint: 'Own at least 1 generator.', when: () => sumGenerators() >= 1 },
  { id: 'ten_gen',     icon: '🏢', name: 'Conglomerate',     tier: 'Building', desc: '10 generators humming. The beans flow without you.', hint: 'Own 10 or more generators.', when: () => sumGenerators() >= 10 },
  { id: 'fifty_gen',   icon: '🌆', name: 'Empire Builder',   tier: 'Building', desc: '50 generators running. This is a full-blown bean empire.', hint: 'Own 50 or more generators.', when: () => sumGenerators() >= 50 },
  { id: 'first_refine',icon: '⚗️', name: 'Alchemist',        tier: 'Crafting', desc: 'Refined your first raw good into something more valuable.', hint: 'Refine a commodity at least once.', when: () => (State.stats.refined || 0) >= 1 },
  { id: 'brewmaster',  icon: '🧪', name: 'Brewmaster',       tier: 'Crafting', desc: 'A master of the brew — 100 refines or a fresh batch in hand.', hint: 'Hold brew, or refine 100 times.', when: () => (State.inventory.brew || 0) >= 1 || (State.stats.refined || 0) >= 100 },
  { id: 'bean_baron',  icon: '👑', name: 'Bean Baron',       tier: 'Wealth',   desc: 'Net worth crossed $100,000. Nobility status: confirmed.', hint: 'Reach $100K net worth.', when: () => computeNetWorth() >= 100000 },
  { id: 'tycoon',      icon: '💎', name: 'Coffee Tycoon',    tier: 'Wealth',   desc: 'A cool $1,000,000 net worth. The big leagues await.', hint: 'Reach $1M net worth.', when: () => computeNetWorth() >= 1000000 },
  { id: 'mogul',       icon: '🏦', name: 'Bean Mogul',       tier: 'Wealth',   desc: '$10,000,000 net worth. They name buildings after people like you.', hint: 'Reach $10M net worth.', when: () => computeNetWorth() >= 10000000 },
  { id: 'whale_food',  icon: '🐋', name: 'Whale Food',       tier: 'Social',   desc: 'Reputation 75+. The whales respect you now.', hint: 'Reach 75+ reputation.', when: () => myRep.score >= 75 },
  { id: 'untouchable', icon: '🛡️', name: 'Untouchable',      tier: 'Social',   desc: 'Reputation 95+. Practically a legend on the floor.', hint: 'Reach 95+ reputation.', when: () => myRep.score >= 95 },
  { id: 'rumormonger', icon: '🗣️', name: 'Rumormonger',      tier: 'Social',   desc: 'Spread 5 rumors across the trading floor. Chaos agent.', hint: 'Spread 5 rumors.', when: () => (State.stats.rumors || 0) >= 5 },
  { id: 'automation',  icon: '🤖', name: 'Set & Forget',     tier: 'Auto',     desc: 'Hired your first auto-trading desk. Let the bots cook.', hint: 'Hire at least 1 auto-trading desk.', when: () => State.autoTraders.length >= 1 },
  { id: 'full_auto',   icon: '⚙️', name: 'Full Automation',  tier: 'Auto',     desc: 'Five or more rules enabled at once — true hands-off play.', hint: 'Enable 5+ automation rules at once.', when: () => State.automation && State.automation.rules && Object.values(State.automation.rules).filter(Boolean).length >= 5 },
  { id: 'black_market',icon: '🕶️', name: 'Back-Alley Deal',  tier: 'Auto',     desc: 'Bought a deal from the Black Market. No questions asked.', hint: 'Buy a Black Market deal.', when: () => (State.stats.blackMarket || 0) >= 1 },
  { id: 'reborn',      icon: '✨', name: 'Reborn',           tier: 'Prestige', desc: 'Prestiged for the first time — permanent perks banked.', hint: 'Prestige at least once.', when: () => (State.shares || 0) >= 1 },
  { id: 'ascended',    icon: '🌟', name: 'Ascended',         tier: 'Prestige', desc: 'Prestiged 5 times. The cycle bends to your will.', hint: 'Prestige 5 or more times.', when: () => (State.stats.prestiges || 0) >= 5 },
  { id: 'farmer',      icon: '🌱', name: 'Green Thumb',      tier: 'Farm',     desc: 'Planted 10 farm plots. The idle layer is thriving.', hint: 'Own 10 farm plots.', when: () => (State.farmPlots || 0) >= 10 },
  { id: 'completionist',icon: '🏆',name: 'Completionist',    tier: 'Meta',     desc: 'Unlocked every other achievement. Absolute legend.', hint: 'Unlock all other achievements.', when: () => (State.achievements || []).filter((x) => x !== 'completionist').length >= ACHIEVEMENTS.length - 1 },
];
function checkAchievements() {
  for (const a of ACHIEVEMENTS) {
    if (State.achievements.includes(a.id)) continue;
    let ok = false; try { ok = a.when(); } catch (e) {}
    if (ok) {
      State.achievements.push(a.id); save();
      sfx.prestige();
      toast(`${a.icon} Achievement unlocked — ${a.name}!`);
    }
  }
}

// =========================================================================
//  F7 — BEAN FARM (idle layer)
// =========================================================================
function farmPlotCost() { return Math.round(500 * Math.pow(1.35, State.farmPlots)); }
// Each plot yields beans/sec, scaled by the current season demand for beans.
function farmYieldPerSec() {
  const seasonMult = (MARKET.season && MARKET.season.demand && MARKET.season.demand.beans) || 1;
  return State.farmPlots * 0.8 * seasonMult * prodMultiplier();
}
function buyFarmPlot() {
  const cost = farmPlotCost();
  if (State.cash < cost) { toast('Not enough cash for a plot.', true); sfx.error(); return; }
  API.post('/api/spend', { player_id: State.playerId, amount: cost }).then((res) => {
    State.cash = res.cash; State.farmPlots += 1; save();
    sfx.buy(); renderWallet(); renderFarm();
    toast(`🌱 Bought plot #${State.farmPlots}.`);
  }).catch((e) => toast(e.error || 'Could not buy plot', true));
}
function renderFarm() {
  const strip = document.getElementById('farm-strip');
  if (!strip) return;
  const plots = State.farmPlots;
  let cells = '';
  const shown = Math.min(plots, 24);
  for (let i = 0; i < shown; i++) cells += `<div class="farm-plot on" title="Plot ${i + 1}">🌱</div>`;
  for (let i = 0; i < Math.max(0, 6 - shown); i++) cells += `<div class="farm-plot"></div>`;
  if (plots > 24) cells += `<div class="farm-plot more">+${plots - 24}</div>`;
  strip.innerHTML = cells;
  const sum = document.getElementById('farm-summary');
  if (sum) sum.innerHTML = plots ? `${plots} plot${plots === 1 ? '' : 's'} · <b style="color:var(--green)">+${fmt(farmYieldPerSec())} beans/sec</b>` : 'No plots yet.';
  const buy = document.getElementById('farm-buy');
  if (buy) { buy.textContent = `Buy plot · ${money(farmPlotCost())}`; buy.disabled = State.cash < farmPlotCost(); }
}

// =========================================================================
//  F10 — LEADERBOARD SEASON
// =========================================================================
let seasonState = null;
// Rewards paid to the top finishers when a season rolls over (v15.2).
const SEASON_REWARDS = [
  { medal: '🥇', place: '1st', pp: 25, cash: 500000 },
  { medal: '🥈', place: '2nd', pp: 15, cash: 250000 },
  { medal: '🥉', place: '3rd', pp: 8, cash: 100000 },
];
// local season clock so the countdown ticks every second between polls
let _seasonClockLeft = 0, _seasonClockAt = 0, _seasonId = 0;
async function refreshSeason() {
  try { seasonState = await API.get('/api/season'); } catch (e) { return; }
  if (seasonState) {
    _seasonClockLeft = seasonState.seconds_left || 0;
    _seasonClockAt = Date.now();
    _seasonId = seasonState.id;
  }
  renderSeasonRewards();
  const pod = document.getElementById('season-podium');
  if (pod && seasonState) {
    if (seasonState.podium && seasonState.podium.length) {
      const medals = ['🥇', '🥈', '🥉'];
      pod.innerHTML = '<div class="podium-title">Last season podium</div>' +
        seasonState.podium.map((p, i) => `<div class="podium-row">${medals[i] || ''} <b>${escapeHtml(p.name)}</b> <span>${money(p.net_worth)}</span></div>`).join('');
    } else pod.innerHTML = '';
  }
  tickSeasonClock();
}
function seasonClockLeft() {
  return Math.max(0, _seasonClockLeft - (Date.now() - _seasonClockAt) / 1000);
}
// Smooth 1s countdown in the leaderboard flag — no server poll needed.
function tickSeasonClock() {
  const flag = document.getElementById('season-flag');
  if (!flag || !_seasonId) return;
  const left = Math.round(seasonClockLeft());
  const m = Math.floor(left / 60), s = left % 60;
  flag.textContent = `Season ${_seasonId} · ${m}:${String(s).padStart(2, '0')} left`;
}
function renderSeasonRewards() {
  const host = document.getElementById('season-rewards');
  if (!host) return;
  host.innerHTML = '<div class="sr-title">🏁 End-of-season rewards</div>' +
    SEASON_REWARDS.map((r) => `<div class="sr-row"><span class="sr-medal">${r.medal}</span>
      <span class="sr-place">${r.place}</span>
      <span class="sr-prize">+${r.pp} PP · ${money(r.cash)}</span></div>`).join('');
}

// =========================================================================
//  F1 — BEAN PIT (gamble)
// =========================================================================
function pitUnlocked() { return (State.shares || 0) >= 1; }
// Risk profiles: cumulative thresholds for [jackpot5x, win3x, push, shock, lose].
// Higher risk = bigger jackpot odds & payout but more losses.
const PIT_RISK = {
  safe:   { jackpot: 0.02, win: 0.50, push: 0.18, shock: 0.10, jackMult: 5, winMult: 2 },
  normal: { jackpot: 0.04, win: 0.38, push: 0.10, shock: 0.13, jackMult: 5, winMult: 3 },
  degen:  { jackpot: 0.07, win: 0.30, push: 0.04, shock: 0.14, jackMult: 8, winMult: 4 },
};
function renderPit() {
  const locked = document.getElementById('pit-locked');
  const area = document.getElementById('pit-area');
  if (!locked || !area) return;
  if (pitUnlocked()) { locked.hidden = true; area.hidden = false; }
  else { locked.hidden = false; area.hidden = true; }
  document.querySelectorAll('.pit-risk-btn').forEach((b) => b.classList.toggle('active', b.dataset.risk === State.pitRisk));
  renderPitOdds();
  renderPitHistory();
}
function renderPitOdds() {
  const host = document.getElementById('pit-odds');
  if (!host) return;
  const p = PIT_RISK[State.pitRisk] || PIT_RISK.normal;
  const lose = Math.max(0, 1 - p.jackpot - p.win - p.push - p.shock);
  host.innerHTML = `<b>${(p.jackpot * 100).toFixed(0)}%</b> jackpot ${p.jackMult}× · <b>${(p.win * 100).toFixed(0)}%</b> win ${p.winMult}× · <b>${(p.push * 100).toFixed(0)}%</b> push · <b>${(p.shock * 100).toFixed(0)}%</b> shock · <b>${(lose * 100).toFixed(0)}%</b> lose`;
}
function renderPitHistory() {
  const host = document.getElementById('pit-history');
  if (!host) return;
  if (!State.pitHistory.length) { host.innerHTML = ''; return; }
  host.innerHTML = State.pitHistory.slice(-12).map((o) => {
    const m = { jackpot: '🎰', win: '🟢', push: '⚪', shock: '⚡', lose: '🔴' }[o] || '·';
    return `<span class="ph-chip ph-${o}" title="${o}">${m}</span>`;
  }).join('');
}
function pitRoll() {
  if (!pitUnlocked()) return;
  const amt = Math.floor(parseFloat(document.getElementById('pit-amount').value));
  const have = Math.floor(State.inventory.beans || 0);
  if (!amt || amt <= 0) { toast('Enter a bean wager.', true); return; }
  if (amt > have) { toast('Not enough beans.', true); sfx.error(); return; }
  State.inventory.beans = have - amt;
  const p = PIT_RISK[State.pitRisk] || PIT_RISK.normal;
  const r = Math.random();
  const res = document.getElementById('pit-result');
  let outcome;
  if (r < p.jackpot) {
    // Hot-streak: each consecutive win adds +10% to the jackpot payout.
    const streakBonus = 1 + 0.1 * State.pitStreak;
    const won = Math.floor(amt * p.jackMult * streakBonus);
    State.inventory.beans += won;
    State.pitStreak += 1;
    res.innerHTML = `🎰 <b style="color:var(--accent)">JACKPOT ${p.jackMult}×!</b> ${fmt(amt)} → <b>${fmt(won)}</b> beans${streakBonus > 1 ? ` (streak ×${streakBonus.toFixed(1)})` : ''}.`;
    sfx.prestige(); outcome = 'jackpot';
  } else if (r < p.jackpot + p.win) {
    const streakBonus = 1 + 0.1 * State.pitStreak;
    const won = Math.floor(amt * p.winMult * streakBonus);
    State.inventory.beans += won;
    State.pitStreak += 1;
    res.innerHTML = `🎉 <b style="color:var(--green)">WIN ${p.winMult}×!</b> ${fmt(amt)} → <b>${fmt(won)}</b> beans${streakBonus > 1 ? ` (streak ×${streakBonus.toFixed(1)})` : ''}.`;
    sfx.prestige(); outcome = 'win';
  } else if (r < p.jackpot + p.win + p.push) {
    State.inventory.beans += amt; // bet returned
    res.innerHTML = `⚪ <b>Push.</b> Your ${fmt(amt)} beans were returned.`;
    sfx.click(); outcome = 'push';
  } else if (r < p.jackpot + p.win + p.push + p.shock) {
    State.inventory.beans += amt;
    const c = CONFIG.commodities[Math.floor(Math.random() * CONFIG.commodities.length)];
    const up = Math.random() < 0.5;
    API.post('/api/rumor/plant', { player_id: State.playerId, commodity: c.id, direction: up ? 'up' : 'down', free: true }).catch(() => {});
    res.innerHTML = `⚡ <b style="color:var(--accent)">MARKET SHOCK!</b> ${c.name} ${up ? 'spikes' : 'tanks'} ~20%. Beans returned.`;
    sfx.alert(); State.pitStreak = 0; outcome = 'shock';
  } else {
    res.innerHTML = `💀 <b style="color:var(--red)">Lost</b> ${fmt(amt)} beans. The Pit is hungry.`;
    sfx.error(); State.pitStreak = 0; outcome = 'lose';
  }
  State.pitHistory.push(outcome);
  const streakEl = document.getElementById('pit-streak');
  if (streakEl) {
    if (State.pitStreak >= 2) { streakEl.hidden = false; streakEl.innerHTML = `🔥 Hot streak: <b>${State.pitStreak}</b> wins · jackpot/win payouts boosted +${(State.pitStreak * 10)}%`; }
    else streakEl.hidden = true;
  }
  renderPitHistory();
  save(); renderWallet();
}

// =========================================================================
//  F4 — BLACK MARKET (flash deals)
// =========================================================================
const BM_POOL = [
  { id: 'beans10k', icon: '☕', name: 'Crate of Beans', desc: 'Instant +10,000 raw beans.', cost: () => 8000, value: () => 10000 * (priceMap.beans || BASE_OF('beans')), apply: () => { State.inventory.beans = (State.inventory.beans || 0) + 10000; } },
  { id: 'cash2x', icon: '💸', name: 'Insider Tip', desc: 'Instant cash injection (+$25,000).', cost: () => 0, value: () => 25000, grantCash: 25000 },
  { id: 'farmfree', icon: '🌱', name: 'Free Land Grant', desc: 'A free Bean Farm plot.', cost: () => 1500, value: () => farmPlotCost(), apply: () => { State.farmPlots += 1; } },
  { id: 'repboost', icon: '⭐', name: 'PR Agency', desc: 'Buy +8 reputation.', cost: () => 12000, value: () => 0, rep: 8 },
  // --- v15.2: expanded smuggler's market ---
  { id: 'beans50k', icon: '📦', name: 'Pallet of Beans', desc: 'Instant +50,000 raw beans.', cost: () => 36000, value: () => 50000 * (priceMap.beans || BASE_OF('beans')), apply: () => { State.inventory.beans = (State.inventory.beans || 0) + 50000; } },
  { id: 'cashbig', icon: '🏦', name: 'Offshore Account', desc: 'Big cash injection (+$120,000).', cost: () => 0, value: () => 120000, grantCash: 120000 },
  { id: 'roaststock', icon: '🔥', name: 'Hijacked Roast Truck', desc: 'Instant +6,000 roasted beans.', cost: () => 14000, value: () => 6000 * (priceMap.roasted || BASE_OF('roasted')), apply: () => { State.inventory.roasted = (State.inventory.roasted || 0) + 6000; } },
  { id: 'groundstock', icon: '⚙️', name: 'Black-Bag Grounds', desc: 'Instant +3,000 ground coffee.', cost: () => 18000, value: () => 3000 * (priceMap.ground || BASE_OF('ground')), apply: () => { State.inventory.ground = (State.inventory.ground || 0) + 3000; } },
  { id: 'twofarms', icon: '🚜', name: 'Estate Buyout', desc: 'Two free Bean Farm plots.', cost: () => 9000, value: () => farmPlotCost() * 2, apply: () => { State.farmPlots += 2; } },
  { id: 'repmega', icon: '🌟', name: 'Viral Campaign', desc: 'Buy +20 reputation.', cost: () => 34000, value: () => 0, rep: 20 },
  { id: 'mixedcrate', icon: '🎁', name: 'Mystery Container', desc: '+8,000 beans, +1,500 roasted & +600 ground.', cost: () => 26000, value: () => 8000 * (priceMap.beans || BASE_OF('beans')) + 1500 * (priceMap.roasted || BASE_OF('roasted')) + 600 * (priceMap.ground || BASE_OF('ground')), apply: () => { State.inventory.beans = (State.inventory.beans || 0) + 8000; State.inventory.roasted = (State.inventory.roasted || 0) + 1500; State.inventory.ground = (State.inventory.ground || 0) + 600; } },
  { id: 'jackpot', icon: '🎰', name: 'Rigged Lottery', desc: 'Huge windfall (+$400,000).', cost: () => 0, value: () => 400000, grantCash: 400000 },
];
let blackMarket = []; // [{...deal, expires}]
function rollBlackMarket() {
  // 1-2 deals, each lasting 60-120s
  const n = 1 + Math.floor(Math.random() * 2);
  blackMarket = [];
  const pool = [...BM_POOL].sort(() => Math.random() - 0.5).slice(0, n);
  for (const d of pool) blackMarket.push({ ...d, expires: Date.now() + (60 + Math.random() * 60) * 1000 });
  renderBlackMarket();
}
function tickBlackMarket() {
  const before = blackMarket.length;
  blackMarket = blackMarket.filter((d) => d.expires > Date.now());
  if (blackMarket.length !== before) renderBlackMarket();
  // Black Market Scanner (trading upgrade) restocks far more aggressively.
  const restock = hasUpgrade('scanner') ? 0.45 : 0.15;
  if (!blackMarket.length && Math.random() < restock) rollBlackMarket(); // occasionally restock
  else if (isActive('pit')) renderBlackMarket(); // refresh timers
}
function renderBlackMarket() {
  const host = document.getElementById('blackmarket-list');
  if (!host) return;
  if (!blackMarket.length) { host.innerHTML = '<div class="empty">No deals right now. Check back soon…</div>'; return; }
  host.innerHTML = blackMarket.map((d) => {
    const secs = Math.max(0, Math.round((d.expires - Date.now()) / 1000));
    const cost = d.cost();
    // Black Market Scanner shows an estimated net profit tag on each deal.
    let scanTag = '';
    if (hasUpgrade('scanner') && d.value) {
      const net = d.value() - cost;
      scanTag = `<span class="bm-scan ${net >= 0 ? 'pos' : 'neg'}">≈ ${net >= 0 ? '+' : ''}${money(net)} value</span>`;
    }
    return `<div class="bm-deal">
      <div class="bm-icon">${d.icon}</div>
      <div class="bm-body"><div class="bm-name">${d.name}${scanTag}</div><div class="bm-desc">${d.desc}</div>
        <div class="bm-timer ${secs <= 15 ? 'urgent' : ''}">⏱ ${secs}s left</div></div>
      <button class="btn sm" data-bm="${d.id}">${cost > 0 ? money(cost) : 'Free'}</button>
    </div>`;
  }).join('');
  host.querySelectorAll('[data-bm]').forEach((b) => b.addEventListener('click', () => buyBlackMarket(b.dataset.bm)));
}
async function buyBlackMarket(id) {
  const d = blackMarket.find((x) => x.id === id);
  if (!d) return;
  const cost = d.cost();
  if (cost > 0 && State.cash < cost) { toast('Not enough cash.', true); sfx.error(); return; }
  try {
    if (cost > 0) { const r = await API.post('/api/spend', { player_id: State.playerId, amount: cost }); State.cash = r.cash; }
    if (d.grantCash) { const r = await API.post('/api/grant', { player_id: State.playerId, amount: d.grantCash }); State.cash = r.cash; }
    if (d.apply) d.apply();
    if (d.rep) { try { await API.post('/api/reputation/adjust', { player_id: State.playerId, delta: d.rep }); } catch (e) {} }
  } catch (e) { toast(e.error || 'Deal failed', true); return; }
  blackMarket = blackMarket.filter((x) => x.id !== id);
  State.stats.blackMarket = (State.stats.blackMarket || 0) + 1;
  save(); sfx.buy(); renderWallet(); renderBlackMarket(); renderFarm();
  try { checkAchievements(); } catch (e) {}
  toast(`Bought: ${d.name}`);
}

// =========================================================================
//  F8 — OPTIONS DESK
// =========================================================================
let optDir = 'call';
function fillOptionsDropdown() {
  const sel = document.getElementById('opt-com');
  if (sel && !sel.options.length) sel.innerHTML = CONFIG.commodities.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  renderOptionTicket();
}
// Guided ticket: live preview of strike, payout, and max loss.
function renderOptionTicket() {
  const comSel = document.getElementById('opt-com');
  if (!comSel) return;
  const cid = comSel.value || 'beans';
  const strike = priceMap[cid] || BASE_OF(cid);
  const premium = Math.floor(parseFloat((document.getElementById('opt-premium') || {}).value)) || 0;
  document.querySelectorAll('.opt-dir-btn').forEach((b) => b.classList.toggle('active', b.dataset.dir === optDir));
  const ticks = CONFIG.options_ticks || 3;
  const stEl = document.getElementById('opt-pv-strike'); if (stEl) stEl.textContent = money2(strike);
  const tkEl = document.getElementById('opt-pv-ticks'); if (tkEl) tkEl.textContent = ticks + ' ticks';
  const poEl = document.getElementById('opt-pv-payout'); if (poEl) poEl.textContent = premium ? money(premium * 5) : '—';
  const mlEl = document.getElementById('opt-pv-maxloss'); if (mlEl) mlEl.textContent = premium ? money(premium) : '—';
  const oc = document.getElementById('opt-pv-outcome');
  if (oc) {
    const word = optDir === 'call' ? 'above' : 'below';
    oc.innerHTML = `You win if <b>${commodityName(cid)}</b> is <b>${word} ${money2(strike)}</b> in ${ticks} ticks — paying <b class="win">5×</b> your premium.`;
  }
  // Momentum hint (gated behind Signal Desk).
  const hint = document.getElementById('opt-pv-hint');
  if (hint) {
    if (hasUpgrade('signaldesk')) {
      const m = momentumOf(cid);
      const lean = m > 0.004 ? 'rising' : m < -0.004 ? 'falling' : 'flat';
      const favorable = (optDir === 'call' && m > 0.004) || (optDir === 'put' && m < -0.004);
      hint.hidden = false;
      hint.className = 'opt-pv-hint ' + (favorable ? 'good' : m === 0 ? '' : 'warn');
      hint.innerHTML = `📡 Signal Desk: momentum is <b>${lean}</b> — ${favorable ? 'this ticket is with the trend.' : 'this ticket fights the trend.'}`;
    } else { hint.hidden = true; }
  }
}
async function buyOption() {
  const cid = document.getElementById('opt-com').value;
  const dir = optDir;
  const premium = Math.floor(parseFloat(document.getElementById('opt-premium').value));
  if (!premium || premium <= 0) { toast('Enter a premium.', true); return; }
  if (State.cash < premium) { toast('Not enough cash for that premium.', true); sfx.error(); return; }
  const strike = priceMap[cid];
  if (!strike) { toast('No price yet.', true); return; }
  try {
    const r = await API.post('/api/spend', { player_id: State.playerId, amount: premium });
    State.cash = r.cash;
  } catch (e) { toast(e.error || 'Could not buy', true); return; }
  const settleTick = (MARKET.tick || 0) + 3;
  State.options.push({ id: 'o' + Date.now(), cid, dir, strike, premium, settleTick });
  save(); sfx.buy(); renderWallet(); renderOptions();
  toast(`Bought ${dir.toUpperCase()} on ${commodityName(cid)} @ ${money2(strike)}`);
}
function renderOptions() {
  const host = document.getElementById('options-list');
  if (!host) return;
  const lbl = document.getElementById('opt-open-label');
  if (lbl) lbl.hidden = !State.options.length;
  if (!State.options.length) { host.innerHTML = '<div class="empty">No open options.</div>'; return; }
  host.innerHTML = State.options.map((o) => {
    const cur = priceMap[o.cid] || o.strike;
    const ticksLeft = Math.max(0, o.settleTick - (MARKET.tick || 0));
    const winning = o.dir === 'call' ? cur > o.strike : cur < o.strike;
    return `<div class="opt-open-item">
      <div class="ameta">${o.dir === 'call' ? '📈' : '📉'} ${o.dir.toUpperCase()} ${commodityName(o.cid)} @ ${money2(o.strike)}
        <small>now ${money2(cur)} · ${ticksLeft} tick${ticksLeft === 1 ? '' : 's'} left · premium ${money(o.premium)} → win ${money(o.premium * 5)}</small></div>
      <div class="astat ${winning ? 'itm' : 'otm'}">${winning ? '✓ in the money' : '✗ out'}</div>
    </div>`;
  }).join('');
}
async function settleOptions() {
  if (!State.options.length) return;
  const tick = MARKET.tick || 0;
  const remaining = [];
  for (const o of State.options) {
    if (tick < o.settleTick) { remaining.push(o); continue; }
    const cur = priceMap[o.cid] || o.strike;
    const win = o.dir === 'call' ? cur > o.strike : cur < o.strike;
    if (win) {
      const payout = o.premium * 5;
      try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: payout }); State.cash = r.cash; } catch (e) {}
      toast(`📈 Option hit! ${commodityName(o.cid)} ${o.dir} paid ${money(payout)}`);
      sfx.prestige();
    } else {
      toast(`📉 Option expired worthless: ${commodityName(o.cid)} ${o.dir}.`);
    }
  }
  if (remaining.length !== State.options.length) {
    State.options = remaining; save(); renderWallet(); renderOptions();
  }
}

// =========================================================================
//  v20 #2 — MULTI-LOCATION CAFÉ
// =========================================================================
function activeLoc() {
  const locs = State.locations || [];
  return locs.find(l => l.id === State.activeLocation) || locs[0];
}
// Push the active location's data into the live State.shop* aliases that all
// the existing shop functions read/write. Call before rendering/ticking shop.
function syncActiveLocation() {
  const l = activeLoc(); if (!l) return;
  State.shop = l.shop || (l.shop = {});
  State.shopStaff = l.shopStaff || (l.shopStaff = {});
  State.shopCampaign = l.shopCampaign || null;
  if (typeof l.shopBank !== 'number') l.shopBank = 0;
  State.shopBank = l.shopBank;
}
// Write back the number/scalar fields that don't share a reference.
function flushActiveLocation() {
  const l = activeLoc(); if (!l) return;
  l.shop = State.shop; l.shopStaff = State.shopStaff;
  l.shopCampaign = State.shopCampaign; l.shopBank = State.shopBank;
}
function switchLocation(id) {
  flushActiveLocation();
  if (!(State.locations || []).some(l => l.id === id)) return;
  State.activeLocation = id;
  syncActiveLocation();
  save(); renderShop();
}
// Star tier for a specific location (uses its own shop fixtures).
function locStarTier(l) {
  const per = CONFIG.shop_stars_per_level || 60;
  let p = 0;
  for (const fx of shopFixtures()) p += fx.stars * ((l.shop && l.shop[fx.id]) || 0);
  return Math.min(5, Math.floor(p / per));
}
// District the active location sits in (affects its income multiplier).
function locDistrictMult() {
  const l = activeLoc();
  return l ? districtById(l.district).mult : 1;
}
function nextDistrict() {
  const owned = new Set((State.locations || []).map(l => l.district));
  return DISTRICTS.find(d => !owned.has(d.id)) || null;
}
function expandCost(d) {
  let c = d.cost;
  if (researchHas('roast2')) c = Math.ceil(c * 0.75); // Franchise Playbook -25%
  return c;
}
async function openNewLocation() {
  const d = nextDistrict();
  if (!d) { toast('All districts opened. You own the city.'); return; }
  const cost = expandCost(d);
  if (State.cash < cost) { toast('Not enough cash to expand.', true); return; }
  try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: -cost }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
  catch (e) { State.cash -= cost; }
  flushActiveLocation();
  const id = d.id + '-' + Date.now().toString(36).slice(-4);
  State.locations.push({ id, district: d.id, name: d.name + ' Café', shop: {}, shopBank: 0, shopStaff: {}, shopCampaign: null });
  State.activeLocation = id;
  syncActiveLocation();
  toast(`${d.emoji} Opened a new café in ${d.name}!`);
  addTimeline('🏙️', `Opened café #${State.locations.length} in ${d.name}`);
  save(); renderShop(); maybeUnlockJournal();
}

// =========================================================================
//  v15.3 — COFFEE SHOP (idle + prestige)
// =========================================================================
function shopFixtures() { return CONFIG.shop_fixtures || []; }
function shopOwned(id) { return State.shop[id] || 0; }
function shopFixtureCost(fx) {
  const g = CONFIG.shop_cost_growth || 1.18;
  return Math.ceil(fx.base_cost * Math.pow(g, shopOwned(fx.id)));
}
// Base income from fixtures only (no multipliers) — used for star math etc.
function shopBaseIncome() {
  let v = 0;
  for (const fx of shopFixtures()) v += fx.income * shopOwned(fx.id);
  return v;
}
// Staff hires multiply income. Each level of a staff adds its `mult`.
function shopStaffList() { return CONFIG.shop_staff || []; }
function shopStaffLevel(id) { return State.shopStaff[id] || 0; }
function shopStaffMult() {
  let m = 1;
  for (const s of shopStaffList()) m += s.mult * shopStaffLevel(s.id);
  return m;
}
function shopStaffCost(s) {
  const g = CONFIG.shop_staff_cost_growth || 1.55;
  return Math.ceil(s.base_cost * Math.pow(g, shopStaffLevel(s.id)));
}
// Active marketing campaign multiplier (1 if none / expired).
function shopCampaignMult() {
  const c = State.shopCampaign;
  if (c && c.until > Date.now()) return c.mult;
  if (c) { State.shopCampaign = null; } // lazily clear expired
  return 1;
}
function shopIncomePerSec() {
  const research = researchHas('roast1') ? 1.15 : 1; // Signature Roast
  return shopBaseIncome() * shopStaffMult() * shopCampaignMult() * locDistrictMult() * research;
}
// v20 #2 — total passive income across EVERY café location.
function allLocationsIncomePerSec() {
  const locs = State.locations || [];
  if (locs.length <= 1) return shopIncomePerSec();
  const research = researchHas('roast1') ? 1.15 : 1;
  const cur = activeLoc() && activeLoc().id;
  let total = 0;
  for (const l of locs) {
    let base = 0;
    for (const fx of shopFixtures()) base += fx.income * ((l.shop && l.shop[fx.id]) || 0);
    let staff = 1;
    for (const s of shopStaffList()) staff += s.mult * ((l.shopStaff && l.shopStaff[s.id]) || 0);
    const camp = (l.shopCampaign && l.shopCampaign.until > Date.now()) ? l.shopCampaign.mult : 1;
    total += base * staff * camp * districtById(l.district).mult * research;
  }
  return total;
}
function shopStarPoints() {
  let p = 0;
  for (const fx of shopFixtures()) p += fx.stars * shopOwned(fx.id);
  return p;
}
// 0..5 filled stars from accumulated points.
function shopStarTier() {
  const per = CONFIG.shop_stars_per_level || 60;
  return Math.min(5, Math.floor(shopStarPoints() / per));
}
// Permanent global bonus — café star tier + net-worth player tier perk.
// v20: with multiple cafés, the star contribution is the AVERAGE star tier
// across all locations (so a 5★ flagship + a fresh 0★ shop = 2.5★ avg).
// Used in prodMultiplier path & every sell's extra_bonus, so it boosts both income streams.
function avgStarTier() {
  const locs = State.locations || [];
  if (!locs.length) return shopStarTier();
  if (locs.length === 1) return shopStarTier();
  let sum = 0;
  for (const l of locs) sum += locStarTier(l);
  return sum / locs.length;
}
function shopGlobalBonus() {
  return (CONFIG.shop_star_bonus || 0.01) * avgStarTier() + (typeof tierBonus === 'function' ? tierBonus() : 0);
}
function renderLocationBar() {
  const tabs = document.getElementById('loc-tabs');
  const bar = document.getElementById('loc-bar');
  const locs = State.locations || [];
  if (!tabs || !bar) return;
  // Hide the whole bar until the player has a reason to expand (keeps v19 look for newcomers).
  const canExpand = !!nextDistrict() && (shopStarTier() >= 3 || State.cash >= (nextDistrict() ? expandCost(nextDistrict()) : Infinity));
  if (locs.length <= 1 && !canExpand) { bar.style.display = 'none'; return; }
  bar.style.display = '';
  tabs.innerHTML = locs.map(l => {
    const d = districtById(l.district);
    const st = locStarTier(l);
    const act = l.id === State.activeLocation ? ' active' : '';
    return `<button class="loc-tab${act}" data-loc="${l.id}"><span class="loc-emoji">${d.emoji}</span><span class="loc-meta"><b>${l.name}</b><small>${'★'.repeat(st)}${'☆'.repeat(5 - st)} · ×${d.mult}</small></span></button>`;
  }).join('');
  tabs.querySelectorAll('[data-loc]').forEach(b => b.addEventListener('click', () => switchLocation(b.dataset.loc)));
  const exp = document.getElementById('loc-expand');
  if (exp) {
    const d = nextDistrict();
    if (!d) { exp.style.display = 'none'; }
    else {
      exp.style.display = '';
      const cost = expandCost(d);
      const afford = State.cash >= cost;
      exp.classList.toggle('ghost', !afford);
      exp.disabled = !afford;
      exp.innerHTML = `${d.emoji} Open in ${d.name} — ${money(cost)} <small>×${d.mult} income</small>`;
      exp.onclick = openNewLocation;
    }
  }
}
function renderShop() {
  syncActiveLocation();
  renderLocationBar();
  const stars = shopStarTier();
  const points = shopStarPoints();
  const per = CONFIG.shop_stars_per_level || 60;
  const starEl = document.getElementById('shop-stars');
  if (starEl) starEl.textContent = '★★★★★'.slice(0, stars) + '☆☆☆☆☆'.slice(0, 5 - stars);
  const intoTier = points - stars * per;
  const fill = document.getElementById('shop-rating-fill');
  if (fill) fill.style.width = (stars >= 5 ? 100 : Math.min(100, (intoTier / per) * 100)) + '%';
  const note = document.getElementById('shop-rating-note');
  if (note) note.textContent = stars >= 5 ? '⭐ 5-Star Flagship Café' : `${stars}★ café · ${per - intoTier} pts to ${stars + 1}★`;
  const inc = document.getElementById('shop-income'); if (inc) { const multi = (State.locations || []).length > 1; inc.textContent = money(multi ? allLocationsIncomePerSec() : shopIncomePerSec()) + '/s' + (multi ? ' (all cafés)' : ''); }
  const pts = document.getElementById('shop-points'); if (pts) pts.textContent = fmt(points);
  const bon = document.getElementById('shop-bonus'); if (bon) bon.textContent = '+' + (shopGlobalBonus() * 100).toFixed(0) + '%';
  const own = document.getElementById('shop-owned'); if (own) own.textContent = fmt(shopFixtures().reduce((s, fx) => s + shopOwned(fx.id), 0));

  const host = document.getElementById('shop-grid');
  if (host) {
    host.innerHTML = shopFixtures().map((fx) => {
      const n = shopOwned(fx.id);
      const cost = shopFixtureCost(fx);
      const afford = State.cash >= cost;
      return `<div class="shop-card ${n ? 'owned' : ''}">
        <div class="shop-card-head"><span class="shop-emoji">${fx.emoji}</span>
          <div><div class="shop-name">${fx.name}</div><div class="shop-owned-tag">${n ? 'Owned ×' + n : 'Not built'}</div></div></div>
        <div class="shop-desc">${fx.desc}</div>
        <div class="shop-card-stats"><span>💵 +${money(fx.income)}/s</span><span>⭐ +${fx.stars} pts</span></div>
        <button class="btn ${afford ? '' : 'ghost'} shop-buy" data-shop="${fx.id}" ${afford ? '' : 'disabled'}>${money(cost)}</button>
      </div>`;
    }).join('');
    host.querySelectorAll('[data-shop]').forEach((b) => b.addEventListener('click', () => buyShopFixture(b.dataset.shop)));
  }

  renderShopStaff();
  renderShopCampaigns();
  renderShopTipJar();
  renderSeasonalSpecial();
}

// ----- Staff -----
function renderShopStaff() {
  const host = document.getElementById('shop-staff-grid');
  if (!host) return;
  const multEl = document.getElementById('shop-staff-mult');
  if (multEl) multEl.textContent = '×' + shopStaffMult().toFixed(2);
  host.innerHTML = shopStaffList().map((s) => {
    const lvl = shopStaffLevel(s.id);
    const maxed = lvl >= s.max_level;
    const cost = shopStaffCost(s);
    const afford = State.cash >= cost && !maxed;
    return `<div class="shop-card ${lvl ? 'owned' : ''}">
      <div class="shop-card-head"><span class="shop-emoji">${s.emoji}</span>
        <div><div class="shop-name">${s.name}</div><div class="shop-owned-tag">${lvl ? 'Lv ' + lvl + ' / ' + s.max_level : 'Not hired'}</div></div></div>
      <div class="shop-desc">${s.desc}</div>
      <div class="shop-card-stats"><span>📈 +${(s.mult * 100).toFixed(0)}% income / level</span></div>
      <button class="btn ${afford ? '' : 'ghost'} shop-staff-buy" data-staff="${s.id}" ${afford ? '' : 'disabled'}>${maxed ? 'Maxed' : (lvl ? 'Train · ' : 'Hire · ') + money(cost)}</button>
    </div>`;
  }).join('');
  host.querySelectorAll('[data-staff]').forEach((b) => b.addEventListener('click', () => hireStaff(b.dataset.staff)));
}

// ----- Marketing campaigns -----
function renderShopCampaigns() {
  const host = document.getElementById('shop-campaign-grid');
  if (!host) return;
  const active = State.shopCampaign && State.shopCampaign.until > Date.now() ? State.shopCampaign : null;
  const banner = document.getElementById('shop-campaign-active');
  if (banner) {
    if (active) {
      const left = Math.max(0, Math.ceil((active.until - Date.now()) / 1000));
      const m = Math.floor(left / 60), s = left % 60;
      banner.hidden = false;
      banner.innerHTML = `🔥 <b>${active.name}</b> active — <b>×${active.mult}</b> income · ${m}:${String(s).padStart(2, '0')} left`;
    } else banner.hidden = true;
  }
  host.innerHTML = (CONFIG.shop_campaigns || []).map((c) => {
    const isThis = active && active.id === c.id;
    const afford = State.cash >= c.cost && !active;
    return `<div class="shop-card ${isThis ? 'owned' : ''}">
      <div class="shop-card-head"><span class="shop-emoji">${c.emoji}</span>
        <div><div class="shop-name">${c.name}</div><div class="shop-owned-tag">${Math.round(c.seconds / 60)} min · ×${c.mult}</div></div></div>
      <div class="shop-desc">${c.desc}</div>
      <button class="btn ${afford ? '' : 'ghost'} shop-camp-buy" data-camp="${c.id}" ${afford ? '' : 'disabled'}>${active ? (isThis ? 'Running' : 'Busy') : 'Launch · ' + money(c.cost)}</button>
    </div>`;
  }).join('');
  host.querySelectorAll('[data-camp]').forEach((b) => b.addEventListener('click', () => launchCampaign(b.dataset.camp)));
}

// ----- Daily perk -----
function shopDailyReward() {
  const base = CONFIG.shop_daily_base || 5000;
  const secs = CONFIG.shop_daily_income_seconds || 1800;
  return Math.max(base, Math.round(shopIncomePerSec() * secs));
}
// Daily Café Bonus now lives in the Quests "Daily Rewards" area.
function renderDailyRewards() {
  const btn = document.getElementById('qr-cafe-btn');
  const note = document.getElementById('qr-cafe-note');
  if (!btn) return;
  const enabled = !State.prefs || State.prefs.dailyCafeBonus !== false;
  const col = btn.closest('.dr-cafe');
  if (col) col.classList.toggle('dr-off', !enabled);
  if (!enabled) {
    btn.disabled = true; btn.classList.add('ghost');
    btn.textContent = '🎁 Café bonus off';
    if (note) note.textContent = 'Turn the daily café bonus back on in Settings.';
    return;
  }
  const cd = CONFIG.shop_daily_cooldown || 79200;
  const ready = (Date.now() - State.shopDailyAt) / 1000 >= cd;
  if (ready) {
    btn.disabled = false; btn.classList.remove('ghost');
    btn.textContent = '🎁 Claim ' + money(shopDailyReward());
    if (note) note.textContent = "Your daily café bonus is ready — scales with your café's income.";
  } else {
    const left = cd - (Date.now() - State.shopDailyAt) / 1000;
    const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60);
    btn.disabled = true; btn.classList.add('ghost');
    btn.textContent = '🎁 Back in ' + (h > 0 ? h + 'h ' : '') + m + 'm';
    if (note) note.textContent = 'Come back tomorrow for another café bonus.';
  }
}
// Back-compat shim: anything still calling renderShopDaily routes to the new spot.
function renderShopDaily() { renderDailyRewards(); }

// ----- Tip jar (manual collect) -----
function renderShopTipJar() {
  const amtEl = document.getElementById('shop-tipjar-amt');
  if (amtEl) amtEl.textContent = money(State.shopBank || 0);
  const btn = document.getElementById('shop-tipjar-btn');
  if (btn) {
    const has = (State.shopBank || 0) >= 1;
    btn.disabled = !has; btn.classList.toggle('ghost', !has);
  }
  const tips = document.getElementById('shop-tips-stat');
  if (tips) tips.textContent = fmt(State.shopTips || 0);
}
// ---- v20 #5 Seasonal Specials ----------------------------------------------
const SEASONAL_BATCH = 10; // ingredient units consumed per batch
function renderSeasonalSpecial() {
  const host = document.getElementById('seasonal-special');
  if (!host) return;
  const sid = currentSeasonId();
  const sp = sid && SEASONAL_SPECIALS[sid];
  if (!sp) { host.innerHTML = '<div class="ss-off">No seasonal special right now. Check back when the season turns.</div>'; return; }
  const ingName = commodityName(sp.ingredient);
  const have = State.inventory[sp.ingredient] || 0;
  const price = priceMap[sp.ingredient] || BASE_OF(sp.ingredient);
  const payout = Math.round(price * SEASONAL_BATCH * sp.mult);
  const canCraft = have >= SEASONAL_BATCH;
  const made = (State.seasonalCrafted && State.seasonalCrafted[sid]) || 0;
  host.innerHTML = `
    <div class="ss-card">
      <div class="ss-head"><span class="ss-emoji">${sp.emoji}</span><div><div class="ss-name">${sp.name}</div><div class="ss-blurb">${sp.blurb}</div></div></div>
      <div class="ss-stats">
        <span>Sells at <b>${sp.mult}×</b></span>
        <span>Batch: <b>${SEASONAL_BATCH} ${ingName}</b></span>
        <span>You hold: <b class="${have >= SEASONAL_BATCH ? 'ok' : 'low'}">${fmt(have)}</b></span>
        <span>Payout: <b class="ss-pay">${money(payout)}</b></span>
      </div>
      <button class="btn ${canCraft ? '' : 'ghost'} ss-craft" id="ss-craft-btn" ${canCraft ? '' : 'disabled'}>${canCraft ? `Serve a batch → ${money(payout)}` : `Need ${SEASONAL_BATCH} ${ingName}`}</button>
      <div class="ss-made">Served this season: <b>${made}</b> ${made ? 'batch' + (made === 1 ? '' : 'es') : ''}</div>
    </div>`;
  const btn = document.getElementById('ss-craft-btn');
  if (btn) btn.addEventListener('click', () => craftSeasonalSpecial(sid));
}
async function craftSeasonalSpecial(sid) {
  const sp = SEASONAL_SPECIALS[sid]; if (!sp) return;
  const have = State.inventory[sp.ingredient] || 0;
  if (have < SEASONAL_BATCH) { toast('Not enough ingredient for a batch.', true); sfx.error(); return; }
  const price = priceMap[sp.ingredient] || BASE_OF(sp.ingredient);
  const payout = Math.round(price * SEASONAL_BATCH * sp.mult);
  State.inventory[sp.ingredient] = have - SEASONAL_BATCH;
  try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: payout }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
  catch (e) { State.cash += payout; }
  State.seasonalCrafted = State.seasonalCrafted || {};
  State.seasonalCrafted[sid] = (State.seasonalCrafted[sid] || 0) + 1;
  toast(`${sp.emoji} Served a batch of ${sp.name} → ${money(payout)}!`);
  sfx.prestige && sfx.prestige();
  if (typeof addTimeline === 'function') addTimeline(sp.emoji, `Served ${sp.name} for ${money(payout)}`);
  save(); renderShop(); if (typeof renderWallet === 'function') renderWallet();
}

// ---- v20 #6 Trade Routes ---------------------------------------------------
function renderRoutes() {
  const sum = document.getElementById('routes-summary');
  const avail = document.getElementById('routes-available');
  const active = document.getElementById('routes-active');
  const owned = State.tradeRoutes || [];
  if (sum) {
    const ips = routeIncomePerSec();
    const disrupted = owned.filter(r => r.disrupted).length;
    sum.innerHTML = `<div class="rt-sum"><div class="rt-sum-cell"><span>Active routes</span><b>${owned.length}</b></div><div class="rt-sum-cell"><span>Passive income</span><b class="ok">${money(ips)}/s</b></div><div class="rt-sum-cell"><span>Disrupted</span><b class="${disrupted ? 'low' : ''}">${disrupted}</b></div></div>`;
  }
  if (avail) {
    const ownedIds = new Set(owned.map(r => r.id));
    const list = TRADE_ROUTES.filter(r => !ownedIds.has(r.id));
    avail.innerHTML = list.length ? list.map(r => {
      const afford = State.cash >= r.cost;
      const mult = researchHas('route1') ? 1.20 : 1;
      return `<div class="rt-card"><div class="rt-head"><span class="rt-emoji">${r.emoji}</span><b>${r.name}</b></div><div class="rt-desc">${r.desc}</div><div class="rt-stats"><span>💵 ${money(r.payout * mult)}/s</span><span>Setup ${money(r.cost)}</span></div><button class="btn ${afford ? '' : 'ghost'} rt-buy" data-route="${r.id}" ${afford ? '' : 'disabled'}>${afford ? 'Sign contract' : 'Need ' + money(r.cost)}</button></div>`;
    }).join('') : '<div class="rt-empty">All routes signed. Your supply lines span the map.</div>';
    avail.querySelectorAll('[data-route]').forEach(b => b.addEventListener('click', () => buyRoute(b.dataset.route)));
  }
  if (active) {
    active.innerHTML = owned.length ? owned.map(r => {
      const def = routeById(r.id); if (!def) return '';
      const mult = researchHas('route1') ? 1.20 : 1;
      return `<div class="rt-card ${r.disrupted ? 'rt-disrupted' : 'owned'}"><div class="rt-head"><span class="rt-emoji">${def.emoji}</span><b>${def.name}</b></div><div class="rt-stats"><span>💵 ${r.disrupted ? '⛔ disrupted' : money(def.payout * mult) + '/s'}</span></div><button class="btn ghost sm rt-cancel" data-cancel="${r.id}">Cancel</button></div>`;
    }).join('') : '<div class="rt-empty">No active routes yet. Sign one above to start passive deliveries.</div>';
    active.querySelectorAll('[data-cancel]').forEach(b => b.addEventListener('click', () => cancelRoute(b.dataset.cancel)));
  }
}
async function buyRoute(id) {
  const def = routeById(id); if (!def) return;
  if ((State.tradeRoutes || []).some(r => r.id === id)) return;
  if (State.cash < def.cost) { toast('Not enough cash for setup.', true); sfx.error(); return; }
  try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: -def.cost }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
  catch (e) { State.cash -= def.cost; }
  State.tradeRoutes = State.tradeRoutes || [];
  State.tradeRoutes.push({ id, disrupted: false });
  toast(`${def.emoji} ${def.name} signed — cash flowing.`);
  if (typeof addTimeline === 'function') addTimeline(def.emoji, `Signed the ${def.name} supply route`);
  save(); renderRoutes();
}
function cancelRoute(id) {
  State.tradeRoutes = (State.tradeRoutes || []).filter(r => r.id !== id);
  save(); renderRoutes();
  toast('Route cancelled.');
}
// Routes are vulnerable to crash shocks: when a crash hits, a route may be disrupted a few ticks.
function routeTick() {
  const owned = State.tradeRoutes || [];
  if (!owned.length) return;
  const crashing = State.marketShock && State.marketShock.kind === 'crash';
  for (const r of owned) {
    if (crashing && !r.disrupted && Math.random() < 0.20) {
      r.disrupted = true; r.disruptTicks = 3;
      const def = routeById(r.id);
      pushNews('bear', `\u26d4 ${def ? def.name : 'A supply route'} disrupted by market turmoil.`, null);
    } else if (r.disrupted) {
      r.disruptTicks = (r.disruptTicks || 1) - 1;
      if (r.disruptTicks <= 0) { r.disrupted = false; }
    }
  }
}

// ---- v20 #3 Research Tree --------------------------------------------------
function renderResearch() {
  const head = document.getElementById('research-head');
  const tree = document.getElementById('research-tree');
  if (head) head.innerHTML = `<div class="rs-insight">🔬 <b>${State.insight || 0}</b> Insight available</div><div class="sub" style="margin-top:4px;">Unlocked ${(State.researchUnlocked || []).length} / ${RESEARCH_TREE.length} upgrades.</div>`;
  if (!tree) return;
  const branches = { trade: { name: '📊 Trading', items: [] }, cafe: { name: '☕ Café', items: [] }, exchange: { name: '🏛️ Exchange', items: [] } };
  for (const n of RESEARCH_TREE) (branches[n.branch] || branches.trade).items.push(n);
  tree.innerHTML = Object.values(branches).map(br => `
    <div class="rs-branch"><div class="rs-branch-name">${br.name}</div>
    ${br.items.map(n => {
      const have = researchHas(n.id);
      const reqMet = (n.req || []).every(researchHas);
      const afford = (State.insight || 0) >= n.cost;
      const state = have ? 'done' : !reqMet ? 'locked' : afford ? 'ready' : 'poor';
      const btn = have ? '<span class="rs-owned">✓ Unlocked</span>'
        : !reqMet ? `<span class="rs-need">🔒 Requires ${(n.req||[]).map(r=>{const d=RESEARCH_TREE.find(x=>x.id===r);return d?d.name:r;}).join(', ')}</span>`
        : `<button class="btn ${afford ? '' : 'ghost'} rs-buy" data-research="${n.id}" ${afford ? '' : 'disabled'}>${n.cost} 🔬</button>`;
      return `<div class="rs-node rs-${state}"><div class="rs-node-head"><span class="rs-emoji">${n.emoji}</span><b>${n.name}</b></div><div class="rs-desc">${n.desc}</div><div class="rs-flavor">${n.flavor}</div>${btn}</div>`;
    }).join('')}</div>`).join('');
  tree.querySelectorAll('[data-research]').forEach(b => b.addEventListener('click', () => unlockResearch(b.dataset.research)));
}
function unlockResearch(id) {
  const n = RESEARCH_TREE.find(x => x.id === id); if (!n) return;
  if (researchHas(id)) return;
  if (!(n.req || []).every(researchHas)) { toast('Unlock the prerequisite first.', true); return; }
  if ((State.insight || 0) < n.cost) { toast('Not enough Insight.', true); sfx.error(); return; }
  State.insight -= n.cost;
  State.researchUnlocked = State.researchUnlocked || [];
  State.researchUnlocked.push(id);
  toast(`${n.emoji} Researched: ${n.name}!`);
  sfx.prestige && sfx.prestige();
  if (typeof addTimeline === 'function') addTimeline('🔬', `Researched ${n.name}`);
  save(); renderResearch(); maybeUnlockJournal();
}
function grantInsight(n, why) {
  State.insight = (State.insight || 0) + n;
  toast(`🔬 +${n} Insight${why ? ' · ' + why : ''}`);
  save();
  if (isActive('research')) renderResearch();
}

// ---- v20 #9 Lore Journal ---------------------------------------------------
function maybeUnlockJournal() {
  State.journalSeen = State.journalSeen || [];
  let newOnes = 0;
  for (const e of JOURNAL_ENTRIES) {
    if (!State.journalSeen.includes(e.id) && e.unlock(State)) {
      State.journalSeen.push(e.id); newOnes++;
      toast(`📜 New dispatch: ${e.title}`);
    }
  }
  if (newOnes) { save(); updateJournalBadge(); if (isActive('journal')) renderJournal(); }
}
function updateJournalBadge() {
  const seen = (State.journalSeen || []).length;
  const total = JOURNAL_ENTRIES.length;
  const tab = document.querySelector('.subtab[data-view="journal"]');
  // (subtabs are re-rendered on view switch; badge handled in renderJournal title)
}
function renderJournal() {
  maybeUnlockJournal();
  const host = document.getElementById('journal-list');
  if (!host) return;
  const seen = new Set(State.journalSeen || []);
  host.innerHTML = JOURNAL_ENTRIES.map(e => {
    if (seen.has(e.id)) {
      return `<div class="jr-entry jr-open"><div class="jr-head"><span class="jr-emoji">${e.emoji}</span><b>${e.title}</b></div><div class="jr-text">${e.text}</div></div>`;
    }
    return `<div class="jr-entry jr-locked"><div class="jr-head"><span class="jr-emoji">🔒</span><b>Locked dispatch</b></div><div class="jr-text">Keep playing to unlock this entry.</div></div>`;
  }).join('');
}

// ---- v20 #8 Café IPO -------------------------------------------------------
function ipoEligible() {
  return shopStarTier() >= 4 && (shopFixtures().reduce((s, fx) => s + shopOwned(fx.id), 0) >= 5) && computeNetWorth() >= 5000000;
}
function ipoSharePrice() {
  const inc = allLocationsIncomePerSec();
  return Math.max(1, Math.round(inc * 8 + (computeNetWorth() / 1000)));
}
function renderIPO() {
  const host = document.getElementById('ipo-body');
  if (!host) return;
  if (!State.ipo) {
    if (!ipoEligible()) {
      const stars = shopStarTier();
      const fx = shopFixtures().reduce((s, f) => s + shopOwned(f.id), 0);
      host.innerHTML = `<div class="ipo-lock"><div class="ipo-lock-title">🔒 Not yet eligible</div>
        <ul class="ipo-reqs">
          <li class="${stars >= 4 ? 'met' : ''}">4★+ café rating <b>(${stars}★)</b></li>
          <li class="${fx >= 5 ? 'met' : ''}">5+ fixtures owned <b>(${fx})</b></li>
          <li class="${computeNetWorth() >= 5000000 ? 'met' : ''}">$5M+ net worth <b>(${money(computeNetWorth())})</b></li>
        </ul></div>`;
      return;
    }
    const price = ipoSharePrice();
    host.innerHTML = `<div class="ipo-ready"><div class="ipo-price">Estimated opening price <b>${money(price)}</b>/share</div>
      <div class="sub">Float 1,000 shares. You keep 70%; the float trades on the open market. Hit quarterly income targets to pump the price.</div>
      <button class="btn" id="ipo-go">🏛️ Go Public — raise ${money(price * 300)}</button></div>`;
    const go = document.getElementById('ipo-go'); if (go) go.addEventListener('click', launchIPO);
    return;
  }
  // Active IPO dashboard
  const ipo = State.ipo;
  const price = ipoSharePrice();
  const chg = ((price - ipo.openPrice) / ipo.openPrice * 100);
  host.innerHTML = `<div class="ipo-active">
    <div class="ipo-ticker">$BEAN <span class="${chg >= 0 ? 'ok' : 'low'}">${money(price)} (${chg >= 0 ? '+' : ''}${chg.toFixed(1)}%)</span></div>
    <div class="ipo-stats">
      <div class="ipo-stat"><span>Opening price</span><b>${money(ipo.openPrice)}</b></div>
      <div class="ipo-stat"><span>Your stake</span><b>${ipo.held} sh</b></div>
      <div class="ipo-stat"><span>Stake value</span><b class="ok">${money(ipo.held * price)}</b></div>
      <div class="ipo-stat"><span>Quarter</span><b>Q${ipo.quarter}</b></div>
    </div>
    <div class="ipo-target">Quarterly target: <b>${money(ipo.target)}/s</b> café income — currently <b class="${allLocationsIncomePerSec() >= ipo.target ? 'ok' : 'low'}">${money(allLocationsIncomePerSec())}/s</b></div>
    <div class="ipo-actions">
      <button class="btn ghost sm" id="ipo-claim">Hit target → next quarter</button>
      <button class="btn ghost sm" id="ipo-sell">Sell 100 shares (${money(price * 100)})</button>
    </div>
  </div>`;
  const c = document.getElementById('ipo-claim'); if (c) c.addEventListener('click', ipoNextQuarter);
  const s = document.getElementById('ipo-sell'); if (s) s.addEventListener('click', () => ipoSell(100));
}
async function launchIPO() {
  if (State.ipo) return;
  const price = ipoSharePrice();
  const raise = price * 300; // 300 shares floated to public
  try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: raise }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
  catch (e) { State.cash += raise; }
  State.ipo = { openPrice: price, held: 700, quarter: 1, target: Math.round(allLocationsIncomePerSec() * 1.25) };
  toast(`🏛️ Bean Street is public! Raised ${money(raise)}.`);
  if (typeof addTimeline === 'function') addTimeline('🏛️', `Took Bean Street public at ${money(price)}/share`);
  save(); renderIPO();
}
function ipoNextQuarter() {
  const ipo = State.ipo; if (!ipo) return;
  if (allLocationsIncomePerSec() < ipo.target) { toast('Target not met yet — grow café income.', true); return; }
  ipo.quarter++;
  ipo.target = Math.round(ipo.target * 1.4);
  toast(`📈 Q${ipo.quarter - 1} target hit! Stock pops. Next: ${money(ipo.target)}/s`);
  sfx.prestige && sfx.prestige();
  save(); renderIPO();
}
async function ipoSell(n) {
  const ipo = State.ipo; if (!ipo) return;
  const qty = Math.min(n, ipo.held); if (qty <= 0) { toast('No shares left to sell.', true); return; }
  const price = ipoSharePrice();
  const proceeds = qty * price;
  ipo.held -= qty;
  try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: proceeds }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
  catch (e) { State.cash += proceeds; }
  toast(`Sold ${qty} shares for ${money(proceeds)}.`);
  save(); renderIPO();
}

async function buyShopFixture(id) {
  const fx = shopFixtures().find((x) => x.id === id);
  if (!fx) return;
  const cost = shopFixtureCost(fx);
  if (State.cash < cost) { toast('Not enough cash.', true); sfx.error(); return; }
  try { const r = await API.post('/api/spend', { player_id: State.playerId, amount: cost }); State.cash = r.cash; }
  catch (e) { toast(e.error || 'Could not build', true); return; }
  const prevTier = shopStarTier();
  State.shop[id] = shopOwned(id) + 1;
  sfx.buy();
  if (shopStarTier() > prevTier) { toast(`⭐ Your café reached ${shopStarTier()}★! Global bonus now +${(shopGlobalBonus() * 100).toFixed(0)}%.`); addTimeline('⭐', `Café reached ${shopStarTier()} stars`); }
  else toast(`☕ Built ${fx.name}.`);
  save(); renderWallet(); renderShop();
}

async function hireStaff(id) {
  const s = shopStaffList().find((x) => x.id === id);
  if (!s) return;
  if (shopStaffLevel(id) >= s.max_level) { toast('Already maxed out.', true); return; }
  const cost = shopStaffCost(s);
  if (State.cash < cost) { toast('Not enough cash.', true); sfx.error(); return; }
  try { const r = await API.post('/api/spend', { player_id: State.playerId, amount: cost }); State.cash = r.cash; }
  catch (e) { toast(e.error || 'Could not hire', true); return; }
  State.shopStaff[id] = shopStaffLevel(id) + 1;
  sfx.buy();
  toast(`🧑\u200d🍳 ${shopStaffLevel(id) === 1 ? 'Hired' : 'Trained'} ${s.name} — income now ×${shopStaffMult().toFixed(2)}.`);
  save(); renderWallet(); renderShop();
}

async function launchCampaign(id) {
  const c = (CONFIG.shop_campaigns || []).find((x) => x.id === id);
  if (!c) return;
  if (State.shopCampaign && State.shopCampaign.until > Date.now()) { toast('A campaign is already running.', true); return; }
  if (State.cash < c.cost) { toast('Not enough cash.', true); sfx.error(); return; }
  try { const r = await API.post('/api/spend', { player_id: State.playerId, amount: c.cost }); State.cash = r.cash; }
  catch (e) { toast(e.error || 'Could not launch', true); return; }
  State.shopCampaign = { id: c.id, name: c.name, mult: c.mult, until: Date.now() + c.seconds * 1000 };
  sfx.prestige();
  toast(`${c.emoji} ${c.name} launched — ×${c.mult} income for ${Math.round(c.seconds / 60)} min!`);
  addTimeline(c.emoji, `Launched ${c.name} (×${c.mult})`);
  save(); renderWallet(); renderShop();
}

async function claimShopDaily() {
  const cd = CONFIG.shop_daily_cooldown || 79200;
  if ((Date.now() - State.shopDailyAt) / 1000 < cd) { toast('Not ready yet.', true); return; }
  const reward = shopDailyReward();
  try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: reward }); State.cash = r.cash; }
  catch (e) { State.cash += reward; }
  State.shopDailyAt = Date.now();
  sfx.prestige();
  toast(`🎁 Daily café bonus: +${money(reward)}!`);
  addTimeline('🎁', `Claimed daily café bonus (${money(reward)})`);
  save(); renderWallet(); renderDailyRewards();
}

async function collectTipJar() {
  const amt = State.shopBank || 0;
  if (amt < 1) { toast('Tip jar is empty.', true); return; }
  State.shopBank = 0;
  try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: amt }); State.cash = r.cash; }
  catch (e) { State.shopBank += amt; toast('Could not collect — try again.', true); renderShop(); return; }
  State.shopTips = (State.shopTips || 0) + 1;
  sfx.buy();
  toast(`💰 Collected ${money(amt)} from the tip jar.`);
  save(); renderWallet(); renderShop();
}

// =========================================================================
//  v15.3 — SEASONAL EVENTS
// =========================================================================
async function refreshEvent() {
  let data; try { data = await API.get('/api/event?player_id=' + State.playerId); } catch (e) { return; }
  State._activeEvent = data.event && data.event.active ? data.event : null;
  if (data.mission) State._activeEvent.mission = State._activeEvent.mission || data.mission;
  if (data.mission && State._activeEvent) State._activeEvent.missionRow = data.mission;
  renderEventBanner();
}
function renderEventBanner() {
  const banner = document.getElementById('event-banner');
  if (!banner) return;
  const ev = State._activeEvent;
  if (!ev || !ev.active) { banner.hidden = true; return; }
  banner.hidden = false;
  document.getElementById('eb-emoji').textContent = ev.emoji || '✨';
  document.getElementById('eb-name').textContent = ev.name;
  const tag = document.getElementById('eb-tag');
  tag.textContent = ev.kind === 'realworld' ? '🌍 Today' : 'Live event';
  const mins = Math.floor((ev.seconds_left || 0) / 60), secs = (ev.seconds_left || 0) % 60;
  document.getElementById('eb-count').textContent = ev.kind === 'realworld' ? '' : `· ${mins}:${String(secs).padStart(2, '0')} left`;
  document.getElementById('eb-blurb').textContent = ev.blurb || '';
  const mEl = document.getElementById('eb-mission');
  const row = ev.missionRow;
  if (ev.mission && row) {
    mEl.hidden = false;
    const done = row.status === 'done';
    const prog = Math.min(row.qty, row.progress || 0);
    mEl.innerHTML = done
      ? `✅ Event mission complete — badge earned!`
      : `🎯 ${ev.mission.verb} <b>${fmt(row.qty)} ${commodityName(ev.mission.commodity)}</b> — <b>${fmt(prog)}/${fmt(row.qty)}</b> · +${money(row.reward)}`;
  } else if (ev.mission) {
    mEl.hidden = false;
    mEl.innerHTML = `🎯 ${ev.mission.verb} <b>${fmt(ev.mission.qty)} ${commodityName(ev.mission.commodity)}</b> for a reward + badge.`;
  } else mEl.hidden = true;
}

// Timeline helper (profile).
function addTimeline(icon, text) {
  State.timeline = State.timeline || [];
  State.timeline.push({ icon, text, ts: Date.now() });
  if (State.timeline.length > 40) State.timeline = State.timeline.slice(-40);
  save();
}

// =========================================================================
//  F11 — PLAYER NEWSPAPER
// =========================================================================
async function publishHeadline() {
  const input = document.getElementById('news-headline');
  const headline = input.value.trim();
  const slant = document.getElementById('news-slant').value;
  if (headline.length < 8) { toast('Write a longer headline.', true); return; }
  try {
    await API.post('/api/news/publish', { player_id: State.playerId, name: State.name, headline, slant });
  } catch (e) { toast(e.error || 'Could not publish', true); return; }
  State.newsCount += 1; input.value = ''; save();
  sfx.alert();
  toast('📰 Published! The floor is reading it…');
  setTimeout(refreshChat, 1500);
  setTimeout(refreshMarket, 800);
}

// =========================================================================
//  F5 — BOT RIVALRIES (client-side tracking + flavor)
// =========================================================================
function recordRivalry(cid, side) {
  // When the player trades opposite a bot's known lean, accrue rivalry; same side, alliance.
  // Lightweight: nudge a random bot each trade so feuds emerge over time.
  const names = Object.keys(BOT_COLORS);
  const target = names[Math.floor(Math.random() * names.length)];
  const delta = (Math.random() < 0.5 ? 1 : -1);
  State.rivalries[target] = (State.rivalries[target] || 0) + delta;
  // milestone flavor
  const v = State.rivalries[target];
  if (v === 5) toast(`⚔️ ${target} now sees you as a rival.`);
  else if (v === -5) toast(`🤝 ${target} considers you an ally.`);
}

// =========================================================================
//  F9 — DYNAMIC SOUNDTRACK (procedural Web Audio)
// =========================================================================
const Music = (function () {
  let ctx = null, master = null, loop = null, step = 0;
  const scale = [220.00, 246.94, 293.66, 329.63, 392.00, 440.00]; // A minor pentatonic-ish
  function ensure() {
    if (ctx) return;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      master = ctx.createGain(); master.gain.value = 0.08; master.connect(ctx.destination);
    } catch (e) { ctx = null; }
  }
  function note(freq, dur, when, type) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type || 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(0.9, when + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, when + dur);
    o.connect(g); g.connect(master); o.start(when); o.stop(when + dur);
  }
  function tempoForMarket() {
    // faster + tenser when a news event is active or market is volatile
    const newsActive = MARKET.news && MARKET.news.length && /just in|breaking|surge|crash|frost|shortage/i.test((MARKET.news[0] && MARKET.news[0].text) || '');
    const phase = MARKET.season && MARKET.season.name || '';
    let beat = 0.42;
    if (/morning|midday/i.test(phase)) beat = 0.34;
    if (/night|wind/i.test(phase)) beat = 0.55;
    if (newsActive) beat = 0.26;
    return beat;
  }
  function tickLoop() {
    if (!ctx) return;
    const beat = tempoForMarket();
    const now = ctx.currentTime;
    const root = scale[step % scale.length];
    note(root, beat * 1.6, now, 'sine');
    if (step % 2 === 0) note(root / 2, beat * 2, now, 'triangle');
    if (step % 4 === 2) note(scale[(step + 2) % scale.length], beat, now + beat * 0.5, 'sine');
    step++;
    loop = setTimeout(tickLoop, beat * 1000);
  }
  return {
    start() { ensure(); if (!ctx) return; if (ctx.state === 'suspended') ctx.resume(); if (!loop) tickLoop(); },
    stop() { if (loop) { clearTimeout(loop); loop = null; } },
    toggle() { if (loop) { this.stop(); return false; } this.start(); return !!loop; },
  };
})();



var MISSIONS = [
  { id: 'click1',    title: 'Pick your first bean',       desc: 'Tap HARVEST once.',                 goal: 1,       reward: 100,   val: () => State.stats.clicks,       unit: 'clicks' },
  { id: 'gen1',      title: 'Build a generator',          desc: 'Buy any generator for passive income.', goal: 1,   reward: 250,   val: () => sumGenerators(),          unit: 'owned' },
  { id: 'sell1',     title: 'Make your first trade',      desc: 'Buy or sell anything on the market.', goal: 1,    reward: 400,   val: () => State.stats.trades,       unit: 'trades' },
  { id: 'cash5k',    title: 'Bank $5,000 cash',           desc: 'Build a war chest.',                 goal: 5000,    reward: 1500,  val: () => State.cash,               money: true },
  { id: 'refiner1',  title: 'Open a refinery station',    desc: 'Unlock the production chain.',       goal: 1,       reward: 3000,  val: () => (refinersOwned() > 0 ? 1 : 0), unit: 'owned' },
  { id: 'refine10',  title: 'Refine 10 products',         desc: 'Turn raw goods into refined ones.',  goal: 10,      reward: 2500,  val: () => State.stats.refined,      unit: 'units' },
  { id: 'nw50k',     title: 'Reach $50,000 net worth',    desc: 'Grow the empire.',                   goal: 50000,   reward: 6000,  val: () => computeNetWorth(),        money: true },
  { id: 'rumor1',    title: 'Plant a rumor',              desc: 'Manipulate the market in the Rumor Mill.', goal: 1, reward: 5000,  val: () => State.stats.rumors,       unit: 'planted' },
  { id: 'algo1',     title: 'Hire an auto-trader',        desc: 'Put a desk to work for you.',        goal: 1,       reward: 7500,  val: () => State.autoTraders.length, unit: 'hired' },
  { id: 'rep60',     title: 'Reach reputation 60',        desc: 'Make accurate calls in chat.',       goal: 60,      reward: 9000,  val: () => myRep.score,              unit: 'rep' },
  { id: 'gen10',     title: 'Own 10 generators',          desc: 'Scale up production.',               goal: 10,      reward: 12000, val: () => sumGenerators(),          unit: 'owned' },
  { id: 'nw250k',    title: 'Reach $250,000 net worth',   desc: 'Join the big leagues.',              goal: 250000,  reward: 30000, val: () => computeNetWorth(),        money: true },
  { id: 'prestige1', title: 'Prestige once',              desc: 'Liquidate and bank Prestige Points.', goal: 1,      reward: 60000, val: () => State.shares,             unit: 'done' },
  { id: 'nw1m',      title: 'Reach $1,000,000 net worth', desc: 'Become a coffee tycoon.',            goal: 1000000, reward: 150000,val: () => computeNetWorth(),        money: true },
];
function missionProgress(m) { try { return Math.min(m.val(), m.goal); } catch (e) { return 0; } }
function missionClaimable(m) {
  if (State.missionsClaimed.includes(m.id)) return false;
  let v = 0; try { v = m.val(); } catch (e) { return false; }
  return typeof v === 'number' && !isNaN(v) && v >= m.goal;
}
function claimableCount() { return MISSIONS.filter(missionClaimable).length; }

async function claimMission(id) {
  const m = MISSIONS.find((x) => x.id === id);
  if (!m || !missionClaimable(m)) return;
  try {
    const res = await API.post('/api/grant', { player_id: State.playerId, amount: m.reward });
    State.cash = res.cash;
  } catch (e) { toast('Could not claim reward', true); return; }
  State.missionsClaimed.push(id); save();
  sfx.prestige(); renderWallet(); renderMissions(); renderOnboard(); updateQuestsBadge();
  toast(`✅ "${m.title}" — reward ${money(m.reward)}`);
}

async function claimAllMissions() {
  const ready = MISSIONS.filter(missionClaimable);
  if (!ready.length) return;
  let total = 0;
  for (const m of ready) {
    try {
      const res = await API.post('/api/grant', { player_id: State.playerId, amount: m.reward });
      State.cash = res.cash;
      State.missionsClaimed.push(m.id);
      total += m.reward;
    } catch (e) {}
  }
  save();
  sfx.prestige(); renderWallet(); renderMissions(); renderOnboard(); updateQuestsBadge();
  toast(`✅ Claimed ${ready.length} mission${ready.length === 1 ? '' : 's'} — ${money(total)}`);
}

function renderMissions() {
  const host = document.getElementById('missions-list');
  if (!host) return;
  // active (unclaimed) first in ladder order, then claimed
  const active = MISSIONS.filter((m) => !State.missionsClaimed.includes(m.id));
  const claimed = MISSIONS.filter((m) => State.missionsClaimed.includes(m.id));
  const fmtVal = (m, v) => m.money ? money(v) : fmt(v);
  const rows = [];
  for (const m of active.slice(0, 6)) {
    const v = missionProgress(m), pct = Math.min(100, (v / m.goal) * 100);
    const ready = missionClaimable(m);
    rows.push(`<div class="mission ${ready ? 'claimable' : ''}" data-mission="${m.id}">
      <div class="top"><span class="title">${m.title}</span><span class="reward">+${money(m.reward)}</span></div>
      <div class="desc">${m.desc}</div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="foot"><span class="prog">${fmtVal(m, v)} / ${fmtVal(m, m.goal)}</span>
        ${ready ? `<button class="btn green sm" data-claim="${m.id}">Claim</button>` : ''}</div>
    </div>`);
  }
  if (claimed.length) {
    rows.push(`<button class="missions-completed-btn" id="view-completed">✓ ${claimed.length} completed${active.length > 6 ? ` · ${active.length - 6} more locked` : ''} <span class="vc-link">View →</span></button>`);
  }
  host.innerHTML = rows.join('') || '<div class="empty">All missions complete — legend. 🏆</div>';
  host.querySelectorAll('[data-claim]').forEach((b) => b.addEventListener('click', () => claimMission(b.dataset.claim)));
  const vc = document.getElementById('view-completed');
  if (vc) vc.addEventListener('click', openCompletedMissions);
}

// Completed-missions viewer (request #10)
function openCompletedMissions() {
  const ov = document.getElementById('completed-modal');
  const list = document.getElementById('completed-list');
  if (!ov || !list) return;
  const claimed = MISSIONS.filter((m) => State.missionsClaimed.includes(m.id));
  const total = claimed.reduce((s, m) => s + m.reward, 0);
  if (!claimed.length) {
    list.innerHTML = '<div class="empty">No missions completed yet.</div>';
  } else {
    list.innerHTML = `<div class="cm-summary">${claimed.length} mission${claimed.length === 1 ? '' : 's'} · ${money(total)} earned</div>` +
      claimed.map((m) => `<div class="cm-row">
        <span class="cm-check">✓</span>
        <span class="cm-body"><span class="cm-title">${m.title}</span><span class="cm-desc">${m.desc}</span></span>
        <span class="cm-reward">+${money(m.reward)}</span>
      </div>`).join('');
  }
  ov.hidden = false;
  const claimAllBtn = document.getElementById('claim-all');
  if (claimAllBtn) claimAllBtn.hidden = claimableCount() < 2;
}

// =========================================================================
//  CONTRACTS (timed delivery orders)
// =========================================================================
function makeContract() {
  // weight toward refined goods so the chain feels purposeful
  const pool = CONFIG.commodities.filter((c) => inWarehouse(c));
  const weights = pool.map((c) => (c.craftable ? 3 : 1));
  let r = Math.random() * weights.reduce((a, b) => a + b, 0), idx = 0;
  while (r > weights[idx]) { r -= weights[idx]; idx++; }
  const c = pool[idx];
  const price = priceMap[c.id] || c.base_price;
  const targetValue = Math.max(1500, computeNetWorth() * 0.015);
  let qty = Math.max(5, Math.round(targetValue / price));
  qty = Math.min(qty, 5000);
  const reward = Math.round(qty * price * 1.5);
  const dur = 90 + Math.floor(Math.random() * 60); // 90–150s
  return { id: 'c' + Date.now(), cid: c.id, qty, reward, expires: Date.now() + dur * 1000 };
}
function ensureContract() {
  if (!State.contract) { State.contract = makeContract(); save(); }
}
async function fulfillContract() {
  const ct = State.contract;
  if (!ct) return;
  if ((State.inventory[ct.cid] || 0) < ct.qty) { toast(`Need ${fmt(ct.qty)} ${commodityName(ct.cid)} to fulfill.`, true); sfx.error(); return; }
  State.inventory[ct.cid] -= ct.qty;
  try {
    const res = await API.post('/api/grant', { player_id: State.playerId, amount: ct.reward });
    State.cash = res.cash;
  } catch (e) { State.inventory[ct.cid] += ct.qty; toast('Could not fulfill', true); return; }
  sfx.sell();
  toast(`📦 Delivered ${fmt(ct.qty)} ${commodityName(ct.cid)} — earned ${money(ct.reward)}`);
  State.contract = makeContract(); save();
  renderWallet(); renderContracts(); updateQuestsBadge();
}
function renderContracts() {
  const host = document.getElementById('contracts-list');
  if (!host) return;
  ensureContract();
  const ct = State.contract;
  const have = State.inventory[ct.cid] || 0;
  const secs = Math.max(0, Math.round((ct.expires - Date.now()) / 1000));
  const ready = have >= ct.qty;
  const urgent = secs <= 20;
  const pct = Math.min(100, (have / ct.qty) * 100);
  host.innerHTML = `<div class="contract ${ready ? 'ready' : ''}">
    <div class="top"><span class="title">Deliver ${fmt(ct.qty)} ${commodityName(ct.cid)}</span><span class="reward">+${money(ct.reward)}</span></div>
    <div class="desc">The exchange pays a premium for a fast delivery.</div>
    <div class="bar"><i style="width:${pct}%"></i></div>
    <div class="foot">
      <span class="timer ${urgent ? 'urgent' : ''}">⏱ ${secs}s left · have ${fmt(have)}/${fmt(ct.qty)}</span>
      <button class="btn green sm" id="contract-fulfill" ${ready ? '' : 'disabled'}>Fulfill</button>
    </div></div>`;
  const b = document.getElementById('contract-fulfill');
  if (b) b.addEventListener('click', fulfillContract);
}
function tickContracts() {
  if (!State.contract) { ensureContract(); }
  else if (Date.now() > State.contract.expires) {
    // expired → fresh one
    State.contract = makeContract(); save();
  }
  if (isActive('quests')) renderContracts();
  updateQuestsBadge();
}

// =========================================================================
//  AUTO-TRADERS (hired desks)
// =========================================================================
function algoCost() { return Math.round(50000 * Math.pow(1.8, State.autoTraders.length)); }
function renderAutoTraders() {
  const sel = document.getElementById('algo-com');
  if (sel && !sel.dataset.filled) {
    sel.innerHTML = CONFIG.commodities.filter((c) => c.id !== 'machines').map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
    sel.dataset.filled = '1';
  }
  const hireBtn = document.getElementById('algo-hire');
  if (hireBtn) { hireBtn.textContent = `Hire desk · ${money(algoCost())}`; hireBtn.disabled = State.cash < algoCost(); }
  const host = document.getElementById('algo-list');
  if (!host) return;
  if (!State.autoTraders.length) { host.innerHTML = '<div class="empty">No desks hired yet. Each one trades one commodity for you, around the clock.</div>'; return; }
  host.innerHTML = State.autoTraders.map((a, i) => `
    <div class="algo-item">
      <div class="ameta">Desk ${i + 1} — ${commodityName(a.cid)}<small>${a.note || 'watching the spread…'}</small></div>
      <div class="astat">${a.pnl ? (a.pnl >= 0 ? '+' : '') + money(a.pnl) : '—'}</div>
    </div>`).join('');
}
async function hireAutoTrader() {
  const cost = algoCost();
  if (State.cash < cost) { toast('Not enough cash to hire a desk.', true); sfx.error(); return; }
  const cid = document.getElementById('algo-com').value;
  try {
    const res = await API.post('/api/spend', { player_id: State.playerId, amount: cost });
    State.cash = res.cash;
  } catch (e) { toast(e.error || 'Could not hire', true); return; }
  State.autoTraders.push({ cid, pnl: 0, note: 'just hired' });
  save(); sfx.buy(); renderAutoTraders(); renderWallet(); renderMissions(); updateQuestsBadge();
  toast(`Hired an auto-trader desk for ${commodityName(cid)}.`);
}
async function autoTradeTick() {
  if (!State.autoTraders.length) return;
  for (const a of State.autoTraders) {
    const price = priceMap[a.cid]; const base = BASE_OF(a.cid);
    if (!price) continue;
    const budget = 2500;
    try {
      if (price < base * 0.93 && State.cash > budget) {
        const qty = Math.max(1, Math.floor(budget / price));
        const body = { player_id: State.playerId, commodity: a.cid, qty };
        if (hasUpgrade('broker')) body.no_fee = true;
        const res = await API.post('/api/buy', body);
        State.cash = res.cash; State.inventory[a.cid] = (State.inventory[a.cid] || 0) + qty;
        a.pnl = (a.pnl || 0) - res.cost; a.note = `bought ${fmt(qty)} @ ${money2(price)}`;
      } else if (price > base * 1.07 && (State.inventory[a.cid] || 0) >= 1) {
        const qty = Math.min(State.inventory[a.cid], Math.max(1, Math.floor(budget / price)));
        const res = await API.post('/api/sell', { player_id: State.playerId, commodity: a.cid, qty, sell_bonus: hasUpgrade('taxhaven'), extra_bonus: shopGlobalBonus() });
        State.cash = res.cash; State.inventory[a.cid] -= qty;
        a.pnl = (a.pnl || 0) + res.proceeds; a.note = `sold ${fmt(qty)} @ ${money2(price)}`;
      }
    } catch (e) {}
  }
  save();
  if (isActive('portfolio')) renderAutoTraders();
}

// =========================================================================
//  ONBOARDING
// =========================================================================
function renderOnboard() {
  const panel = document.getElementById('onboard');
  if (!panel) return;
  if (State.onboardingDone) { panel.hidden = true; return; }
  panel.hidden = false;
  const steps = MISSIONS.slice(0, 5);
  const host = document.getElementById('onboard-steps');
  host.innerHTML = steps.map((m) => {
    const done = m.val() >= m.goal;
    return `<div class="ob-step ${done ? 'done' : ''}"><span class="tick">${done ? '✓' : ''}</span><span class="lbl">${m.title}</span></div>`;
  }).join('');
  if (steps.every((m) => m.val() >= m.goal)) { // auto-finish once early steps done
    State.onboardingDone = true; save(); panel.hidden = true;
  }
}

// =========================================================================
//  KEYBOARD SHORTCUTS
// =========================================================================
var VIEW_ORDER = ['market', 'produce', 'portfolio', 'quests', 'account'];
function setupShortcuts() {
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // close any open modal with Escape
    if (e.key === 'Escape') { document.querySelectorAll('.modal-overlay:not([hidden])').forEach((m) => m.hidden = true); return; }
    const k = e.key.toLowerCase();
    if (k === 'h') { const b = document.getElementById('harvest'); if (b && isActive('produce')) { b.click(); } else if (b) { activateView('produce'); b.click(); } }
    else if (k >= '1' && k <= '5') { const v = VIEW_ORDER[parseInt(k) - 1]; activateView(v); }
    else if (k === 'm') { document.getElementById('mute-btn').click(); }
    else if (k === 'b') { hotkeyBuyCheapestGenerator(); }
    else if (k === 's') { hotkeySellMostHeld(); }
    else if (k === 'q') { activateView('quests'); }
    else if (k === 'a') { activateView('auto'); }
    else if (k === 'g') { // toggle automation master on/off
      State.automation.on = !State.automation.on; save(); renderAutomation();
      toast(State.automation.on ? '🤖 Automation enabled.' : 'Automation paused.');
      if (State.automation.on) autoLog('Automation enabled.');
    }
    else if (k === 'c') { openChangelog(); }
    else if (k === '?' || (e.shiftKey && k === '/')) { openCheatsheet(); }
  });
}
function hotkeyBuyCheapestGenerator() {
  const gens = CONFIG.upgrades.filter((u) => u.kind === 'generator');
  let pick = null, pickCost = Infinity;
  for (const up of gens) { const c = upgradeCost(up); if (c <= State.cash && c < pickCost) { pick = up; pickCost = c; } }
  if (pick) buyUpgrade(pick.id);
  else { toast('No generator you can afford yet.', true); sfx.error(); }
}
function hotkeySellMostHeld() {
  let best = null, bestVal = 0;
  for (const c of CONFIG.commodities) {
    if (!inWarehouse(c)) continue;
    const v = (State.inventory[c.id] || 0) * (priceMap[c.id] || c.base_price);
    if (v > bestVal) { bestVal = v; best = c; }
  }
  if (best && (State.inventory[best.id] || 0) >= 1) sellAll(best.id);
  else { toast('Nothing in your warehouse to sell.', true); sfx.error(); }
}
function openCheatsheet() {
  const m = document.getElementById('cheatsheet-modal');
  if (m) m.hidden = false;
}

// =========================================================================
//  QUESTS BADGE + DAY-TRADER POLL SPEED
// =========================================================================
function updateQuestsBadge() {
  // Badge is retired in v12 — keep it permanently hidden and notify via toasts.
  const badge = document.getElementById('quests-badge');
  if (badge) { badge.hidden = true; badge.textContent = ''; }

  // Fire a one-time clickable toast for each newly-claimable mission.
  let newlyDone = null;
  for (const m of MISSIONS) {
    let claimable = false;
    try { claimable = missionClaimable(m); } catch (e) { claimable = false; }
    if (claimable && !State.missionToasts.includes(m.id)) {
      State.missionToasts.push(m.id);
      newlyDone = m;
    }
  }
  // Prune toasts for missions that are no longer relevant (claimed) to keep it tidy.
  State.missionToasts = State.missionToasts.filter((id) => !State.missionsClaimed.includes(id));

  if (newlyDone) {
    save();
    toast(`✅ Mission complete: "${newlyDone.title}"`, false, {
      actionLabel: 'Tap to claim →',
      duration: 6000,
      onClick: () => goToMission(newlyDone.id),
    });
    sfx.prestige();
  }

  // Contract-ready toast (once per contract).
  const ct = State.contract;
  const ready = ct && ct.cid && (State.inventory[ct.cid] || 0) >= ct.qty;
  if (ready && !State.contractToasted) {
    State.contractToasted = true; save();
    toast(`📦 Contract ready: deliver ${fmt(ct.qty)} ${commodityName(ct.cid)}`, false, {
      actionLabel: 'Tap to fulfill →',
      duration: 6000,
      onClick: () => { activateView('quests'); setTimeout(() => { const b = document.getElementById('contract-fulfill'); if (b) b.classList.add('flash-highlight'); }, 300); },
    });
  } else if (!ready) {
    State.contractToasted = false;
  }
}

// Jump to Quests and highlight a specific mission row.
function goToMission(id) {
  activateView('quests');
  setTimeout(() => {
    renderMissions();
    const row = document.querySelector(`[data-mission="${id}"]`);
    if (row) {
      row.classList.add('flash-highlight');
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setTimeout(() => row.classList.remove('flash-highlight'), 2000);
    }
  }, 120);
}
let marketTimer = null;
function applyDayTrader() {
  const poll = Math.max(1500, 3000 - 700 * (State.perks.daytrader || 0));
  if (marketTimer) clearInterval(marketTimer);
  marketTimer = setInterval(refreshMarket, poll);
}

// =========================================================================
//  VIEWS (tabs + Account + Settings) + BOOT
// =========================================================================
function isActive(view) { const el = document.getElementById('view-' + view); return el && el.classList.contains('active'); }

// ---- Tab groups: 5 top-level tabs, each may hold several child views -------
var TAB_GROUPS = {
  market:  { label: 'Market',     views: [['market', '📊 Market']] },
  produce: { label: 'Production', views: [['produce', '⚙️ Production'], ['shop', '☕ Shop'], ['research', '🔬 Research']] },
  trade:   { label: 'Trade',      views: [['portfolio', '📁 Portfolio'], ['routes', '🚚 Routes'], ['auto', '🤖 Auto'], ['pit', '🎰 Pit'], ['ipo', '🏛️ IPO']] },
  social:  { label: 'Social',     views: [['quests', '🎯 Quests'], ['chat', '💬 Chat']] },
  account: { label: 'Account',    views: [['account', '👤 Account'], ['journal', '📜 Journal'], ['settings', '⚙ Settings']] },
};
function groupOfView(view) {
  for (const [g, cfg] of Object.entries(TAB_GROUPS)) {
    if (cfg.views.some(([v]) => v === view)) return g;
  }
  return 'market';
}
function renderSubtabs(activeView) {
  const group = groupOfView(activeView);
  const cfg = TAB_GROUPS[group];
  const bar = document.getElementById('subtabs');
  if (!bar) return;
  if (!cfg || cfg.views.length < 2) { bar.hidden = true; bar.innerHTML = ''; return; }
  bar.hidden = false;
  bar.innerHTML = cfg.views.map(([v, label]) =>
    `<button class="subtab${v === activeView ? ' active' : ''}" data-view="${v}">${label}</button>`).join('');
  bar.querySelectorAll('.subtab').forEach((b) => b.addEventListener('click', () => activateView(b.dataset.view)));
}

function activateView(view, fromTab) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  const el = document.getElementById('view-' + view);
  if (el) el.classList.add('active');
  // highlight the parent group tab
  const group = groupOfView(view);
  const gTab = document.querySelector(`.tab[data-group="${group}"]`);
  if (gTab) gTab.classList.add('active');
  renderSubtabs(view);
  // per-view refreshes
  if (view === 'market') { refreshMarket(); refreshShorts(); }
  if (view === 'produce') { renderPrestige(); renderFarm(); }
  if (view === 'shop') { renderShop(); }
  if (view === 'quests') { renderMissions(); renderContracts(); renderDaily(); renderDailyRewards(); updateQuestsBadge(); }
  if (view === 'portfolio') { refreshShorts(); refreshFutures(); refreshReputation(); renderAutoTraders(); renderPortfolio(); }
  if (view === 'chat') { refreshChat(); refreshLeaderboard(); refreshReputation(); refreshSeason(); }

  if (view === 'pit') { renderPit(); renderBlackMarket(); renderOptions(); fillOptionsDropdown(); }
  if (view === 'auto') { renderAutomation(); }
  if (view === 'account') { refreshReputation(); renderAccount(); renderTraders(); if (typeof renderShowcase === 'function') renderShowcase(); }
  if (view === 'settings') { renderSettings(); }
  if (view === 'routes') { renderRoutes(); }
  if (view === 'research') { renderResearch(); }
  if (view === 'journal') { renderJournal(); }
  if (view === 'ipo') { renderIPO(); }
}

function setupTabs() {
  document.querySelectorAll('.tab[data-group]').forEach((tab) => {
    tab.addEventListener('click', () => {
      const cfg = TAB_GROUPS[tab.dataset.group];
      if (cfg) activateView(cfg.views[0][0]);
    });
  });
  const acc = document.getElementById('account-btn');
  if (acc) acc.addEventListener('click', () => activateView('account'));
  setupAccordions();
}

// Collapsible Production sections — remember open/closed state per panel.
function setupAccordions() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('bse_acc') || '{}'); } catch (e) {}
  document.querySelectorAll('details.acc[data-acc]').forEach((d) => {
    const key = d.dataset.acc;
    if (key in saved) d.open = !!saved[key];
    d.addEventListener('toggle', () => {
      let cur = {};
      try { cur = JSON.parse(localStorage.getItem('bse_acc') || '{}'); } catch (e) {}
      cur[key] = d.open;
      try { localStorage.setItem('bse_acc', JSON.stringify(cur)); } catch (e) {}
    });
  });
}

function bindNameInput(input) {
  input.value = State.name === 'Anonymous Trader' ? '' : State.name;
  input.addEventListener('input', () => {
    State.name = input.value.trim() || 'Anonymous Trader';
    save();
    sync();
  });
}
function setupMute() {
  const btn = document.getElementById('mute-btn');
  const paint = () => { btn.textContent = State.muted ? '🔇' : '🔊'; btn.classList.toggle('off', State.muted); };
  paint();
  btn.addEventListener('click', () => { State.muted = !State.muted; save(); paint(); renderSettings(); if (!State.muted) sfx.click(); });
}

// ---- Trader ranks/titles (F3) ----
var RANKS = [
  { t: 'Barista', nw: 0 },
  { t: 'Roaster', nw: 25000 },
  { t: 'Trader', nw: 150000 },
  { t: 'Shark', nw: 1000000 },
  { t: 'Whale', nw: 10000000 },
  { t: 'Legend', nw: 100000000 },
];
var RANK_COLORS = { Barista: '#8b8b96', Roaster: '#c98a4b', Trader: '#6fb7ff', Shark: '#b89cff', Whale: '#4ade80', Legend: '#ffc15e' };
function traderTitle(nw) { let t = RANKS[0].t; for (const r of RANKS) if (nw >= r.nw) t = r.t; return t; }
function rankColor(t) { return RANK_COLORS[t] || 'var(--ink-dim)'; }

// ---- Account ----
function avatarInner(el, big) {
  // Render uploaded image if present, else initials/emoji
  if (State.avatar) { el.innerHTML = `<img src="${State.avatar}" alt="">`; return; }
  const nm = (State.name && State.name !== 'Anonymous Trader') ? State.name.trim()[0].toUpperCase() : (big ? '☕' : 'AT');
  el.textContent = nm;
}
function renderAccount() {
  const lab = repLabel(myRep.score);
  const dn = document.getElementById('acct-name-display');
  if (dn) dn.textContent = (State.name && State.name !== 'Anonymous Trader') ? State.name : 'Anonymous Trader';
  const rankTitle = playerTier(computeNetWorth()).name;
  document.getElementById('acct-rank').textContent = `${rankTitle} · ${lab.txt}`;
  document.getElementById('acct-rep').textContent = `Reputation ${Math.round(myRep.score)} / 100${State.gender ? ' · ' + State.gender : ''}`;
  const gEl = document.getElementById('acct-gender');
  if (gEl) gEl.textContent = State.gender || 'Not set';
  document.getElementById('acct-net').textContent = money(computeNetWorth());
  document.getElementById('acct-cash').textContent = money2(State.cash);
  document.getElementById('acct-inv').textContent = money(inventoryValue());
  document.getElementById('acct-shares').textContent = State.shares;
  document.getElementById('acct-mult').textContent = '×' + prodMultiplier().toFixed(1);
  const sess = State.netWorth - (sessionStartNW ?? State.netWorth);
  const se = document.getElementById('acct-session');
  se.textContent = (sess >= 0 ? '+' : '') + money(sess);
  se.style.color = sess >= 0 ? 'var(--green)' : 'var(--red)';
  document.getElementById('acct-trades').textContent = State.history.length;
  document.getElementById('acct-rep-big').innerHTML = `${Math.round(myRep.score)} <span class="rep-pill ${lab.cls}" style="font-size:13px;vertical-align:middle;">${lab.txt}</span>`;
  document.getElementById('acct-rep-fill').style.width = Math.max(0, Math.min(100, myRep.score)) + '%';
  document.getElementById('acct-hits').textContent = myRep.hits;
  document.getElementById('acct-misses').textContent = myRep.misses;
  document.getElementById('acct-pid').textContent = State.playerId;
  avatarInner(document.getElementById('acct-avatar'), true);
  // v15.3 trade stats
  const volume = State.history.reduce((s, h) => s + (h.price * h.qty || 0), 0);
  const best = State.history.reduce((m, h) => Math.max(m, h.side === 'sell' ? (h.price * h.qty || 0) : 0), 0);
  const drinks = Object.entries(State.craftCounts || {}).filter(([k]) => { const c = commodityById(k); return c && (c.tier || 0) >= 4; }).reduce((s, [, v]) => s + v, 0);
  const setT = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  setT('acct-volume', money(volume)); setT('acct-best', money(best));
  setT('acct-drinks', fmt(drinks)); setT('acct-prestiges', State.stats.prestiges || 0);
  renderBadges();
  renderTimeline();
  renderAchievements();
  renderTraders();
}
var BADGE_INFO = {
  coffeeday: { emoji: '☕', name: 'Coffee Day Hero' }, peppermint: { emoji: '🎄', name: 'Peppermint Pro' },
  pumpkin: { emoji: '🎃', name: 'Pumpkin Spice' }, valentine: { emoji: '💝', name: 'Sweetheart' },
  newyear: { emoji: '🎆', name: 'Fresh Start' }, rainy: { emoji: '☔', name: 'Rainy Day Barista' },
  heatwave: { emoji: '🔥', name: 'Cool Operator' }, weekend: { emoji: '🎉', name: 'Weekend Warrior' },
  study: { emoji: '📚', name: 'Study Fuel' }, festival: { emoji: '🎪', name: 'Festival Favorite' },
  supply: { emoji: '📦', name: 'Supply Master' },
};
function renderBadges() {
  const host = document.getElementById('badge-grid');
  if (!host) return;
  const badges = State.badges || [];
  const cnt = document.getElementById('badge-count'); if (cnt) cnt.textContent = `${badges.length} earned`;
  if (!badges.length) { host.innerHTML = '<div class="empty">Complete event missions to earn badges.</div>'; return; }
  host.innerHTML = badges.map((b) => { const i = resolveBadgeInfo(b); return `<div class="badge-cell"><div class="badge-emoji">${i.emoji}</div><div class="badge-name">${i.name}</div></div>`; }).join('');
}
function renderTimeline() {
  const host = document.getElementById('timeline');
  if (!host) return;
  const items = (State.timeline || []).slice().reverse();
  if (!items.length) { host.innerHTML = '<div class="empty">Your milestones will appear here as you play.</div>'; return; }
  host.innerHTML = items.map((t) => `<div class="tl-row"><span class="tl-ico">${t.icon}</span><span class="tl-text">${t.text}</span><span class="tl-time">${timeAgo(t.ts)}</span></div>`).join('');
}

// NF2 — achievement showcase grid (locked + unlocked). Cells are clickable and
// open a detail modal with the full description / unlock hint.
function renderAchievements() {
  const host = document.getElementById('ach-grid');
  if (!host) return;
  const unlocked = new Set(State.achievements || []);
  host.innerHTML = ACHIEVEMENTS.map((a) => {
    const got = unlocked.has(a.id);
    return `<button class="ach-cell ${got ? 'got' : 'locked'}" data-ach="${a.id}" title="${got ? a.name : 'Locked — tap for hint'}">
      <div class="ach-icon">${got ? a.icon : '🔒'}</div>
      <div class="ach-name">${got ? a.name : '???'}</div>
    </button>`;
  }).join('');
  host.querySelectorAll('[data-ach]').forEach((b) => b.addEventListener('click', () => openAchModal(b.dataset.ach)));
  const cnt = document.getElementById('ach-count');
  if (cnt) cnt.textContent = `${unlocked.size} / ${ACHIEVEMENTS.length}`;
}

// ---- Traders directory + DMs (v15.1, request #7) --------------------------
// Cache of profile cards from /api/bots. DMs live client-side only in
// State.dms[botId] = [{from:'me'|'bot', text, ts}] — the server is stateless.
let botProfiles = [];
let activeDmBot = null;
var ARCH_EMOJI = { whale: '🐋', insider: '🤫', panic: '😰', contrarian: '📉', noob: '🚀', quant: '🤖' };
function botAvatar(b) {
  return ARCH_EMOJI[b.archetype] || (b.name ? b.name.trim().slice(0, 2).toUpperCase() : '🤖');
}
function moodTag(m) {
  const map = { bullish: '🐂 Bullish', bearish: '🐻 Bearish', greedy: '💰 Greedy', fearful: '😨 Fearful', neutral: '😐 Neutral' };
  return map[m] || ('😐 ' + (m ? m[0].toUpperCase() + m.slice(1) : 'Neutral'));
}
async function renderTraders() {
  const grid = document.getElementById('traders-grid');
  if (!grid) return;
  try {
    const data = await API.get('/api/bots');
    botProfiles = data.bots || [];
  } catch (e) { botProfiles = botProfiles || []; }
  if (!botProfiles.length) { grid.innerHTML = '<div class="traders-empty">No traders online.</div>'; return; }
  grid.innerHTML = botProfiles.map((b) => {
    const friend = State.friends.includes(b.id);
    return `<div class="trader-cell" data-trader="${b.id}">
      <div class="trader-av">${escapeHtml(botAvatar(b))}</div>
      <div class="trader-info">
        <div class="trader-name">${escapeHtml(b.name)}${friend ? ' <span class="trader-friend-dot" title="Friend">●</span>' : ''}</div>
        <div class="trader-arch">${escapeHtml(b.archetype)} · ${money(b.net_worth)}</div>
      </div>
      <div class="trader-cell-actions">
        <button class="btn sm" data-tview="${b.id}">View</button>
        <button class="btn sm ${friend ? 'ghost' : ''}" data-tfriend="${b.id}">${friend ? '✓ Friend' : '+ Add'}</button>
        <button class="btn sm ghost" data-tmsg="${b.id}">Message</button>
      </div>
    </div>`;
  }).join('');
  grid.querySelectorAll('[data-tview]').forEach((b) => b.addEventListener('click', () => openTraderModal(b.dataset.tview)));
  grid.querySelectorAll('[data-tfriend]').forEach((b) => b.addEventListener('click', () => toggleFriend(b.dataset.tfriend)));
  grid.querySelectorAll('[data-tmsg]').forEach((b) => b.addEventListener('click', () => openDM(b.dataset.tmsg)));
}
function toggleFriend(botId) {
  const i = State.friends.indexOf(botId);
  if (i >= 0) { State.friends.splice(i, 1); toast('Removed from friends.'); }
  else { State.friends.push(botId); sfx.bot(); toast('Friend added.'); }
  save();
  renderTraders();
  // keep open modal in sync
  const m = document.getElementById('trader-modal');
  if (m && !m.hidden && m.dataset.bot === botId) paintTraderFriendBtn(botId);
}
function paintTraderFriendBtn(botId) {
  const fb = document.getElementById('trm-friend');
  if (!fb) return;
  const friend = State.friends.includes(botId);
  fb.textContent = friend ? '✓ Friends' : 'Add Friend';
  fb.classList.toggle('ghost', friend);
}
function openTraderModal(botId) {
  const b = botProfiles.find((x) => x.id === botId);
  const m = document.getElementById('trader-modal');
  if (!b || !m) return;
  m.dataset.bot = botId;
  document.getElementById('trm-avatar').textContent = botAvatar(b);
  document.getElementById('trm-name').textContent = b.name;
  document.getElementById('trm-arch').textContent = b.archetype;
  document.getElementById('trm-mood').textContent = moodTag(b.mood);
  document.getElementById('trm-net').textContent = money(b.net_worth);
  document.getElementById('trm-rival').textContent = b.rival || '—';
  document.getElementById('trm-blurb').textContent = b.blurb || '';
  document.getElementById('trm-voice').textContent = b.voice ? '“' + b.voice + '”' : '';
  paintTraderFriendBtn(botId);
  m.hidden = false;
}
function closeTraderModal() { const m = document.getElementById('trader-modal'); if (m) m.hidden = true; }
function openDM(botId) {
  const b = botProfiles.find((x) => x.id === botId);
  const m = document.getElementById('dm-modal');
  if (!b || !m) return;
  activeDmBot = botId;
  m.dataset.bot = botId;
  document.getElementById('dm-avatar').textContent = botAvatar(b);
  document.getElementById('dm-name').textContent = b.name;
  document.getElementById('dm-sub').textContent = b.archetype + ' · direct message';
  closeTraderModal();
  m.hidden = false;
  renderDM(botId);
  const input = document.getElementById('dm-input');
  if (input) setTimeout(() => input.focus(), 50);
}
function closeDM() { const m = document.getElementById('dm-modal'); if (m) m.hidden = true; activeDmBot = null; }
function renderDM(botId) {
  const log = document.getElementById('dm-log');
  if (!log) return;
  const thread = State.dms[botId] || [];
  if (!thread.length) {
    const b = botProfiles.find((x) => x.id === botId);
    log.innerHTML = `<div class="dm-hint">Say hi to ${escapeHtml(b ? b.name : 'them')} 👋</div>`;
  } else {
    log.innerHTML = thread.map((msg) => `<div class="dm-bubble ${msg.from}">${escapeHtml(msg.text)}</div>`).join('');
  }
  log.scrollTop = log.scrollHeight;
}
async function sendDM() {
  const input = document.getElementById('dm-input');
  const botId = activeDmBot;
  if (!input || !botId) return;
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  if (!State.dms[botId]) State.dms[botId] = [];
  State.dms[botId].push({ from: 'me', text, ts: Date.now() });
  save();
  renderDM(botId);
  const typing = document.getElementById('dm-typing');
  if (typing) typing.hidden = false;
  try {
    const res = await API.post('/api/dm', { bot_id: botId, name: State.name, message: text, player_id: State.playerId });
    const reply = (res && res.reply) || '…';
    if (typing) typing.hidden = true;
    State.dms[botId].push({ from: 'bot', text: reply, ts: Date.now() });
    save();
    sfx.bot();
    if (activeDmBot === botId) renderDM(botId);
  } catch (e) {
    if (typing) typing.hidden = true;
    toast('Message failed to send.', true);
  }
}
function setupTraders() {
  const close = (id, fn) => { const el = document.getElementById(id); if (el) el.addEventListener('click', fn); };
  close('trm-close', closeTraderModal);
  close('dm-close', closeDM);
  const friendBtn = document.getElementById('trm-friend');
  if (friendBtn) friendBtn.addEventListener('click', () => { const m = document.getElementById('trader-modal'); if (m) toggleFriend(m.dataset.bot); });
  const msgBtn = document.getElementById('trm-message');
  if (msgBtn) msgBtn.addEventListener('click', () => { const m = document.getElementById('trader-modal'); if (m) openDM(m.dataset.bot); });
  close('dm-send', sendDM);
  const input = document.getElementById('dm-input');
  if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendDM(); } });
}

// NF2b — achievement detail modal (v15). Pops out a clean, readable card.
function openAchModal(id) {
  const a = ACHIEVEMENTS.find((x) => x.id === id);
  if (!a) return;
  const got = (State.achievements || []).includes(a.id);
  const modal = document.getElementById('ach-modal');
  if (!modal) return;
  modal.querySelector('.ach-modal-card').classList.toggle('locked', !got);
  modal.querySelector('#achm-icon').textContent = got ? a.icon : '🔒';
  modal.querySelector('#achm-name').textContent = got ? a.name : 'Locked';
  modal.querySelector('#achm-tier').textContent = a.tier || '';
  modal.querySelector('#achm-status').textContent = got ? 'Unlocked' : 'Locked';
  modal.querySelector('#achm-status').className = 'achm-status ' + (got ? 'on' : '');
  modal.querySelector('#achm-desc').textContent = got ? a.desc : (a.hint || 'Keep playing to discover how to unlock this.');
  modal.querySelector('#achm-desc-label').textContent = got ? 'Achievement' : 'How to unlock';
  modal.hidden = false;
}
function closeAchModal() { const m = document.getElementById('ach-modal'); if (m) m.hidden = true; }
var AVATAR_PRESETS = ['☕', '🫘', '🧋', '🥤', '🍵', '🧁', '🥐', '🐋', '🦈', '📈', '💰', '🤠'];
function emojiAvatarDataUrl(emoji) {
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='16' fill='%23f3e6d2'/><text x='50' y='50' font-size='58' text-anchor='middle' dominant-baseline='central'>${emoji}</text></svg>`);
}
function renderPfPresets() {
  const host = document.getElementById('pf-presets');
  if (!host) return;
  host.innerHTML = AVATAR_PRESETS.map((e) => `<button class="pf-preset" data-emoji="${e}">${e}</button>`).join('');
  host.querySelectorAll('[data-emoji]').forEach((b) => b.addEventListener('click', () => { pfDraft.avatar = emojiAvatarDataUrl(b.dataset.emoji); renderPfAvatar(); }));
}
function openProfileModal() {
  pfDraft.avatar = State.avatar || '';
  document.getElementById('pf-name').value = (State.name && State.name !== 'Anonymous Trader') ? State.name : '';
  renderPfAvatar();
  renderPfPresets();
  renderPfGender(State.gender || '');
  document.getElementById('profile-modal').hidden = false;
}
function closeProfileModal() { document.getElementById('profile-modal').hidden = true; }
function renderPfAvatar() {
  const el = document.getElementById('pf-avatar-preview');
  if (pfDraft.avatar) el.innerHTML = `<img src="${pfDraft.avatar}" alt="">`;
  else el.textContent = '☕';
}
function renderPfGender(g) {
  document.querySelectorAll('#pf-gender .pf-gender-opt').forEach((b) => b.classList.toggle('on', b.dataset.g === g));
}
function selectedPfGender() {
  const on = document.querySelector('#pf-gender .pf-gender-opt.on');
  return on ? on.dataset.g : '';
}
function setupAccount() {
  document.getElementById('acct-copy').addEventListener('click', () => {
    navigator.clipboard?.writeText(State.playerId).then(() => toast('Trader ID copied.')).catch(() => toast('Copy failed', true));
  });
  document.getElementById('acct-edit').addEventListener('click', openProfileModal);
  document.getElementById('pf-cancel').addEventListener('click', closeProfileModal);
  document.getElementById('pf-save').addEventListener('click', () => {
    const nm = document.getElementById('pf-name').value.trim();
    State.name = nm || 'Anonymous Trader';
    State.gender = selectedPfGender();
    State.avatar = pfDraft.avatar || '';
    // Recompute net worth before any render so tier detection stays accurate
    computeNetWorth();
    save(); renderWallet(); renderAccount(); sync();
    closeProfileModal();
    toast('Profile saved.');
  });
  document.querySelectorAll('#pf-gender .pf-gender-opt').forEach((b) => b.addEventListener('click', () => renderPfGender(b.dataset.g)));
  document.getElementById('pf-avatar-clear').addEventListener('click', () => { pfDraft.avatar = ''; renderPfAvatar(); });
  document.getElementById('pf-avatar-file').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { toast('Image too large (max 5MB).', true); return; }
    const reader = new FileReader();
    reader.onload = () => {
      downscaleImage(reader.result, 128, (out) => { pfDraft.avatar = out; renderPfAvatar(); });
    };
    reader.readAsDataURL(file);
  });
}
// Downscale + center-crop to a square dataURL so localStorage stays small.
function downscaleImage(dataUrl, size, cb) {
  const img = new Image();
  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      const s = Math.min(img.width, img.height);
      const sx = (img.width - s) / 2, sy = (img.height - s) / 2;
      ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size);
      cb(canvas.toDataURL('image/jpeg', 0.85));
    } catch (e) { cb(dataUrl); }
  };
  img.onerror = () => cb(dataUrl);
  img.src = dataUrl;
}

// ---- Settings ----
// v18 — apply body-level visual preferences (motion / contrast).
function applyPrefs() {
  const p = State.prefs || {};
  document.body.classList.toggle('reduce-motion', !!p.reduceMotion);
  document.body.classList.toggle('high-contrast', !!p.highContrast);
}
function renderSettings() {
  const soundBtn = document.getElementById('set-sound');
  soundBtn.classList.toggle('on', !State.muted);
  const compactBtn = document.getElementById('set-compact');
  if (compactBtn) compactBtn.classList.toggle('on', State.compactNumbers);
  const musicBtn = document.getElementById('set-music');
  if (musicBtn) musicBtn.classList.toggle('on', State.musicOn);
  const active = !!State.apiKey;
  const statusEl = document.getElementById('llm-status');
  statusEl.textContent = active ? 'Status: LLM chat enabled ✓' : 'Status: offline engine';
  statusEl.classList.toggle('on', active);
  document.getElementById('set-apikey').value = State.apiKey || '';
  document.getElementById('set-tick').textContent = (CONFIG.tick_seconds || 10) + 's';
  document.getElementById('set-model').textContent = CONFIG.llm_model || 'claude-haiku-4-5';
  const vol = (State.volume === undefined ? 1 : State.volume);
  const vr = document.getElementById('set-vol'); if (vr) vr.value = Math.round(vol * 100);
  const vv = document.getElementById('set-vol-val'); if (vv) vv.textContent = Math.round(vol * 100) + '%';
  // v18 — preference toggles
  const p = State.prefs || {};
  const setTog = (id, on) => { const e = document.getElementById(id); if (e) e.classList.toggle('on', !!on); };
  setTog('set-tierpop', p.tierUpPopup);
  setTog('set-dailycafe', p.dailyCafeBonus);
  setTog('set-toasts', p.toasts);
  setTog('set-confirm-prestige', p.confirmPrestige);
  setTog('set-reduce-motion', p.reduceMotion);
  setTog('set-high-contrast', p.highContrast);
  applyPrefs();
}
function setupSettings() {
  document.getElementById('set-sound').addEventListener('click', () => {
    State.muted = !State.muted; save(); renderSettings();
    const mb = document.getElementById('mute-btn');
    mb.textContent = State.muted ? '🔇' : '🔊'; mb.classList.toggle('off', State.muted);
    if (!State.muted) sfx.click();
  });
  document.getElementById('set-apikey-save').addEventListener('click', async () => {
    const key = document.getElementById('set-apikey').value.trim();
    const msg = document.getElementById('set-apikey-msg');
    if (!key) { msg.className = 'set-hint err'; msg.textContent = 'Enter a key, or use Clear to go offline.'; return; }
    msg.className = 'set-hint'; msg.textContent = 'Verifying…';
    const res = await sendApiKey(key, true);
    if (res.ok) { State.apiKey = key; State.llmChoiceMade = true; save(); msg.className = 'set-hint ok'; msg.textContent = 'Enabled — the AI traders now chat via the LLM.'; renderSettings(); }
    else { msg.className = 'set-hint err'; msg.textContent = res.error || 'Could not enable.'; }
  });
  document.getElementById('set-apikey-clear').addEventListener('click', async () => {
    State.apiKey = ''; save();
    await sendApiKey('', false);
    document.getElementById('set-apikey-msg').className = 'set-hint';
    document.getElementById('set-apikey-msg').textContent = 'Cleared — back to the offline engine.';
    renderSettings();
  });
  document.getElementById('set-compact').addEventListener('click', () => {
    State.compactNumbers = !State.compactNumbers; save(); renderSettings();
    renderWallet(); if (isActive('market')) renderMarketDash();
    sfx.click();
  });
  document.getElementById('set-music').addEventListener('click', () => {
    State.musicOn = !State.musicOn; save(); renderSettings();
    if (State.musicOn) Music.start(); else Music.stop();
    sfx.click();
  });
  // v18 — preference toggles
  const prefToggle = (id, key, after) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', () => {
      State.prefs[key] = !State.prefs[key];
      save(); renderSettings(); sfx.click();
      if (typeof after === 'function') after();
    });
  };
  prefToggle('set-tierpop', 'tierUpPopup');
  prefToggle('set-dailycafe', 'dailyCafeBonus', renderDailyRewards);
  prefToggle('set-toasts', 'toasts');
  prefToggle('set-confirm-prestige', 'confirmPrestige');
  prefToggle('set-reduce-motion', 'reduceMotion', applyPrefs);
  prefToggle('set-high-contrast', 'highContrast', applyPrefs);
  const sc = document.getElementById('set-shortcuts');
  if (sc) sc.addEventListener('click', () => { const m = document.getElementById('cheatsheet-modal'); if (m) m.hidden = false; });
  document.getElementById('set-reset').addEventListener('click', async () => {
    const ok = await confirmModal({
      title: '⚠️ Reset all progress?',
      body: `<p class="cf-warn">This wipes cash, inventory, upgrades and settings in this browser.</p><p>This cannot be undone.</p>`,
      okText: 'Reset everything', cancelText: 'Cancel', danger: true,
    });
    if (!ok) return;
    localStorage.removeItem(SAVE_KEY);
    location.reload();
  });
  const vr = document.getElementById('set-vol');
  if (vr) vr.addEventListener('input', () => {
    State.volume = Math.max(0, Math.min(1, vr.value / 100)); save();
    const vv = document.getElementById('set-vol-val'); if (vv) vv.textContent = vr.value + '%';
    if (!State.muted) sfx.click();
  });
  const wn = document.getElementById('about-whatsnew');
  if (wn) wn.addEventListener('click', () => openChangelog());
}

// ---- API key plumbing + first-launch modal ----
async function sendApiKey(key, validate) {
  try { return await API.post('/api/settings/apikey', { key, validate }); }
  catch (e) { return { ok: false, error: e.error || 'Request failed.' }; }
}

// =========================================================================
//  AUTH (optional accounts)
// =========================================================================
// ---- Saved accounts (v15) ----
// Client-side list of accounts the player has signed into on this device, so
// they can pick which one to use when they own several. Stored separately from
// the save blob under its own key.
var ACCOUNTS_KEY = 'bse_accounts';
function loadAccounts() {
  try { return JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]'); } catch (e) { return []; }
}
function saveAccounts(list) {
  try { localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list.slice(0, 8))); } catch (e) {}
}
function rememberAccount(acct) {
  // acct = { email, token, player_id }
  if (!acct || !acct.email) return;
  const list = loadAccounts().filter((a) => a.email !== acct.email);
  list.unshift({ email: acct.email, token: acct.token || '', player_id: acct.player_id || '' });
  saveAccounts(list);
}
function forgetAccount(email) {
  saveAccounts(loadAccounts().filter((a) => a.email !== email));
  renderSavedAccounts();
}
function renderSavedAccounts() {
  const wrap = document.getElementById('saved-accts');
  const host = document.getElementById('saved-acct-list');
  if (!wrap || !host) return;
  const list = loadAccounts();
  if (!list.length) { wrap.hidden = true; host.innerHTML = ''; return; }
  wrap.hidden = false;
  host.innerHTML = list.map((a) => {
    const active = State.account && State.account.email === a.email;
    return `<div class="saved-acct ${active ? 'active' : ''}">
      <button class="saved-acct-pick" data-acct="${a.email}">
        <span class="saved-acct-avatar">${(a.email[0] || '?').toUpperCase()}</span>
        <span class="saved-acct-email">${a.email}${active ? ' <em>· current</em>' : ''}</span>
      </button>
      <button class="saved-acct-x" data-forget="${a.email}" title="Remove from this device">✕</button>
    </div>`;
  }).join('');
  host.querySelectorAll('[data-acct]').forEach((b) => b.addEventListener('click', () => pickSavedAccount(b.dataset.acct)));
  host.querySelectorAll('[data-forget]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); forgetAccount(b.dataset.forget); }));
}
async function pickSavedAccount(email) {
  const a = loadAccounts().find((x) => x.email === email);
  if (!a) return;
  // pre-fill the email so the player only types their password
  const inp = document.getElementById('si-email');
  if (inp) inp.value = email;
  const pass = document.getElementById('si-pass');
  if (pass) { pass.value = ''; pass.focus(); }
  const msg = document.getElementById('si-msg');
  if (msg) { msg.className = 'set-hint'; msg.textContent = 'Enter your password to continue as ' + email + '.'; }
}
function openAuth(mode) {
  document.getElementById('auth-modal').hidden = false;
  setAuthMode(mode || 'signin');
  renderSavedAccounts();
}
function closeAuth() { document.getElementById('auth-modal').hidden = true; }
function setAuthMode(mode) {
  document.querySelectorAll('.auth-pane').forEach((p) => { p.hidden = true; });
  document.querySelectorAll('.auth-tab').forEach((t) => t.classList.toggle('active', t.dataset.mode === mode));
  document.querySelector('.auth-tabs').style.display = (mode === 'forgot') ? 'none' : '';
  const pane = document.getElementById('auth-pane-' + mode);
  if (pane) pane.hidden = false;
}
function renderAuthBtn() {
  const btn = document.getElementById('auth-btn');
  if (!btn) return;
  if (State.account && State.account.email) {
    btn.textContent = 'Sign out';
    btn.title = 'Signed in as ' + State.account.email;
  } else {
    btn.textContent = 'Sign in';
    btn.title = 'Sign in / Sign up';
  }
}
// =========================================================================
//  CLOUD SAVE (v20.2) - full progress lives in the account, not just cash.
// =========================================================================
let _cloudSaveTimer = null;
let _cloudSaving = false;
// While signing in we must NOT let any background/periodic save overwrite the
// cloud before we've read it, or a poorer local state could clobber a richer
// account save.
let _signingIn = false;
function scheduleCloudSave() {
  if (_cloudSaveTimer) clearTimeout(_cloudSaveTimer);
  _cloudSaveTimer = setTimeout(function () { cloudSave(); }, 2500);
}
async function cloudSave() {
  if (!(State.account && State.account.email) || _cloudSaving || _signingIn) return;
  _cloudSaving = true;
  try {
    await API.post('/api/cloud/save', {
      player_id: State.playerId,
      state: buildSaveBlob(),
      net_worth: (typeof computeNetWorth === 'function') ? computeNetWorth() : (State.cash || 0),
    });
  } catch (e) { /* offline / not-registered: keep local save, retry next time */ }
  _cloudSaving = false;
}
// Does the current device's local state represent real progress worth keeping?
function localHasProgress() {
  try {
    if ((State.cash || 0) > 0) return true;
    if (State.inventory && Object.values(State.inventory).some(function (v) { return v > 0; })) return true;
    if (State.upgrades && Object.keys(State.upgrades).length) return true;
    if ((State.researchUnlocked || []).length) return true;
    if ((State.locations || []).length > 1) return true;
    if ((State.pp || 0) > 0) return true;
    if (State.stats && (State.stats.trades > 0 || State.stats.prestiges > 0)) return true;
  } catch (e) {}
  return false;
}
function nwLabel(n) {
  n = Math.round(n || 0);
  return (typeof fmt === 'function') ? ('$' + fmt(n)) : ('$' + n);
}
// Apply a cloud blob over the live State, preserving this device's account
// binding + freshly issued token, then reload so every tab re-inits cleanly.
function applyCloudSave(cloud) {
  const acct = State.account;
  const pid = State.playerId;
  Object.assign(State, cloud);
  State.account = acct;
  State.playerId = pid;
  save();
  toast('Progress restored from your account.');
  setTimeout(function () { try { location.reload(); } catch (e) {} }, 800);
}
// Pull the account's cloud save on sign-in. The account is the source of truth,
// so the cloud save is restored by default. We only stop to ASK when this
// device also has its own meaningful, HIGHER progress that would be lost.
async function cloudLoadAndMerge() {
  if (!State.playerId) { _signingIn = false; return; }
  let res;
  try { res = await API.get('/api/cloud/load?player_id=' + encodeURIComponent(State.playerId)); }
  catch (e) { _signingIn = false; return; }
  if (!res || !res.found || !res.state) {
    _signingIn = false; cloudSave(); // seed cloud from current local state
    return;
  }
  let cloud;
  try { cloud = JSON.parse(res.state); } catch (e) { _signingIn = false; return; }
  const localNW = (typeof computeNetWorth === 'function') ? computeNetWorth() : (State.cash || 0);
  const cloudNW = Number(res.net_worth || 0);
  // No real local progress -> restore the cloud, no question.
  if (!localHasProgress()) { _signingIn = false; applyCloudSave(cloud); return; }
  // Local is behind (or equal) -> the account wins.
  if (cloudNW >= localNW) { _signingIn = false; applyCloudSave(cloud); return; }
  // Local is AHEAD of the cloud -> ask before discarding it.
  const useLocal = window.confirm(
    'This account has a saved game worth ' + nwLabel(cloudNW) +
    ', but this device has newer progress worth ' + nwLabel(localNW) + '.\n\n' +
    'OK = keep THIS device\'s progress (and back it up to the account).\n' +
    'Cancel = load the account\'s saved game instead.'
  );
  _signingIn = false;
  if (useLocal) { save(); cloudSave(); toast('Kept this device\'s progress - backed up to your account.'); }
  else { applyCloudSave(cloud); }
}
async function doSignIn() {
  const email = document.getElementById('si-email').value.trim();
  const password = document.getElementById('si-pass').value;
  const msg = document.getElementById('si-msg');
  msg.className = 'set-hint'; msg.textContent = 'Signing in…';
  _signingIn = true; // block background cloud saves until the merge decides
  try {
    const r = await API.post('/api/auth/signin', { email, password });
    State.account = { email: r.email, token: r.token };
    // adopt the account's player_id so progress syncs to that market identity
    if (r.player_id) { State.playerId = r.player_id; }
    // Remember me: only keep this account on the device when the box is ticked.
    const remember = document.getElementById('si-remember');
    if (!remember || remember.checked) rememberAccount({ email: r.email, token: r.token, player_id: r.player_id });
    else forgetAccount(r.email);
    save(); renderAuthBtn(); closeAuth();
    toast('Signed in as ' + r.email);
    await sync();
    // Bring this account's full progress down from the cloud.
    await cloudLoadAndMerge();
  } catch (e) { _signingIn = false; msg.className = 'set-hint err'; msg.textContent = e.error || 'Sign in failed.'; }
}
async function doSignUp() {
  const email = document.getElementById('su-email').value.trim();
  const password = document.getElementById('su-pass').value;
  const msg = document.getElementById('su-msg');
  msg.className = 'set-hint'; msg.textContent = 'Creating account…';
  try {
    const r = await API.post('/api/auth/signup', { email, password, player_id: State.playerId });
    State.account = { email: r.email, token: r.token };
    rememberAccount({ email: r.email, token: r.token, player_id: State.playerId });
    save(); renderAuthBtn(); closeAuth();
    cloudSave();
    // reveal recovery code
    document.getElementById('recovery-code').textContent = r.recovery_code;
    document.getElementById('recovery-modal').hidden = false;
    toast('Account created — progress is now backed up to the cloud.');
  } catch (e) { msg.className = 'set-hint err'; msg.textContent = e.error || 'Sign up failed.'; }
}
async function doForgot() {
  const email = document.getElementById('fg-email').value.trim();
  const recovery_code = document.getElementById('fg-code').value.trim();
  const new_password = document.getElementById('fg-pass').value;
  const msg = document.getElementById('fg-msg');
  msg.className = 'set-hint'; msg.textContent = 'Resetting…';
  try {
    await API.post('/api/auth/forgot', { email, recovery_code, new_password });
    msg.className = 'set-hint ok'; msg.textContent = 'Password reset! You can sign in now.';
    setTimeout(() => setAuthMode('signin'), 1200);
  } catch (e) { msg.className = 'set-hint err'; msg.textContent = e.error || 'Reset failed.'; }
}
function doSignOut() {
  State.account = null; save(); renderAuthBtn();
  toast('Signed out. Still playing anonymously.');
}
// =========================================================================
//  v20 FEATURE CONFIGS
// =========================================================================
// Districts you can expand cafés into (Feature #2 — Second Location).
const DISTRICTS = [
  { id: 'beanstreet', name: 'Bean Street',   emoji: '\u2615', mult: 1.00, cost: 0,        desc: 'Where it all began. Steady foot traffic.' },
  { id: 'harbor',     name: 'Harborfront',   emoji: '\u2693', mult: 1.25, cost: 250000,   desc: 'Tourists & dockworkers. Lively mornings.' },
  { id: 'financial',  name: 'Financial Dist.', emoji: '\ud83c\udfe6', mult: 1.55, cost: 1200000, desc: 'Suits on espresso. Premium pricing.' },
  { id: 'uptown',     name: 'Uptown',        emoji: '\ud83c\udf06', mult: 1.90, cost: 5000000, desc: 'Boutique vibe. Big spenders, slow trickle.' },
];
function districtById(id){ return DISTRICTS.find(d => d.id === id) || DISTRICTS[0]; }

// Seasonal drink specials (Feature #5). Keyed to MARKET.season.id.
const SEASONAL_SPECIALS = {
  spring: { id:'spring', name:'Blossom Cold Brew', emoji:'\ud83c\udf38', ingredient:'arabica', mult:3.0, blurb:'Floral notes, limited spring run.' },
  summer: { id:'summer', name:'Iced Citrus Foam',  emoji:'\u2600\ufe0f', ingredient:'robusta', mult:3.5, blurb:'Refreshing — sells out on hot days.' },
  autumn: { id:'autumn', name:'Spiced Maple Latte', emoji:'\ud83c\udf41', ingredient:'liberica', mult:4.0, blurb:'Cozy autumn favorite, big margins.' },
  winter: { id:'winter', name:'Peppermint Mocha',  emoji:'\u2744\ufe0f', ingredient:'excelsa', mult:5.0, blurb:'Holiday rush — premium pricing.' },
};
function currentSeasonId(){ try { return (MARKET.season && MARKET.season.id) || null; } catch(e){ return null; } }

// News catalysts (Feature #1 + #4). kind: bull/bear/shock/cafe.
const NEWS_CATALYSTS = [
  { kind:'bull',  cid:'arabica',  txt:'Frost spares Arabica crop \u2014 supply fears ease, prices firm up.' },
  { kind:'bear',  cid:'arabica',  txt:'Record Arabica harvest reported; oversupply pressures prices.' },
  { kind:'bull',  cid:'robusta',  txt:'Robusta demand surges from instant-coffee makers.' },
  { kind:'bear',  cid:'robusta',  txt:'Robusta inventories swell at major ports.' },
  { kind:'bull',  cid:'liberica', txt:'Specialty roasters chase rare Liberica beans.' },
  { kind:'bear',  cid:'excelsa',  txt:'Excelsa falls out of fashion with cafés.' },
  { kind:'cafe',  cid:null,       txt:'\ud83c\udfa1 Street festival downtown \u2014 café foot traffic spikes!' },
  { kind:'cafe',  cid:null,       txt:'\u2600\ufe0f Heatwave \u2014 cold drinks fly off the counter.' },
  { kind:'shock', cid:null,       txt:'\u26a0\ufe0f Volatility warning: traders brace for a sharp move.' },
];
// Crash / Boom shock templates (Feature #4).
const SHOCK_KINDS = {
  crash: { mult:0.55, ticks:6, label:'Market Crash', emoji:'\ud83d\udcc9', warn:'\u26a0\ufe0f Crash warning: sell pressure building fast.' },
  boom:  { mult:1.65, ticks:6, label:'Demand Boom',  emoji:'\ud83d\ude80', warn:'\ud83d\udd25 Boom signals: buyers piling in.' },
};

// Research tree (Feature #3). Costs in Insight tokens. branch: trade/cafe/exchange.
const RESEARCH_TREE = [
  { id:'algo1',  branch:'trade',    name:'Algorithmic Edge',   emoji:'\ud83e\udd16', cost:2, req:[],        desc:'+10% to all auto-trade profits.', flavor:'You teach the bots patience.' },
  { id:'algo2',  branch:'trade',    name:'Quant Models',       emoji:'\ud83d\udcca', cost:5, req:['algo1'], desc:'Risk Dashboard reveals a volatility forecast.', flavor:'The numbers start whispering.' },
  { id:'roast1', branch:'cafe',     name:'Signature Roast',    emoji:'\u2615', cost:2, req:[],        desc:'+15% café income across all locations.', flavor:'A blend they line up for.' },
  { id:'roast2', branch:'cafe',     name:'Franchise Playbook',  emoji:'\ud83d\udcd8', cost:6, req:['roast1'], desc:'New location costs reduced 25%.', flavor:'Scale becomes a science.' },
  { id:'route1', branch:'exchange', name:'Logistics Network',  emoji:'\ud83d\ude9a', cost:3, req:[],        desc:'+20% trade-route passive income.', flavor:'The supply lines hum.' },
  { id:'route2', branch:'exchange', name:'Insider Desk',       emoji:'\ud83c\udfdb\ufe0f', cost:8, req:['route1','algo1'], desc:'News catalysts arrive one tick earlier.', flavor:'You hear it before the floor does.' },
];
function researchHas(id){ return (State.researchUnlocked||[]).includes(id); }

// Trade routes (Feature #6). cost = upfront, payout = cash per market tick.
const TRADE_ROUTES = [
  { id:'local',   name:'Local Roastery Run', emoji:'\ud83d\udef5', cost:25000,   payout:60,    desc:'Short daily hops to neighborhood roasters.' },
  { id:'harbor',  name:'Harbor Freight',     emoji:'\u26f4\ufe0f', cost:150000,  payout:420,   desc:'Container loads in from the docks.' },
  { id:'rail',    name:'Cross-Country Rail', emoji:'\ud83d\ude82', cost:600000,  payout:1900,  desc:'Bulk beans by the trainload.' },
  { id:'air',     name:'Air Cargo Express',  emoji:'\u2708\ufe0f', cost:2500000, payout:9000,  desc:'Premium speed, premium margins.' },
];
function routeById(id){ return TRADE_ROUTES.find(r => r.id === id); }
function routeIncomePerSec(){
  const mult = researchHas('route1') ? 1.20 : 1; // Logistics Network +20%
  let v = 0;
  for (const r of (State.tradeRoutes||[])) { const def = routeById(r.id); if (def && !r.disrupted) v += def.payout * mult; }
  return v;
}

// Lore Journal entries (Feature #9). unlock: function(State)->bool.
const JOURNAL_ENTRIES = [
  { id:'origin',   title:'The First Cup',        emoji:'\ud83d\udcdc', unlock:(s)=>true, text:'Bean Street was just a cart and a dream. You poured the first cup before dawn and never looked back.' },
  { id:'firsttrade',title:'Paper Profits',       emoji:'\ud83d\udcb9', unlock:(s)=>(s.stats&&s.stats.trades>0), text:'Your first trade cleared. The thrill of a green number is its own kind of caffeine.' },
  { id:'tycoon',   title:'The Tycoon Rises',     emoji:'\ud83c\udfd9\ufe0f', unlock:(s)=>(s.cash>1000000), text:'A million in the bank. The district whispers your name over their morning brew.' },
  { id:'empire',   title:'Coffee Empire',        emoji:'\ud83d\udc51', unlock:(s)=>((s.locations||[]).length>=2), text:'Two cafés, one vision. The aroma of expansion is intoxicating.' },
  { id:'scholar',  title:'The Scholar',          emoji:'\ud83d\udd2c', unlock:(s)=>((s.researchUnlocked||[]).length>=3), text:'Knowledge compounds faster than capital. You build for the long game now.' },
];

// =========================================================================
//  CHANGELOG / UPDATE LOG
// =========================================================================
// Newest first. `tag` controls the colored pill; entries are grouped lists.
const CHANGELOG = [
  {
    version: 'v20.2', date: 'June 8, 2026', tag: 'latest',
    title: 'Cloud saves: your whole game now lives in your account',
    groups: [
      { label: 'New', items: [
        '\u2601\ufe0f Cloud saves: signing in now restores your full progress \u2014 cash, inventory, upgrades, research, Insight, locations, trade routes, everything \u2014 not just your cash. Your account is the source of truth across every device.',
        '\ud83d\udd04 Auto-backup: while you\u2019re signed in, progress is quietly backed up to your account a few seconds after every change and on a 60-second heartbeat, so you never lose a session.',
        '\ud83d\udee1\ufe0f Smart merge on sign-in: the account\u2019s save loads by default, but if this device has newer, higher progress we ask before overwriting it \u2014 so you can never silently lose a richer game.',
      ] },
      { label: 'Changed', items: [
        '\ud83d\udd11 Creating an account now immediately seeds your cloud backup, with a clearer \u201cprogress is now backed up\u201d confirmation.',
        '\ud83d\udda5\ufe0f Running the game locally now opens your browser to the play screen automatically.',
      ] },
    ],
  },
  {
    version: 'v20.1', date: 'June 8, 2026', tag: 'feature',
    title: 'UI polish: the new v20 screens get a proper design',
    groups: [
      { label: 'Changed', items: [
        '\ud83d\udce1 Events & the News Wire are now merged into one collapsible Market Intel panel with tabs \u2014 it stays tucked away until you open it, with a live badge that pulses red when a shock is in play.',
        '\ud83d\udcca Risk Dashboard redesigned: Concentration, Leverage and Volatility now render as color-coded gauge cards, with the \ud83d\udd2e Quant Forecast as a full-width espresso banner.',
        '\ud83d\udd2c Research Tree rebuilt as a proper branching lab with vertical connectors and clear locked / ready / owned states.',
        '\ud83d\ude9a Trade Routes redesigned into contract cards with accent bars, a summary banner, and a clear disrupted state during crashes.',
        '\ud83d\udcc8 Caf\u00e9 IPO redesigned with a requirements checklist and a live ticker dashboard.',
        '\ud83d\udcd6 Lore Journal redesigned as a timeline with milestone dots and clean open / locked entries.',
        '\ud83d\udcf0 The News Wire feed now uses sentiment-coded cards (bull / bear / shock / caf\u00e9) with dots and relative timestamps.',
      ] },
    ],
  },
  {
    version: 'v20', date: 'June 8, 2026', tag: 'feature',
    title: 'The big one: nine new systems + seven new automation rules',
    groups: [
      { label: 'New', items: [
        '\ud83d\udcf0 Live News Feed: a rolling ticker of market catalysts \u2014 droughts, bumper harvests, supply scares and more \u2014 that actually move prices, with a rich panel in the Market tab.',
        '\ud83d\udcc9 Crash & Boom shocks: catalysts can trigger a full-blown crash or boom on a commodity, dragging or spiking its price over several ticks. Watch the news and react.',
        '\ud83d\udcca Portfolio Risk Dashboard: live Concentration, Leverage and Volatility gauges (with a \ud83d\udd2e Quant Forecast once you research it) so you can see exactly how exposed you are.',
        '\ud83c\udfd9\ufe0f Second caf\u00e9 location: expand into new districts \u2014 each caf\u00e9 earns passive income, and your global caf\u00e9 bonus becomes the average star tier across every shop you own.',
        '\u2615 Seasonal Specials: limited-time signature drinks tied to the in-game season.',
        '\ud83d\ude9a Trade Routes: sign supply contracts for steady passive cash \u2014 but beware, crashes can disrupt a route for a few ticks.',
        '\ud83d\udd2c Research Tree: earn Insight from missions and streaks, then spend it across Trading, Caf\u00e9 and Exchange branches for permanent upgrades.',
        '\ud83d\udcd6 Lore Journal: unlock story entries as you hit milestones \u2014 the secret history of Bean Street.',
        '\ud83d\udcc8 Caf\u00e9 IPO: the groundwork for floating a caf\u00e9 on the exchange.',
        '\u2699\ufe0f Seven new automation rules: \ud83d\udcf0 Auto-react to news, \ud83d\udee1\ufe0f Auto-hedge on high leverage, \u2696\ufe0f Auto-rebalance, \ud83d\ude9a Auto-manage trade routes, \u2615 Auto-collect caf\u00e9 tips, \ud83c\udfd9\ufe0f Auto-expand caf\u00e9s and \ud83d\udd2c Auto-research \u2014 plus a new \ud83d\udd2c Research automation group (with three more rules previewed for v21).',
      ] },
    ],
  },
  {
    version: 'v19', date: 'June 8, 2026', tag: 'feature',
    title: 'Options Desk redesign & a tidier Coffee Shop',
    groups: [
      { label: 'Changed', items: [
        '\ud83d\udcc8 Options Desk, fully redesigned: the guided ticket now renders as a proper printed-ticket layout \u2014 numbered steps, a green/red call-or-put toggle, a perforated preview stub with strike, settle, payout and max-loss tiles, and a clear buy stamp. (Previously it had no styling and rendered as plain stacked text.)',
        '\u2615 Coffee Shop tidied: the Tip Jar and the Daily Caf\u00e9 Bonus link are now merged into a single panel instead of two side-by-side cards.',
        '\ud83c\udf81 The Daily Caf\u00e9 Bonus you claim in Quests is now called the \u201cDaily Check-In\u201d so it no longer shares a name with the Shop\u2019s Daily Caf\u00e9 Bonus link.',
      ] },
    ],
  },
  {
    version: 'v18', date: 'June 5, 2026', tag: 'feature',
    title: 'Unified Daily Rewards, tidier Automation, Settings & Account',
    groups: [
      { label: 'New', items: [
        '\ud83c\udf81 Daily Rewards hub: the Daily Challenge and the Daily Caf\u00e9 Bonus now sit together at the top of the Quests tab \u2014 one place to claim everything you get for showing up.',
        '\u2699\ufe0f Automation suite, organized: 18 rules grouped into five collapsible sections (Production, Trading, Caf\u00e9, Risk, Schedule) with live "on" counts and expand / collapse / disable-all controls.',
        '\ud83d\udd14 Notification controls: toggle toast pop-ups and the full-screen tier-up celebration independently.',
        '\u267f Accessibility: Reduce Motion (kills animations & confetti) and High Contrast modes, plus a quick keyboard-shortcuts reference \u2014 all under a revamped Settings layout.',
        '\ud83d\udee1\ufe0f Confirm-before-prestige toggle so you never reset a run by accident.',
      ] },
      { label: 'Changed', items: [
        '\ud83d\udcdc Account page tidied up: the full Trader Tier ladder and the Timeline are now collapsible, so your stats stay front-and-center.',
        '\u2615 The Caf\u00e9 Bonus left the Shop tab \u2014 the Shop now links straight over to the new Daily Rewards hub.',
      ] },
      { label: 'Fixed', items: [
        '\ud83d\udd25 Daily Challenge claim button no longer flickers or mis-fires \u2014 the card now updates in place and uses a tolerant completion check.',
      ] },
    ],
  },
  {
    version: 'v17', date: 'June 4, 2026', tag: 'feature',
    title: 'Career Tiers, Daily Challenges & a bigger homepage',
    groups: [
      { label: 'New', items: [
        '\ud83c\udfc5 Career Tiers: climb nine ranks from Intern to Coffee Baron. Every tier grants a permanent global production & sell-price bonus that stacks on everything you make and sell. Net-worth requirements were rebalanced upward for the automation era.',
        '\ud83d\udcca Tier progression bar: a live progress meter to your next rank in the topbar and on your profile, plus a celebration pop-up the moment you rank up.',
        '\ud83c\udfaf Daily Challenge: one rotating goal each day with a cash reward and a streak counter \u2014 come back daily to keep the streak (and the bonus) alive.',
        '\ud83c\udfe0 Expanded homepage: dedicated About, How to Play, Features, Meet the Traders, FAQ and Changelog pages, all with Play / Sign in / Guest on every screen.',
      ] },
      { label: 'Changed', items: [
        '\u2694\ufe0f Retired Rival Trader Duels to focus on the core market, café and the new career & daily systems.',
      ] },
    ],
  },
  {
    version: 'v15.3', date: 'June 3, 2026', tag: 'feature',
    title: 'Coffee Empire \u2014 Caf\u00e9 Menu crafting, a Coffee Shop & Events',
    groups: [
      { label: 'New', items: [
        '\u2615 Caf\u00e9 Menu crafting tier: seven new raw inputs (cream, ice, sugar, chocolate, vanilla, caramel, nitrogen) feed twelve high-margin drink recipes \u2014 from Espresso & Latte up to the House Signature \u2014 across six new refiner stations.',
        '\u2615 Coffee Shop tab: a solo idle layer. Build fixtures for passive cash income and a Star Rating that grants a permanent global production & sell-price bonus. Hire & train Staff to multiply income, run Marketing Campaigns for timed surges, claim a Daily Bonus, and empty the Tip Jar whenever you like. Income accrues offline (capped 8h).',
        '\ud83c\udfaa Seasonal Events: live rotating events (Rainy Afternoon, Heatwave, Weekend Rush\u2026) plus real-world tie-ins (National Coffee Day, Peppermint Mocha season\u2026) that shift demand and spawn limited-time event missions with badges.',
        '\ud83e\udd16 Six new automation rules (eighteen total): auto-upgrade refiners, auto-craft drinks, auto-manage shorts, auto-plant rumors, per-commodity auto-sell targets, and a day-phase scheduler.',
      ] },
      { label: 'Improved', items: [
        '\ud83d\udcc8 Options Desk rebuilt as a guided ticket: pick a commodity, see the strike, a plain-language outcome, live 5\u00d7 payout and max-loss preview, plus a Signal-Desk momentum read.',
        '\ud83c\udfb0 Bean Pit overhauled: Safe/Normal/Degen risk selector, a rare jackpot, pushes, a hot-streak multiplier and a recent-rolls history strip.',
        '\ud83d\udcdc Futures gain variable settle windows (3/6/12 ticks) that lock a better price, plus mark-to-market vs the live market.',
        '\ud83d\udc64 Profile overhaul: trade stats, earnable badges and a milestone timeline.',
        '\ud83c\udfa8 Full warm coffee-shop visual overhaul \u2014 cream & espresso palette replacing the dark terminal.',
      ] },
    ],
  },
  {
    version: 'v15.2', date: 'June 3, 2026', tag: 'feature',
    title: 'Quality-of-life pass \u2014 Max buys, cleaner logs & a real prestige modal',
    groups: [
      { label: 'New', items: [
        'Click Power upgrade now has a "Max" button that buys every level you can afford in one tap and shows the total cash needed live.',
        'Activity Log redesigned: color-coded by action type with icons and a summary of how many sales, buys, refines and more the engine has done.',
        'Prestige and "reset progress" now use a proper in-game confirmation modal instead of the browser pop-up.',
        'Season clock now ticks down smoothly every second, and end-of-season rewards (PP + cash for top 3) are shown beside the leaderboard.',
        'Quests: a "View completed" button opens a list of every mission you\u2019ve finished, with total cash earned.',
        'Black Market expanded with eight new smuggler deals \u2014 bigger bean crates, offshore cash, estate buyouts, mystery containers and a rigged lottery.',
      ] },
      { label: 'Fixed', items: [
        'The main bean counter now grows by exactly your displayed +/sec each second (click power included) \u2014 no more mystery acceleration.',
        'Chat is now pinned to the bottom Minecraft-style: newest at the bottom, scroll up freely through history.',
        'Net-worth and price chart tooltips now follow your cursor exactly, interpolating between points.',
        'The "SIGNAL" forecast tag on the chart is now legible white text.',
      ] },
    ],
  },
  {
    version: 'v15.1', date: 'June 3, 2026', tag: 'feature',
    title: 'Meet the traders \u2014 profiles, friends & direct messages',
    groups: [
      { label: 'New', items: [
        'Traders directory in your account: browse every AI trader, see their archetype, net worth and live mood.',
        'Add any trader as a friend \u2014 friends are flagged with a green dot across the directory.',
        'Direct messages: open a private chat with any trader and they reply in their own voice. Threads are saved on your device.',
        'Two new automation rules \u2014 auto-buy Bean Farm and auto-buy Trading upgrades (twelve rules total).',
        'Four new trading upgrades: Signal Desk (price forecast on the chart), Co-Processor (2\u00d7 auto-traders), Deal Scanner (more Black Market deals with profit tags) and Tax Haven (+5% on every sale).',
      ] },
      { label: 'Changed', items: [
        'Account panel now shows your gender as its own stat tile.',
      ] },
      { label: 'Fixed', items: [
        'Bean-rate readout now reflects your real combined rate, including auto-click.',
        'Click-power strip now shows your true click power instead of the production multiplier.',
        'Chat now auto-scrolls to the newest message when you\u2019re already at the bottom.',
        'Net-worth chart gained a hover tooltip with a crosshair and green/red value readout.',
      ] },
    ],
  },
  {
    version: 'v15', date: 'June 2, 2026', tag: 'feature',
    title: 'Auto-click, the Black Market on autopilot & richer achievements',
    groups: [
      { label: 'New', items: [
        'Auto-click harvest rule: the engine taps the harvest button 20 times a second for you \u2014 and keeps going even while you\u2019re browsing other tabs.',
        'Auto-buy Black Market rule: snaps up affordable deals the moment they appear, keeping a 20% cash buffer so it never drains your wallet.',
        'Achievements now pop out a clean detail card when tapped \u2014 with the full description for unlocked ones and an unlock hint for the rest.',
        'Eleven brand-new achievements across clicking, trading, wealth, automation and prestige milestones (24 total).',
        'Sign-in screen now remembers your accounts: pick from a saved list when you own several, with a "Remember me on this device" toggle.',
      ] },
      { label: 'Changed', items: [
        'Account panel\u2019s "Snapshot" is now "Portfolio Overview" \u2014 clearer at a glance.',
        'Automation panel now lists ten rules.',
      ] },
      { label: 'Fixed', items: [
        'Editing your profile (name, avatar, gender) was broken \u2014 the editor failed to open. It works again.',
      ] },
    ],
  },
  {
    version: 'v14', date: 'June 2, 2026', tag: 'feature',
    title: 'Faster ticks, smarter automation & a polish pass',
    groups: [
      { label: 'New', items: [
        'Three new automation rules: Auto-hire desks, Smart auto-prestige (holds your liquidation until the payout is at least 2\u00d7 your last run for a bigger payout), and Auto-collect to tidy spent alerts. Eight rules total.',
        'Season clock now shows a live countdown to the next phase plus a "Next: …" preview.',
        'Master volume slider for sound effects in Settings.',
        'Redesigned About card: feature grid, version + build date, a "What\u2019s new" button, credits & tech.',
        'Leaderboard highlights you more clearly and shows your exact rank movement (\u25b22 / \u25bc1).',
        'New shortcuts: G toggles the automation engine, C opens the changelog.',
      ] },
      { label: 'Changed', items: [
        'Market now ticks every 10s (was 20s) — everything scales, so the whole game feels twice as lively.',
        'Season "hot demand" bar redesigned into bold colored HOT NOW pills with icons and clear % badges.',
        'Refreshed the keyboard cheatsheet with the new shortcuts.',
      ] },
      { label: 'Fixed', items: [
        'Mobile/responsive pass: the tab bar now scrolls horizontally, cards stack cleanly, and modals fit small screens.',
      ] },
    ],
  },
  {
    version: 'v13', date: 'June 2, 2026', tag: 'feature',
    title: 'Cleaner layout, faster scrolling, fewer bugs',
    groups: [
      { label: 'New', items: [
        'Market sidebar consolidated: Rumor Mill, Price Alerts, and Auto-Sell now live in one tidy "Tools" panel with clean dividers.',
        'Smart Advisor now refreshes passively every 30s while the Auto tab is open — no need to keep pressing the button.',
        'Session P&L lives in the header next to Rep, so you always see how you\\u2019re doing this run.',
      ] },
      { label: 'Changed', items: [
        'Renamed for clarity: "The Wire" \\u2192 Events, "Community" \\u2192 Chat, "Trading Floor Chat" \\u2192 Trader Chat.',
        'Livelier floor — AI traders chat more often.',
        'Day phases tightened (Morning / Midday / Evening / Night) with a one-line description on the season clock.',
      ] },
      { label: 'Fixed', items: [
        'Chart price labels no longer hide behind the line — they sit in a clean right-hand gutter on both charts.',
        'Removed the stray floating "+1" that escaped the Harvest button.',
        'Major scroll-performance pass: off-screen rows skip layout/paint and background renders pause when their tab is hidden.',
        'Removed the Community Vote feature.',
      ] },
    ],
  },
  {
    version: 'v12', date: 'June 2, 2026', tag: 'feature',
    title: 'Automation, advisor & smarter notifications',
    groups: [
      { label: 'New', items: [
        'Automation Manager (new Auto tab): a master switch and smart rules that run in the background — auto-claim missions, auto-buy generators, smart auto-sell, auto-refine, and auto-fulfill contracts — with a live activity log.',
        'Smart Advisor: a "What now?" button that computes your single highest-impact move and jumps you to it.',
        'Repeating price alerts that re-arm after they fire.',
        'Smart-sell indicator: a green ↑ marker on warehouse goods trading above their usual price.',
        'More keyboard shortcuts (B buy, S sell, Q quests, A automation, ? cheatsheet, Esc close) with an in-game cheatsheet.',
      ] },
      { label: 'Changed', items: [
        'Retired the numeric Quests badge — completed missions now fire a clickable toast that takes you straight to the reward.',
      ] },
    ],
  },
  {
    version: 'v11', date: 'June 2, 2026', tag: 'feature',
    title: 'Accounts, history & quality of life',
    groups: [
      { label: 'New', items: [
        'Optional accounts: Sign In / Sign Up / Forgot Password. A one-time recovery code resets your password — no email needed. Anonymous play still works.',
        'Net-worth-over-time chart on the Portfolio page so you can watch your empire grow.',
        'Achievement showcase on the Account page — a badge grid of unlocked and locked feats.',
        'Offline income: generators and the Bean Farm keep producing while you\u2019re away (capped at 8 hours), with a welcome-back summary.',
      ] },
      { label: 'Fixed', items: [
        'Quest badge now shows the exact number of claimable rewards and disappears when there\u2019s nothing to claim.',
        'Header now shows your real local time and time-of-day period (Morning / Afternoon / Evening / Night) alongside the in-game season.',
      ] },
    ],
  },
  {
    version: 'v10', date: 'June 1, 2026', tag: 'major',
    title: 'The mega content update',
    groups: [
      { label: 'New', items: [
        'The Bean Pit — a casino-style gamble (new Pit tab): wager beans for 3\u00d7, bust, or a market shock. Unlocks after your first prestige.',
        'Community Vote on the Market page — bots vote too, and the majority nudges every price.',
        'Trader Ranks: Barista \u2192 Roaster \u2192 Trader \u2192 Shark \u2192 Whale \u2192 Legend, shown in chat.',
        'Black Market — timed flash deals with live countdowns.',
        'Bot rivalries that build through your trading; Options Desk with call/put 5\u00d7 payouts.',
        'Bean Farm idle layer, technical-analysis chart overlay, dynamic soundtrack, leaderboard seasons, and the player-written Bean Street Post.',
      ] },
      { label: 'Fixed', items: [
        'Idle income reads as a clean $/sec; added a purchasable Click Power upgrade.',
        'Quest badge accuracy and a Claim All button; account profile editor (name, gender, avatar upload).',
      ] },
    ],
  },
  {
    version: 'v9', date: 'May 31, 2026', tag: 'design',
    title: 'Complete visual rebuild',
    groups: [
      { label: 'Changed', items: [
        'Ground-up redesign into a dark trading-terminal look with a single amber accent.',
        'New header, in-line tab bar, and a horizontal harvest strip on Production.',
        'Bloomberg-style upgrade cards, a per-trader colored chat, and a cleaner leaderboard with movement arrows.',
      ] },
    ],
  },
  {
    version: 'v8', date: 'May 31, 2026', tag: 'feature',
    title: 'Achievements, auto-sell & Produce revamp',
    groups: [
      { label: 'New', items: [
        'Surprise achievement pop-ups, per-commodity auto-sell, warehouse sparklines, and leaderboard movement arrows.',
      ] },
      { label: 'Fixed', items: [
        'Produce page redesigned; the counter now steps cleanly by its true per-second rate.',
      ] },
    ],
  },
  {
    version: 'v7', date: 'May 30, 2026', tag: 'feature',
    title: 'Missions, contracts & prestige tree',
    groups: [
      { label: 'New', items: [
        'Missions ladder, timed Exchange Contracts, a Prestige perk tree, hireable auto-traders, momentum chips, and a market dashboard.',
        'Quality of life: quick-sell, break-even tooltips, keyboard shortcuts, compact-number toggle, and chat mentions.',
      ] },
    ],
  },
  {
    version: 'v1\u2013v6', date: 'May 30, 2026', tag: 'origin',
    title: 'The foundation',
    groups: [
      { label: 'Built', items: [
        'The core clicker: harvest, generators, and a live supply-and-demand market driven by six AI traders.',
        'Production chain (Beans \u2192 Roasted \u2192 Ground \u2192 Cold Brew), refiners, seasons, futures, rumors, reputation, and shorts.',
        'Robust local autosave with legacy-save migration, plus the first Produce harvest-card redesign.',
      ] },
    ],
  },
];

function renderChangelog() {
  const host = document.getElementById('changelog-body');
  if (!host) return;
  host.innerHTML = CHANGELOG.map((rel) => `
    <div class="cl-entry">
      <div class="cl-spine"><span class="cl-dot"></span></div>
      <div class="cl-content">
        <div class="cl-meta">
          <span class="cl-version">${rel.version}</span>
          <span class="cl-tag ${rel.tag}">${rel.tag}</span>
          <span class="cl-date">${rel.date}</span>
        </div>
        <div class="cl-title">${rel.title}</div>
        ${rel.groups.map((g) => `
          <div class="cl-group">
            <div class="cl-group-label">${g.label}</div>
            <ul class="cl-list">${g.items.map((it) => `<li>${it}</li>`).join('')}</ul>
          </div>`).join('')}
      </div>
    </div>`).join('');
}
function openChangelog() {
  renderChangelog();
  document.getElementById('changelog-modal').hidden = false;
}
function closeChangelog() { document.getElementById('changelog-modal').hidden = true; }
// =========================================================================
//  AUTOMATION ENGINE (v12) + SMART ADVISOR
// =========================================================================
// Classify a log line into a category for clean, color-coded grouping (v15.2).
var AUTO_CATS = {
  sell:    { label: 'Sales',      cls: 'al-sell' },
  buy:     { label: 'Purchases',  cls: 'al-buy' },
  refine:  { label: 'Refining',   cls: 'al-refine' },
  mission: { label: 'Missions',   cls: 'al-mission' },
  contract:{ label: 'Contracts',  cls: 'al-contract' },
  farm:    { label: 'Farming',    cls: 'al-farm' },
  hire:    { label: 'Staffing',   cls: 'al-hire' },
  prestige:{ label: 'Prestige',   cls: 'al-prestige' },
  deal:    { label: 'Black Market',cls: 'al-deal' },
  news:    { label: 'News',       cls: 'al-news' },
  route:   { label: 'Routes',     cls: 'al-route' },
  location:{ label: 'Cafés',      cls: 'al-location' },
  research:{ label: 'Research',   cls: 'al-research' },
  hedge:   { label: 'Hedging',    cls: 'al-hedge' },
  system:  { label: 'System',     cls: 'al-system' },
};
function classifyAuto(msg) {
  const m = msg.toLowerCase();
  let icon = '•';
  const lead = msg.match(/^\s*(\p{Extended_Pictographic}|[\u2600-\u27BF])/u);
  if (lead) icon = lead[1];
  let cat = 'system';
  if (/crash alert|boom alert|news/.test(m)) cat = 'news';
  else if (/hedged|leverage/.test(m)) cat = 'hedge';
  else if (/route|supply/.test(m)) cat = 'route';
  else if (/café|cafe|tip jar/.test(m)) cat = 'location';
  else if (/research/.test(m)) cat = 'research';
  else if (/sold|sell/.test(m)) cat = 'sell';
  else if (/rebalanc|trimmed/.test(m)) cat = 'sell';
  else if (/refin/.test(m)) cat = 'refine';
  else if (/claim|mission/.test(m)) cat = 'mission';
  else if (/contract|fulfil/.test(m)) cat = 'contract';
  else if (/farm|plot|land/.test(m)) cat = 'farm';
  else if (/hire|desk/.test(m)) cat = 'hire';
  else if (/prestige|liquidat/.test(m)) cat = 'prestige';
  else if (/auto-bought|black|deal|smuggl/.test(m)) cat = 'deal';
  else if (/bought|buy|hired/.test(m)) cat = 'buy';
  else if (/clear|enabl|disabl/.test(m)) cat = 'system';
  const text = msg.replace(/^\s*(\p{Extended_Pictographic}|[\u2600-\u27BF])\s*/u, '');
  return { icon, cat, text };
}
function autoLog(msg) {
  const a = State.automation;
  const { icon, cat, text } = classifyAuto(msg);
  a.log.unshift({ t: Date.now(), msg, icon, cat, text });
  a.log = a.log.slice(0, 80);
  if (isActive('auto')) renderAutoLog();
}
function fmtAgo(t) {
  const ago = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (ago < 60) return `${ago}s`;
  if (ago < 3600) return `${Math.round(ago / 60)}m`;
  return `${Math.round(ago / 3600)}h`;
}
function renderAutoLog() {
  const host = document.getElementById('auto-log');
  if (!host) return;
  const log = State.automation.log;
  if (!log.length) { host.innerHTML = '<div class="empty">No actions yet. Turn on a rule and the engine will get to work.</div>'; return; }
  // summary chips: count actions per category
  const counts = {};
  for (const e of log) counts[e.cat || 'system'] = (counts[e.cat || 'system'] || 0) + 1;
  const chips = Object.keys(counts).map((c) => {
    const meta = AUTO_CATS[c] || AUTO_CATS.system;
    return `<span class="al-chip ${meta.cls}">${meta.label} <b>${counts[c]}</b></span>`;
  }).join('');
  // rows, color-coded by category with a leading icon
  const rows = log.map((e) => {
    const meta = AUTO_CATS[e.cat || 'system'] || AUTO_CATS.system;
    const icon = e.icon || '•';
    const text = e.text || e.msg;
    return `<div class="auto-log-row ${meta.cls}">
      <span class="al-ico">${icon}</span>
      <span class="al-msg">${text}</span>
      <span class="al-time">${fmtAgo(e.t)}</span>
    </div>`;
  }).join('');
  host.innerHTML = `<div class="al-summary">${chips}</div><div class="al-list">${rows}</div>`;
}

// baseline = commodity base price; "above baseline %" drives smart-sell + advisor
function pctAboveBaseline(cid) {
  const base = BASE_OF(cid); const p = priceMap[cid];
  if (!base || !p) return 0;
  return ((p - base) / base) * 100;
}

let autoBusy = false;
async function automationTick() {
  const a = State.automation;
  if (!a || !a.on) return;
  if (autoBusy) return; // prevent overlapping async passes
  // v15.3: day-phase scheduler — skip the whole pass outside chosen phases.
  if (a.rules.scheduleByPhase && MARKET.season) {
    const ph = MARKET.season.id;
    if (a.activePhases && a.activePhases[ph] === false) return;
  }
  autoBusy = true;
  try {
    // 1) Auto-claim missions (cheap, do first)
    if (a.rules.claimMissions) {
      const ready = MISSIONS.filter((m) => { try { return missionClaimable(m); } catch (e) { return false; } });
      for (const m of ready) {
        try {
          const res = await API.post('/api/grant', { player_id: State.playerId, amount: m.reward });
          State.cash = res.cash; State.missionsClaimed.push(m.id);
          autoLog(`✅ Claimed "${m.title}" (+${money(m.reward)})`);
        } catch (e) {}
      }
      if (ready.length) { save(); renderWallet(); if (isActive('quests')) renderMissions(); }
    }

    // 2) Auto-fulfill contracts when holdings allow
    if (a.rules.fulfillContracts && State.contract) {
      const ct = State.contract;
      if ((State.inventory[ct.cid] || 0) >= ct.qty) {
        State.inventory[ct.cid] -= ct.qty;
        try {
          const res = await API.post('/api/grant', { player_id: State.playerId, amount: ct.reward });
          State.cash = res.cash;
          autoLog(`📦 Fulfilled contract: ${fmt(ct.qty)} ${commodityName(ct.cid)} (+${money(ct.reward)})`);
          State.contract = makeContract(); State.contractToasted = false; save(); renderWallet();
          if (isActive('quests')) renderContracts();
        } catch (e) { State.inventory[ct.cid] += ct.qty; }
      }
    }

    // 3) Auto-refine toward highest-value product (smart: convert what yields most $)
    if (a.rules.refine) {
      let best = null, bestGain = 0;
      for (const up of refiners()) {
        if (!owned(up.id)) continue;
        const canMake = Math.floor(canConvertCount(up));
        if (canMake < 1) continue;
        const outVal = Object.entries(up.produces).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
        const inVal = Object.entries(up.consumes).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
        const gain = (outVal - inVal) * Math.min(canMake, 50);
        if (gain > bestGain) { bestGain = gain; best = up; }
      }
      if (best && bestGain > 0) {
        const n = Math.min(Math.floor(canConvertCount(best)), 50);
        doConvert(best, n);
        State.stats.refined = (State.stats.refined || 0) + n;
        autoLog(`⚗ Refined ${n}× via ${best.name} (+${money(bestGain)} value)`);
        save();
      }
    }

    // 4) Smart auto-sell: sell goods trading above baseline by threshold, when momentum cools
    if (a.rules.sellHigh) {
      for (const c of CONFIG.commodities) {
        if (!inWarehouse(c)) continue;
        const held = State.inventory[c.id] || 0;
        if (held < 1) continue;
        const above = pctAboveBaseline(c.id);
        const mom = momentumOf(c.id) * 100; // recent trend %
        // sell when richly priced AND momentum is no longer strongly rising (lock in gains)
        if (above >= a.sellThreshold && mom < 1.5) {
          try {
            const res = await API.post('/api/sell', { player_id: State.playerId, commodity: c.id, qty: held, sell_bonus: hasUpgrade('taxhaven'), extra_bonus: shopGlobalBonus() });
            State.inventory[c.id] = 0; State.cash = res.cash;
            State.stats.trades = (State.stats.trades || 0) + 1;
            autoLog(`💰 Sold ${fmt(held)} ${c.name} at +${above.toFixed(1)}% (${money2(res.proceeds / held)})`);
            save(); renderWallet();
          } catch (e) {}
        }
      }
    }

    // 5) Auto-buy cheapest affordable generator with fast payback
    if (a.rules.buyGenerators) {
      const gens = CONFIG.upgrades.filter((u) => u.kind === 'generator');
      let pick = null, pickCost = Infinity;
      for (const up of gens) {
        const cost = upgradeCost(up);
        if (cost <= State.cash && cost < pickCost) {
          // payback check: value/sec vs cost — only if it pays back within ~10 min
          const perSec = up.rate * prodMultiplier() * (priceMap[up.yield_of] || BASE_OF(up.yield_of));
          if (perSec > 0 && cost / perSec < 600) { pick = up; pickCost = cost; }
        }
      }
      if (pick) {
        // keep a small cash buffer so we don't drain everything
        if (State.cash - pickCost >= State.cash * 0.15) {
          try {
            const body = { player_id: State.playerId, amount: pickCost };
            if (pick.yield_of === 'beans' && pick.base_cost >= 50) { body.pressure_commodity = 'machines'; body.pressure_qty = 1; }
            const res = await API.post('/api/spend', body);
            State.cash = res.cash; State.upgrades[pick.id] = (State.upgrades[pick.id] || 0) + 1;
            autoLog(`🏭 Bought ${pick.name} (${money(pickCost)})`);
            save(); renderUpgradeGroups(); renderWallet();
          } catch (e) {}
        }
      }
    }

    // 6) Auto-hire trading desks when there's surplus cash (1.5× cost buffer)
    if (a.rules.autoHire) {
      const cost = algoCost();
      const MAX_DESKS = 8;
      if (State.autoTraders.length < MAX_DESKS && State.cash >= cost * 1.5) {
        // pick the commodity not already covered by a desk; fall back to first
        const tradeables = CONFIG.commodities.filter((c) => c.id !== 'machines');
        const covered = new Set(State.autoTraders.map((t) => t.cid));
        const pickC = (tradeables.find((c) => !covered.has(c.id)) || tradeables[0]);
        if (pickC) {
          try {
            const res = await API.post('/api/spend', { player_id: State.playerId, amount: cost });
            State.cash = res.cash;
            State.autoTraders.push({ cid: pickC.id, pnl: 0, note: 'auto-hired' });
            autoLog(`🧑‍💼 Hired desk for ${pickC.name} (${money(cost)})`);
            save(); renderAutoTraders(); renderWallet(); updateQuestsBadge();
          } catch (e) {}
        }
      }
    }

    // 7) Smart Auto-Prestige: hold until the payout is a meaningful multiple
    //    bigger than the last prestige (≥ 2×), so we never liquidate too early.
    if (a.rules.autoPrestige) {
      const nw = computeNetWorth();
      if (nw >= 1_000_000) {
        const pts = prestigePointsFor(nw);
        const last = a.lastPrestigePoints || 0;
        const target = Math.max(1, last) * 2; // hold for a 2× bigger payout than last run
        if (pts >= target) {
          a.lastPrestigePoints = pts;
          autoLog(`✨ Auto-prestige: liquidating for +${pts} PP (held for ${target}× target)`);
          await doPrestigeSilent(pts);
        }
      }
    }

    // 8) Auto-collect: tidy up stale fired (non-repeating) alerts so the UI stays clean
    if (a.rules.autoCollect) {
      const before = State.alerts.length;
      State.alerts = State.alerts.filter((al) => !(al.triggered && !al.repeat));
      const cleared = before - State.alerts.length;
      if (cleared > 0) {
        autoLog(`🧹 Cleared ${cleared} spent alert${cleared === 1 ? '' : 's'}`);
        save(); if (isActive('market')) renderAlerts();
      }
    }

    // 9) Auto-buy Black Market: snap up active deals we can afford, keeping a
    //    20% cash buffer so we never drain the wallet on a single grab.
    if (a.rules.autoBuyBlackMarket && blackMarket.length) {
      // copy the list — buyBlackMarket() mutates blackMarket as it spends.
      const deals = blackMarket.slice();
      for (const d of deals) {
        const cost = d.cost();
        // free deals always; paid deals only if we keep an 80% buffer
        if (cost > 0 && (State.cash - cost) < State.cash * 0.20) continue;
        if (cost > 0 && State.cash < cost) continue;
        try {
          await buyBlackMarket(d.id);
          autoLog(`🕶️ Auto-bought ${d.name}${cost > 0 ? ` (${money(cost)})` : ''}`);
        } catch (e) {}
      }
    }

    // 10) Auto-buy Bean Farm: grab a plot whenever it's affordable while keeping
    //     a 25% cash buffer. One plot per tick so spending stays gradual.
    if (a.rules.autoBuyFarm) {
      const cost = farmPlotCost();
      if (State.cash >= cost && (State.cash - cost) >= State.cash * 0.25) {
        try {
          const res = await API.post('/api/spend', { player_id: State.playerId, amount: cost });
          State.cash = res.cash; State.farmPlots += 1;
          autoLog(`🌱 Bought Bean Farm plot (${money(cost)})`);
          save(); renderFarm(); renderWallet();
        } catch (e) {}
      }
    }

    // 11) Auto-buy Trading upgrades: one-time terminal/broker/etc. The engine
    //     buys the cheapest one you don't own yet, keeping a 30% cash buffer.
    if (a.rules.autoBuyTrading) {
      const owned = CONFIG.upgrades.filter((u) => u.kind === 'trading' && !hasUpgrade(u.id));
      let pick = null, pickCost = Infinity;
      for (const up of owned) {
        const cost = upgradeCost(up);
        if (cost <= State.cash && cost < pickCost) { pick = up; pickCost = cost; }
      }
      if (pick && (State.cash - pickCost) >= State.cash * 0.30) {
        try {
          const res = await API.post('/api/spend', { player_id: State.playerId, amount: pickCost });
          State.cash = res.cash; State.upgrades[pick.id] = (State.upgrades[pick.id] || 0) + 1;
          autoLog(`📊 Bought ${pick.name} (${money(pickCost)})`);
          save(); renderUpgradeGroups(); updateTerminalUI(); renderWallet();
        } catch (e) {}
      }
    }

    // 12) v15.3 — Auto-upgrade refiners: buy the cheapest refiner station with a
    //     positive net value/sec and fast payback, keeping a 25% cash buffer.
    if (a.rules.autoUpgradeRefiners) {
      let pick = null, pickCost = Infinity;
      for (const up of refiners()) {
        const cost = upgradeCost(up);
        if (cost > State.cash || cost >= pickCost) continue;
        const outVal = Object.entries(up.produces).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
        const inVal = Object.entries(up.consumes).reduce((s, [c, q]) => s + q * (priceMap[c] || BASE_OF(c)), 0);
        const perSec = up.rate * prodMultiplier() * refinerSpeed() * (outVal - inVal);
        if (perSec > 0 && cost / perSec < 900) { pick = up; pickCost = cost; }
      }
      if (pick && (State.cash - pickCost) >= State.cash * 0.25) {
        try {
          const res = await API.post('/api/spend', { player_id: State.playerId, amount: pickCost });
          State.cash = res.cash; State.upgrades[pick.id] = (State.upgrades[pick.id] || 0) + 1;
          autoLog(`⚗️ Bought ${pick.name} (${money(pickCost)})`);
          save(); renderUpgradeGroups(); renderRefinery(); renderWallet();
        } catch (e) {}
      }
    }

    // 13) v15.3 — Auto-craft drinks: craft toward the highest-value Café Menu
    //     drink we can currently make (tier ≥ 4 outputs).
    if (a.rules.autoCraftDrinks) {
      let best = null, bestVal = 0, bestId = null;
      for (const up of refiners()) {
        if (!owned(up.id)) continue;
        for (const rid of Object.keys(stationRecipes(up))) {
          const c = commodityById(rid);
          if (!c || (c.tier || 0) < 4) continue;
          const canMake = Math.floor(canConvertCount(up, rid));
          if (canMake < 1) continue;
          const val = (priceMap[rid] || BASE_OF(rid)) * Math.min(canMake, 25);
          if (val > bestVal) { bestVal = val; best = up; bestId = rid; }
        }
      }
      if (best && bestId) {
        const n = Math.min(Math.floor(canConvertCount(best, bestId)), 25);
        if (n >= 1) {
          doConvert(best, n, bestId);
          State.stats.refined = (State.stats.refined || 0) + n;
          autoLog(`☕ Crafted ${n}× ${commodityName(bestId)} (${money(bestVal)} value)`);
          save();
        }
      }
    }

    // 14) v15.3 — Auto-manage shorts: open shorts on strong negative momentum;
    //     close open shorts on a reversal or solid profit. Keeps a cash buffer.
    if (a.rules.autoManageShorts) {
      // close first
      for (const s of (lastShorts || [])) {
        const cur = priceMap[s.commodity] || s.entry_price;
        const mom = momentumOf(s.commodity) * 100;
        const profit = (s.entry_price - cur) * s.qty;
        if (mom > 1.0 || profit > s.entry_price * s.qty * 0.08) {
          try { const res = await API.post('/api/short/close', { player_id: State.playerId, short_id: s.id }); State.cash = res.cash; autoLog(`📉 Closed short on ${commodityName(s.commodity)} (${res.pnl >= 0 ? '+' : ''}${money(res.pnl)})`); save(); renderWallet(); } catch (e) {}
        }
      }
      // open: at most one new short per pass, strongest negative momentum
      if ((lastShorts || []).length < 4) {
        let target = null, worst = -1.2;
        for (const c of CONFIG.commodities) {
          const mom = momentumOf(c.id) * 100;
          if (mom < worst) { worst = mom; target = c; }
        }
        if (target) {
          const qty = 10;
          const cost = (priceMap[target.id] || BASE_OF(target.id)) * qty;
          if (State.cash - cost >= State.cash * 0.30) {
            try { const res = await API.post('/api/short/open', { player_id: State.playerId, commodity: target.id, qty }); State.cash = res.cash; autoLog(`📉 Opened short on ${commodityName(target.id)} (mom ${worst.toFixed(1)}%)`); save(); renderWallet(); refreshShorts(); } catch (e) {}
          }
        }
      }
    }

    // 15) v15.3 — Auto-plant rumors: only above the configured reputation, on a
    //     richly/cheaply-priced commodity, respecting cash buffer. Rare cadence.
    if (a.rules.autoPlantRumors) {
      const rep = (myRep && myRep.score) || 0;
      const cost = CONFIG.rumor_cost || 5000;
      if (rep >= (a.rumorRepMin || 65) && State.cash - cost >= State.cash * 0.40 && Math.random() < 0.10) {
        // pick the most stretched commodity; bull if cheap, bear if rich
        let target = null, best = 0, dir = 'bull';
        for (const c of CONFIG.commodities) {
          const ab = pctAboveBaseline(c.id);
          if (Math.abs(ab) > best) { best = Math.abs(ab); target = c; dir = ab > 0 ? 'bear' : 'bull'; }
        }
        if (target) {
          try {
            const res = await API.post('/api/rumor/plant', { player_id: State.playerId, commodity: target.id, direction: dir });
            State.cash = res.cash; State.stats.rumors = (State.stats.rumors || 0) + 1;
            autoLog(`🗣️ Planted ${dir} rumor on ${commodityName(target.id)} (${res.outcome})`);
            save(); renderWallet();
          } catch (e) {}
        }
      }
    }

    // 16) v15.3 — Per-commodity auto-sell: sell each configured good when it's at
    //     or above its own % target above baseline.
    if (a.rules.autoSellPerCommodity && (State.autoSellRules || []).length) {
      for (const rule of State.autoSellRules) {
        const held = State.inventory[rule.cid] || 0;
        if (held < 1) continue;
        if (pctAboveBaseline(rule.cid) >= rule.pct) {
          try {
            const res = await API.post('/api/sell', { player_id: State.playerId, commodity: rule.cid, qty: held, sell_bonus: hasUpgrade('taxhaven'), extra_bonus: shopGlobalBonus() });
            State.inventory[rule.cid] = 0; State.cash = res.cash;
            State.stats.trades = (State.stats.trades || 0) + 1;
            autoLog(`🎚️ Sold ${fmt(held)} ${commodityName(rule.cid)} at +${rule.pct}% target`);
            save(); renderWallet();
          } catch (e) {}
        }
      }
    }

    // ============================================================
    //  v20 — new automation rules (News/Risk/Routes/Café/Research)
    // ============================================================

    // 17) v20 — Auto news-react: when a crash/boom shock is live, act on it.
    //     Crash on a held good → sell to dodge the dump. Boom on a held good
    //     where we still want more → top up while momentum runs. Logs as "news".
    if (a.rules.autoNewsReact && State.marketShock) {
      const sh = State.marketShock;
      const cid = sh.cid;
      if (cid) {
        const held = State.inventory[cid] || 0;
        if (sh.kind === 'crash' && held >= 1) {
          try {
            const res = await API.post('/api/sell', { player_id: State.playerId, commodity: cid, qty: held, sell_bonus: hasUpgrade('taxhaven'), extra_bonus: shopGlobalBonus() });
            State.inventory[cid] = 0; State.cash = res.cash;
            State.stats.trades = (State.stats.trades || 0) + 1;
            autoLog(`📰 Crash alert — dumped ${fmt(held)} ${commodityName(cid)} before the slide`);
            save(); renderWallet();
          } catch (e) {}
        } else if (sh.kind === 'boom') {
          // buy a modest clip while it's surging, keeping a 30% cash buffer
          const px = priceMap[cid] || BASE_OF(cid);
          const qty = 8;
          const cost = px * qty;
          if (px > 0 && State.cash - cost >= State.cash * 0.30) {
            try {
              const res = await API.post('/api/buy', { player_id: State.playerId, commodity: cid, qty });
              State.cash = res.cash; State.inventory[cid] = (State.inventory[cid] || 0) + qty;
              autoLog(`📰 Boom alert — rode ${fmt(qty)} ${commodityName(cid)} on the spike`);
              save(); renderWallet();
            } catch (e) {}
          }
        }
      }
    }

    // 18) v20 — Auto hedge warning: if leverage (short exposure vs net worth)
    //     runs hot, trim the most-profitable open short to de-risk. Logs as "hedge".
    if (a.rules.autoHedgeWarning) {
      const nw = computeNetWorth() || 1;
      const lev = (shortEquity() / nw) * 100;
      if (lev > 60 && (lastShorts || []).length) {
        // close the single best-PnL short to shed leverage gracefully
        let best = null, bestPnl = -Infinity;
        for (const s of lastShorts) {
          const cur = priceMap[s.commodity] || s.entry_price;
          const pnl = (s.entry_price - cur) * s.qty;
          if (pnl > bestPnl) { bestPnl = pnl; best = s; }
        }
        if (best) {
          try {
            const res = await API.post('/api/short/close', { player_id: State.playerId, short_id: best.id });
            State.cash = res.cash;
            autoLog(`🛡️ Leverage ${lev.toFixed(0)}% — hedged out of ${commodityName(best.commodity)} (${res.pnl >= 0 ? '+' : ''}${money(res.pnl)})`);
            save(); renderWallet(); refreshShorts();
          } catch (e) {}
        }
      }
    }

    // 19) v20 — Auto-rebalance: if one holding dominates the inventory (>65%),
    //     skim half of it back to cash so no single good can sink the book.
    if (a.rules.autoRebalance) {
      const invVal = inventoryValue();
      if (invVal > 0) {
        let topC = null, topVal = 0;
        for (const c of CONFIG.commodities) {
          const v = (State.inventory[c.id] || 0) * (priceMap[c.id] || c.base_price);
          if (v > topVal) { topVal = v; topC = c; }
        }
        if (topC && topVal / invVal > 0.65) {
          const held = State.inventory[topC.id] || 0;
          const sellQty = Math.floor(held / 2);
          if (sellQty >= 1) {
            try {
              const res = await API.post('/api/sell', { player_id: State.playerId, commodity: topC.id, qty: sellQty, sell_bonus: hasUpgrade('taxhaven'), extra_bonus: shopGlobalBonus() });
              State.inventory[topC.id] = held - sellQty; State.cash = res.cash;
              State.stats.trades = (State.stats.trades || 0) + 1;
              autoLog(`⚖️ Rebalanced — trimmed ${fmt(sellQty)} ${topC.name} (was ${((topVal / invVal) * 100).toFixed(0)}% of book)`);
              save(); renderWallet();
            } catch (e) {}
          }
        }
      }
    }

    // 20) v20 — Auto-manage routes: sign the cheapest affordable trade route
    //     (best passive payback), keeping a 35% cash buffer. Logs as "route".
    if (a.rules.autoRouteManage) {
      const ownedIds = new Set((State.tradeRoutes || []).map(r => r.id));
      let pick = null, pickCost = Infinity;
      for (const r of TRADE_ROUTES) {
        if (ownedIds.has(r.id)) continue;
        if (r.cost < pickCost && r.cost <= State.cash) { pick = r; pickCost = r.cost; }
      }
      if (pick && State.cash - pickCost >= State.cash * 0.35) {
        try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: -pickCost }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
        catch (e) { State.cash -= pickCost; }
        State.tradeRoutes = State.tradeRoutes || [];
        State.tradeRoutes.push({ id: pick.id, disrupted: false });
        autoLog(`🚚 Signed the ${pick.name} supply route (${money(pickCost)})`);
        save(); renderWallet(); if (isActive('routes')) renderRoutes();
      }
    }

    // 21) v20 — Auto tip-jar (all cafés): collect every location's tip jar in one
    //     pass so passive café income never sits idle. Logs as "location".
    if (a.rules.autoTipJarAll) {
      flushActiveLocation();
      let total = 0;
      for (const l of (State.locations || [])) {
        const amt = l.shopBank || 0;
        if (amt >= 1) { total += amt; l.shopBank = 0; }
      }
      if (total >= 1) {
        try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: total }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
        catch (e) { State.cash += total; }
        State.shopTips = (State.shopTips || 0) + 1;
        syncActiveLocation();
        autoLog(`☕ Collected ${money(total)} from ${(State.locations || []).length} café tip jar${(State.locations || []).length === 1 ? '' : 's'}`);
        save(); renderWallet(); if (isActive('shop')) renderShop();
      }
    }

    // 22) v20 — Auto-expand café: open the next district café when it's clearly
    //     affordable (keep a 40% cash buffer — expansion is a big commitment).
    if (a.rules.autoExpandLocation) {
      const d = nextDistrict();
      if (d) {
        const cost = expandCost(d);
        if (State.cash - cost >= State.cash * 0.40) {
          try { const r = await API.post('/api/grant', { player_id: State.playerId, amount: -cost }); if (r && typeof r.cash === 'number') State.cash = r.cash; }
          catch (e) { State.cash -= cost; }
          flushActiveLocation();
          const id = d.id + '-' + Date.now().toString(36).slice(-4);
          State.locations.push({ id, district: d.id, name: d.name + ' Café', shop: {}, shopBank: 0, shopStaff: {}, shopCampaign: null });
          autoLog(`🏙️ Opened café #${State.locations.length} in ${d.name} (${money(cost)})`);
          save(); renderWallet(); if (isActive('shop')) renderShop(); maybeUnlockJournal();
        }
      }
    }

    // 23) v20 — Auto-research (runs LAST): spend banked Insight on the cheapest
    //     unlockable node whose prerequisites are met. Logs as "research".
    if (a.rules.autoResearch && (State.insight || 0) > 0) {
      let pick = null, pickCost = Infinity;
      for (const n of RESEARCH_TREE) {
        if (researchHas(n.id)) continue;
        if (!(n.req || []).every(researchHas)) continue;
        if (n.cost <= (State.insight || 0) && n.cost < pickCost) { pick = n; pickCost = n.cost; }
      }
      if (pick) {
        State.insight -= pick.cost;
        State.researchUnlocked = State.researchUnlocked || [];
        State.researchUnlocked.push(pick.id);
        autoLog(`🔬 Researched ${pick.name} (${pick.cost} Insight)`);
        save(); if (isActive('research')) renderResearch(); maybeUnlockJournal();
      }
    }
  } finally { autoBusy = false; }
}

function renderAutomation() {
  const a = State.automation;
  document.getElementById('auto-master').classList.toggle('on', a.on);
  document.getElementById('auto-status').textContent = a.on
    ? 'Automation is ON — the engine is managing your enabled rules.'
    : 'Automation is off.';
  document.getElementById('auto-status').classList.toggle('on', a.on);
  document.querySelectorAll('[data-rule]').forEach((btn) => {
    btn.classList.toggle('on', !!a.rules[btn.dataset.rule]);
  });
  const tv = document.getElementById('auto-thresh-val'); if (tv) tv.textContent = a.sellThreshold + '%';
  const tr = document.getElementById('auto-thresh'); if (tr) tr.value = a.sellThreshold;
  // v15.3 sub-controls
  const rr = document.getElementById('auto-rumorrep'); if (rr) rr.value = a.rumorRepMin;
  const rrv = document.getElementById('auto-rumorrep-val'); if (rrv) rrv.textContent = a.rumorRepMin;
  const pcWrap = document.getElementById('auto-percom-wrap'); if (pcWrap) pcWrap.hidden = !a.rules.autoSellPerCommodity;
  const scWrap = document.getElementById('auto-sched-wrap'); if (scWrap) scWrap.hidden = !a.rules.scheduleByPhase;
  document.querySelectorAll('.sched-btn').forEach((b) => b.classList.toggle('active', a.activePhases && a.activePhases[b.dataset.phase] !== false));
  // v18 — per-group active counts + overall count
  const grpTotal = {}, grpOn = {};
  document.querySelectorAll('[data-rule][data-grp]').forEach((btn) => {
    if (btn.disabled) return; // skip locked v21 placeholders
    const g = btn.dataset.grp;
    grpTotal[g] = (grpTotal[g] || 0) + 1;
    if (a.rules[btn.dataset.rule]) grpOn[g] = (grpOn[g] || 0) + 1;
  });
  document.querySelectorAll('.auto-grp-badge').forEach((bd) => {
    const g = bd.dataset.grp;
    const on = grpOn[g] || 0, tot = grpTotal[g] || 0;
    bd.textContent = `${on}/${tot}`;
    bd.classList.toggle('has-on', on > 0);
  });
  const totalOn = Object.values(grpOn).reduce((s, n) => s + n, 0);
  const totalAll = Object.values(grpTotal).reduce((s, n) => s + n, 0);
  const rc = document.getElementById('auto-rules-count');
  if (rc) rc.textContent = `${totalOn} of ${totalAll} active`;
  renderPerCommodityRules();
  renderAutoLog();
}
function renderPerCommodityRules() {
  const host = document.getElementById('percom-list');
  if (!host) return;
  const rules = State.autoSellRules || [];
  if (!rules.length) { host.innerHTML = '<div class="empty">No per-commodity targets yet.</div>'; return; }
  host.innerHTML = rules.map((r) => `<div class="percom-row"><span>${commodityName(r.cid)} ≥ baseline +${r.pct}%</span><button class="x" data-pcdel="${r.cid}">✕</button></div>`).join('');
  host.querySelectorAll('[data-pcdel]').forEach((b) => b.addEventListener('click', () => {
    State.autoSellRules = State.autoSellRules.filter((x) => x.cid !== b.dataset.pcdel); save(); renderPerCommodityRules();
  }));
}
function setupAutomation() {
  document.getElementById('auto-master').addEventListener('click', () => {
    State.automation.on = !State.automation.on; save(); renderAutomation();
    toast(State.automation.on ? '🤖 Automation enabled.' : 'Automation paused.');
    if (State.automation.on) { autoLog('Automation enabled.'); }
  });
  document.querySelectorAll('[data-rule]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = btn.dataset.rule;
      State.automation.rules[r] = !State.automation.rules[r];
      save(); renderAutomation();
    });
  });
  const tr = document.getElementById('auto-thresh');
  if (tr) tr.addEventListener('input', () => {
    State.automation.sellThreshold = parseInt(tr.value, 10);
    document.getElementById('auto-thresh-val').textContent = tr.value + '%';
    save();
  });
  document.getElementById('auto-clear-log').addEventListener('click', () => { State.automation.log = []; save(); renderAutoLog(); });
  document.getElementById('advisor-btn').addEventListener('click', runAdvisor);
  // v18 — group expand / collapse / disable-all controls
  const expandAll = document.getElementById('auto-expand-all');
  if (expandAll) expandAll.addEventListener('click', () => { document.querySelectorAll('.auto-acc').forEach((d) => d.open = true); sfx.click(); });
  const collapseAll = document.getElementById('auto-collapse-all');
  if (collapseAll) collapseAll.addEventListener('click', () => { document.querySelectorAll('.auto-acc').forEach((d) => d.open = false); sfx.click(); });
  const disableAll = document.getElementById('auto-disable-all');
  if (disableAll) disableAll.addEventListener('click', () => {
    Object.keys(State.automation.rules).forEach((k) => { State.automation.rules[k] = false; });
    save(); renderAutomation(); toast('All automation rules disabled.'); sfx.click();
  });
  // v15.3 sub-controls
  const rr = document.getElementById('auto-rumorrep');
  if (rr) rr.addEventListener('input', () => { State.automation.rumorRepMin = parseInt(rr.value, 10); document.getElementById('auto-rumorrep-val').textContent = rr.value; save(); });
  const pcCom = document.getElementById('percom-com');
  if (pcCom) pcCom.innerHTML = CONFIG.commodities.filter(inWarehouse).map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
  const pcAdd = document.getElementById('percom-add');
  if (pcAdd) pcAdd.addEventListener('click', () => {
    const cid = document.getElementById('percom-com').value;
    const pct = Math.max(1, Math.floor(parseFloat(document.getElementById('percom-pct').value)) || 0);
    State.autoSellRules = (State.autoSellRules || []).filter((x) => x.cid !== cid);
    State.autoSellRules.push({ cid, pct });
    save(); renderPerCommodityRules();
  });
  document.querySelectorAll('.sched-btn').forEach((b) => b.addEventListener('click', () => {
    const ph = b.dataset.phase;
    State.automation.activePhases[ph] = !(State.automation.activePhases[ph] !== false);
    save(); renderAutomation();
  }));
  // cheatsheet modal close
  const csClose = document.getElementById('cheatsheet-close');
  if (csClose) csClose.addEventListener('click', () => { document.getElementById('cheatsheet-modal').hidden = true; });
  const csModal = document.getElementById('cheatsheet-modal');
  if (csModal) csModal.addEventListener('click', (e) => { if (e.target === csModal) csModal.hidden = true; });
  // achievement detail modal close (v15)
  const amClose = document.getElementById('achm-close');
  if (amClose) amClose.addEventListener('click', closeAchModal);
  const amModal = document.getElementById('ach-modal');
  if (amModal) amModal.addEventListener('click', (e) => { if (e.target === amModal) closeAchModal(); });
}

// ---- Smart Advisor (H1) ----
function computeAdvice() {
  const ideas = [];
  // 1) Rich commodity to sell?
  for (const c of CONFIG.commodities) {
    if (!inWarehouse(c)) continue;
    const held = State.inventory[c.id] || 0; if (held < 1) continue;
    const above = pctAboveBaseline(c.id);
    if (above >= 6) {
      const value = held * (priceMap[c.id] || c.base_price);
      ideas.push({ score: above * Math.min(value, 50000) / 1000, text: `Sell your ${fmt(held)} ${c.name} — it's trading ${above.toFixed(1)}% above normal (${money(value)}).`, action: () => { activateView('market'); } });
    }
  }
  // 2) Affordable fast-payback generator?
  for (const up of CONFIG.upgrades.filter((u) => u.kind === 'generator')) {
    const cost = upgradeCost(up);
    if (cost <= State.cash) {
      const perSec = up.rate * prodMultiplier() * (priceMap[up.yield_of] || BASE_OF(up.yield_of));
      if (perSec > 0) {
        const payback = cost / perSec;
        if (payback < 300) ideas.push({ score: 4000 / payback, text: `Buy ${up.name} (${money(cost)}) — it pays for itself in ${humanizeSecs(payback)}.`, action: () => { activateView('produce'); } });
      }
    }
  }
  // 3) Claimable mission?
  const cm = MISSIONS.filter((m) => { try { return missionClaimable(m); } catch (e) { return false; } });
  if (cm.length) ideas.push({ score: 9999, text: `Claim ${cm.length} completed mission${cm.length === 1 ? '' : 's'} for ${money(cm.reduce((s, m) => s + m.reward, 0))}.`, action: () => goToMission(cm[0].id) });
  // 4) Fulfillable contract?
  if (State.contract && (State.inventory[State.contract.cid] || 0) >= State.contract.qty) {
    ideas.push({ score: 8000, text: `Fulfill the Exchange Contract for ${money(State.contract.reward)}.`, action: () => activateView('quests') });
  }
  // 5) Prestige available?
  if (computeNetWorth() >= 1_000_000) ideas.push({ score: 7000, text: `You can prestige for ${prestigePointsFor(computeNetWorth())} Prestige Points — bank permanent perks.`, action: () => activateView('produce') });
  // 6) Idle cash sitting around?
  if (State.cash > 20000 && computeNetWorth() > 0 && State.cash / Math.max(1, computeNetWorth()) > 0.6) {
    ideas.push({ score: 50, text: `You're holding a lot of idle cash (${money(State.cash)}). Reinvest in generators or refiners to compound faster.`, action: () => activateView('produce') });
  }
  if (!ideas.length) {
    ideas.push({ score: 1, text: `Keep harvesting and building generators. Watch the market for commodities trading above normal, then sell.`, action: () => activateView('produce') });
  }
  ideas.sort((x, y) => y.score - x.score);
  return ideas[0];
}
function runAdvisor() {
  const advice = computeAdvice();
  const el = document.getElementById('advisor-text');
  if (el) el.textContent = advice.text;
  toast('💡 ' + advice.text, false, { actionLabel: 'Go →', duration: 6000, onClick: advice.action });
}

// v13: passive advisor refresh — silently keeps the advice current while
// the Auto view is open. No toast, no view jump.
function refreshAdvisorSilent() {
  if (!isActive('auto')) return;
  const el = document.getElementById('advisor-text');
  if (!el) return;
  try { el.textContent = computeAdvice().text; } catch (e) {}
}

function setupChangelog() {
  const btn = document.getElementById('changelog-btn');
  if (btn) btn.addEventListener('click', openChangelog);
  const x = document.getElementById('changelog-close');
  if (x) x.addEventListener('click', closeChangelog);
  const overlay = document.getElementById('changelog-modal');
  if (overlay) overlay.addEventListener('click', (e) => { if (e.target === overlay) closeChangelog(); });
  // completed-missions modal (v15.2)
  const cmX = document.getElementById('completed-close');
  if (cmX) cmX.addEventListener('click', () => { document.getElementById('completed-modal').hidden = true; });
  const cmOv = document.getElementById('completed-modal');
  if (cmOv) cmOv.addEventListener('click', (e) => { if (e.target === cmOv) cmOv.hidden = true; });
}

function setupAuth() {
  document.getElementById('auth-btn').addEventListener('click', () => {
    if (State.account && State.account.email) doSignOut();
    else openAuth('signin');
  });
  document.getElementById('auth-close').addEventListener('click', closeAuth);
  document.querySelectorAll('.auth-tab').forEach((t) => t.addEventListener('click', () => setAuthMode(t.dataset.mode)));
  document.getElementById('si-submit').addEventListener('click', doSignIn);
  document.getElementById('su-submit').addEventListener('click', doSignUp);
  document.getElementById('fg-submit').addEventListener('click', doForgot);
  document.getElementById('si-forgot').addEventListener('click', () => setAuthMode('forgot'));
  document.getElementById('fg-back').addEventListener('click', () => setAuthMode('signin'));
  document.getElementById('recovery-done').addEventListener('click', () => { document.getElementById('recovery-modal').hidden = true; });
  // submit on Enter within each pane
  ['si-pass', 'su-pass'].forEach((id) => document.getElementById(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') (id === 'si-pass' ? doSignIn() : doSignUp()); }));
  document.getElementById('fg-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') doForgot(); });
  renderAuthBtn();
  // v20.2: keep the account's cloud save fresh while signed in.
  if (State.account && State.account.email) setTimeout(function(){ cloudSave(); }, 4000);
  setInterval(function(){ if (State.account && State.account.email) cloudSave(); }, 60000);
}

// --- v15.3 setup wiring ---
function setupOptionsTicket() {
  CONFIG.options_ticks = 3;
  const com = document.getElementById('opt-com');
  if (com) com.addEventListener('change', renderOptionTicket);
  const prem = document.getElementById('opt-premium');
  if (prem) prem.addEventListener('input', renderOptionTicket);
  document.querySelectorAll('.opt-dir-btn').forEach((b) => b.addEventListener('click', () => { optDir = b.dataset.dir; renderOptionTicket(); }));
  document.querySelectorAll('[data-optprem]').forEach((b) => b.addEventListener('click', () => { document.getElementById('opt-premium').value = b.dataset.optprem; renderOptionTicket(); }));
}
function setupShop() {
  const cafe = document.getElementById('qr-cafe-btn');
  if (cafe) cafe.addEventListener('click', claimShopDaily);
  const jump = document.getElementById('shop-daily-jump');
  if (jump) jump.addEventListener('click', () => { activateView('quests'); });
  const tip = document.getElementById('shop-tipjar-btn');
  if (tip) tip.addEventListener('click', collectTipJar);
  // Live-refresh the shop view (campaign countdown, tip jar) each second
  // while the player is actually looking at the Shop tab.
  setInterval(() => {
    const v = document.getElementById('view-shop');
    if (v && v.classList.contains('active')) {
      renderShopCampaigns();
      renderShopTipJar();
    }
    // Café bonus countdown lives on the Quests tab now.
    const q = document.getElementById('view-quests');
    if (q && q.classList.contains('active')) renderDailyRewards();
  }, 1000);
}
function setupEventBanner() {
  const b = document.getElementById('eb-detail');
  if (b) b.addEventListener('click', () => activateView('quests'));
}
function setupPitRisk() {
  document.querySelectorAll('.pit-risk-btn').forEach((b) => b.addEventListener('click', () => {
    State.pitRisk = b.dataset.risk; save(); renderPit();
  }));
}
function setupFuturesWindow() {
  ['fut-com', 'fut-qty', 'fut-window'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', renderFuturesPreview);
    if (el) el.addEventListener('change', renderFuturesPreview);
  });
}

async function boot() {
  if (!localStorage.getItem('bse_entered')) { window.location.replace('/'); return; }
  load();
  try { CONFIG = await API.get('/api/config'); }
  catch (e) {
    document.body.innerHTML = '<div style="padding:40px;font-family:monospace;color:#e8a13c">Could not reach the server. Launch it with <b>python run.py</b> and open the printed address.</div>';
    return;
  }
  document.getElementById('tick-note').textContent = CONFIG.tick_seconds;
  for (const c of CONFIG.commodities) priceMap[c.id] = c.base_price;
  if (!CONFIG.commodities.find((c) => c.id === selectedCom)) selectedCom = CONFIG.commodities[0].id;

  applyOfflineIncome(); // NF3 — credit capped production accrued while away
  setupTabs(); setupMute(); setupHarvest(); setupAccount(); setupTraders(); setupSettings(); setupShortcuts(); setupAuth(); setupChangelog(); setupAutomation(); setupIntelPanel();
  renderSubtabs('market');
  renderUpgradeGroups(); renderRefinery();
  fillShortDropdown(); fillAlertDropdown(); fillRumorDropdown(); fillFuturesDropdown();
  renderAlerts(); renderAutoSells(); renderWallet(); updateTerminalUI(); renderPrestige(); renderAutoTraders();
  setupChartHover();
  setupNwChartHover();
  renderOnboard(); ensureContract(); updateQuestsBadge();
  computeNetWorth(); State._lastTier = playerTierIndex(State.netWorth || 0); loadDaily(); renderDaily(); renderDailyRewards(); renderTierStrip();

  document.getElementById('short-open').addEventListener('click', openShort);
  document.getElementById('alert-add').addEventListener('click', addAlert);
  document.getElementById('autosell-add').addEventListener('click', addAutoSell);
  document.getElementById('rumor-plant').addEventListener('click', plantRumor);
  document.getElementById('fut-open').addEventListener('click', openFuture);
  document.getElementById('chat-send').addEventListener('click', sendChat);
  document.getElementById('chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
  document.getElementById('prestige-btn').addEventListener('click', doPrestige);
  document.getElementById('algo-hire').addEventListener('click', hireAutoTrader);
  document.getElementById('onboard-x').addEventListener('click', () => { State.onboardingDone = true; save(); document.getElementById('onboard').hidden = true; });
  document.getElementById('claim-all').addEventListener('click', claimAllMissions);
  // v10 feature wiring
  document.getElementById('farm-buy').addEventListener('click', buyFarmPlot);
  document.getElementById('news-publish').addEventListener('click', publishHeadline);
  document.getElementById('pit-roll').addEventListener('click', pitRoll);
  document.getElementById('pit-half').addEventListener('click', () => { document.getElementById('pit-amount').value = Math.floor((State.inventory.beans || 0) / 2); });
  document.getElementById('pit-max').addEventListener('click', () => { document.getElementById('pit-amount').value = Math.floor(State.inventory.beans || 0); });
  document.getElementById('opt-open').addEventListener('click', buyOption);
  setupOptionsTicket(); setupShop(); setupEventBanner(); setupPitRisk(); setupFuturesWindow();
  document.getElementById('ta-toggle').addEventListener('click', () => {
    State.taOn = !State.taOn; save();
    document.getElementById('ta-toggle').textContent = 'TA: ' + (State.taOn ? 'on' : 'off');
    document.getElementById('ta-toggle').classList.toggle('on', State.taOn);
    renderBigChart();
  });
  document.getElementById('ta-toggle').textContent = 'TA: ' + (State.taOn ? 'on' : 'off');

  // If a key was saved previously, re-activate LLM chat silently on the server.
  if (State.apiKey) sendApiKey(State.apiKey, false);

  await sync();
  refreshMarket(); refreshLeaderboard(); refreshChat(); refreshShorts(); refreshFutures(); refreshReputation();
  refreshSeason(); rollBlackMarket(); fillOptionsDropdown(); renderFarm();
  refreshEvent();
  if (State.musicOn) Music.start();

  setInterval(save, 10_000);
  setInterval(sync, 4_000);

  // Auto-Click rule: an independent 50ms loop (20 clicks/sec) that harvests
  // beans regardless of which tab is active. We apply the harvest logic
  // directly — not a DOM .click() — so it never lags the UI and the audio
  // cue is throttled to ~5×/sec to stay pleasant.
  let _autoClickSfxAt = 0;
  setInterval(() => {
    const a = State.automation;
    if (!a || !a.on || !a.rules || !a.rules.autoClick) return;
    const gain = clickPower();
    State.inventory[MAIN_COMMODITY] = (State.inventory[MAIN_COMMODITY] || 0) + gain;
    State.stats.clicks = (State.stats.clicks || 0) + 1;
    const now = Date.now();
    if (now - _autoClickSfxAt > 200) { _autoClickSfxAt = now; sfx.harvest(); }
  }, 50);
  applyDayTrader(); // sets the market refresh interval (faster with Day Trader perk)
  setInterval(() => { if (isActive('chat')) refreshLeaderboard(); }, 6_000);
  setInterval(() => { if (isActive('chat')) refreshChat(); }, 4_000);
  setInterval(() => { if (isActive('portfolio') || isActive('market')) refreshShorts(); }, 5_000);
  setInterval(() => { if (isActive('portfolio')) refreshFutures(); }, 5_000);
  setInterval(() => { if (isActive('chat') || isActive('portfolio') || isActive('account')) refreshReputation(); }, 8_000);
  setInterval(tickContracts, 1_000);
  setInterval(() => { if (isActive('chat')) tickSeasonClock(); }, 1_000);
  // Auto-trader desks act every 7s — or every 3.5s with the Algo Co-Processor.
  (function scheduleAutoTrade() {
    setTimeout(() => { autoTradeTick(); scheduleAutoTrade(); }, hasUpgrade('coproc') ? 3500 : 7000);
  })();
  setInterval(() => { if (isActive('quests')) renderMissions(); renderOnboard(); updateQuestsBadge(); checkAchievements(); loadDaily(); if (isActive('quests')) renderDaily(); }, 2_000);
  // v10 periodic
  setInterval(refreshSeason, 10_000);
  setInterval(tickBlackMarket, 1_000);
  setInterval(settleOptions, 2_000);
  setInterval(() => { if (isActive('pit')) renderOptions(); }, 2_000);
  renderRealClock();
  setInterval(renderRealClock, 1_000);
  setInterval(() => { if (MARKET.season) renderSeason(); }, 1_000); // v14 live season countdown
  setInterval(automationTick, 3_000); // v12 automation engine
  setInterval(refreshAdvisorSilent, 30_000); // v13 passive smart advisor
  // v15.3: events
  setInterval(refreshEvent, 12_000);
  setInterval(() => { renderEventBanner(); }, 1_000); // smooth event countdown

  setInterval(() => { if (isActive('shop')) renderShop(); }, 2_000);

  requestAnimationFrame(gameLoop);

  // Autosave safety net: also persist right before the tab closes/navigates
  // away, and whenever it's hidden (covers mobile backgrounding), so reopening
  // the browser always restores the latest state — not just the last 10s tick.
  window.addEventListener('beforeunload', save);
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });
}
boot();
