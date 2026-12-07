import * as THREE from 'three';
import { rng } from './builder';

/** All textures are generated procedurally on canvases (no external assets, no licensing issues). */
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, repeat = true) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

// Facade tiles cover 2 bays (6 m) x 2 floors (6.6 m). u = meters/6, v = meters/6.6
export const FACADE_U = 6, FACADE_V = 6.6;

/** Apartment (公寓): windows + balcony railings. */
export const texApartment = () => canvasTex(256, 256, (g) => {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256);
  for (let fy = 0; fy < 2; fy++) for (let bx = 0; bx < 2; bx++) {
    const x = bx * 128, y = fy * 128;
    g.fillStyle = '#e6e6e6'; g.fillRect(x, y + 120, 128, 8); // floor band
    g.fillStyle = '#3a4a58'; g.fillRect(x + 18, y + 26, 92, 70); // window
    g.fillStyle = '#7d93a6'; g.fillRect(x + 22, y + 30, 40, 62);
    g.fillStyle = '#cfd6dc'; g.fillRect(x + 62, y + 26, 4, 70);
    g.fillStyle = '#bdbdbd'; g.fillRect(x + 10, y + 78, 108, 6); // balcony rail
    for (let i = 0; i < 12; i++) g.fillRect(x + 12 + i * 9, y + 84, 3, 30);
    g.fillRect(x + 10, y + 112, 108, 6);
  }
});

/** Townhouse (透天厝): tiled wall + windows with white iron grilles (鐵窗). */
export const texTownhouse = () => canvasTex(256, 256, (g) => {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(0,0,0,0.07)'; g.lineWidth = 1;
  for (let y = 0; y < 256; y += 8) { g.beginPath(); g.moveTo(0, y + .5); g.lineTo(256, y + .5); g.stroke(); }
  for (let fy = 0; fy < 2; fy++) for (let bx = 0; bx < 2; bx++) {
    const x = bx * 128, y = fy * 128;
    g.fillStyle = '#2f3a42'; g.fillRect(x + 20, y + 30, 88, 62);
    g.fillStyle = '#6b8090'; g.fillRect(x + 24, y + 34, 38, 54); g.fillRect(x + 66, y + 34, 38, 54);
    // iron grille box
    g.strokeStyle = '#f2f2f2'; g.lineWidth = 3;
    g.strokeRect(x + 16, y + 26, 96, 70);
    for (let i = 1; i < 8; i++) { g.beginPath(); g.moveTo(x + 16 + i * 12, y + 26); g.lineTo(x + 16 + i * 12, y + 96); g.stroke(); }
    g.beginPath(); g.moveTo(x + 16, y + 60); g.lineTo(x + 112, y + 60); g.stroke();
    g.fillStyle = '#d9d9d9'; g.fillRect(x, y + 122, 128, 6);
  }
});

/** Stone-clad residential tower (七期 大樓): pilasters, deep windows, balcony slabs with glass rails. */
export const texStone = () => canvasTex(256, 256, (g) => {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(0,0,0,0.06)'; g.lineWidth = 1; // stone panel joints
  for (let y = 0; y < 256; y += 32) { g.beginPath(); g.moveTo(0, y + .5); g.lineTo(256, y + .5); g.stroke(); }
  for (let fy = 0; fy < 2; fy++) for (let bx = 0; bx < 2; bx++) {
    const x = bx * 128, y = fy * 128;
    g.fillStyle = 'rgba(0,0,0,0.10)'; g.fillRect(x, y, 10, 128); // pilaster shadow
    g.fillStyle = '#2c3640'; g.fillRect(x + 22, y + 14, 86, 84); // recessed window
    g.fillStyle = '#5d7385'; g.fillRect(x + 26, y + 18, 37, 58); g.fillRect(x + 67, y + 18, 37, 58);
    g.fillStyle = 'rgba(190,210,222,0.55)'; g.fillRect(x + 18, y + 76, 94, 24); // glass balcony rail
    g.fillStyle = '#dcdcdc'; g.fillRect(x + 18, y + 74, 94, 3);
    g.fillStyle = '#ffffff'; g.fillRect(x + 12, y + 100, 106, 12); // balcony slab
    g.fillStyle = 'rgba(0,0,0,0.28)'; g.fillRect(x + 12, y + 112, 106, 4);
  }
});

/** Office / tower curtain wall. */
export const texGlass = () => canvasTex(256, 256, (g) => {
  const grd = g.createLinearGradient(0, 0, 256, 256);
  grd.addColorStop(0, '#5f7f99'); grd.addColorStop(1, '#8fb1c9');
  g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
  g.fillStyle = '#dfe6ec';
  for (let x = 0; x < 256; x += 43) g.fillRect(x, 0, 4, 256);
  for (let y = 0; y < 256; y += 128) g.fillRect(0, y + 120, 256, 8);
});

/** School / public building: ribbon windows. */
export const texRibbon = () => canvasTex(256, 256, (g) => {
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 256; y += 128) {
    g.fillStyle = '#41535f'; g.fillRect(0, y + 34, 256, 54);
    g.fillStyle = '#e8e8e8'; for (let x = 0; x < 256; x += 32) g.fillRect(x, y + 34, 4, 54);
  }
});

