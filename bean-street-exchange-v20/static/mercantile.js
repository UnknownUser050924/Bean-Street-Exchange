/* ===== MERCANTILE v1.0 — Map trade-route idle sim ===== */
'use strict';

// ─── CONFIG ────────────────────────────────────────────────────────────────
const MERC_SAVE_KEY = 'mercantile_v1';
const TICK_MS = 1200; // base tick ms (before speed mult)

const PORTS = [
  { id:'haven',    name:'Haven',     x:180,  y:130, emoji:'⚓', specialty:'coffee',  exports:['coffee','spice'],   imports:['silk','timber'], basePop:40  },
  { id:'dusk',     name:'Duskport',  x:340,  y:200, emoji:'🌅', specialty:'timber',  exports:['timber','iron'],    imports:['spice','coffee'], basePop:35  },
  { id:'caldera',  name:'Caldera',   x:500,  y:100, emoji:'🌋', specialty:'iron',    exports:['iron','coal'],      imports:['silk','food'],   basePop:25  },
  { id:'merrow',   name:'Merrowgate',x:600,  y:260, emoji:'🌊', specialty:'silk',    exports:['silk','pearls'],    imports:['timber','iron'], basePop:50  },
  { id:'sundara',  name:'Sundara',   x:420,  y:340, emoji:'🏝️', specialty:'spice',  exports:['spice','food'],     imports:['coal','timber'], basePop:30  },
  { id:'ironbay',  name:'Ironbay',   x:240,  y:300, emoji:'⚙️', specialty:'coal',   exports:['coal','iron'],      imports:['food','silk'],   basePop:45  },
  { id:'amberfall',name:'Amberfall', x:690,  y:140, emoji:'🍂', specialty:'food',   exports:['food','coffee'],    imports:['coal','pearls'], basePop:28  },
  { id:'pearlhaven',name:'Pearlhaven',x:760, y:310, emoji:'🦪', specialty:'pearls', exports:['pearls','silk'],    imports:['coffee','iron'],basePop:20  },
];

const GOODS = {
  coffee:  { name:'Coffee',  emoji:'☕', basePrice:120 },
  spice:   { name:'Spice',   emoji:'🌶️', basePrice:200 },
  timber:  { name:'Timber',  emoji:'🪵', basePrice:80  },
  iron:    { name:'Iron',    emoji:'⚙️', basePrice:150 },
  silk:    { name:'Silk',    emoji:'🧵', basePrice:250 },
  coal:    { name:'Coal',    emoji:'🪨', basePrice:60  },
  food:    { name:'Food',    emoji:'🌾', basePrice:90  },
  pearls:  { name:'Pearls',  emoji:'🦪', basePrice:320 },
};

const UPGRADES = [
  { id:'fast_hull',  name:'Swift Hull',         emoji:'🚢', desc:'All agents travel 25% faster.',          cost:2000,  effect:'speed',    val:.25 },
  { id:'big_hold',   name:'Expanded Hold',      emoji:'📦', desc:'Agents carry 50% more cargo.',           cost:3500,  effect:'cargo',    val:.50 },
  { id:'trade_guild',name:'Trade Guild License',emoji:'📜', desc:'All trade profits +20%.',                cost:6000,  effect:'profit',   val:.20 },
  { id:'lighthouse', name:'Lighthouse Network', emoji:'🔦', desc:'Discover routes between any two ports.',  cost:10000, effect:'routes',   val:1   },
  { id:'navy',       name:'Private Navy',       emoji:'⚔️', desc:'Blocks piracy events.',                  cost:15000, effect:'piracy',   val:1   },
  { id:'bank',       name:'Merchant Bank',      emoji:'🏦', desc:'Earn 1% of gold per minute as interest.',cost:25000, effect:'interest', val:.01 },
];

const AGENT_NAMES = ['Aldric','Mira','Daven','Seraphine','Jorak','Lena','Torben','Yssra','Fenn','Callum'];
const AGENT_EMOJIS = ['🧑‍✈️','👩‍✈️','🧔','👩‍🦱','🧑‍🦰','👨‍🦳','🧑‍🦲','👩‍🦳','🧑','👩'];
const AGENT_COST = [0, 800, 2000, 4500, 9000, 18000]; // cost to hire nth agent (index = existing count)

