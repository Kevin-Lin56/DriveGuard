const clamp = (n, low, high) => Math.max(low, Math.min(n, high));

export function fitWindow(rect, viewport, mode = 'move') {
  const vw = Math.max(1, viewport.width), vh = Math.max(1, viewport.height);
  const minWidth = Math.min(136, vw), minHeight = Math.min(92, vh);
  const resizing = mode === 'resize';
  const x = resizing ? clamp(rect.x, 0, vw - minWidth) : rect.x;
  const y = resizing ? clamp(rect.y, 0, vh - minHeight) : rect.y;
  const width = clamp(rect.width, minWidth, resizing ? vw - x : vw);
  const height = clamp(rect.height, minHeight, resizing ? vh - y : vh);
  return { x: clamp(x, 0, vw - width), y: clamp(y, 0, vh - height), width, height };
}

export function bindFloatingWindow(panel, header, resize, reset) {
  const home = panel.parentElement;
  const anchor = document.createComment('friend preview defaults here');
  home.insertBefore(anchor, panel);
  let active = null, custom = null;
  const viewport = () => ({width: document.documentElement.clientWidth, height: document.documentElement.clientHeight});
  function render(rect, mode) {
    custom = fitWindow(rect, viewport(), mode);
    if (panel.parentElement !== document.body) document.body.append(panel);
    panel.classList.add('remote-custom');
    const {x, y, width, height} = custom;
    Object.assign(panel.style, {left: x+'px', top: y+'px', width: width+'px', height: height+'px'});
  }
  reset.onclick = () => {
    active = custom = null;
    panel.classList.remove('remote-custom');
    for (const property of ['left','top','width','height']) panel.style.removeProperty(property);
    anchor.after(panel);
    reset.focus();
  };
  function apply(rect, mode, dx, dy) {
    rect = {x:rect.x,y:rect.y,width:rect.width,height:rect.height};
    const next = mode === 'move'
      ? {...rect, x: rect.x + dx, y: rect.y + dy}
      : {...rect, width: rect.width + dx, height: rect.height + dy};
    render(next, mode);
  }
  for (const [handle, mode] of [[header, 'move'], [resize, 'resize']]) {
    handle.addEventListener('pointerdown', event => {
      if (active || !event.isPrimary || event.button !== 0 || (mode === 'move' && event.target.closest('button'))) return;
      const rect = panel.getBoundingClientRect();
      if (!custom) render(rect, 'move');
      active = { id: event.pointerId, x: event.clientX, y: event.clientY, rect, mode };
      handle.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
  }
  window.addEventListener('pointermove', event => {
    if (active?.id !== event.pointerId) return;
    if (event.pointerType === 'mouse' && !(event.buttons & 1)) { active = null; return; }
    apply(active.rect, active.mode, event.clientX - active.x, event.clientY - active.y);
  }, true);
  for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, event => {
    if (active?.id === event.pointerId) active = null;
  }, true);
  window.addEventListener('blur', () => { active = null; });
  for (const [handle, mode] of [[header, 'move'], [resize, 'resize']]) {
    handle.addEventListener('keydown', event => {
      if (event.target !== handle) return;
      const delta = {ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1]}[event.key];
      if (!delta) return;
      event.preventDefault();
      const step = event.shiftKey ? 32 : 8;
      apply(panel.getBoundingClientRect(), mode, delta[0]*step, delta[1]*step);
      handle.focus();
    });
  }
  window.addEventListener('resize', () => { if (custom) render(custom, 'move'); });
}
