/* Tap-the-board dartboard renderer for the mockups.
   Rings are widened for thumbs (not to scale): a real treble ring is ~5% of the radius, too thin to tap. */
(function () {
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const R = { bi: 7, bo: 14, si: 40, t: 52, so: 72, d: 84, n: 100 };
  const pt = (r, a) => { const t = (a * Math.PI) / 180; return [+(r * Math.cos(t)).toFixed(2), +(r * Math.sin(t)).toFixed(2)]; };
  const sector = (r1, r2, a0, a1) => {
    const [x0, y0] = pt(r2, a0), [x1, y1] = pt(r2, a1), [x2, y2] = pt(r1, a1), [x3, y3] = pt(r1, a0);
    return `M${x0} ${y0}A${r2} ${r2} 0 0 1 ${x1} ${y1}L${x2} ${y2}A${r1} ${r1} 0 0 0 ${x3} ${y3}Z`;
  };
  window.knurlBoard = function (el, opts = {}) {
    const hit = opts.hit || [];
    const marks = opts.marks || [];
    const centres = {};
    let s = '';
    ORDER.forEach((n, i) => {
      const a0 = -90 + i * 18 - 9, a1 = a0 + 18, alt = i % 2 ? 'b' : 'a';
      [['S' + n + 'i', R.bo, R.si, 's'], ['T' + n, R.si, R.t, 'r'], ['S' + n + 'o', R.t, R.so, 's'], ['D' + n, R.so, R.d, 'r']]
        .forEach(([id, r1, r2, k]) => {
          const on = hit.includes(id) ? ' hit' : '';
          s += `<path class="seg ${k}-${alt}${on}" data-seg="${id}" d="${sector(r1, r2, a0, a1)}"/>`;
          centres[id] = pt((r1 + r2) / 2, a0 + 9);
        });
      const [tx, ty] = pt((R.d + R.n) / 2 + 0.5, a0 + 9);
      s += `<text class="num${hit.some(h => h.replace(/[STDio]/g, '') === String(n)) ? ' on' : ''}" x="${tx}" y="${ty}">${n}</text>`;
    });
    s += `<circle class="seg bo${hit.includes('SB') ? ' hit' : ''}" r="${R.bo}"/><circle class="seg bi${hit.includes('DB') ? ' hit' : ''}" r="${R.bi}"/>`;
    centres.SB = [0, -(R.bi + R.bo) / 2]; centres.DB = [0, 0];
    marks.forEach(m => { const [x, y] = centres[m.seg]; s += `<g class="mark"><circle cx="${x}" cy="${y}" r="5.2"/><text x="${x}" y="${y}">${m.n}</text></g>`; });
    el.setAttribute('viewBox', '-100 -100 200 200');
    el.setAttribute('role', 'img');
    el.innerHTML = s;
  };
})();
