export function projectPoint(x, y, width, height, videoWidth, videoHeight, mirrored) {
  if (![x,y,width,height,videoWidth,videoHeight].every(Number.isFinite) || x<0 || x>1 || y<0 || y>1 ||
      Math.min(width,height,videoWidth,videoHeight)<=0) return null;
  const scale = Math.min(width/videoWidth, height/videoHeight);
  const w = videoWidth*scale, h = videoHeight*scale;
  return [(width-w)/2+(mirrored ? 1-x : x)*w, (height-h)/2+y*h];
}

export const LANDMARK_RADIUS = 1.35;
export function projectPreviewPoint(x, y, frame, image, videoWidth, videoHeight, mirrored) {
  if (!Number.isFinite(frame.left) || !Number.isFinite(frame.top)
      || !Number.isFinite(image.left) || !Number.isFinite(image.top)) return null;
  const point = projectPoint(x, y, image.width, image.height, videoWidth, videoHeight, mirrored);
  if (!point) return null;
  return [image.left - frame.left + point[0], image.top - frame.top + point[1]];
}

const COLORS = {eye:'#70f5ff',mouth:'#ffcb73',pose:'#a5ff90'};
export class LandmarkOverlay {
  constructor(canvas, video) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.video = video;
    this.enabled = false;
    this.points = null;
    const resize = new ResizeObserver(() => this.draw());
    resize.observe(canvas.parentElement);
    resize.observe(video);
    video.addEventListener('resize', () => this.draw());
    video.addEventListener('emptied', () => this.clear());
  }
  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) this.clear();
  }
  clear() {
    this.points = this.frameSize = null;
    this.canvas.hidden = true;
    this.context?.clearRect(0,0,this.canvas.width,this.canvas.height);
  }
  update(points, frameSize) {
    if (!this.enabled || !points || typeof points !== 'object') return this.clear();
    this.points = points;
    this.frameSize = frameSize;
    this.draw();
  }
  draw() {
    if (!this.enabled || !this.points || !this.context) return;
    const {canvas,video,context} = this;
    const frame = canvas.parentElement.getBoundingClientRect();
    const image = video.getBoundingClientRect();
    const {width,height} = frame;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (this.frameSize && (this.frameSize[0] !== vw || this.frameSize[1] !== vh)) return this.clear();
    if (Math.min(width,height,image.width,image.height,vw,vh) <= 0) { canvas.hidden = true; return; }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width*dpr)) canvas.width = Math.round(width*dpr);
    if (canvas.height !== Math.round(height*dpr)) canvas.height = Math.round(height*dpr);
    context.setTransform(canvas.width/width,0,0,canvas.height/height,0,0);
    context.clearRect(0,0,width,height);
    const mirrored = !video.classList.contains('unmirrored');
    let plotted = false;
    for (const [group,color] of Object.entries(COLORS)) {
      const dots = this.points[group];
      if (!Array.isArray(dots)) continue;
      context.fillStyle = color;
      context.strokeStyle = '#101827';
      context.lineWidth = 0.625;
      context.beginPath();
      for (const dot of dots) {
        if (!Array.isArray(dot)) continue;
        const point = projectPreviewPoint(dot[0],dot[1],frame,image,vw,vh,mirrored);
        if (!point) continue;
        const [x,y] = point;
        context.moveTo(x+LANDMARK_RADIUS,y); context.arc(x,y,LANDMARK_RADIUS,0,2*Math.PI);
        plotted = true;
      }
      context.fill();
      context.stroke();
    }
    canvas.hidden = !plotted;
  }
}
