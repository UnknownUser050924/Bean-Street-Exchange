// Bean Street Exchange — landing page extras (ticker). Nav/footer/auth live in site.js.
(function () {
  const TICK = [
    ['RAW BEANS', '$1.04', 'up', '+4.2%'], ['ROASTED', '$6.11', 'up', '+1.8%'],
    ['MILK', '$2.48', 'dn', '-0.6%'], ['LATTE', '$244', 'up', '+6.1%'],
    ['COLD BREW', '$78.10', 'dn', '-2.3%'], ['ESPRESSO', '$141.30', 'up', '+0.9%'],
    ['GROUND', '$22.70', 'up', '+3.0%'], ['CARAMEL', '$10.88', 'dn', '-1.1%'],
    ['NITROGEN', '$12.30', 'up', '+2.4%'], ['SIGNATURE', '$1,522', 'up', '+8.7%'],
  ];
  const tk = document.getElementById('lp-ticker');
  if (tk) {
    const one = TICK.map(([n, p, d, c]) =>
      `<span class="lp-ti"><b>${n}</b> ${p} <span class="${d}">${c}</span></span>`).join('');
    tk.innerHTML = one + one;
  }
})();
