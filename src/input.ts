/** Keyboard + pointer-lock mouse input, plus virtual (touch) stick and buttons. */
export class Input {
  keys = new Set<string>();
  private pressed = new Set<string>();
  mouseDX = 0; mouseDY = 0; wheel = 0;
  /** virtual joystick, -1..1 (y down = backwards, like screen coords) */
  stick = { x: 0, y: 0 };
  touch = false;
  constructor(private el: HTMLElement) {
    addEventListener('keydown', (e) => {
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.stick.x = this.stick.y = 0; });
    addEventListener('mousemove', (e) => { if (this.locked) { this.mouseDX += e.movementX; this.mouseDY += e.movementY; } });
    addEventListener('wheel', (e) => { this.wheel += Math.sign(e.deltaY); }, { passive: true });
    el.addEventListener('click', () => this.lock());
  }
  get locked() { return document.pointerLockElement === this.el; }
  lock() { if (!this.touch && !this.locked) this.el.requestPointerLock?.()?.catch?.(() => {}); }
  /** virtual button press/release (touch UI) */
  press(code: string) { if (!this.keys.has(code)) this.pressed.add(code); this.keys.add(code); }
  release(code: string) { this.keys.delete(code); }
  down(code: string) {
    if (code.startsWith('Shift') && Math.hypot(this.stick.x, this.stick.y) > 0.92) return true; // stick pushed to the rim = run
    return this.keys.has(code);
  }
  /** true once per key press */
  hit(code: string) { const h = this.pressed.has(code); this.pressed.delete(code); return h; }
  axis(neg: string[], pos: string[]) {
    const v = (c: string) => Math.max(0, c === 'KeyW' ? -this.stick.y : c === 'KeyS' ? this.stick.y : c === 'KeyD' ? this.stick.x : c === 'KeyA' ? -this.stick.x : 0);
    const keys = (pos.some((k) => this.keys.has(k)) ? 1 : 0) - (neg.some((k) => this.keys.has(k)) ? 1 : 0);
    const analog = Math.max(0, ...pos.map(v)) - Math.max(0, ...neg.map(v));
    return Math.max(-1, Math.min(1, keys + analog));
  }
  /** `stepped` = a simulation step ran this frame; otherwise keep one-shot presses for the next frame (high-refresh displays). */
  endFrame(stepped = true) { this.mouseDX = this.mouseDY = this.wheel = 0; if (stepped) this.pressed.clear(); }
}
