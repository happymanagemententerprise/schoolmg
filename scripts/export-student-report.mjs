// Generate a PDF from the same print stylesheet used by the app's
// "Print / PDF" button. Usage:
//   HMA_PASSWORD=... node scripts/export-student-report.mjs [studentId] [output.pdf]
import { chromium } from '@playwright/test';

const studentId = process.argv[2] || '72';
const output = process.argv[3] || `student-${studentId}-results.pdf`;
const email = process.env.HMA_EMAIL || 'tobiadeyanju@rocketmail.com';
const password = process.env.HMA_PASSWORD;
if (!password) throw new Error('Set HMA_PASSWORD to the signed-in account password.');

const browser = await chromium.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

try {
  await page.goto('https://happyman-academy.pages.dev/', { waitUntil: 'networkidle' });

  const alreadyIn = await page.evaluate(async () => !!(await window.Data?.getSession?.()));
  if (!alreadyIn) {
    await page.fill('#login-email', email);
    await page.fill('#login-password', password);
    await page.click('#login-btn');
  }

  await page.waitForFunction(
    id => window.Data?.student?.(id) && document.querySelector('#login-screen')?.hidden !== false,
    studentId,
    { timeout: 45000 }
  );

  // main.js delegates [data-student-report] clicks to openStudentReport().
  await page.evaluate(id => {
    const trigger = document.createElement('button');
    trigger.dataset.studentReport = id;
    document.body.appendChild(trigger);
    trigger.click();
    trigger.remove();
  }, studentId);

  await page.waitForSelector('#report-drawer.open .drawer-content', { timeout: 20000 });
  const reportText = await page.locator('#report-drawer .drawer-content').innerText();
  if (!reportText.includes('Live Test') && !reportText.includes('Overall score')) {
    throw new Error(`Unexpected report content for student ${studentId}: ${reportText.slice(0, 200)}`);
  }
  console.log(`Report drawer: ${reportText.replace(/\s+/g, ' ').slice(0, 220)}`);

  // Mirror utils.printReportPdf(): set the print class, then let print CSS
  // isolate the drawer. page.pdf() does not invoke window.print().
  await page.evaluate(id => {
    const student = window.Data.student(id);
    const brand = window.Data.activeSchool?.()?.name || window.Data.activeSchool?.()?.schoolName || 'School';
    document.title = `${brand} · ${student?.name || 'Student'} · results`;
    document.body.classList.add('printing-report');
  }, studentId);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  await page.pdf({
    path: output,
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true
  });

  console.log(`Wrote ${output}`);
} finally {
  await browser.close();
}
