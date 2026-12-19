/* Board renderer for the mockups. Mirrors <Board> in @knurl/ui: same display radii, same data-segment ids. */
(function () {
  const NUMBERS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  // Real radii (mm, from @knurl/rules BOARD) and the widened radii they are drawn at.
  const REAL = [0, 6.35, 15.9, 97.4, 107.4, 160, 170];
  const SHOW = [0, 10, 26, 82, 106, 144, 170];
  const NUMBER_RING = 186;
  const polar = (deg, r) => { const a = (deg * Math.PI) / 180; return [r * Math.sin(a), -r * Math.cos(a)]; };
  const f = (n) => n.toFixed(2);
  const sector = (r1, r2, d0, d1) => {
    const [x0, y0] = polar(d0, r2), [x1, y1] = polar(d1, r2), [x2, y2] = polar(d1, r1), [x3, y3] = polar(d0, r1);
    return `M${f(x0)} ${f(y0)}A${r2} ${r2} 0 0 1 ${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}A${r1} ${r1} 0 0 0 ${f(x3)} ${f(y3)}Z`;
  };
  const warp = (r, from, to) => {
    for (let i = 1; i < from.length; i++) if (r <= from[i]) return to[i - 1] + ((r - from[i - 1]) / (from[i] - from[i - 1])) * (to[i] - to[i - 1]);
    return to[to.length - 1] + (r - from[from.length - 1]);
  };
  const toDisplay = (x, y) => { const r = Math.hypot(x, y); if (!r) return [0, 0]; const k = warp(r, REAL, SHOW) / r; return [x * k, y * k]; };
  function centre(seg) {
    if (seg === 'DB') return [0, 0];
    if (seg === 'SB') return polar(0, (SHOW[1] + SHOW[2]) / 2);
    const n = Number(seg.slice(1)), deg = NUMBERS.indexOf(n) * 18;
    const r = seg[0] === 'D' ? (SHOW[5] + SHOW[6]) / 2 : seg[0] === 'T' ? (SHOW[3] + SHOW[4]) / 2 : (SHOW[4] + SHOW[5]) / 2;
    return polar(deg, r);
  }
  window.knurlBoard = function (el, o = {}) {
    const hit = o.hit || [], marks = o.marks || [], heat = o.heat || [];
    let s = '';
    NUMBERS.forEach((n, i) => {
      const d0 = i * 18 - 9, d1 = d0 + 18, even = i % 2 === 0;
      const single = even ? 'is-black' : 'is-cream', ring = even ? 'is-red' : 'is-green';
      [['S' + n, SHOW[2], SHOW[3], single], ['T' + n, SHOW[3], SHOW[4], ring], ['S' + n, SHOW[4], SHOW[5], single], ['D' + n, SHOW[5], SHOW[6], ring]]
        .forEach(([id, r1, r2, c]) => { s += `<path data-segment="${id}" class="${c}${hit.includes(id) ? ' is-hit' : ''}" d="${sector(r1, r2, d0, d1)}"/>`; });
      if (o.numbers !== false) { const [x, y] = polar(i * 18, NUMBER_RING); s += `<text class="k-board__num${hit.some((h) => h.slice(1) === String(n)) ? ' is-on' : ''}" x="${f(x)}" y="${f(y)}">${n}</text>`; }
    });
    s += `<circle data-segment="SB" class="is-green${hit.includes('SB') ? ' is-hit' : ''}" r="${SHOW[2]}"/><circle data-segment="DB" class="is-red${hit.includes('DB') ? ' is-hit' : ''}" r="${SHOW[1]}"/>`;
    if (heat.length) s += '<g class="k-board__heat">' + heat.map(([x, y]) => { const [a, b] = toDisplay(x, y); return `<circle cx="${f(a)}" cy="${f(b)}" r="5"/>`; }).join('') + '</g>';
    marks.forEach((m) => { const [x, y] = centre(m.seg); s += `<g class="k-board__mark"><circle cx="${f(x)}" cy="${f(y)}" r="10"/><text x="${f(x)}" y="${f(y)}">${m.n}</text></g>`; });
    el.setAttribute('viewBox', o.numbers === false ? '-172 -172 344 344' : '-200 -200 400 400');
    el.classList.add('k-board');
    el.innerHTML = s;
  };
})();
