// Browser smoke test against the production build (vite preview). Usage: node tests/smoke.mjs [outDir]
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
// Playwright is not a project dependency: use a local install if present, else the global one.
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require(execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium } = pw;
import { preview } from 'vite';
const out = process.argv[2] || 'tests/out';
const server = await preview({ preview: { port: 4317, strictPort: true }, logLevel: 'error' });
const url = 'http://localhost:4317/';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const sleep = (ms) => page.waitForTimeout(ms);
const state = () => page.evaluate(() => { const g = window.__game; const p = g.driving ? g.driving.position : g.player.position; return { x: p.x, y: p.y, z: p.z, driving: !!g.driving, speed: g.driving?.speed ?? 0, chunks: g.chunks.stats, colliders: g.physics.colliderChunks, hud: document.getElementById('stats').textContent, loc: document.getElementById('loc').textContent }; });

await page.goto(url);
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 60000 });
await page.click('#start');
await sleep(2500);
let s = await state();
ok(s.chunks.loaded > 10 && s.chunks.detail > 0, `chunks streamed (${JSON.stringify(s.chunks)}, colliders ${s.colliders})`);
ok(Math.abs(s.y) < 0.3, `player standing on ground (y=${s.y.toFixed(2)})`);
console.log('HUD:', s.loc, '|', s.hud.replace(/\n/g, ' | '));
{ // ambient traffic + pedestrians spawn around the player and move
  const snap = () => page.evaluate(() => window.__game.traffic.agents.map((a) => [a.id, a.kind, a.x, a.z]));
  const t0 = await snap(); await sleep(3000); const t1 = new Map((await snap()).map((r) => [r[0], r]));
  const moved = t0.filter((r) => t1.has(r[0]) && Math.hypot(t1.get(r[0])[2] - r[2], t1.get(r[0])[3] - r[3]) > 0.5).length;
  const kinds = [0, 1, 2].map((k) => t0.filter((r) => r[1] === k).length);
  ok(kinds.every((n) => n > 5) && moved > t0.length * 0.5, `traffic: ${kinds[0]} cars, ${kinds[1]} scooters, ${kinds[2]} pedestrians; ${moved} moving`);
}
await page.screenshot({ path: `${out}/01-spawn.png` });

// walk forward + run
const s0 = s;
await page.keyboard.down('KeyW'); await page.keyboard.down('ShiftLeft'); await sleep(3000); // long hold: software-rendered CI frames are slow await page.keyboard.up('ShiftLeft'); await page.keyboard.up('KeyW');
s = await state();
ok(Math.hypot(s.x - s0.x, s.z - s0.z) > 3, `player moved ${Math.hypot(s.x - s0.x, s.z - s0.z).toFixed(1)} m`);
// sample the peak height in-page (robust to slow software-rendered frames)
await page.evaluate(() => { const g = window.__game; window.__peak = 0; const f = () => { window.__peak = Math.max(window.__peak, g.player.position.y); if (window.__peak >= 0) requestAnimationFrame(f); }; f(); });
await page.keyboard.press('Space'); await sleep(1200);
const peak = await page.evaluate(() => { const p = window.__peak; window.__peak = -1; return p; });
ok(peak > 0.3, `jump (peak y=${peak.toFixed(2)})`);
await sleep(800);

// teleport next to a car and enter it
await page.evaluate(() => { const g = window.__game; const c = g.cars[0].position; g.player.setActive(true, { x: c.x + 2.5, y: 0.1, z: c.z }); });
await sleep(300);
await page.keyboard.press('KeyF'); await sleep(300);
s = await state(); ok(s.driving, 'entered vehicle with F');
await page.keyboard.down('KeyW'); await sleep(3000);
s = await state(); ok(s.speed > 2, `driving forward (${(s.speed * 3.6).toFixed(0)} km/h)`);
await page.screenshot({ path: `${out}/02-driving.png` });
await page.keyboard.down('KeyA'); await sleep(1200); await page.keyboard.up('KeyA'); await page.keyboard.up('KeyW');
await page.keyboard.down('Space');
await page.waitForFunction(() => Math.abs(window.__game.driving.speed) < 1.5, null, { timeout: 10000 }).catch(() => {});
await page.keyboard.up('Space');
s = await state(); ok(Math.abs(s.speed) < 1.5, `braked (${s.speed.toFixed(2)} m/s)`);
await page.keyboard.press('KeyF'); await sleep(300);
s = await state(); ok(!s.driving, 'exited vehicle with F');

// overview shots
await page.evaluate(() => { const g = window.__game; g.input.mouseDY = 0; });
await page.mouse.move(640, 360);
await page.screenshot({ path: `${out}/03-exit.png` });
ok(errors.length === 0, `no console errors ${errors.slice(0, 3).join(' | ')}`);
const fps = await page.evaluate(() => document.getElementById('stats').textContent);
console.log('final HUD:', fps.replace(/\n/g, ' | '));
await browser.close(); server.httpServer.close();
process.exit(fails ? 1 : 0);
