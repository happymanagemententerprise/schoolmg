import { chromium } from 'playwright';
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });
for (const [w, h] of [[320, 700], [360, 740], [430, 932]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  const d = await page.evaluate(() => {
    const h1 = document.querySelector('.landing-hero h1');
    const cs = getComputedStyle(h1);
    const r = h1.getBoundingClientRect();
    const slip = document.querySelector('.landing-hero').getBoundingClientRect();
    const idx = document.querySelector('.landing-index').getBoundingClientRect();
    const btn = document.querySelector('.landing-masthead-link').getBoundingClientRect();
    return {
      h1: { w: r.width, h: r.height, fontSize: cs.fontSize, lineHeight: cs.lineHeight, lines: Math.round(r.height / parseFloat(cs.lineHeight)) },
      slip: { w: slip.width, h: slip.height },
      idx: { w: idx.width, h: idx.height },
      mastBtn: { w: btn.width, h: btn.height },
      xOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      table: (() => { const t = document.querySelector('.landing-table'); return t ? { w: t.getBoundingClientRect().width } : null; })(),
    };
  });
  console.log(w + 'x' + h, JSON.stringify(d));
  await page.close();
}
await browser.close();
