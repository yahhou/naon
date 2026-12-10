// Browser check for the Training mode system:
//  1. Mode toggle (Regular / Mastered) renders in the header.
//  2. A mastered word (legacy-first streak row WITHOUT streakDays) is
//     excluded from the regular queue.
//  3. The same mastered word IS queueable in Master Mode.
//  4. With no mastered words at all, Master Mode shows the
//     "No mastered words yet" empty state (never a fake queue).
// Run with: node scripts/smoke-modes.mjs   (expects `vite preview` on :4173)
import puppeteer from 'puppeteer-core';

const b = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu'],
});
let failures = 0;
function check(name, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures++;
}
try {
  const p = await b.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(process.env.SMOKE_URL || 'http://127.0.0.1:4173', { waitUntil: 'networkidle2', timeout: 30000 });
  await p.waitForFunction(() => !document.body.textContent?.includes('Loading local offline database'), { timeout: 20000 });

  // Seed: two regular words + one legacy-mastered word (streak 3, no streakDays).
  const now = Date.now();
  await p.evaluate(async (ts) => {
    await new Promise((res, rej) => {
      const req = indexedDB.open('LuminaReaderDB');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['vocabulary', 'trainingStates'], 'readwrite');
        for (const v of ['aapl', 'brisk', 'oldmaster']) {
          tx.objectStore('vocabulary').put({
            id: 'v_' + v, term: v, normalizedTerm: v, type: 'word',
            meaning: 'meaning of ' + v, status: 'learning', createdAt: ts, updatedAt: ts,
            sourceBooks: [], appearanceCount: 0,
          });
        }
        tx.objectStore('trainingStates').put({
          id: 'v_oldmaster', vocabularyId: 'v_oldmaster', rememberedCount: 5, forgottenCount: 0,
          streak: 3, lastReviewedAt: ts - 86400000, lastResult: 'remembered',
          nextReviewAt: ts + 86400000, xpEarned: 45, createdAt: ts, updatedAt: ts,
        });
        tx.oncomplete = () => { db.close(); res(); };
        tx.onerror = () => rej(tx.error);
      };
    });
  }, now);
  await p.reload({ waitUntil: 'networkidle2' });
  await p.waitForFunction(() => !document.body.textContent?.includes('Loading local offline database'), { timeout: 20000 });

  await p.click('button[title="Training"]');
  await p.waitForFunction(() => document.body.textContent?.includes('Loading…') === false, { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 300));

  // 1. Mode toggle visible.
  const hasToggle = await p.evaluate(() =>
    !!Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Mastered'));
  check('mode toggle renders (Regular / Mastered)', hasToggle);

  // 2. Regular queue contains the unmastered words but NOT the mastered one.
  const regularHas = await p.evaluate(() => {
    const t = document.body.textContent || '';
    return { aapl: t.includes('aapl'), oldMaster: t.includes('oldmaster') };
  });
  check('regular queue excludes the mastered word', regularHas.aapl && !regularHas.oldMaster);

  // 3. Switch to Mastered -> the legacy-mastered word enters the Master Mode queue.
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Mastered');
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 300));
  const masteredHasOld = await p.evaluate(() =>
    (document.body.textContent || '').includes('oldmaster'));
  check('Master Mode queues the legacy-mastered word', masteredHasOld);

  // 4. Remove every training state -> no mastered words -> empty state.
  await p.evaluate(async () => {
    await new Promise((res, rej) => {
      const req = indexedDB.open('LuminaReaderDB');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['trainingStates'], 'readwrite');
        tx.objectStore('trainingStates').clear();
        tx.oncomplete = () => { db.close(); res(); };
        tx.onerror = () => rej(tx.error);
      };
    });
  });
  await p.reload({ waitUntil: 'networkidle2' });
  await p.waitForFunction(() => !document.body.textContent?.includes('Loading local offline database'), { timeout: 20000 });
  await p.click('button[title="Training"]');
  await p.waitForFunction(() => document.body.textContent?.includes('Loading…') === false, { timeout: 10000 });
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Mastered');
    btn?.click();
  });
  await p.waitForFunction(() => document.body.textContent?.includes('No mastered words yet'), { timeout: 10000 });
  check('Master Mode empty state: "No mastered words yet"', true);

  const fatal = errors.filter((e) => !/favicon|DevTools/i.test(e));
  check('no console/page errors', fatal.length === 0);
} finally {
  await b.close();
}
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('MODES OK');
