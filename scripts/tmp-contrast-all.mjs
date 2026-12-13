import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });
for (const [w, h] of [[1440, 900], [390, 844], [320, 700]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  const bad = await page.evaluate(() => {
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x.trim())); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
    const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
    const cr = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) });
    const bgOf = (el) => { let n = el; while (n && n !== document.documentElement) { const bg = getComputedStyle(n).backgroundColor; if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return parse(bg); n = n.parentElement; } return parse(getComputedStyle(document.body).backgroundColor); };
    const landing = document.getElementById('landing-screen');
    const rows = [];
    const walker = document.createTreeWalker(landing, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const p = node.parentElement; const t = node.textContent.trim();
      if (!p || !t) continue;
      const cs = getComputedStyle(p);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
      if (p.closest('.sr-only, [aria-hidden="true"]')) continue;
      const fg0 = parse(cs.color); const bg0 = bgOf(p);
      if (!fg0 || !bg0) continue;
      const fg = blend(fg0, bg0);
      const size = parseFloat(cs.fontSize); const weight = parseInt(cs.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const ratio = cr(fg, bg0);
      if (ratio < (large ? 3 : 4.5)) rows.push({ text: t.slice(0, 40), color: cs.color, bg: `rgba(${Math.round(bg0.r)},${Math.round(bg0.g)},${Math.round(bg0.b)},1)`, size, weight, ratio: Math.round(ratio * 100) / 100 });
    }
    return rows;
  });
  console.log(w + 'x' + h, bad.length ? JSON.stringify(bad, null, 2) : 'all text passes AA');
  await page.close();
}
await browser.close();
