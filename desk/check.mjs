// Self-check for the replay desk: node desk/check.mjs
// Runs the formula and parser tests, then drives a real Chrome against a private server.
// Needs playwright-core from a global @playwright/cli install. Set DESK_SOFTWARE=1 to test without a GPU.
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setScore, composite, readNumber, fleet } from './js/calc.js';
import { parseReplay, buildModel, sameMap, positionAt } from './js/replay.js';

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0;
async function test(name, run) {
  try {
    await run();
    passed++;
    console.log(`ok    ${name}`);
  } catch (error) {
    console.log(`FAIL  ${name}\n      ${String(error.message).split('\n').slice(0, 6).join('\n      ')}`);
    process.exitCode = 1;
  }
}

// ---------- formulas and parser ----------
await test('set score of 500, 600, 700, 800 is 605', () => assert.equal(Number(setScore([500, 600, 700, 800]).value.toFixed(6)), 605));
await test('a blank score stays unknown', () => {
  assert.equal(readNumber('  ', 0, 1060).value, null);
  assert.equal(readNumber('0', 0, 1060).value, 0);
  assert.equal(setScore([500, null, 700, 800]).value, null);
  assert.equal(composite(null, 605, 80), null);
});
await test('composite = 0.60 private + 0.10 public + 3 x video', () => assert.equal(composite(500, 600, 80), 600));
await test('fleet cost, limit and budget', () => {
  assert.deepEqual([fleet({ SCOUT: 3, RUNNER: 4, HEAVY: 2 }, 1000).cost, fleet({ SCOUT: 3, RUNNER: 4, HEAVY: 2 }, 1000).ok], [980, true]);
  assert.equal(fleet({ SCOUT: 15, RUNNER: 0, HEAVY: 0 }, 5000).ok, false);
  assert.equal(fleet({ SCOUT: 0, RUNNER: 0, HEAVY: 7 }, 1000).ok, false);
});
const sampleDir = join(here, 'sample', 'starter');
const read = (id) => readFileSync(join(sampleDir, `${id}.json`), 'utf8');
await test('parser accepts samples and rejects damage', () => {
  const text = read('pub_02_gale_corridor');
  const a = buildModel(parseReplay(text));
  assert.equal(a.T, 240);
  assert.throws(() => parseReplay('{oops'), /not valid JSON/);
  assert.throws(() => parseReplay('{"id":"x"}'), /no frames/);
  const broken = JSON.parse(text);
  broken.frames[7].drones[0].x = 'left';
  assert.throws(() => parseReplay(JSON.stringify(broken)), /Frame 7/);
  assert.equal(sameMap(a, buildModel(parseReplay(read('pub_01_valley_ops')))), false);
  const change = (edit) => { const r = JSON.parse(text); edit(r); return JSON.stringify(r); };
  assert.equal(sameMap(a, buildModel(parseReplay(change((r) => { r.seed += 1; })))), false);
  assert.equal(sameMap(a, buildModel(parseReplay(change((r) => { r.frames.length = 100; })))), false);
  assert.throws(() => parseReplay(change((r) => { r.final_score.components.ontime_sla = 'high'; })), /final score/);
  assert.throws(() => parseReplay(change((r) => { r.frames[5].components.ontime_sla = null; })), /Frame 5/);
});
await test('a crashed drone never moves', () => {
  const m = buildModel(parseReplay(read('pub_03_cold_chain_surge')));
  const d = m.crashTick.findIndex((t) => t > 0);
  const at = m.crashTick[d];
  const p = positionAt(m, d, at + 0.5, {});
  assert.deepEqual([p.x, p.y], [m.x[d * m.T + at], m.y[d * m.T + at]]);
});

// ---------- browser ----------
let chromium;
try {
  const root = execSync('npm root -g', { encoding: 'utf8' }).trim();
  ({ chromium } = createRequire(join(root, '@playwright', 'cli', 'package.json'))('playwright-core'));
} catch {
  console.log('Browser checks skipped: playwright-core was not found.');
  process.exit(1);
}
const server = spawn('py', [join(here, 'serve.py'), '--no-open', '--port', '0']);
const base = await new Promise((resolve, reject) => {
  server.stdout.on('data', (chunk) => {
    const found = String(chunk).match(/http:\/\/[\d.:]+\//);
    if (found) resolve(found[0]);
  });
  server.on('exit', () => reject(new Error('The server stopped.')));
});
const status = (path, host) => new Promise((resolve) => {
  const u = new URL(base);
  request({ host: u.hostname, port: u.port, path, headers: { Host: host || u.host } }, (r) => {
    r.resume();
    resolve(r.statusCode);
  }).end();
});
const software = process.env.DESK_SOFTWARE === '1';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--ignore-gpu-blocklist', '--enable-gpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] });
const problems = [];
async function openPage(query = '', options = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...options });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text().slice(0, 300)));
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('request', (r) => !r.url().startsWith(base) && !/^(blob|data):/.test(r.url()) && problems.push(`outside request: ${r.url()}`));
  await page.goto(base + query);
  await page.waitForFunction(() => document.body.dataset.ready === 'true', null, { timeout: 90000 });
  return page;
}