/** Ground floor shopfronts: rolling shutter (鐵捲門) bay + lit shop bay. Tile = 8 m x 3.6 m. */
export const SHOP_U = 8, SHOP_V = 3.6;
export const texShop = () => canvasTex(256, 128, (g) => {
  // shutter bay
  g.fillStyle = '#9aa3a8'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#b8c0c4'; for (let y = 22; y < 128; y += 6) g.fillRect(4, y, 120, 3);
  g.fillStyle = '#6e767a'; g.fillRect(0, 0, 128, 22); g.fillRect(0, 0, 4, 128); g.fillRect(124, 0, 4, 128);
  // open shop bay
  g.fillStyle = '#5b4a3a'; g.fillRect(128, 0, 128, 22);
  g.fillStyle = '#ffeec2'; g.fillRect(132, 24, 120, 104);
  g.fillStyle = '#d9b77a'; g.fillRect(140, 70, 50, 58); g.fillRect(200, 50, 44, 20);
  g.fillStyle = '#c94b3b'; g.fillRect(150, 40, 30, 20);
  g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(132, 24, 4, 104); g.fillRect(250, 24, 4, 104);
});

const SIGN_COLORS: [string, string][] = [['#d62828', '#fff'], ['#1d4e9e', '#fff'], ['#f6c90e', '#c00'], ['#1b7f3b', '#fff'], ['#ffffff', '#d00'], ['#ffffff', '#1d4e9e'], ['#f07b1d', '#fff'], ['#6b2fa0', '#fff'], ['#111', '#ffd400']];
/** Generic category labels (not real businesses) for buildings without OSM POIs. */
export const GENERIC_SIGNS = ['早餐店', '牙醫診所', '便利商店', '藥局', '珍珠奶茶', '機車行', '自助餐', '麵店', '五金行', '美髮沙龍', '補習班', '中醫診所', '眼鏡行', '水電行', '火鍋', '滷味', '鹹酥雞', '豆花', '小吃', '文具行', '洗衣店', '房屋仲介', '通訊行', '早午餐', '牛肉麵', '便當', '咖啡', '寵物美容', '汽車美容', '銀樓', '診所', '茶飲', '手搖飲', '當舖', '彩券行', '鍋貼'];

const FONT = '"Noto Sans TC","Noto Sans CJK TC","Microsoft JhengHei","PingFang TC","Heiti TC",sans-serif';

/** Per-chunk sign atlas. 1024x512: left = 32 horizontal slots (128x64), right = 16 vertical slots (64x256). */
export class SignAtlas {
  canvas = document.createElement('canvas');
  g: CanvasRenderingContext2D;
  h = 0; v = 0;
  constructor() { this.canvas.width = 1024; this.canvas.height = 512; this.g = this.canvas.getContext('2d')!; }
  private style(seed: number) { return SIGN_COLORS[Math.floor(rng(seed)() * SIGN_COLORS.length)]; }
  /** returns uv rect [u0,v0,u1,v1] or null if full */
  horizontal(text: string, seed: number, colors?: [string, string]): number[] | null {
    if (this.h >= 32) return null;
    const i = this.h++, x = (i % 4) * 128, y = Math.floor(i / 4) * 64; const [bg, fg] = colors ?? this.style(seed); const g = this.g;
    g.fillStyle = bg; g.fillRect(x, y, 128, 64);
    if (!colors) { g.strokeStyle = fg; g.lineWidth = 3; g.strokeRect(x + 3, y + 3, 122, 58); }
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    const t = text.slice(0, 10); const size = Math.min(40, Math.floor(116 / Math.max(1, t.length)) * 1.0);
    g.font = `bold ${size}px ${FONT}`; g.fillText(t, x + 64, y + 34, 118);
    return [x / 1024, 1 - (y + 64) / 512, (x + 128) / 1024, 1 - y / 512];
  }
  vertical(text: string, seed: number, colors?: [string, string]): number[] | null {
    if (this.v >= 16) return null;
    const i = this.v++, x = 512 + (i % 8) * 64, y = Math.floor(i / 8) * 256; const [bg, fg] = colors ?? this.style(seed + 7); const g = this.g;
    g.fillStyle = bg; g.fillRect(x, y, 64, 256);
    if (!colors) { g.strokeStyle = fg; g.lineWidth = 3; g.strokeRect(x + 3, y + 3, 58, 250); }
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    const chars = [...text].slice(0, 6); const step = 240 / Math.max(chars.length, 3);
    g.font = `bold ${Math.min(46, step * 0.9)}px ${FONT}`;
    chars.forEach((ch, k) => g.fillText(ch, x + 32, y + 8 + step * (k + 0.5) + (240 - step * chars.length) / 2, 56));
    return [x / 1024, 1 - (y + 256) / 512, (x + 64) / 1024, 1 - y / 512];
  }
  texture() {
    const t = new THREE.CanvasTexture(this.canvas); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
  }
}