const RANDOM_EVENTS = [
  { id:'storm',   msg:'⛈️ Storm disrupts trade at {port}! Route paused for 1 cycle.', effect:'pause',   weight:3 },
  { id:'bonanza', msg:'🎉 Demand spike at {port}! Next delivery +50% profit.',        effect:'bonanza', weight:4 },
  { id:'pirate',  msg:'🏴‍☠️ Pirates raided a shipment near {port}! Lost some cargo.', effect:'pirate',  weight:2 },
  { id:'festival',msg:'🎊 {port} festival — all imports +30% price this cycle.',      effect:'festival',weight:3 },
];

// ─── STATE ──────────────────────────────────────────────────────────────────
function defaultState() {
  return {
    gold: 500,
    totalEarned: 0,
    tick: 0,
    speed: 1,
    agents: [],      // { id, name, emoji, routeId, progress, state:'idle'|'en-route'|'returning', totalEarned }
    routes: [],      // { id, fromId, toId, goodId, profitPerTrip, tripTicks }
    upgrades: [],    // owned upgrade ids
    log: [],
    portPrices: {},  // { portId: { goodId: price } }
    activeEvents: [],// { portId, effect, cyclesLeft }
    discoveredRoutes: new Set(), // port-pair strings
    nextAgentId: 1,
    nextRouteId: 1,
  };
}

let S = defaultState();

