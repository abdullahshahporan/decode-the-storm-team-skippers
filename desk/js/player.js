// One clock shared by every view. The tick is a float; whole ticks are real frames.
export const TICKS_PER_SECOND = 4;

export class Player extends EventTarget {
  tick = 0;
  length = 1;
  speed = 1;
  playing = false;
  jumps = 0; // goes up on every seek so views can snap instead of easing

  load(length) {
    this.length = Math.max(1, length);
    this.playing = false;
    this.seek(0);
    this.emit('state');
  }

  get frame() {
    return Math.min(this.length - 1, Math.floor(this.tick + 1e-6));
  }

  seek(tick) {
    this.tick = Math.min(this.length - 1, Math.max(0, tick));
    this.jumps++;
    this.emit('tick');
  }

  step(n) {
    this.pause();
    this.seek(this.frame + n);
  }

  play() {
    if (this.length < 2) return;
    if (this.tick >= this.length - 1) this.seek(0);
    this.playing = true;
    this.emit('state');
  }

  // Rests on the whole tick so the picture and the numbers show the same frame.
  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.tick = this.frame;
    this.emit('state');
    this.emit('tick');
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  setSpeed(speed) {
    this.speed = speed;
    this.emit('state');
  }

  advance(seconds) {
    if (!this.playing) return;
    const before = this.frame;
    this.tick = Math.min(this.length - 1, this.tick + Math.min(seconds, 0.25) * TICKS_PER_SECOND * this.speed);
    if (this.tick >= this.length - 1) {
      this.pause();
      return;
    }
    if (this.frame !== before) this.emit('tick');
  }

  emit(name) {
    this.dispatchEvent(new Event(name));
  }
}
