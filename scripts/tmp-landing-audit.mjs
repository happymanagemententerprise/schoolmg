import { chromium } from 'playwright';

const URL = 'http://localhost:5173/';
const viewports = [
  { w: 1440, h: 900 },
  { w: 1280, h: 800 },
  { w: 1024, h: 768 },
  { w: 900, h: 900 },
  { w: 768, h: 1024 },
  { w: 390, h: 844 },
];

const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });
const results = {};

for (const vp of viewports) {
  const page = await browser.newPage({ viewport: { width: vp.w, height: vp.h } });
  const consoleErrors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);

  const data = await page.evaluate(() => {
    const px = (n) => Math.round(n * 10) / 10;
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: px(r.x + window.scrollX), y: px(r.y + window.scrollY), w: px(r.width), h: px(r.height) };
    };
    const bgOf = (el) => {
      let n = el;
      while (n && n !== document.documentElement) {
        const bg = getComputedStyle(n).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
        n = n.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    const parse = (c) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(',').map((x) => parseFloat(x.trim()));
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    const lum = (c) => {
      const f = (v) => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const contrast = (fg, bg) => {
      const a = lum(fg);
      const b = lum(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const blend = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });

    const landing = document.getElementById('landing-screen');
    const slips = [...landing.querySelectorAll('.landing-slip')].map((el) => ({
      cls: el.className,
      heading: el.querySelector('h1,h2')?.textContent?.trim().replace(/\s+/g, ' '),
      ...rect(el),
    }));

    const text = [];
    const walker = document.createTreeWalker(landing, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent) continue;
      const t = node.textContent.trim();
      if (!t) continue;
      const cs = getComputedStyle(parent);
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
      if (parent.closest('[aria-hidden="true"]')) continue;
      const r = parent.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom < window.scrollY || r.top > window.scrollY + window.innerHeight) continue;
      const fg0 = parse(cs.color);
      const bg0 = parse(bgOf(parent));
      if (!fg0 || !bg0) continue;
      const fg = blend(fg0, bg0);
      const size = parseFloat(cs.fontSize);
      const weight = parseInt(cs.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const ratio = contrast(fg, bg0);
      text.push({
        text: t.slice(0, 60),
        color: cs.color,
        bg: cs.backgroundColor,
        effectiveBg: bgOf(parent),
        size,
        weight,
        ratio: Math.round(ratio * 100) / 100,
        need: large ? 3 : 4.5,
        pass: ratio >= (large ? 3 : 4.5),
      });
    }

    const controls = [...landing.querySelectorAll('a,button')].map((el) => ({
      tag: el.tagName,
      text: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 50),
      aria: el.getAttribute('aria-label'),
      ...rect(el),
    }));

    const xOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const heroRect = landing.querySelector('.landing-hero').getBoundingClientRect();
    const idxRect = landing.querySelector('.landing-index').getBoundingClientRect();
    const nextRow = landing.querySelector('.landing-row:nth-of-type(2)')?.getBoundingClientRect();
    const masthead = landing.querySelector('.landing-masthead').getBoundingClientRect();

    return {
      docHeight: document.documentElement.scrollHeight,
      xOverflow,
      masthead: { y: px(masthead.y + window.scrollY), h: px(masthead.height) },
      slips,
      fold: { heroBottom: px(heroRect.bottom), indexBottom: px(idxRect.bottom), nextRowTop: nextRow ? px(nextRow.top) : null },
      lowContrast: text.filter((t) => !t.pass),
      textCount: text.length,
      controls,
      hidden: [...landing.querySelectorAll('[hidden]')].length,
    };
  });

  results[`${vp.w}x${vp.h}`] = { ...data, consoleErrors };
  await page.close();
}

await browser.close();
console.log(JSON.stringify(results, null, 2));