// ─── SAVE / LOAD ─────────────────────────────────────────────────────────────
function save() {
  const data = JSON.parse(JSON.stringify(S));
  data.discoveredRoutes = [...S.discoveredRoutes];
  localStorage.setItem(MERC_SAVE_KEY, JSON.stringify(data));
}
function load() {
  try {
    const raw = localStorage.getItem(MERC_SAVE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    data.discoveredRoutes = new Set(data.discoveredRoutes || []);
    S = { ...defaultState(), ...data };
  } catch(e) { console.warn('Mercantile load err', e); }
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function portById(id) { return PORTS.find(p => p.id === id); }
function upgradeOwned(id) { return S.upgrades.includes(id); }
function hasEffect(eff) { return UPGRADES.filter(u => u.effect === eff && upgradeOwned(u.id)).reduce((s,u) => s+u.val, 0); }
function profitMult() { return 1 + hasEffect('profit'); }
function cargoMult()  { return 1 + hasEffect('cargo'); }
function speedMult()  { return 1 + hasEffect('speed'); }

function pairKey(a,b) { return [a,b].sort().join('|'); }
function isDiscovered(a,b) {
  if (upgradeOwned('lighthouse')) return true;
  if (a===b) return false;
  return S.discoveredRoutes.has(pairKey(a,b));
}

function calcProfit(fromId, toId, goodId) {
  const good = GOODS[goodId]; if (!good) return 0;
  const from = portById(fromId), to = portById(toId);
  if (!from || !to) return 0;
  const buyPrice  = (S.portPrices[fromId]?.[goodId] ?? good.basePrice);
  const sellPrice = (S.portPrices[toId]?.[goodId]   ?? good.basePrice);
  const exportBonus = from.exports.includes(goodId) ? 0.8 : 1.0;  // cheaper to buy at exporter
  const importBonus = to.imports.includes(goodId)   ? 1.3 : 1.0;  // pricier at importer
  const base = (sellPrice * importBonus - buyPrice * exportBonus) * cargoMult();
  return Math.max(5, Math.round(base * profitMult()));
}

function calcTripTicks(fromId, toId) {
  const from = portById(fromId), to = portById(toId);
  const dx = from.x - to.x, dy = from.y - to.y;
  const dist = Math.sqrt(dx*dx + dy*dy);
  const base = Math.max(3, Math.round(dist / 80));
  return Math.round(base / speedMult());
}

function money(n) {
  if (n >= 1e6) return `${(n/1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n/1e3).toFixed(1)}k`;
  return `${Math.round(n)}`;
}

function addLog(msg, type='info') {
  const tick = S.tick;
  const day = Math.floor(tick / 20) + 1;
  S.log.unshift({ msg, type, day });
  if (S.log.length > 80) S.log.length = 80;
}

function toast(msg) {
  const el = document.getElementById('merc-toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 3200);
}

// ─── PRICE INIT ────────────────────────────────────────────────────────────
function initPrices() {
  PORTS.forEach(p => {
    if (!S.portPrices[p.id]) S.portPrices[p.id] = {};
    Object.keys(GOODS).forEach(g => {
      if (!(g in S.portPrices[p.id])) {
        const base = GOODS[g].basePrice;
        S.portPrices[p.id][g] = Math.round(base * (0.85 + Math.random() * 0.3));
      }
    });
  });
}

// ─── TICK LOGIC ────────────────────────────────────────────────────────────
function tick() {
  S.tick++;

  // Fluctuate prices slightly
  if (S.tick % 5 === 0) {
    PORTS.forEach(p => {
      Object.keys(GOODS).forEach(g => {
        const base = GOODS[g].basePrice;
        let cur = S.portPrices[p.id][g];
        cur *= 0.97 + Math.random() * 0.06;
        cur = Math.round(Math.max(base * 0.5, Math.min(base * 2, cur)));
        S.portPrices[p.id][g] = cur;
      });
    });
  }

  // Interest from Merchant Bank upgrade
  if (upgradeOwned('bank')) {
    const interest = Math.round(S.gold * 0.01 / 50); // 1% per minute ~ per 50 ticks
    if (interest > 0) { S.gold += interest; S.totalEarned += interest; }
  }

  // Random event
  if (S.tick % 15 === 0 && Math.random() < 0.4) triggerEvent();

  // Decrement event cycles
  S.activeEvents = S.activeEvents.filter(ev => { ev.cyclesLeft--; return ev.cyclesLeft > 0; });

  // Move agents
  S.agents.forEach(agent => {
    if (!agent.routeId) return;
    const route = S.routes.find(r => r.id === agent.routeId);
    if (!route) { agent.routeId = null; agent.state = 'idle'; return; }

    const paused = S.activeEvents.find(ev => ev.portId === route.fromId && ev.effect === 'pause');
    if (paused) return;

    agent.progress = (agent.progress || 0) + 1;
    const tripTicks = calcTripTicks(route.fromId, route.toId);

    if (agent.state === 'en-route' && agent.progress >= tripTicks) {
      // Arrived at destination — earn profit
      let profit = route.profitPerTrip;

      // Bonanza event
      const bonanza = S.activeEvents.find(ev => ev.portId === route.toId && ev.effect === 'bonanza');
      if (bonanza) { profit = Math.round(profit * 1.5); bonanza.cyclesLeft = 0; }

      // Piracy (unless navy owned)
      if (!upgradeOwned('navy')) {
        const piracy = S.activeEvents.find(ev => ev.portId === route.toId && ev.effect === 'pirate');
        if (piracy) { profit = Math.round(profit * 0.4); piracy.cyclesLeft = 0; }
      }

      // Festival
      const fest = S.activeEvents.find(ev => ev.portId === route.toId && ev.effect === 'festival');
      if (fest) profit = Math.round(profit * 1.3);

      S.gold += profit;
      S.totalEarned += profit;
      agent.totalEarned = (agent.totalEarned || 0) + profit;
      addLog(`${agent.name} delivered ${GOODS[route.goodId]?.emoji||''} ${GOODS[route.goodId]?.name||route.goodId} → +${money(profit)}g`, 'profit');
      agent.state = 'returning';
      agent.progress = 0;

      // Recalculate route profit for next trip
      route.profitPerTrip = calcProfit(route.fromId, route.toId, route.goodId);

    } else if (agent.state === 'returning' && agent.progress >= tripTicks) {
      agent.state = 'en-route';
      agent.progress = 0;
    }
  });

  // Discover adjacent routes via proximity
  if (S.tick % 8 === 0) discoverNearbyRoutes();

  // Autosave every 30 ticks
  if (S.tick % 30 === 0) save();

  render();
}

function triggerEvent() {
  if (!upgradeOwned('navy') || Math.random() < .5) {
    const total = RANDOM_EVENTS.reduce((s,e) => s + e.weight, 0);
    let r = Math.random() * total;
    let ev = RANDOM_EVENTS[0];
    for (const e of RANDOM_EVENTS) { r -= e.weight; if (r <= 0) { ev = e; break; } }
    const port = PORTS[Math.floor(Math.random() * PORTS.length)];
    if (ev.effect === 'pirate' && upgradeOwned('navy')) return;
    S.activeEvents.push({ portId: port.id, effect: ev.effect, cyclesLeft: 3 });
    const msg = ev.msg.replace('{port}', port.name);
    addLog(msg, ev.effect === 'bonanza' || ev.effect === 'festival' ? 'event' : 'warn');
    toast(msg);
  }
}

function discoverNearbyRoutes() {
  // Auto-discover routes for ports that agents have visited
  const visitedPorts = new Set();
  S.routes.forEach(r => { visitedPorts.add(r.fromId); visitedPorts.add(r.toId); });
  // Also discover between ports close on map
  const portArr = [...visitedPorts];
  portArr.forEach(a => portArr.forEach(b => {
    if (a !== b) S.discoveredRoutes.add(pairKey(a,b));
  }));
}

// ─── TIMER ─────────────────────────────────────────────────────────────────
let _tickTimer = null;
function startTicker() {
  if (_tickTimer) clearInterval(_tickTimer);
  _tickTimer = setInterval(tick, Math.round(TICK_MS / S.speed));
}
function setSpeed(n) {
  S.speed = n;
  startTicker();
  document.querySelectorAll('.speed-btn').forEach(b => b.classList.toggle('active', +b.dataset.s === n));
}

// ─── RENDER ────────────────────────────────────────────────────────────────
let selectedPortId = null;
let activeTab = 'world';

function render() {
  renderTopBar();
  renderMap();
  renderSidePanel();
}

function renderTopBar() {
  const income = calcIncomePerMin();
  document.getElementById('tb-gold').textContent  = `${money(S.gold)}g`;
  document.getElementById('tb-total').textContent = `${money(S.totalEarned)}g`;
  document.getElementById('tb-income').textContent = `+${money(income)}/min`;
  document.getElementById('tb-day').textContent   = `Day ${Math.floor(S.tick/20)+1}`;
  document.getElementById('tb-agents').textContent = `${S.agents.length}`;
  document.getElementById('tb-routes').textContent = `${S.routes.length}`;
}

function calcIncomePerMin() {
  // rough: income per min = routes * profitPerTrip / tripTicks * (60000/TICK_MS)
  return S.routes.reduce((sum, r) => {
    const ticks = calcTripTicks(r.fromId, r.toId);
    return sum + (r.profitPerTrip / (ticks || 1)) * (60000 / TICK_MS / S.speed);
  }, 0);
}

// ─── MAP RENDER ─────────────────────────────────────────────────────────────
function renderMap() {
  const svg = document.getElementById('map-svg');
  if (!svg) return;

  // Clear dynamic elements (keep sea bg)
  svg.querySelectorAll('.dyn').forEach(el => el.remove());

  // Draw discovered routes
  S.discoveredRoutes.forEach(key => {
    const [a,b] = key.split('|');
    const pA = portById(a), pB = portById(b);
    if (!pA || !pB) return;
    const hasActive = S.routes.some(r => pairKey(r.fromId,r.toId) === key);
    const line = makeSVG('line');
    line.setAttribute('x1', pA.x); line.setAttribute('y1', pA.y);
    line.setAttribute('x2', pB.x); line.setAttribute('y2', pB.y);
    line.setAttribute('class', `route-line dyn ${hasActive ? 'active' : ''}`);
    svg.insertBefore(line, svg.firstChild.nextSibling);
  });

  // Draw port dots + labels
  PORTS.forEach(p => {
    const isSelected = p.id === selectedPortId;
    const hasEvent = S.activeEvents.find(ev => ev.portId === p.id);

    const circle = makeSVG('circle');
    circle.setAttribute('cx', p.x); circle.setAttribute('cy', p.y);
    circle.setAttribute('r', isSelected ? 9 : 7);
    circle.setAttribute('class', `port-dot dyn ${isSelected ? 'selected' : ''}`);
    circle.addEventListener('click', () => selectPort(p.id));
    svg.appendChild(circle);

    const label = makeSVG('text');
    label.setAttribute('x', p.x); label.setAttribute('y', p.y + 20);
    label.setAttribute('class', 'port-label dyn');
    label.textContent = (hasEvent ? '⚡' : '') + p.name;
    svg.appendChild(label);
  });

  // Draw agents as ships at their interpolated position
  S.agents.forEach(agent => {
    if (!agent.routeId) return;
    const route = S.routes.find(r => r.id === agent.routeId);
    if (!route) return;
    const from = portById(agent.state === 'en-route' ? route.fromId : route.toId);
    const to   = portById(agent.state === 'en-route' ? route.toId   : route.fromId);
    if (!from || !to) return;
    const tripTicks = calcTripTicks(route.fromId, route.toId);
    const t = Math.min(1, (agent.progress || 0) / (tripTicks || 1));
    const x = from.x + (to.x - from.x) * t;
    const y = from.y + (to.y - from.y) * t;

    const ship = makeSVG('text');
    ship.setAttribute('x', x); ship.setAttribute('y', y);
    ship.setAttribute('text-anchor', 'middle');
    ship.setAttribute('dominant-baseline', 'central');
    ship.setAttribute('class', 'dyn ship-glyph');
    ship.setAttribute('style', `font-size:14px;filter:drop-shadow(0 0 3px rgba(232,162,52,.7));`);
    ship.textContent = '⛵';
    svg.appendChild(ship);
  });
}

function makeSVG(tag) {
  return document.createElementNS('http://www.w3.org/2000/svg', tag);
}

function selectPort(id) {
  selectedPortId = selectedPortId === id ? null : id;
  if (selectedPortId) activeTab = 'world';
  render();
  if (selectedPortId) renderPortModal();
}

// ─── SIDE PANEL ─────────────────────────────────────────────────────────────
function renderSidePanel() {
  const body = document.getElementById('sp-body');
  if (!body) return;
  if (activeTab === 'world')    renderWorldTab(body);
  else if (activeTab === 'agents') renderAgentsTab(body);
  else if (activeTab === 'routes') renderRoutesTab(body);
  else if (activeTab === 'upgrades') renderUpgradesTab(body);
  else if (activeTab === 'log') renderLogTab(body);
}

function renderWorldTab(body) {
  if (selectedPortId) {
    const p = portById(selectedPortId);
    const evs = S.activeEvents.filter(e => e.portId === selectedPortId);
    body.innerHTML = `
      <div class="sp-sect">
        <div class="sp-sect-label">${p.emoji} ${p.name}</div>
        <div class="port-card selected">
          <div class="pc-name">${p.name}</div>
          <div class="pc-meta">Population: ~${p.basePop}k · Specialty: ${GOODS[p.specialty]?.name || p.specialty}</div>
          ${evs.length ? `<div style="color:var(--acc);font:700 11px var(--mono);margin-bottom:6px;">⚡ ${evs.map(e=>e.effect).join(', ')} active</div>` : ''}
          <div class="pc-goods">
            ${p.exports.map(g=>`<span class="good-chip export">↑ ${GOODS[g]?.emoji||''} ${GOODS[g]?.name||g}</span>`).join('')}
            ${p.imports.map(g=>`<span class="good-chip import">↓ ${GOODS[g]?.emoji||''} ${GOODS[g]?.name||g}</span>`).join('')}
          </div>
          <button class="pc-btn prim" onclick="openTradeModal('${p.id}')">📦 Set Up Trade Route</button>
          <button class="pc-btn sec" style="margin-left:8px;" onclick="selectedPortId=null;render()">✕ Deselect</button>
        </div>
      </div>
      <div class="sp-sect">
        <div class="sp-sect-label">Market prices at ${p.name}</div>
        <table class="trade-table">
          <tr><th>Good</th><th>Buy</th><th>Sell</th></tr>
          ${Object.keys(GOODS).map(g => {
            const price = S.portPrices[selectedPortId]?.[g] ?? GOODS[g].basePrice;
            const isExport = p.exports.includes(g);
            const isImport = p.imports.includes(g);
            return `<tr>
              <td>${GOODS[g].emoji} ${GOODS[g].name}</td>
              <td class="${isExport?'g-buy':''}">${money(Math.round(price * (isExport?0.8:1)))}g</td>
              <td class="${isImport?'g-sell':''}">${money(Math.round(price * (isImport?1.3:1)))}g</td>
            </tr>`;
          }).join('')}
        </table>
      </div>`;
  } else {
    body.innerHTML = `
      <div class="sp-sect">
        <div class="sp-sect-label">Ports (${PORTS.length})</div>
        ${PORTS.map(p => {
          const evs = S.activeEvents.filter(e=>e.portId===p.id);
          return `<div class="port-card" style="cursor:pointer" onclick="selectPort('${p.id}')">
            <div class="pc-name">${p.emoji} ${p.name} ${evs.length?'⚡':''}</div>
            <div class="pc-meta">Specialty: ${GOODS[p.specialty]?.name||p.specialty} · Pop ~${p.basePop}k</div>
            <div class="pc-goods">
              ${p.exports.slice(0,2).map(g=>`<span class="good-chip export">↑${GOODS[g]?.name||g}</span>`).join('')}
              ${p.imports.slice(0,2).map(g=>`<span class="good-chip import">↓${GOODS[g]?.name||g}</span>`).join('')}
            </div>
          </div>`;
        }).join('')}
      </div>`;
  }
}

function renderAgentsTab(body) {
  const nextCost = AGENT_COST[Math.min(S.agents.length, AGENT_COST.length-1)];
  const canAfford = S.gold >= nextCost;
  const atMax = S.agents.length >= AGENT_COST.length;

  let html = `<div class="sp-sect">
    <div class="sp-sect-label">Your Agents (${S.agents.length})</div>`;

  if (!atMax) {
    html += `<div style="margin-bottom:12px;">
      <button class="agent-hire-btn" ${canAfford?'':'disabled'} onclick="hireAgent()">
        Hire Agent · ${money(nextCost)}g
      </button>
      ${!canAfford?`<div style="font:400 10px var(--mono);color:var(--ink-d);margin-top:5px;">Need ${money(nextCost - S.gold)}g more</div>`:''}
    </div>`;
  }

  if (S.agents.length === 0) {
    html += `<div class="log-entry" style="color:var(--ink-d);padding:10px 0;">No agents yet. Hire your first to start earning!</div>`;
  }

  S.agents.forEach(agent => {
    const route = S.routes.find(r => r.id === agent.routeId);
    const statusHtml = agent.state === 'en-route'
      ? `<span class="en-route">⛵ En route → ${portById(route?.toId)?.name||'?'}</span>`
      : agent.state === 'returning'
      ? `<span class="en-route">↩️ Returning</span>`
      : `<span class="idle-s">✅ Idle</span>`;

    html += `<div class="agent-card">
      <div class="agent-icon">${agent.emoji}</div>
      <div class="agent-info">
        <div class="agent-name">${agent.name}</div>
        <div class="agent-status">${statusHtml} ${route ? `· ${portById(route.fromId)?.name}→${portById(route.toId)?.name}` : ''}</div>
      </div>
      <div class="agent-earn">+${money(agent.totalEarned||0)}g</div>
    </div>`;
  });

  html += `</div>`;
  body.innerHTML = html;
}

function renderRoutesTab(body) {
  let html = `<div class="sp-sect">
    <div class="sp-sect-label">Active Routes (${S.routes.length})</div>`;

  if (S.routes.length === 0) {
    html += `<div style="font:400 11px var(--mono);color:var(--ink-d);padding:10px 0;">
      No routes yet. Select a port on the map to set up a trade route.
    </div>`;
  }

  S.routes.forEach(route => {
    const from = portById(route.fromId), to = portById(route.toId);
    const good = GOODS[route.goodId];
    const agent = S.agents.find(a => a.routeId === route.id);
    const tripTicks = calcTripTicks(route.fromId, route.toId);
    const incomeMin = Math.round(route.profitPerTrip / tripTicks * (60000/TICK_MS/S.speed));

    html += `<div class="route-card">
      <div style="flex:1">
        <div class="route-ports">${from?.emoji||''} ${from?.name} → ${to?.emoji||''} ${to?.name}</div>
        <div class="route-detail">${good?.emoji||''} ${good?.name||route.goodId} · ${agent ? `${agent.emoji} ${agent.name}` : '⚠️ No agent'}</div>
        <div class="route-detail" style="margin-top:3px;">+${money(route.profitPerTrip)}g/trip · ~${money(incomeMin)}g/min</div>
      </div>
      <div class="route-profit">+${money(route.profitPerTrip)}g</div>
      <button class="route-del-btn" onclick="deleteRoute(${route.id})">✕</button>
    </div>`;
  });

  html += `</div>`;
  body.innerHTML = html;
}

function renderUpgradesTab(body) {
  let html = `<div class="sp-sect"><div class="sp-sect-label">Upgrades</div>`;
  UPGRADES.forEach(u => {
    const owned = upgradeOwned(u.id);
    const canAfford = S.gold >= u.cost;
    html += `<div class="upgrade-card ${owned?'owned':''}">
      <div class="upgrade-icon">${u.emoji}</div>
      <div class="upgrade-info">
        <div class="upgrade-name">${u.name}</div>
        <div class="upgrade-desc">${u.desc}</div>
        <div class="upgrade-cost">${owned ? '✅ Owned' : `${money(u.cost)}g`}</div>
      </div>
      ${!owned ? `<button class="upgrade-buy-btn" ${canAfford?'':'disabled'} onclick="buyUpgrade('${u.id}')">Buy</button>` : ''}
    </div>`;
  });
  html += `</div>`;
  body.innerHTML = html;
}

function renderLogTab(body) {
  if (S.log.length === 0) {
    body.innerHTML = `<div style="font:400 11px var(--mono);color:var(--ink-d);padding:10px 0;">No events yet.</div>`;
    return;
  }
  body.innerHTML = S.log.map(e => `
    <div class="log-entry ${e.type||''}">
      <span class="le-time">Day ${e.day||1}</span>
      <span class="le-msg">${e.msg}</span>
    </div>`).join('');
}

// ─── ACTIONS ────────────────────────────────────────────────────────────────
function hireAgent() {
  const cost = AGENT_COST[Math.min(S.agents.length, AGENT_COST.length-1)];
  if (S.gold < cost || S.agents.length >= AGENT_COST.length) return;
  S.gold -= cost;
  const i = S.agents.length % AGENT_NAMES.length;
  const agent = {
    id: S.nextAgentId++,
    name: AGENT_NAMES[i],
    emoji: AGENT_EMOJIS[i],
    routeId: null,
    progress: 0,
    state: 'idle',
    totalEarned: 0,
  };
  S.agents.push(agent);
  addLog(`Hired agent ${agent.name} for ${money(cost)}g.`, 'event');
  // Auto-assign to first unassigned route
  const unassigned = S.routes.find(r => !S.agents.some(a => a.routeId === r.id && a.id !== agent.id));
  if (unassigned) { agent.routeId = unassigned.id; agent.state = 'en-route'; agent.progress = 0; }
  save(); render();
}

function deleteRoute(id) {
  // Remove agents from this route
  S.agents.forEach(a => { if (a.routeId === id) { a.routeId = null; a.state = 'idle'; a.progress = 0; } });
  S.routes = S.routes.filter(r => r.id !== id);
  save(); render();
}

function buyUpgrade(id) {
  const u = UPGRADES.find(up => up.id === id);
  if (!u || upgradeOwned(id) || S.gold < u.cost) return;
  S.gold -= u.cost;
  S.upgrades.push(id);
  addLog(`Purchased upgrade: ${u.name}`, 'event');
  toast(`✅ ${u.name} purchased!`);
  save(); render();
}

function createRoute(fromId, toId, goodId) {
  if (fromId === toId) return;
  S.discoveredRoutes.add(pairKey(fromId, toId));
  const profit = calcProfit(fromId, toId, goodId);
  const route = {
    id: S.nextRouteId++,
    fromId, toId, goodId,
    profitPerTrip: profit,
  };
  S.routes.push(route);
  // Assign first idle agent
  const idle = S.agents.find(a => !a.routeId || a.state === 'idle');
  if (idle) { idle.routeId = route.id; idle.state = 'en-route'; idle.progress = 0; }
  addLog(`New route: ${portById(fromId)?.name} → ${portById(toId)?.name} (${GOODS[goodId]?.name}), est. +${money(profit)}g/trip`, 'event');
  closeModal();
  save(); render();
}

// ─── TRADE MODAL ─────────────────────────────────────────────────────────────
function openTradeModal(fromId) {
  const from = portById(fromId);
  if (!from) return;

  const overlay = document.getElementById('trade-overlay');
  const modal   = document.getElementById('trade-modal');

  const availableDests = PORTS.filter(p => p.id !== fromId);

  modal.innerHTML = `
    <button class="merc-close" onclick="closeModal()">✕</button>
    <h2>📦 Trade Route from ${from.emoji} ${from.name}</h2>
    <div class="route-picker">
      <div class="rp-label">Destination Port</div>
      <select class="rp-select" id="modal-dest">
        ${availableDests.map(p => `<option value="${p.id}">${p.emoji} ${p.name}</option>`).join('')}
      </select>
    </div>
    <div class="route-picker" style="margin-top:10px;">
      <div class="rp-label">Goods to Transport</div>
      <select class="rp-select" id="modal-good">
        ${Object.keys(GOODS).map(g => {
          const isExport = from.exports.includes(g);
          return `<option value="${g}" ${isExport?'selected':''}>${GOODS[g].emoji} ${GOODS[g].name} ${isExport?'(local export)':''}</option>`;
        }).join('')}
      </select>
    </div>
    <div id="modal-profit-preview" style="margin-top:12px;font:700 12px var(--mono);color:var(--green);"></div>
    <button class="merc-confirm-btn" id="modal-confirm-btn" onclick="confirmRoute('${fromId}')">
      Establish Route →
    </button>`;

  // Preview profit on change
  function updatePreview() {
    const toId  = document.getElementById('modal-dest').value;
    const goodId = document.getElementById('modal-good').value;
    const profit = calcProfit(fromId, toId, goodId);
    const ticks  = calcTripTicks(fromId, toId);
    const to     = portById(toId);
    document.getElementById('modal-profit-preview').textContent =
      `Est. +${money(profit)}g/trip · ${ticks} ticks travel · Dest: ${to?.name}`;
  }
  setTimeout(() => {
    document.getElementById('modal-dest')?.addEventListener('change', updatePreview);
    document.getElementById('modal-good')?.addEventListener('change', updatePreview);
    updatePreview();
  }, 0);

  overlay.classList.add('show');
}

function confirmRoute(fromId) {
  const toId   = document.getElementById('modal-dest')?.value;
  const goodId = document.getElementById('modal-good')?.value;
  if (!toId || !goodId) return;
  createRoute(fromId, toId, goodId);
}

function closeModal() {
  document.getElementById('trade-overlay')?.classList.remove('show');
}

// ─── TAB SWITCHING ───────────────────────────────────────────────────────────
function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.sp-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  render();
}

// ─── INIT ───────────────────────────────────────────────────────────────────
function init() {
  load();
  initPrices();

  // Speed buttons
  document.querySelectorAll('.speed-btn').forEach(b => {
    b.addEventListener('click', () => setSpeed(+b.dataset.s));
  });
  document.querySelectorAll('.sp-tab').forEach(t => {
    t.addEventListener('click', () => switchTab(t.dataset.tab));
  });

  // Mark active speed
  document.querySelectorAll('.speed-btn').forEach(b => b.classList.toggle('active', +b.dataset.s === S.speed));
  document.querySelectorAll('.sp-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === activeTab));

  // Initial route discovery for existing routes
  discoverNearbyRoutes();

  addLog('Welcome to Mercantile! Select a port to establish your first trade route.', 'event');
  render();
  startTicker();
}

document.addEventListener('DOMContentLoaded', init);
