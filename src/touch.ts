import type { Input } from './input';

/** Touch devices (or ?touch for testing). */
export const isTouch = () => new URLSearchParams(location.search).has('touch') || matchMedia('(pointer: coarse)').matches;

const el = (tag: string, id: string, parent: HTMLElement, text = '') => { const e = document.createElement(tag); e.id = id; e.textContent = text; parent.appendChild(e); return e; };

/**
 * On-screen controls for landscape phone play:
 * left half = floating joystick (move / drive, push to the rim to run), right half = drag to look,
 * buttons = jump/brake, enter/exit car, reset car, camera zoom.
 */
export class TouchControls {
  root: HTMLElement;
  private bJump: HTMLElement; private bF: HTMLElement; private bR: HTMLElement;
  constructor(private input: Input) {
    input.touch = true;
    const root = this.root = el('div', 'touch', document.body);
    const look = el('div', 'tlook', root), move = el('div', 'tmove', root);
    const base = el('div', 'stick', root), knob = el('div', 'knob', base);
    const btns = el('div', 'tbtns', root);
    this.bR = this.button(btns, 'bR', '扶正', 'KeyR');
    this.bF = this.button(btns, 'bF', '上車', 'KeyF');
    this.bJump = this.button(btns, 'bJump', '跳', 'Space');
    const zoom = el('div', 'tzoom', root);
    this.tapButton(zoom, '＋', () => { input.wheel -= 2; });
    this.tapButton(zoom, '－', () => { input.wheel += 2; });

    // ---- floating joystick ----
    const R = 56; let sid = -1, ox = 0, oy = 0;
    const setStick = (dx: number, dy: number) => {
      const l = Math.hypot(dx, dy), k = l > R ? R / l : 1; dx *= k; dy *= k;
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      const m = Math.hypot(dx, dy) / R, dz = 0.12;
      const s = m < dz ? 0 : (m - dz) / (1 - dz) / (m || 1);
      input.stick.x = (dx / R) * s; input.stick.y = (dy / R) * s;
    };
    move.addEventListener('pointerdown', (e) => {
      if (sid !== -1) return; sid = e.pointerId; move.setPointerCapture(e.pointerId);
      ox = e.clientX; oy = e.clientY; base.style.left = `${ox}px`; base.style.top = `${oy}px`; base.classList.add('on'); setStick(0, 0);
      e.preventDefault();
    });
    move.addEventListener('pointermove', (e) => { if (e.pointerId === sid) setStick(e.clientX - ox, e.clientY - oy); });
    const endMove = (e: PointerEvent) => { if (e.pointerId !== sid) return; sid = -1; input.stick.x = input.stick.y = 0; knob.style.transform = ''; base.classList.remove('on'); };
    move.addEventListener('pointerup', endMove); move.addEventListener('pointercancel', endMove);

    // ---- look: drag anywhere on the right ----
    const last = new Map<number, [number, number]>();
    look.addEventListener('pointerdown', (e) => { look.setPointerCapture(e.pointerId); last.set(e.pointerId, [e.clientX, e.clientY]); e.preventDefault(); });
    look.addEventListener('pointermove', (e) => {
      const p = last.get(e.pointerId); if (!p) return;
      input.mouseDX += (e.clientX - p[0]) * 2.2; input.mouseDY += (e.clientY - p[1]) * 2.2;
      last.set(e.pointerId, [e.clientX, e.clientY]);
    });
    const endLook = (e: PointerEvent) => last.delete(e.pointerId);
    look.addEventListener('pointerup', endLook); look.addEventListener('pointercancel', endLook);

    // no long-press menus / double-tap zoom / scrolling
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  private button(parent: HTMLElement, id: string, label: string, code: string) {
    const b = el('div', id, parent, label); b.className = 'tbtn';
    b.addEventListener('pointerdown', (e) => { b.setPointerCapture(e.pointerId); this.input.press(code); b.classList.add('down'); e.preventDefault(); e.stopPropagation(); });
    const up = () => { this.input.release(code); b.classList.remove('down'); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
    return b;
  }
  private tapButton(parent: HTMLElement, label: string, fn: () => void) {
    const b = document.createElement('div'); b.className = 'tbtn small'; b.textContent = label; parent.appendChild(b);
    b.addEventListener('pointerdown', (e) => { fn(); e.preventDefault(); e.stopPropagation(); });
  }
  /** Update button labels/visibility from game state (called from the HUD tick). */
  update(s: { driving: boolean; nearCar: boolean; canReset: boolean }) {
    this.bJump.textContent = s.driving ? '煞車' : '跳';
    this.bF.textContent = s.driving ? '下車' : '上車';
    this.bF.style.display = s.driving || s.nearCar ? '' : 'none';
    this.bR.style.display = s.driving && s.canReset ? '' : 'none';
  }
}

/** Fullscreen + landscape lock where the browser allows it (Android Chrome; iOS ignores). */
export async function goFullscreenLandscape() {
  try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }); } catch { /* not allowed */ }
  try { await (screen.orientation as any)?.lock?.('landscape'); } catch { /* not supported */ }
}
