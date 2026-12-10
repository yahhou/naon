// Browser smoke test: app boots, Training & Status tabs render (incl. empty
// states) with zero console/page errors. Requires a local `vite preview`
// (npm run start / preview) on http://127.0.0.1:4173.
// Run with: node scripts/smoke-training-browser.mjs
import puppeteer from 'puppeteer-core';

const URL = process.env.SMOKE_URL || 'http://127.0.0.1:4173';

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

const errors = [];
const browser = await puppeteer.launch({
  executablePath: chromePath(),
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu'],
});
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });

  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });

  // The app must boot past the loading screen.
  await page.waitForFunction(
    () => !document.body.textContent?.includes('Loading local offline database'),
    { timeout: 20000 },
  );

  // --- Training tab ---
  await page.click('button[title="Training"]');
  await page.waitForFunction(
    () =>
      document.body.textContent?.includes('No vocabulary to review yet') ||
      document.body.textContent?.includes('Remembered') ||
      document.body.textContent?.includes('Loading…'),
    { timeout: 10000 },
  );
  // Loading is transient; wait it out if present.
  await page.waitForFunction(
    () => !document.body.textContent?.includes('Loading…'),
    { timeout: 15000 },
  );
  const trainingEmpty = await page.evaluate(() => ({
    hasEmptyState: document.body.textContent?.includes('No vocabulary to review yet') ?? false,
    hasNavbar: !!document.querySelector('button[title="Training"]'),
  }));
  if (!trainingEmpty.hasEmptyState) {
    // With data present the round UI should show instead.
    const hasRound = await page.evaluate(() =>
      document.body.textContent?.includes('Remembered') ?? false);
    if (!hasRound) throw new Error('Training tab shows neither empty state nor round UI');
    console.log('training: round UI present (dataset exists)');
  } else {
    console.log('training: empty state OK');
  }

  // --- Status tab ---
  await page.click('button[title="Status"]');
  await page.waitForFunction(
    () =>
      document.body.textContent?.includes('No learning data yet') ||
      document.body.textContent?.includes('登録単語') ||
      document.body.textContent?.includes('Loading…'),
    { timeout: 10000 },
  );
  await page.waitForFunction(
    () => !document.body.textContent?.includes('Loading…'),
    { timeout: 15000 },
  );
  const statusCheck = await page.evaluate(() => ({
    hasEmpty: document.body.textContent?.includes('No learning data yet') ?? false,
    hasStats: document.body.textContent?.includes('Registered') ?? false,
  }));
  if (!statusCheck.hasEmpty && !statusCheck.hasStats) {
    throw new Error('Status tab shows neither empty state nor stats');
  }
  console.log(
    statusCheck.hasEmpty ? 'status: empty state OK' : 'status: stats UI OK',
  );

  // --- Other tabs unaffected: open Vocabulary ---
  await page.click('button[title="Vocabulary"]');
  await page.waitForFunction(
    () => document.body.textContent?.length > 0,
    { timeout: 5000 },
  );
  console.log('vocabulary tab: opens OK');
} finally {
  await browser.close();
}

const fatal = errors.filter((e) => !/favicon|Download the React DevTools|source map/i.test(e));
if (fatal.length > 0) {
  console.error('BROWSER ERRORS:\n' + fatal.join('\n'));
  process.exit(1);
}
console.log('SMOKE OK: no console/page errors');
