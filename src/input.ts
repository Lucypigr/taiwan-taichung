/** Keyboard + pointer-lock mouse input. */
export class Input {
  keys = new Set<string>();
  private pressed = new Set<string>();
  mouseDX = 0; mouseDY = 0; wheel = 0;
  constructor(private el: HTMLElement) {
    addEventListener('keydown', (e) => {
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    addEventListener('mousemove', (e) => { if (this.locked) { this.mouseDX += e.movementX; this.mouseDY += e.movementY; } });
    addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); }, { passive: true });
    el.addEventListener('click', () => this.lock());
  }
  get locked() { return document.pointerLockElement === this.el; }
  lock() { if (!this.locked) this.el.requestPointerLock?.()?.catch?.(() => {}); }
  down(code: string) { return this.keys.has(code); }
  /** true once per key press */
  hit(code: string) { const h = this.pressed.has(code); this.pressed.delete(code); return h; }
  axis(neg: string[], pos: string[]) { return (pos.some((k) => this.keys.has(k)) ? 1 : 0) - (neg.some((k) => this.keys.has(k)) ? 1 : 0); }
  endFrame() { this.mouseDX = this.mouseDY = this.wheel = 0; this.pressed.clear(); }
}
