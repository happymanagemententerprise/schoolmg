import { chromium } from 'playwright';

const URL = 'http://localhost:4180/';
const browser = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });

async function shot(viewport, fullPage) {
  const page = await browser.newPage({ viewport });
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  const buf = await page.screenshot({ type: 'png', fullPage });
  await page.close();
  return buf;
}

async function ascii(buffer, cols, rows) {
  const p = await chromium.launch({ executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' });
  const pg = await p.newPage();
  const data = await pg.evaluate(async ({ b64, cols, rows }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = cols;
    c.height = rows;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, cols, rows);
    const d = ctx.getImageData(0, 0, cols, rows).data;
    const out = [];
    for (let y = 0; y < rows; y++) {
      let line = '';
      for (let x = 0; x < cols; x++) {
        const i = (y * cols + x) * 4;
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (r > g + 18 && r > b + 18) line += 'o';
        else if (lum < 80) line += '#';
        else if (lum < 140) line += '*';
        else if (lum < 195) line += '+';
        else if (lum < 230) line += ':';
        else line += ' ';
      }
      out.push(line.replace(/\s+$/, ''));
    }
    return out.join('\n');
  }, { b64: buffer.toString('base64'), cols, rows });
  await p.close();
  return data;
}

const desk = await shot({ width: 1440, height: 900 }, false);
console.log('=== DESKTOP 1440x900 first viewport ===');
console.log(await ascii(desk, 112, 46));

const deskFull = await shot({ width: 1440, height: 900 }, true);
console.log('\n=== DESKTOP full page ===');
console.log(await ascii(deskFull, 100, 110));

const mob = await shot({ width: 390, height: 844 }, false);
console.log('\n=== MOBILE 390x844 first viewport ===');
console.log(await ascii(mob, 72, 48));

const mobFull = await shot({ width: 390, height: 844 }, true);
console.log('\n=== MOBILE full page ===');
console.log(await ascii(mobFull, 60, 130));

await browser.close();
