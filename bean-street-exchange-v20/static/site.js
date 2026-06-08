// Bean Street Exchange — shared site chrome (nav + footer + entry modal/auth)
// Injected on every marketing page so Play / Sign in / Guest work everywhere.
(function () {
  const SAVE_KEY = 'bse_save_v6';
  const ENTRY_KEY = 'bse_entered';
  const PAGES = [
    { href: '/how-to-play', label: 'How to Play' },
    { href: '/features', label: 'Features' },
    { href: '/traders', label: 'Meet the Traders' },
    { href: '/about', label: 'About' },
    { href: '/faq', label: 'FAQ' },
    { href: '/changelog', label: 'Changelog' },
    { href: '/games', label: 'Games ↗' },
  ];
  const here = location.pathname.replace(/\/$/, '') || '/';

  // ---------- NAV ----------
  const navMount = document.getElementById('site-nav');
  if (navMount) {
    const links = PAGES.map((p) =>
      `<a href="${p.href}" class="${here === p.href ? 'active' : ''}">${p.label}</a>`).join('');
    navMount.outerHTML = `
      <header class="lp-nav" id="lp-nav">
        <a class="lp-logo" href="/">
          <span class="lp-logo-mark">☕</span>
          <span class="lp-logo-text">Bean Street <b>Exchange</b></span>
        </a>
        <nav class="lp-links">${links}</nav>
        <div class="lp-nav-cta">
          <button class="lp-btn ghost" data-enter="signin">Sign in</button>
          <button class="lp-btn" data-enter="signup">Play free</button>
        </div>
      </header>`;
  }

  // ---------- FOOTER ----------
  const footMount = document.getElementById('site-footer');
  if (footMount) {
    const cols = PAGES.map((p) => `<a href="${p.href}">${p.label}</a>`).join('');
    footMount.outerHTML = `
      <footer class="lp-footer">
        <div class="lp-foot-logo"><span>☕</span> Bean Street <b>Exchange</b></div>
        <nav class="lp-foot-links" style="display:flex;flex-wrap:wrap;gap:8px 18px;font:600 12.5px var(--mono);color:var(--ink-dim);">
          <a href="/">Home</a>${cols}
        </nav>
        <div class="lp-foot-note">A live coffee-commodities trading game · Made with espresso.</div>
      </footer>`;
    // hover color for footer links
    document.querySelectorAll('.lp-foot-links a').forEach((a) => {
      a.addEventListener('mouseenter', () => a.style.color = 'var(--accent)');
      a.addEventListener('mouseleave', () => a.style.color = 'var(--ink-dim)');
    });
  }

  // ---------- nav scroll state ----------
  const nav = document.getElementById('lp-nav');
  const onScroll = () => { if (nav) nav.classList.toggle('scrolled', window.scrollY > 12); };
  window.addEventListener('scroll', onScroll); onScroll();

  // ---------- ENTRY MODAL (injected once) ----------
  if (!document.getElementById('entry-modal')) {
    const modalHtml = `
      <div class="lp-modal-overlay" id="entry-modal" hidden>
        <div class="lp-modal">
          <button class="lp-modal-x" id="entry-close" title="Close">✕</button>
          <div class="lp-modal-mark">☕</div>
          <h3 id="entry-title">Welcome to Bean Street</h3>
          <p class="lp-modal-sub">Sign in, create an account, or jump in as a guest.</p>
          <div class="lp-tabs">
            <button class="lp-tab active" data-tab="signin">Sign in</button>
            <button class="lp-tab" data-tab="signup">Sign up</button>
          </div>
          <form class="lp-form" id="form-signin">
            <input type="email" id="li-email" placeholder="Email" autocomplete="email" />
            <input type="password" id="li-pass" placeholder="Password" autocomplete="current-password" />
            <div class="lp-msg" id="li-msg"></div>
            <button type="submit" class="lp-btn full">Sign in &amp; play</button>
          </form>
          <form class="lp-form" id="form-signup" hidden>
            <input type="email" id="lu-email" placeholder="Email" autocomplete="email" />
            <input type="password" id="lu-pass" placeholder="Choose a password" autocomplete="new-password" />
            <div class="lp-msg" id="lu-msg"></div>
            <button type="submit" class="lp-btn full">Create account &amp; play</button>
          </form>
          <div class="lp-or"><span>or</span></div>
          <button class="lp-btn full ghost" id="guest-go">Continue as guest →</button>
        </div>
      </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
  }

  const modal = document.getElementById('entry-modal');
  const setTab = (tab) => {
    document.querySelectorAll('.lp-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    document.getElementById('form-signin').hidden = tab !== 'signin';
    document.getElementById('form-signup').hidden = tab !== 'signup';
  };
  const openModal = (tab) => {
    modal.hidden = false;
    setTab(tab === 'signup' ? 'signup' : 'signin');
    const inp = document.getElementById(tab === 'signup' ? 'lu-email' : 'li-email');
    setTimeout(() => inp && inp.focus(), 60);
  };
  const closeModal = () => { modal.hidden = true; };
  document.querySelectorAll('.lp-tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
  document.getElementById('entry-close').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

  document.querySelectorAll('[data-enter]').forEach((b) => b.addEventListener('click', () => {
    const mode = b.dataset.enter;
    if (mode === 'guest') return enterGame('guest');
    openModal(mode);
  }));
  document.getElementById('guest-go').addEventListener('click', () => enterGame('guest'));

  function mergeIntoSave(patch) {
    let obj = {};
    try { obj = JSON.parse(localStorage.getItem(SAVE_KEY) || '{}'); } catch (e) {}
    Object.assign(obj, patch);
    localStorage.setItem(SAVE_KEY, JSON.stringify(obj));
  }
  function enterGame(mode) {
    localStorage.setItem(ENTRY_KEY, mode || 'guest');
    window.location.href = '/play';
  }
  async function api(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw data;
    return data;
  }
  function rememberAccount(r, fallbackPid) {
    try {
      const accs = JSON.parse(localStorage.getItem('bse_accounts') || '[]').filter((a) => a.email !== r.email);
      accs.push({ email: r.email, token: r.token, player_id: r.player_id || fallbackPid });
      localStorage.setItem('bse_accounts', JSON.stringify(accs));
    } catch (e) {}
  }

  document.getElementById('form-signin').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('li-email').value.trim();
    const pass = document.getElementById('li-pass').value;
    const msg = document.getElementById('li-msg');
    if (!email || !pass) { msg.className = 'lp-msg err'; msg.textContent = 'Enter your email and password.'; return; }
    msg.className = 'lp-msg'; msg.textContent = 'Signing in…';
    try {
      const r = await api('/api/auth/signin', { email, password: pass });
      const patch = { account: { email: r.email, token: r.token } };
      if (r.player_id) patch.playerId = r.player_id;
      mergeIntoSave(patch); rememberAccount(r);
      msg.className = 'lp-msg ok'; msg.textContent = 'Welcome back! Loading…';
      enterGame('account');
    } catch (err) { msg.className = 'lp-msg err'; msg.textContent = err.error || 'Sign in failed.'; }
  });

  document.getElementById('form-signup').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('lu-email').value.trim();
    const pass = document.getElementById('lu-pass').value;
    const msg = document.getElementById('lu-msg');
    if (!email || pass.length < 6) { msg.className = 'lp-msg err'; msg.textContent = 'Use a valid email and a password (6+ chars).'; return; }
    msg.className = 'lp-msg'; msg.textContent = 'Creating your account…';
    let pid = null;
    try { pid = (JSON.parse(localStorage.getItem(SAVE_KEY) || '{}')).playerId || null; } catch (e) {}
    try {
      const r = await api('/api/auth/signup', { email, password: pass, player_id: pid || undefined });
      const patch = { account: { email: r.email, token: r.token } };
      if (r.player_id) patch.playerId = r.player_id;
      mergeIntoSave(patch); rememberAccount(r, pid);
      if (r.recovery_code) { try { sessionStorage.setItem('bse_recovery', r.recovery_code); } catch (e) {} }
      msg.className = 'lp-msg ok'; msg.textContent = 'Account created! Loading…';
      enterGame('account');
    } catch (err) { msg.className = 'lp-msg err'; msg.textContent = err.error || 'Sign up failed.'; }
  });
})();
