// Browser check: Status tab renders the radar SVG (3 grid rings + 1 data
// polygon = 4 <polygon> elements) with 5 two-line axis labels (name + %).
// Also asserts NO label spills outside the viewBox (the clipping bug).
// Run with: node scripts/smoke-status-radar.mjs   (expects `vite preview` on :4173)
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

  // Fresh profile = empty DB; seed one vocabulary + a training state so the
  // Status tab (not the empty state) renders the radar.
  await p.evaluate(async () => {
    await new Promise((res, rej) => {
      const req = indexedDB.open('LuminaReaderDB');
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['vocabulary', 'trainingStates'], 'readwrite');
        tx.objectStore('vocabulary').put({
          id: 'v_radar', term: 'serendipity', normalizedTerm: 'serendipity', type: 'word',
          meaning: 'Serendipity (unexpected wonderful discoveries)', status: 'learning',
          createdAt: Date.now(), updatedAt: Date.now(), sourceBooks: [], appearanceCount: 1,
        });
        tx.objectStore('trainingStates').put({
          id: 'v_radar', vocabularyId: 'v_radar', rememberedCount: 2, forgottenCount: 0,
          streak: 2, lastReviewedAt: Date.now(), lastResult: 'remembered',
          nextReviewAt: Date.now() + 86400000 * 7, xpEarned: 20,
          createdAt: Date.now(), updatedAt: Date.now(),
        });
        tx.oncomplete = () => { db.close(); res(); };
        tx.onerror = () => rej(tx.error);
      };
    });
  });
  await p.reload({ waitUntil: 'networkidle2' });
  await p.waitForFunction(() => !document.body.textContent?.includes('Loading local offline database'), { timeout: 20000 });
  await p.click('button[title="Status"]');
  await p.waitForFunction(
    () =>
      document.body.textContent?.includes('Overall health') ||
      document.body.textContent?.includes('No learning data yet'),
    { timeout: 10000 },
  );
  const radar = await p.evaluate(() => {
    const svg = Array.from(document.querySelectorAll('svg')).find((s) => s.getAttribute('role') === 'img');
    if (!svg) return null;
    const vb = svg.viewBox.baseVal;
    const polygons = svg.querySelectorAll('polygon').length;
    const labels = Array.from(svg.querySelectorAll('text')).map((t) => t.textContent);
    // getBBox is in user units; compare against the viewBox box.
    const clipped = Array.from(svg.querySelectorAll('text')).filter((t) => {
      const b = t.getBBox();
      return b.x < 0 || b.y < 0 || b.x + b.width > vb.width || b.y + b.height > vb.height;
    }).length;
    return { polygons, labels, clipped, viewBox: `${vb.width}x${vb.height}` };
  });
  if (!radar) throw new Error('radar SVG not found');
  const ok = radar.polygons === 4 && radar.labels.length === 10 &&
    radar.clipped === 0 &&
    radar.labels.filter((l) => /%$/.test(l || '')).length === 5;
  console.log(`radar polygons: ${radar.polygons}, viewBox: ${radar.viewBox}, clipped labels: ${radar.clipped}`);
  console.log(`radar labels: ${radar.labels.filter((l) => /%$/.test(l || '')).length} percentage rows (10 text nodes)`);
  if (!ok) throw new Error('radar structure unexpected or labels clipped');
  console.log('RADAR OK');
} finally {
  await b.close();
}
