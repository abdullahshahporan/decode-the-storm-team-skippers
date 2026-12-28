// Text over the 3D stage. Elements are pooled, moved with transforms, and hidden when they would collide.
export class Labels {
  constructor(host) {
    this.host = host;
    this.pool = new Map();
    this.boxes = [];
    this.cover = [];
    this.stamp = 0;
  }

  begin(width, height) {
    this.width = width;
    this.height = height;
    this.used = 0;
    for (const c of this.cover) {
      const b = this.boxes[this.used] || (this.boxes[this.used] = { l: 0, r: 0, t: 0, b: 0 });
      b.l = c.l;
      b.r = c.r;
      b.t = c.t;
      b.b = c.b;
      this.used++;
    }
    this.stamp++;
  }

  place(item, x, y) {
    let label = this.pool.get(item.key);
    if (!label) {
      const el = document.createElement('div');
      const name = document.createElement('b');
      const note = document.createElement('span');
      el.append(name, note);
      this.host.append(el);
      label = { el, name, note, text: '', kind: '', shown: null, w: 0, h: 0 };
      this.pool.set(item.key, label);
    }
    const kind = `label label-${item.kind}${item.strong ? ' is-strong' : ''}`;
    const text = `${item.name}|${item.note || ''}`;
    if (label.kind !== kind || label.text !== text) {
      label.el.className = kind;
      label.name.textContent = item.name;
      label.note.textContent = item.note || '';
      label.kind = kind;
      label.text = text;
      label.w = label.el.offsetWidth;
      label.h = label.el.offsetHeight;
    }
    label.stamp = this.stamp;
    const left = Math.round((x - label.w / 2) * 2) / 2;
    const top = Math.round((y - (item.below ? 0 : label.h)) * 2) / 2;
    let show = left > 2 && top > 2 && left + label.w < this.width - 2 && top + label.h < this.height - 2;
    for (let i = 0; show && i < this.used; i++) {
      const b = this.boxes[i];
      if (left < b.r && left + label.w > b.l && top < b.b && top + label.h > b.t) show = false;
    }
    if (item.strong) show = true;
    if (show) {
      const b = this.boxes[this.used] || (this.boxes[this.used] = { l: 0, r: 0, t: 0, b: 0 });
      b.l = left - 3;
      b.r = left + label.w + 3;
      b.t = top - 2;
      b.b = top + label.h + 2;
      this.used++;
      label.el.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    }
    if (label.shown !== show) {
      label.shown = show;
      label.el.style.opacity = show ? '1' : '0';
    }
  }

  end() {
    for (const label of this.pool.values()) {
      if (label.stamp !== this.stamp && label.shown) {
        label.shown = false;
        label.el.style.opacity = '0';
      }
    }
  }

  hideAll() {
    this.stamp++;
    this.end();
  }

  clear() {
    for (const label of this.pool.values()) label.el.remove();
    this.pool.clear();
  }
}
