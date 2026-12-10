// Browser check: vocabulary with a streak>=3 training state shows the
// star marker next to its title in the Vocabulary tab.
// Run with: node scripts/smoke-mastered-star.mjs   (expects `vite preview` on :4173)
import puppeteer from 'puppeteer-core';

const b = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu'],
});
try {
  const p = await b.newPage();
  await p.goto(process.env.SMOKE_URL || 'http://127.0.0.1:4173', { waitUntil: 'networkidle2', timeout: 30000 });
  await p.waitForFunction(() => !document.body.textContent?.includes('Loading local offline database'), { timeout: 20000 });

  // Seed: one mastered word (streak 3) + one not-mastered (streak 2).
  await p.evaluate(async () => {
    await new Promise((res, rej) => {
      const req = indexedDB.open('LuminaReaderDB');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['vocabulary', 'trainingStates'], 'readwrite');
        tx.objectStore('vocabulary').put({
          id: 'v_star_yes', term: 'serendipity', normalizedTerm: 'serendipity', type: 'word',
          meaning: 'Serendipity', status: 'learning', createdAt: Date.now(), updatedAt: Date.now(),
          sourceBooks: [], appearanceCount: 1,
        });
        tx.objectStore('vocabulary').put({
          id: 'v_star_no', term: 'quixotic', normalizedTerm: 'quixotic', type: 'word',
          meaning: 'Quixotic (idealistic and impractical)', status: 'learning',
          createdAt: Date.now(), updatedAt: Date.now(), sourceBooks: [], appearanceCount: 1,
        });
        const now = Date.now();
        tx.objectStore('trainingStates').put({
          id: 'v_star_yes', vocabularyId: 'v_star_yes', rememberedCount: 3, forgottenCount: 0,
          streak: 3, lastReviewedAt: now, lastResult: 'remembered',
          nextReviewAt: now + 86400000 * 10, xpEarned: 30, createdAt: now, updatedAt: now,
        });
        tx.objectStore('trainingStates').put({
          id: 'v_star_no', vocabularyId: 'v_star_no', rememberedCount: 2, forgottenCount: 0,
          streak: 2, lastReviewedAt: now, lastResult: 'remembered',
          nextReviewAt: now + 86400000 * 5, xpEarned: 20, createdAt: now, updatedAt: now,
        });
        tx.oncomplete = () => { db.close(); res(); };
        tx.onerror = () => rej(tx.error);
      };
    });
  });
  await p.reload({ waitUntil: 'networkidle2' });
  await p.waitForFunction(() => !document.body.textContent?.includes('Loading local offline database'), { timeout: 20000 });
  await p.click('button[title="Vocabulary"]');
  await p.waitForFunction(() => document.body.textContent?.includes('serendipity'), { timeout: 10000 });

  const result = await p.evaluate(() => {
    // Cards are divs with the 'rounded-xl' card style; find each by its h3 title.
    const cardOf = (term) => {
      const h3 = Array.from(document.querySelectorAll('h3')).find(
        (el) => el.textContent === term,
      );
      const card = h3?.closest('div.rounded-xl');
      return !!card?.querySelector('svg[aria-label="Mastered in training"]');
    };
    return { hasStar: cardOf('serendipity'), starOnOther: cardOf('quixotic') };
  });
  if (!result.hasStar) throw new Error('mastered word has no star');
  if (result.starOnOther) throw new Error('non-mastered word got a star');
  console.log('STAR OK: mastered word shows the star, others do not');
} finally {
  await b.close();
}
