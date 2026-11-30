// Runs photos through Clean Cutout in a headless browser and saves the PNGs it exports.
// Usage: node batch.js OUT_DIR photo1.jpg [photo2.jpg ...]
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const [out, ...files] = process.argv.slice(2);
  const b = await chromium.launch();
  for (const f of files) {
    const p = await b.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
    p.on('pageerror', (e) => console.log('pageerror:', e.message));
    await p.goto('http://localhost:8765/index.html');
    await p.waitForTimeout(800);
    await p.selectOption('#modelSel', 'birefnet');
    await p.dispatchEvent('#modelSel', 'change');
    await p.setInputFiles('#fileIn', f);
    await p.waitForFunction(() => /Subject found|could not/.test(document.querySelector('#status').textContent), null, { timeout: 900000 });
    console.log(path.basename(f), '-', await p.textContent('#status'));
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#saveBtn')]);
    const dest = path.join(out, path.basename(f).replace(/\.[^.]+$/, '') + '-cutout.png');
    await dl.saveAs(dest);
    console.log('saved', dest);
    await p.close();
  }
  await b.close();
})();
