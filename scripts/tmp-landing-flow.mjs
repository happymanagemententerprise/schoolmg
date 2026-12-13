import { chromium } from 'playwright';

const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);

const out = {};

out.initial = await page.evaluate(() => {
  const vis = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  };
  return {
    landing: vis('#landing-screen'), login: vis('#login-screen'), app: vis('#app-shell'),
    scrollY: window.scrollY,
    active: document.activeElement?.id || document.activeElement?.tagName,
    title: document.title,
  };
});

// Skip link
await page.keyboard.press('Tab');
out.firstTab = await page.evaluate(() => ({
  text: document.activeElement?.textContent?.trim(),
  rect: (() => { const r = document.activeElement.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })(),
}));

// Sign in path
await page.locator('.landing-hero [data-landing-signin]').click();
out.afterSignIn = await page.evaluate(() => ({
  landing: !document.getElementById('landing-screen').hidden,
  login: !document.getElementById('login-screen').hidden,
  scrollY: window.scrollY,
  active: document.activeElement?.id,
}));

// Back
await page.locator('#login-back').click();
out.afterBack = await page.evaluate(() => ({
  landing: !document.getElementById('landing-screen').hidden,
  login: !document.getElementById('login-screen').hidden,
  scrollY: window.scrollY,
  activeText: document.activeElement?.textContent?.trim(),
}));

// Demo path
await page.locator('.landing-hero [data-landing-demo]').click();
out.afterDemo = await page.evaluate(() => ({
  landing: !document.getElementById('landing-screen').hidden,
  login: !document.getElementById('login-screen').hidden,
  scrollY: window.scrollY,
  active: document.activeElement?.className,
  demoSectionTop: document.querySelector('.demo-section').getBoundingClientRect().top,
}));

// Mobile report card computed rendering
const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
await mobile.goto('http://localhost:5173/', { waitUntil: 'networkidle' });
await mobile.evaluate(() => document.fonts.ready);
out.mobileReport = await mobile.evaluate(() => {
  const rows = [...document.querySelectorAll('.landing-table tbody tr')].slice(0, 2);
  return rows.map((tr) => ({
    text: tr.innerText.replace(/\s+/g, ' ').trim(),
    cells: [...tr.querySelectorAll('th,td')].map((c) => {
      const cs = getComputedStyle(c);
      const before = getComputedStyle(c, '::before');
      return {
        text: c.textContent.trim(),
        display: cs.display,
        float: cs.float,
        before: before.content,
        label: c.dataset.label || null,
      };
    }),
  }));
});

out.mobileHeader = await mobile.evaluate(() => {
  const h1 = document.querySelector('.landing-hero h1');
  const cs = getComputedStyle(h1);
  const r = h1.getBoundingClientRect();
  return { fontSize: cs.fontSize, letterSpacing: cs.letterSpacing, lineHeight: cs.lineHeight, w: r.width, h: r.height, text: h1.textContent };
});

// 1440 heading
out.desktopHeading = await page.evaluate(() => {
  const h1 = document.querySelector('.landing-hero h1');
  const cs = getComputedStyle(h1);
  const r = h1.getBoundingClientRect();
  return { fontSize: cs.fontSize, letterSpacing: cs.letterSpacing, lineHeight: cs.lineHeight, w: r.width, h: r.height };
});

// Control target sizes + accessible names
out.mobileControls = await mobile.evaluate(() => [...document.querySelectorAll('#landing-screen a,#landing-screen button')].map((el) => {
  const r = el.getBoundingClientRect();
  return { text: el.textContent.trim(), w: Math.round(r.width), h: Math.round(r.height) };
}));

out.errors = errors;
await browser.close();
console.log(JSON.stringify(out, null, 2));
