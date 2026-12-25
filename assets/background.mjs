// The previous background had three elements: sixty shapes is exactly 20 times as many.
export const PARTICLE_COUNT = 60;
const shades = {
  grid: ['#cefcff','#4ccfff','#1a69c7','#09245d'],
  stars: ['#fde3ff','#bc8cff','#693bd1','#2b2162'],
  road: ['#fff1fb','#ffadd7','#d75b9e','#7545a4'],
  aurora: ['#e2ffd1','#99df85','#398f62','#14443f'],
  geometry: ['#f1e7d6','#a297b4','#535074','#202035'],
  stellar: ['#ffffff','#d8def0','#8392ac','#414961'],
};
export const THEME_IDS = Object.freeze(Object.keys(shades));

// Paint each illuminated motif once. Animation only transforms cached sprites.
function sprite(theme, variant) {
  const layer = document.createElement('canvas');
  layer.width = layer.height = 192;
  const c = layer.getContext('2d');
  if (!c) return null;
  c.translate(96, 96);
  c.lineJoin = 'round'; c.lineCap = 'round';
  const [shine, glow, body, shadow] = shades[theme];
  const scale = .84 + variant * .08;
  c.scale(scale, scale);
  function polygon(points, fill, stroke) {
    c.beginPath();
    for (const [index, [x,y]] of points.entries()) {
      if (index) c.lineTo(x, y); else c.moveTo(x, y);
    }
    c.closePath(); c.fillStyle = fill; c.fill();
    if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1.3; c.stroke(); }
  }
  function light(x1,y1,x2,y2, stops) {
    const g = c.createLinearGradient(x1,y1,x2,y2);
    stops.forEach(([pos,color]) => g.addColorStop(pos,color));
    return g;
  }
  function radial(x,y,r, stops) {
    const g = c.createRadialGradient(x,y,0,0,0,r);
    stops.forEach(([pos,color]) => g.addColorStop(pos,color));
    return g;
  }
  function disk(radius, fill) {
    c.beginPath(); c.arc(0,0,radius,0,Math.PI*2); c.fillStyle=fill; c.fill();
  }
  function halo(x,y,rx,ry,angle,stroke,from=0,to=Math.PI*2) {
    c.beginPath(); c.ellipse(x,y,rx,ry,angle,from,to); c.strokeStyle=stroke; c.stroke();
  }
  switch (theme) {
    case 'grid': { // Isometric glass processor with traces.
      polygon([[0,-59],[60,-29],[0,1],[-60,-29]], light(-35,-55,52,14,[[0,shine],[.47,glow],[1,body]]),shine);
      polygon([[-60,-29],[0,1],[0,71],[-60,39]], light(-61,-30,0,61,[[0,body],[1,shadow]]),glow);
      polygon([[0,1],[60,-29],[60,39],[0,71]], light(0,1,60,39,[[0,glow],[1,shadow]]),glow);
      polygon([[0,-44],[32,-29],[0,-13],[-32,-29]], shadow,shine);
      c.strokeStyle=shine; c.lineWidth=1.8;
      for (let i=0;i<4;i++) {
        c.beginPath(); c.moveTo(-51, 2+i*8); c.lineTo(-38,9+i*8); c.lineTo(-30,6+i*8); c.lineTo(-13,14+i*8); c.stroke();
        c.beginPath(); c.moveTo(12, 20+i*8); c.lineTo(46,3+i*8); c.stroke();
      }
      // Via pads around an etched cyan processor die.
      for(let i=0;i<5;i++) for(const side of [-1,1]){
        const x=side*(17+i*7),y=-24-i*3;
        c.lineWidth=1.8; halo(x,y,2.5,2.5,0,i%2?shine:glow);
      }
      polygon([[0,-37],[19,-28],[0,-19],[-19,-28]],light(-18,-35,18,-18,[[0,glow],[1,body]]),shine+'b0');
      break;
    }
    case 'stars': { // Folded aurora silk: layered, illuminated wavefronts.
      for (let i=0;i<4;i++) {
        c.beginPath(); c.moveTo(-76,-24+i*9);
        c.bezierCurveTo(-41,-66+i*7,-20,56+i*9,19,10+i*8);
        c.bezierCurveTo(51,-39+i*9,55,-34+i*8,77,-48+i*8);
        c.bezierCurveTo(62,23+i*7,27,64+i*7,-2,50+i*7);
        c.bezierCurveTo(-33,39+i*8,-54,-24+i*7,-76,-24+i*9); c.closePath();
        c.fillStyle=light(-38,-50,31,83,[[0,shine],[.28,glow],[.58,body],[1,i%2?shadow:glow]]); c.fill();
        c.strokeStyle=shine+'91'; c.lineWidth=1; c.stroke();
      }
      // A teal-green lower edge and violet streamers give the aurora depth.
      for(let i=0;i<15;i++){
        const x=-57+i*7.7, y=8+22*Math.sin(i*.52);
        c.beginPath(); c.moveTo(x,y); c.quadraticCurveTo(x+9,y-11,x+6,y-30);
        c.lineWidth=1+i%3*.35; c.strokeStyle=light(x,y,x+6,y-30,[[0,'#a5f9dcdf'],[.54,'#b38dff8a'],[1,'#b38dff00']]); c.stroke();
      }
      break;
    }
    case 'road': { // Translucent soap bubble with a curved interference rim.
      disk(60,radial(-28,-28,62,[[0,shine+'d0'],[.28,glow+'7d'],[.67,shadow+'0a'],[.9,glow+'a0'],[1,body+'df']]));
      c.lineWidth=3; halo(0,0,59,59,0,light(-58,-54,64,56,[[0,shine],[.31,'#ecadff'],[.68,body],[1,glow]]));
      c.lineWidth=4; halo(-3,-3,45,45,0,shine+'df',3.66,4.68);
      c.lineWidth=1.8; halo(1,4,49,49,0,glow+'da',.3,1.34);
      // Secondary interference colors curve around the pink rim.
      c.lineWidth=2.5; halo(0,0,54,54,-.21,light(-54,41,54,40,[[0,'#ff8db8'],[.46,'#ffd6ef'],[1,'#9bf1f5']]),.4,2.64);
      c.lineWidth=2; halo(0,0,52,52,.12,'#caa4ffa8',4.95,5.83);
      c.beginPath(); c.ellipse(-26,-28,12,5,-.55,0,Math.PI*2); c.fillStyle=shine+'a0'; c.fill();
      break;
    }
    case 'aurora': { // A leaf, folded along the central vein.
      c.save(); c.rotate(-.43);
      for (const side of [-1,1]) {
        c.beginPath(); c.moveTo(0,66); c.bezierCurveTo(65*side,45,59*side,-38,0,-72);
        c.bezierCurveTo(13*side,-33,13*side,27,0,66); c.closePath();
        c.fillStyle=light(-48,-48,52,52,[[0,shine],[.38,glow],[.7,body],[1,shadow]]); c.fill();
        c.lineWidth=1.4; c.strokeStyle=glow; c.stroke();
      }
      c.beginPath(); c.moveTo(-7,79); c.quadraticCurveTo(17,13,0,-71); c.lineWidth=2.7; c.strokeStyle=shine; c.stroke();
      c.lineWidth=1.15;
      for(let i=0;i<5;i++) {
        const y=37-i*17;
        for (const side of [-1,1]) { c.beginPath(); c.moveTo(5,y); c.quadraticCurveTo(18*side,y-7,(40-i*3)*side,y-19); c.stroke(); }
      }
      c.restore();
      // Paired leaflets along a secondary fern stem.
      c.beginPath(); c.moveTo(27,63); c.quadraticCurveTo(53,18,52,-39); c.strokeStyle='#d1f4b8a0'; c.lineWidth=1.4; c.stroke();
      for(let i=0;i<5;i++) for(const side of [-1,1]){
        const x=40+i*2.5,y=38-i*13;
        c.beginPath(); c.moveTo(x,y);
        c.quadraticCurveTo(x+side*8,y-17,x+side*(25-i*3),y-18);
        c.quadraticCurveTo(x+side*6,y-4,x,y); c.fillStyle=light(x,y,x+side*19,y-19,[[0,shadow],[.58,body],[1,shine]]); c.fill();
      }
      break;
    }
    case 'geometry': { // A ringed planet with a lit hemisphere and night side.
      const orbit=light(-78,-40,78,30,[[0,glow],[.4,shine],[.76,body],[1,glow]]);
      c.lineWidth=7; halo(0,0,83,24,-.44,orbit,Math.PI,2*Math.PI);
      disk(51,radial(-22,-30,60,[[0,shine],[.32,glow],[.63,body],[.9,shadow],[1,'#121326']]));
      c.save(); c.beginPath(); c.arc(0,0,50,0,Math.PI*2); c.clip(); c.lineWidth=3;
      for(let i=0;i<4;i++) halo(-5,-32+i*18,59,10,-.34,glow+'77',.07,Math.PI);
      c.restore();
      c.lineWidth=7; halo(0,0,83,24,-.44,orbit,0,Math.PI);
      c.lineWidth=1.3; halo(0,0,89,30,-.44,shine+'a0',.1,Math.PI-.1);
      // A separate fine ring and two moons frame the shaded planet.
      c.lineWidth=1; halo(0,0,72,15,-.44,shine+'8c',.11,Math.PI-.1);
      for(const [x,y,r] of [[66,-39,4],[-67,42,2.6]]){
        c.beginPath(); c.arc(x,y,r,0,Math.PI*2); c.fillStyle=radial(x-1,y-1,r*1.4,[[0,shine],[1,shadow]]); c.fill();
      }
      break;
    }
    case 'stellar': { // Silver star, each folded facet lit separately.
      const center=[0,0];
      for(let i=0;i<8;i++) {
        const a=i*Math.PI/4-Math.PI/2, b=a+Math.PI/4;
        const radius=i%2?19:(i%4===0?69:58);
        const next=(i+1)%2?19:((i+1)%4===0?69:58);
        polygon([center,[Math.cos(a)*radius,Math.sin(a)*radius],[Math.cos(b)*next,Math.sin(b)*next]],
          light(-32,-43,36,48,[[0,shine],[.43,i%2?glow:body],[1,i%2?body:shadow]]),shine+'92');
      }
      if(variant!==0) { polygon([[54,-37],[59,-25],[69,-22],[59,-19],[54,-6],[51,-19],[41,-22],[51,-25]],shine); }
      // A central bloom and thin diffraction rays surround the faceted star.
      disk(32,radial(0,0,32,[[0,'#f5f9ffb3'],[.3,'#bdcfeb50'],[1,'#a7b9e700']]));
      for(const a of [Math.PI/4,3*Math.PI/4]){
        c.save(); c.rotate(a); c.beginPath(); c.moveTo(-43,0); c.lineTo(43,0);
        c.lineWidth=1.2; c.strokeStyle=light(-43,0,43,0,[[0,'#c9d9ff00'],[.5,'#e0ebffd2'],[1,'#c9d9ff00']]); c.stroke(); c.restore();
      }
      break;
    }
  }
  return layer;
}

