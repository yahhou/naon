// Interactive flow test for the Training card (real Chromium):
//   meaning hidden by default -> tap reveals (and persists) -> text-only
//   highlight -> answer is persisted to IndexedDB across a reload.
// Run with: node scripts/smoke-training-flow.mjs   (expects `vite preview` on :4173)
import puppeteer from 'puppeteer-core';

const URL = process.env.SMOKE_URL || 'http://127.0.0.1:4173';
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
  await p.setViewport({ width: 900, height: 800 });
  await p.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
  await p.waitForFunction(
    () => !document.body.textContent?.includes('Loading local offline database'),
    { timeout: 20000 },
  );

  await p.evaluate(async () => {
    await new Promise((res, rej) => {
      const req = indexedDB.open('LuminaReaderDB');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('vocabulary', 'readwrite');
        tx.objectStore('vocabulary').put({
          id: 'v_smoke',
          term: 'serendipity',
          normalizedTerm: 'serendipity',
          type: 'word',
          meaning: 'Serendipity (unexpected wonderful discoveries)',
          status: 'new',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          sourceBooks: [],
          appearanceCount: 1,
          sourceSentence: 'A moment of pure serendipity.',
        });
        tx.oncomplete = () => { db.close(); res(); };
        tx.onerror = () => rej(tx.error);
      };
    });
  });
  await p.reload({ waitUntil: 'networkidle2' });
  await p.waitForFunction(
    () => !document.body.textContent?.includes('Loading local offline database'),
    { timeout: 20000 },
  );
  await p.click('button[title="Training"]');
  await p.waitForFunction(() => document.body.textContent?.includes('Remembered'), { timeout: 10000 });
  await p.waitForFunction(() => !document.body.textContent?.includes('Loading…'), { timeout: 10000 });

  const hidden = await p.evaluate(
    () =>
      !document.body.textContent.includes('unexpected wonderful discoveries') &&
      !document.body.textContent.includes('Meaning'),
  );
  check('meaning hidden by default (no hint, no meaning block)', hidden);

  await p.evaluate(() => document.querySelector('[aria-label="Reveal meaning"]').click());
  await new Promise((r) => setTimeout(r, 300));
  const shown = await p.evaluate(
    () => document.body.textContent.includes('unexpected wonderful discoveries'),
  );
  check('meaning visible after tap', shown);

  const mark = await p.evaluate(() => {
    const el = document.querySelector('mark');
    if (!el) return null;
    const cs = getComputedStyle(el);
    return { color: cs.color, bg: cs.backgroundColor };
  });
  check(
    `mark uses text colour + transparent bg (${JSON.stringify(mark)})`,
    !!mark && mark.bg === 'rgba(0, 0, 0, 0)' && mark.color !== 'rgb(41, 37, 36)',
  );

  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Remembered'),
    );
    btn?.click();
  });
  await new Promise((r) => setTimeout(r, 1600));

  await p.reload({ waitUntil: 'networkidle2' });
  await p.waitForFunction(
    () => !document.body.textContent?.includes('Loading local offline database'),
    { timeout: 20000 },
  );
  const persisted = await p.evaluate(async () => {
    return await new Promise((res) => {
      const req = indexedDB.open('LuminaReaderDB');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['trainingStates', 'trainingLogs'], 'readonly');
        const st = tx.objectStore('trainingStates').get('v_smoke');
        const lg = tx.objectStore('trainingLogs').getAll();
        tx.oncomplete = () => {
          const logs = lg.result || [];
          res({
            state: st.result
              ? {
                  remembered: st.result.rememberedCount,
                  streak: st.result.streak,
                  xp: st.result.xpEarned,
                }
              : null,
            logs: logs.length,
            logsOk: logs.every((l) => l.vocabularyId === 'v_smoke'),
          });
          db.close();
        };
      };
      req.onerror = () => res(null);
    });
  });
  check(
    `answer persisted across reload (state=${JSON.stringify(persisted?.state)}, logs=${persisted?.logs})`,
    !!persisted?.state &&
      persisted.state.remembered === 1 &&
      persisted.state.streak === 1 &&
      persisted.state.xp === 10 &&
      persisted.logs === 1 &&
      persisted.logsOk,
  );
} finally {
  await b.close();
}
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('ALL FLOW CHECKS PASS');
