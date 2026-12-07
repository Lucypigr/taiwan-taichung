import * as THREE from 'three';
import { Physics } from './physics';
import { ChunkManager, LOD } from './world/chunkManager';
import type { Manifest } from './world/types';
import { Input } from './input';
import { CameraRig } from './camera';
import { Player } from './player';
import { Vehicle } from './vehicle';
import { isTouch, TouchControls, goFullscreenLandscape } from './touch';
import { Traffic } from './world/traffic';
import { signalClock } from './world/signals';

const REGION = 'taichung';
const DATA_URL = `${import.meta.env.BASE_URL}data/${REGION}`; // relative base -> works on GitHub Pages sub-paths
const params = new URLSearchParams(location.search);
const LOW = params.has('low');
const TOUCH = isTouch();
if (TOUCH) document.body.classList.add('touch');

const $ = (id: string) => document.getElementById(id)!;

async function main() {
  const canvas = $('c') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !LOW, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, LOW ? 1 : 1.5));
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = !LOW && !TOUCH; // phones: no shadow pass
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // filmic tone curve: softer highlights on white façades, deeper shade, closer to a photo of a hazy Taichung afternoon
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.25;

  const scene = new THREE.Scene();
  // Taichung's typical sky: clear blue overhead fading to a pale grey haze at the horizon; distance fog uses the haze colour
  const HAZE = new THREE.Color('#d3dbde'), ZENITH = new THREE.Color('#7fa9d6');
  scene.background = HAZE;
  scene.fog = new THREE.Fog(HAZE, 150, 620);
  const skyGeo = new THREE.SphereGeometry(800, 24, 12), skyCol: number[] = [], sp = skyGeo.getAttribute('position');
  for (let i = 0; i < sp.count; i++) { const t = Math.max(0, sp.getY(i) / 800); const c = HAZE.clone().lerp(ZENITH, Math.pow(t, 0.55)); skyCol.push(c.r, c.g, c.b); }
  skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(skyCol, 3));
  const sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }));
  sky.renderOrder = -1; sky.frustumCulled = false; scene.add(sky);
  if (TOUCH) { // phones: smaller detail/streaming radii, fog hides the nearer far plane
    Object.assign(LOD, { load: 460, unload: 560, detail: 150, detailHyst: 25 });
    scene.fog.near = 140; scene.fog.far = 440;
  }
  const cam = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.4, 900);
  scene.add(new THREE.HemisphereLight(0xd6e2ee, 0x8a8270, 1.45));
  const sun = new THREE.DirectionalLight(0xffeccc, 2.5); // warm, low winter sun (24°N)
  sun.castShadow = !LOW && !TOUCH;
  sun.shadow.mapSize.set(2048, 2048);
  const S = 70; Object.assign(sun.shadow.camera, { left: -S, right: S, top: S, bottom: -S, near: 1, far: 400 });
  sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.4;
  scene.add(sun, sun.target);
  const SUN_DIR = new THREE.Vector3(-0.42, 0.66, 0.62).normalize(); // south-west, ~40° elevation

  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); });

  const manifest = (await (await fetch(`${DATA_URL}/manifest.json`)).json()) as Manifest;
  const srcs = manifest.sources ?? [];
  const govSrc = srcs.length ? ` · 政府開放資料：${srcs.map((s) => `<a href="${s.url}" target="_blank" rel="noopener">${s.publisher}</a>`).join('、')}（政府資料開放授權條款）` : '';
  $('attr').innerHTML = `地圖資料 © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors (ODbL)${govSrc} · 建築外觀為程序化生成`;
  const physics = await Physics.create(manifest.halfSize);
  const chunks = new ChunkManager(scene, manifest, DATA_URL, physics);
  const input = new Input(canvas);
  const touch = TOUCH ? new TouchControls(input) : null;
  const rig = new CameraRig(cam, physics);

  const spawn = new THREE.Vector3(manifest.spawn.x, 0, manifest.spawn.z);
  // stream in the area around the spawn before creating dynamic bodies
  while (!chunks.readyAround(spawn, 140)) { chunks.update(spawn); await new Promise((r) => setTimeout(r, 30)); }
  chunks.update(spawn);

  const player = new Player(physics, spawn);
  scene.add(player.mesh);
  player.heading = manifest.spawn.heading;
  rig.yaw = manifest.spawn.heading + Math.PI;
  const cars = manifest.cars.map((c) => new Vehicle(physics, c, c.heading, c.color));
  for (const c of cars) scene.add(c.mesh);
  let driving: Vehicle | null = null;
  // ambient traffic + pedestrians (?notraffic to turn off); fewer agents on phones
  const traffic = params.has('notraffic') ? null : new Traffic(scene, chunks, physics, TOUCH ? { cars: 30, scooters: 30, peds: 45 } : { cars: 70, scooters: 60, peds: 100 });

  const start = $('start') as HTMLButtonElement;
  start.disabled = false; start.textContent = '點擊開始';
  start.onclick = () => { $('overlay').classList.add('hidden'); if (touch) goFullscreenLandscape(); else input.lock(); };
  (window as any).__game = { scene, physics, chunks, player, cars, cam, renderer, traffic, get driving() { return driving; }, input };

  const clock = new THREE.Clock();
  let acc = 0, hudT = 0, frames = 0, fps = 0, fpsT = 0;
  const STEP = 1 / 60;

  function nearestCar() {
    let best: Vehicle | null = null, bd = 4.5;
    for (const c of cars) { const d = c.position.distanceTo(player.position); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  function frame() {
    const dt = Math.min(clock.getDelta(), 0.1);
    // ---- enter / exit vehicle ----
    if (input.hit('KeyF')) {
      if (driving) {
        const car = driving;
        const left = new THREE.Vector3(0, 0, -1).applyQuaternion(car.quaternion); left.y = 0; left.normalize(); // driver side (left)
        const out = car.position.addScaledVector(left, 2.2); out.y = 0.1;
        player.setActive(true, out); player.heading = car.heading;
        car.drive({ throttle: 0, steer: 0, handbrake: true }, dt);
        driving = null;
      } else {
        const c = nearestCar();
        if (c) { driving = c; player.setActive(false); }
      }
    }
    if (driving && input.hit('KeyR') && (driving.flipped || Math.abs(driving.speed) < 2)) driving.reset();

    // ---- fixed-step simulation ----
    acc += dt;
    const stepped = acc >= STEP;
    while (acc >= STEP) {
      if (driving) {
        driving.drive({
          throttle: input.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']),
          steer: input.axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']),
          handbrake: input.down('Space'),
        }, STEP);
      } else player.update(STEP, input, rig.forward());
      for (const c of cars) c.step(STEP);
      physics.world.step();
      acc -= STEP;
    }
    player.sync();
    for (const c of cars) c.sync();
    if (traffic) { // player + the drivable cars are obstacles traffic stops for (front/back points along each car)
      const ob = traffic.obstacles; ob.length = 0;
      if (!driving) ob.push({ x: player.position.x, z: player.position.z, r: 0.45 });
      for (const c of cars) { const p = c.position, f = new THREE.Vector3(1, 0, 0).applyQuaternion(c.quaternion); for (const k of [-1.4, 0, 1.4]) ob.push({ x: p.x + f.x * k, z: p.z + f.z * k, r: 1.0 }); }
      const hs = traffic.hitters; hs.length = 0; // moving cars knock pedestrians over
      for (const c of cars) {
        const v = c.body.linvel(); if (v.x * v.x + v.z * v.z < 6) continue;
        const f = new THREE.Vector3(1, 0, 0).applyQuaternion(c.quaternion); f.y = 0; f.normalize();
        hs.push({ x: c.position.x, z: c.position.z, tx: f.x, tz: f.z, vx: v.x, vz: v.z, hl: 2.2, hw: 0.95 });
      }
      traffic.update(dt, driving ? driving.position : player.position);
    } else signalClock.t += dt;

    // ---- camera + streaming ----
    const focus = driving ? driving.position : player.position;
    if (driving) rig.update(dt, input, focus, { minDist: 6, maxDist: 18, follow: Math.abs(driving.speed) > 2 ? driving.heading + Math.PI : undefined, exclude: driving.body, height: 2.0 });
    else rig.update(dt, input, focus, { minDist: 2.5, maxDist: 14, exclude: player.body, height: 1.6 });
    if (rig.wantDist < 6 && driving) rig.wantDist = 9;
    const ov = (window as any).__camOverride as number[] | undefined; // debug/test hook: [x,y,z,targetX,targetZ]
    if (ov) { cam.position.set(ov[0], ov[1], ov[2]); cam.lookAt(ov[3], 0, ov[4]); }
    chunks.update(focus);
    sun.position.copy(focus).addScaledVector(SUN_DIR, 200); sun.target.position.copy(focus); sky.position.copy(cam.position);

    renderer.render(scene, cam);

    // ---- HUD ----
    frames++; fpsT += dt; if (fpsT >= 0.5) { fps = Math.round(frames / fpsT); frames = 0; fpsT = 0; }
    hudT -= dt;
    if (hudT <= 0) {
      hudT = 0.25;
      const st = chunks.stats, info = renderer.info.render;
      $('loc').textContent = chunks.roadNameAt(focus) || manifest.name;
      const tc = traffic?.counts;
      $('stats').textContent = `FPS ${fps} · draw ${info.calls} · tris ${(info.triangles / 1000).toFixed(0)}k\nchunks ${st.loaded} (detail ${st.detail}) · colliders ${physics.colliderChunks}${tc ? ` · 車 ${tc[0]} 機車 ${tc[1]} 行人 ${tc[2]}` : ''}\nx ${focus.x.toFixed(0)} z ${focus.z.toFixed(0)}`;
      const near = !driving && !!nearestCar();
      if (touch) {
        touch.update({ driving: !!driving, nearCar: near, canReset: !!driving?.flipped });
        $('prompt').textContent = driving?.flipped ? '車子翻了，按「扶正」' : near ? '按「上車」' : '';
      } else $('prompt').textContent = driving ? '按 F 下車 · 空白鍵煞車' + (driving.flipped ? ' · 按 R 扶正' : '') : near ? '按 F 上車' : '';
      const toast = $('toast');
      if (traffic && traffic.messageT > 0) { toast.textContent = traffic.message; toast.classList.add('on'); } else toast.classList.remove('on');
      $('speed').textContent = driving ? `${Math.abs(driving.speed * 3.6).toFixed(0)} km/h` : '';
    }
    input.endFrame(stepped);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

main().catch((e) => {
  console.error(e);
  const b = $('start'); b.textContent = '載入失敗：' + (e?.message ?? e);
});