export function createParticles(random = Math.random) {
  return Array.from({ length: PARTICLE_COUNT }, (_, index) => ({
    nx: random(), ny: random(), size: 7 + random() ** 1.7 * 67,
    phase: random() * Math.PI * 2, speed: .1 + random() * .3,
    rotation: random() * Math.PI * 2, spin: (random() - .5) * .3,
    kind: index % 5, color: index % 3, offsetX: 0, offsetY: 0, vx: 0, vy: 0,
  }));
}

export function stepElastic(particle, dx, dy, pointer, delta) {
  const dt = Math.min(.033, Math.max(0, delta));
  const distance = Math.hypot(dx, dy);
  const influence = pointer.active ? Math.max(0, 1 - distance / 350) ** 2 : 0;
  const targetX = (dx * .32 + pointer.vx * .018) * influence;
  const targetY = (dy * .32 + pointer.vy * .018) * influence;
  particle.vx += ((targetX - particle.offsetX) * 28 - particle.vx * 10) * dt;
  particle.vy += ((targetY - particle.offsetY) * 28 - particle.vy * 10) * dt;
  particle.offsetX = Math.max(-100, Math.min(100, particle.offsetX + particle.vx * dt));
  particle.offsetY = Math.max(-100, Math.min(100, particle.offsetY + particle.vy * dt));
  return influence;
}