try {
  await test('server refuses paths outside its list', async () => {
    for (const path of ['/serve.py', '/check.mjs', '/../bot.py', '/%2e%2e/bot.py', '/js/..%2f..%2fbot.py', '/replays/sample/../../serve.py', '/replays/sample/%2e%2e%5cserve.py', '/C:/Windows/win.ini']) {
      assert.equal(await status(path), 404, path);
    }
    assert.equal(await status('/', 'evil.example'), 403);
    assert.equal(await status('/'), 200);
  });

  const page = await openPage();
  const items = await page.evaluate(() => fetch('/api/replays').then((r) => r.json()));
  await test(`every listed replay opens, with JSON positions and final score (${items.length} files)`, async () => {
    assert.ok(items.length >= 4);
    for (const item of items) {
      const raw = await page.evaluate((url) => fetch(url).then((r) => r.json()), item.url);
      await page.selectOption('#replay', item.url);
      await page.waitForFunction(([id, final]) => desk.state.scenario === id && desk.state.final === final && document.getElementById('loading').hidden, [item.scenario_id, raw.final_score.total_score], { timeout: 60000 });
      assert.equal(await page.textContent('#hud-final'), raw.final_score.total_score.toFixed(2));
      for (const view of ['3d', '2d']) {
        await page.click(`#view-${view}`);
        for (const tick of [0, 1, 37, 60, 119, 180, raw.frames.length - 1]) {
          await page.evaluate((t) => desk.seek(t), tick);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const shown = await page.evaluate(() => desk.drones());
          raw.frames[tick].drones.forEach((d, i) => {
            assert.equal(shown[i].id, d.id);
            assert.ok(Math.abs(shown[i].x - d.x) < 0.01 && Math.abs(shown[i].y - d.y) < 0.01, `${item.url} ${view} tick ${tick} ${d.id}`);
          });
          assert.equal(await page.textContent('#hud-live'), raw.frames[tick].score.toFixed(1));
        }
      }
      await page.click('#view-3d');
    }
  });

  await test('a damaged file keeps the previous replay', async () => {
    const before = await page.evaluate(() => [desk.state.scenario, desk.state.final]);
    for (const [name, body] of [['bad.json', '{"frames": ['], ['scenario.json', '{"id":"x","orders":[]}']]) {
      await page.setInputFiles('#file', { name, mimeType: 'application/json', buffer: Buffer.from(body) });
      await page.waitForFunction(() => !document.getElementById('toast').hidden);
      assert.match(await page.textContent('#toast-text'), /previous replay is still open/);
      assert.deepEqual(await page.evaluate(() => [desk.state.scenario, desk.state.final]), before);
      await page.click('#toast-close');
    }
  });

  await test('replay text is shown as text, not markup', async () => {
    const raw = JSON.parse(read('pub_01_valley_ops'));
    raw.scenario_name = '<img src=x onerror=window.hit=1>';
    raw.frames.forEach((f) => f.drones.forEach((d) => (d.debug_label = '<b onclick=1>x</b>')));
    await page.setInputFiles('#file', { name: 'markup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(raw)) });
    await page.waitForFunction(() => document.getElementById('hud-name').textContent.startsWith('<img'));
    await page.click('.drone-row');
    assert.match(await page.textContent('#sel-facts'), /<b onclick=1>x<\/b>/);
    assert.equal(await page.evaluate(() => window.hit), undefined);
  });

  await test('keyboard: arrows, Home, Space, F, 2, 3', async () => {
    await page.evaluate(() => document.activeElement.blur());
    const state = () => page.evaluate(() => desk.state);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowRight');
    assert.equal((await state()).tick, 11);
    await page.keyboard.press('ArrowLeft');
    assert.equal((await state()).tick, 10);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => desk.state.tick > 12);
    await page.keyboard.press('Space');
    const s = await state();
    assert.equal(s.playing, false);
    assert.equal(s.tick, Math.floor(s.tick));
    await page.keyboard.press('f');
    assert.equal((await state()).following, true);
    await page.keyboard.press('2');
    assert.deepEqual([(await state()).view, (await state()).following], ['2d', false]);
    await page.keyboard.press('3');
    assert.equal((await state()).view, '3d');
  });

  await test('bookmarks survive a reload and export as JSON', async () => {
    await page.selectOption('#replay', items.find((i) => i.scenario_id === 'pub_01_valley_ops').url);
    await page.waitForFunction(() => desk.state.scenario === 'pub_01_valley_ops' && document.getElementById('hud-name').textContent === 'Valley Ops' && document.getElementById('loading').hidden);
    await page.evaluate(() => desk.seek(42));
    await page.click('#tab-marks');
    await page.fill('#mark-note', 'good delivery');
    await page.click('#mark-form button');
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.ready === 'true');
    await page.selectOption('#replay', items.find((i) => i.scenario_id === 'pub_01_valley_ops').url);
    await page.waitForFunction(() => desk.state.scenario === 'pub_01_valley_ops' && document.getElementById('loading').hidden);
    await page.click('#tab-marks');
    assert.equal(await page.inputValue('#marks input'), 'good delivery');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#mark-export')]);
    const data = JSON.parse(readFileSync(await download.path(), 'utf8'));
    assert.deepEqual([data.bookmarks[0].tick, data.bookmarks[0].note], [42, 'good delivery']);
  });

  await test('compare shows two runs of one map and refuses different maps', async () => {
    const twin = items.filter((i) => i.scenario_id === 'pub_02_gale_corridor');
    await page.click('[data-page=compare]');
    await page.selectOption('#cmp-pick-a', twin[0].url);
    await page.selectOption('#cmp-pick-b', twin[1].url);
    await page.waitForFunction(() => !document.getElementById('cmp-body').hidden);
    const gap = await page.textContent('#cmp-table .total td:last-child');
    assert.equal(Number(gap.replace('\u2212', '-')).toFixed(2), (twin[1].final_score - twin[0].final_score).toFixed(2));
    await page.selectOption('#cmp-pick-b', items.find((i) => i.scenario_id === 'pub_01_valley_ops').url);
    await page.waitForFunction(() => /different maps/.test(document.getElementById('cmp-message').textContent));
    assert.equal(await page.isVisible('#cmp-body'), false);
  });

  await test('plan page: 605 for the public set, composite unknown until complete', async () => {
    await page.click('[data-page=plan]');
    const fields = page.locator('#score-public input');
    for (const [i, v] of [500, 600, 700, 800].entries()) await fields.nth(i).fill(String(v));
    assert.equal(await page.textContent('#set-public'), '605.00');
    assert.equal(await page.textContent('#set-total'), 'Unknown');
    await fields.nth(2).fill('');
    assert.equal(await page.textContent('#set-public'), 'Unknown');
  });

  await test('memory is released when replays change', async () => {
    await page.click('[data-page=mission]');
    const load = async (id) => {
      await page.selectOption('#replay', items.find((i) => i.scenario_id === id).url);
      await page.waitForFunction((x) => desk.state.scenario === x && document.getElementById('loading').hidden, id);
      await page.waitForTimeout(400);
      return page.evaluate(() => desk.state.memory);
    };
    await load('pub_03_cold_chain_surge');
    const first = await load('pub_01_valley_ops');
    for (let i = 0; i < 2; i++) await load('pub_03_cold_chain_surge').then(() => load('pub_01_valley_ops'));
    const last = await load('pub_03_cold_chain_surge').then(() => load('pub_01_valley_ops'));
    assert.deepEqual([last.geometries, last.textures], [first.geometries, first.textures]);
  });

  await test('2D fallback without WebGL, reduced motion, 390 px width', async () => {
    const flat = await openPage('?webgl=0', { reducedMotion: 'reduce' });
    assert.equal(await flat.evaluate(() => desk.state.view), '2d');
    assert.equal(await flat.isDisabled('#view-3d'), true);
    await flat.close();
    const phone = await openPage('', { viewport: { width: 390, height: 844 } });
    for (const name of ['mission', 'compare', 'plan']) {
      await phone.click(`[data-page=${name}]`);
      await phone.waitForTimeout(300);
      const wide = await phone.evaluate(() => [...document.querySelectorAll('button, select, input, canvas')].filter((n) => n.offsetParent && !n.closest('.stage') && n.getBoundingClientRect().right > innerWidth + 1).map((n) => n.id || n.className || n.textContent));
      assert.deepEqual(wide, [], `${name} overflows`);
    }
    await phone.close();
  });

  await test('no console errors and no outside requests', () => assert.deepEqual(problems, []));

  // Frame rate while playing, uncapped by nothing but the display clock.
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [name, id, follow] of [['overview', 'pub_02_gale_corridor', false], ['overview', 'pub_01_valley_ops', false], ['overview', 'pub_03_cold_chain_surge', false], ['follow', 'pub_03_cold_chain_surge', true]]) {
    await page.selectOption('#replay', items.find((i) => i.scenario_id === id).url);
    await page.waitForFunction((x) => desk.state.scenario === x && document.getElementById('loading').hidden, id);
    await page.waitForTimeout(1200);
    const r = await page.evaluate(async (f) => {
      document.activeElement.blur();
      if (f) document.getElementById('cam-follow').click();
      document.getElementById('t-play').click();
      const times = [];
      let last = performance.now();
      const end = last + 5000;
      while (last < end) {
        const now = await new Promise(requestAnimationFrame);
        times.push(now - last);
        last = now;
      }
      document.getElementById('t-play').click();
      times.sort((a, b) => a - b);
      return { fps: 1000 / (times.reduce((a, b) => a + b) / times.length), p95: times[Math.floor(times.length * 0.95)], ...desk.state };
    }, follow);
    console.log(`fps   ${id} ${name}: ${r.fps.toFixed(0)} mean, 95th percentile frame ${r.p95.toFixed(1)} ms, ${r.quality} quality, ${r.info.calls} draw calls, ${r.gpu}`);
  }
} finally {
  await browser.close();
  server.kill();
}
console.log(`${passed} checks passed${process.exitCode ? ', some failed' : ''}`);
