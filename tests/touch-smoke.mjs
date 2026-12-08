// Phone-landscape smoke test with emulated touch (vite preview build). Usage: node tests/touch-smoke.mjs [outDir]
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { preview } from 'vite';
const require = createRequire(import.meta.url);
let pw; try { pw = require('playwright'); } catch { pw = require(execSync('npm root -g').toString().trim() + '/playwright'); }
const { chromium, devices } = pw;
const out = process.argv[2] || 'tests/out';
const server = await preview({ preview: { port: 4318, strictPort: true }, logLevel: 'error' });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ ...devices['Pixel 7 landscape'] });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));
let fails = 0; const ok = (c, m) => { console.log(c ? 'PASS' : 'FAIL', m); if (!c) fails++; };
const sleep = (ms) => page.waitForTimeout(ms);
const state = () => page.evaluate(() => { const g = window.__game; const p = g.driving ? g.driving.position : g.player.position; return { x: p.x, y: p.y, z: p.z, driving: !!g.driving, speed: g.driving?.speed ?? 0, yaw: g.cam.rotation.y }; });
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
const vp = page.viewportSize();
// drag a finger from (x,y) by (dx,dy) and hold for ms
async function drag(x, y, dx, dy, ms, steps = 6, whileHeld) {
  await touch('touchStart', [[x, y]]);
  for (let i = 1; i <= steps; i++) { await touch('touchMove', [[x + dx * i / steps, y + dy * i / steps]]); await sleep(16); }
  await sleep(ms); if (whileHeld) await whileHeld(); await touch('touchEnd', []);
}
const tapEl = async (sel) => { const b = await page.locator(sel).boundingBox(); await touch('touchStart', [[b.x + b.width / 2, b.y + b.height / 2]]); await sleep(120); await touch('touchEnd', []); };

await page.goto('http://localhost:4318/');
ok(await page.evaluate(() => document.body.classList.contains('touch')), `touch UI enabled (${vp.width}x${vp.height})`);
await page.waitForFunction(() => !document.getElementById('start').disabled, null, { timeout: 60000 });
await page.screenshot({ path: `${out}/m0-start.png` });
await tapEl('#start'); await sleep(2500);
ok(await page.locator('#tbtns').isVisible(), 'on-screen buttons visible');
let s0 = await state();
await drag(vp.width * 0.2, vp.height * 0.7, 0, -80, 1500); // stick pushed to the rim = run
let s = await state();
ok(Math.hypot(s.x - s0.x, s.z - s0.z) > 3, `joystick moved player ${Math.hypot(s.x - s0.x, s.z - s0.z).toFixed(1)} m`);
const y0 = s.yaw; await drag(vp.width * 0.7, vp.height * 0.5, 120, 0, 100);
ok(Math.abs((await state()).yaw - y0) > 0.1, 'right-side swipe turns camera');
// sample the player's peak height in-page while tapping jump
await page.evaluate(() => { const g = window.__game; window.__peak = 0; const f = () => { window.__peak = Math.max(window.__peak, g.player.position.y); if (window.__peak >= 0) requestAnimationFrame(f); }; f(); });
await tapEl('#bJump'); await sleep(900);
const peak = await page.evaluate(() => { const p = window.__peak; window.__peak = -1; return p; });
ok(peak > 0.3, `jump button (peak y=${peak.toFixed(2)})`);
await sleep(800);
await page.evaluate(() => { const g = window.__game; const c = g.cars[0].position; g.player.setActive(true, { x: c.x + 2.5, y: 0.1, z: c.z }); });
await sleep(500);
ok(await page.locator('#bF').isVisible(), 'enter-car button appears near a car');
await page.screenshot({ path: `${out}/m1-near-car.png` });
await tapEl('#bF'); await sleep(300);
ok((await state()).driving, 'entered car via button');
// the parked car can sit right behind a queue at the junction ahead: clear NPC vehicles nearby so the test measures the stick, not traffic
await page.evaluate(() => { const t = window.__game.traffic, c = window.__game.cars[0].position; t.agents = t.agents.filter((a) => a.kind === 2 || Math.hypot(a.x - c.x, a.z - c.z) > 40); });
let topSpeed = 0;
await drag(vp.width * 0.2, vp.height * 0.7, 0, -80, 0, 6, async () => { for (let k = 0; k < 6; k++) { await sleep(500); const q = await state(); topSpeed = Math.max(topSpeed, Math.abs(q.speed)); if (process.env.DBG) console.log("DBG", JSON.stringify(q), JSON.stringify(await page.evaluate(() => window.__game.input.stick))); } });
ok(topSpeed > 5, `drove with joystick (${(topSpeed * 3.6).toFixed(0)} km/h)`);
await page.screenshot({ path: `${out}/m2-driving.png` });
await tapEl('#bF'); await sleep(300);
ok(!(await state()).driving, 'exited car via button');
// portrait shows the rotate hint
await page.evaluate(() => document.fullscreenElement && document.exitFullscreen()); await sleep(300);
await page.setViewportSize({ width: vp.height, height: vp.width }); await sleep(300);
ok(await page.locator('#rotate').isVisible(), 'portrait shows rotate-phone hint');
await page.screenshot({ path: `${out}/m3-portrait.png` });
ok(errors.length === 0, `no console errors ${errors.slice(0, 3).join(' | ')}`);
await browser.close(); await server.close();
process.exit(fails ? 1 : 0);