export class AmbientBackground {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.particles = createParticles().sort((a, b) => a.size - b.size);
    this.sprites = new Map();
    this.pointer = { x: 0, y: 0, vx: 0, vy: 0, active: false, last: 0 };
    this.theme = 'grid'; this.dark = true; this.motion = false; this.time = 0;
    this.frame = null;
    this.resize();
    window.addEventListener('resize', () => this.resize(), { passive: true });
    window.addEventListener('pointermove', event => {
      if (!this.motion || event.pointerType === 'touch') return;
      const now = performance.now(), pointer = this.pointer;
      const seconds = Math.max(.016, (now - pointer.last) / 1000);
      pointer.vx = pointer.active ? Math.max(-1800, Math.min(1800, (event.clientX - pointer.x) / seconds)) : 0;
      pointer.vy = pointer.active ? Math.max(-1800, Math.min(1800, (event.clientY - pointer.y) / seconds)) : 0;
      pointer.x = event.clientX; pointer.y = event.clientY; pointer.last = now; pointer.active = true;
    }, { passive: true });
    document.addEventListener('pointerleave', () => { this.pointer.active = false; });
    window.addEventListener('blur', () => { this.pointer.active = false; });
    document.addEventListener('visibilitychange', () => this.schedule());
  }

  resize() {
    this.width = window.innerWidth; this.height = window.innerHeight;
    this.ratio = Math.min(1.5, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.width * this.ratio);
    this.canvas.height = Math.round(this.height * this.ratio);
    this.draw(0);
  }

  setAppearance({ theme, dark, motion }) {
    const id = THEME_IDS.includes(theme) ? theme : 'grid';
    if (this.theme === id && this.dark === dark && this.motion === motion) return;
    this.theme = id; this.dark = dark; this.motion = motion;
    if (!motion) {
      this.pointer.active = false;
      for (const p of this.particles) p.offsetX = p.offsetY = p.vx = p.vy = 0;
    }
    this.draw(0); this.schedule();
  }

  schedule() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null; this.previous = performance.now();
    if (this.motion && !document.hidden) this.frame = requestAnimationFrame(now => this.tick(now));
  }

  tick(now) {
    this.frame = null;
    const delta = Math.min(.033, (now - this.previous) / 1000);
    this.previous = now; this.time += delta;
    if (now - this.pointer.last > 100) {
      this.pointer.vx *= .85; this.pointer.vy *= .85;
    }
    this.draw(delta);
    if (this.motion && !document.hidden) this.frame = requestAnimationFrame(next => this.tick(next));
  }

  draw(delta) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    if (!this.sprites.has(this.theme)) this.sprites.set(this.theme, [0,1,2].map(i => sprite(this.theme, i)));
    const sprites = this.sprites.get(this.theme);
    const t = this.time;
    for (const p of this.particles) {
      const depth = Math.min(1, p.size / 72);
      const x = p.nx * this.width + Math.sin(t * p.speed + p.phase) * (15 + depth * 44);
      const y = p.ny * this.height + Math.cos(t * p.speed * .8 + p.phase) * (12 + depth * 29);
      const influence = this.motion ? stepElastic(p, this.pointer.x - x, this.pointer.y - y, this.pointer, delta) : 0;
      const strain = Math.min(.5, Math.hypot(p.offsetX, p.offsetY) / 70);
      const turn = Math.sin(t * (p.speed + .14) + p.phase);
      const size = (p.size * 2.3 + 9) * (1 + .12 * turn);
      const image = sprites[p.color];
      if (!image) continue;
      ctx.save();
      ctx.translate(x + p.offsetX, y + p.offsetY);
      ctx.rotate(Math.sin(p.rotation) * .66 + turn * .25 + influence * .24);
      ctx.scale((.80 + .20 * turn) * (1 + strain), 1 - strain * .22);
      ctx.globalAlpha = (this.dark ? .32 : .29) * (.60 + .40 * depth);
      ctx.drawImage(image, -size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }
}
