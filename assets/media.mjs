// Never request permission here: only the user's camera action opens a stream.
export class CameraInventory {
  constructor(mediaDevices, render) {
    this.mediaDevices = mediaDevices;
    this.render = render;
    this.generation = 0;
  }
  async refresh() {
    const generation = ++this.generation;
    try {
      const supplied = await this.mediaDevices?.enumerateDevices?.();
      if (!supplied || generation !== this.generation) return;
      const cameras = new Map();
      for (const device of supplied) {
        if (device.kind !== 'videoinput' || !device.deviceId) continue;
        if (!cameras.has(device.deviceId)) {
          cameras.set(device.deviceId, { id: device.deviceId, label: device.label || '攝影機 ' + (cameras.size + 1) });
        }
      }
      this.render([...cameras.values()]);
    } catch {
      // Keep the last useful list if the browser cannot enumerate right now.
    }
  }
}

// Bound media operations without letting a late permission response leave the camera on.
export function withMediaDeadline(task, ms, message, onLate) {
  let late = false;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { late = true; reject(new Error(message)); }, ms);
  });
  const guarded = Promise.resolve(task).then(value => {
    if (late) onLate?.(value);
    return value;
  });
  return Promise.race([guarded, deadline]).finally(() => clearTimeout(timer));
}

export class PortraitPreview {
  constructor(video, canvas) {
    this.video = video; this.canvas = canvas;
    this.context = canvas.getContext('2d', {alpha:false});
  }
  reset() {
    cancelAnimationFrame(this.frame);
    this.frame = null; this.mediaTime = null; this.paintAt = -Infinity; this.key = '';
    this.canvas.hidden = true;
    this.video.removeAttribute('data-canvas-preview');
  }
  sync(enabled) {
    if (!enabled || !this.context || !this.video.srcObject) {
      if (this.source || this.frame != null) this.reset();
      this.source = null;
      return;
    }
    if (this.source === this.video.srcObject && this.frame != null) return;
    this.reset();
    this.source = this.video.srcObject;
    const tick = now => {
      if (this.video.srcObject !== this.source) return this.sync(false);
      this.frame = requestAnimationFrame(tick);
      const {videoWidth:w, videoHeight:h, currentTime} = this.video;
      if (w <= 0 || h <= 0 || this.video.readyState < 2 || !this.video.hasAttribute('data-preview-fitted')) return;
      const mirrored = !this.video.classList.contains('unmirrored');
      const key = [w,h,mirrored].join(':');
      if (key === this.key && (currentTime === this.mediaTime || now-this.paintAt < 30)) return;
      const {canvas,context} = this;
      const k = Math.min(1,960/Math.max(w,h));
      const cw = Math.max(1,Math.round(w*k)), ch = Math.max(1,Math.round(h*k));
      if (canvas.width !== cw) canvas.width = cw;
      if (canvas.height !== ch) canvas.height = ch;
      context.setTransform(mirrored ? -1 : 1,0,0,1,mirrored ? cw : 0,0);
      try { context.drawImage(this.video,0,0,cw,ch); }
      catch {
        // Keep the native preview available if pixels cannot be drawn.
        canvas.hidden = true; this.video.removeAttribute('data-canvas-preview'); return;
      }
      this.key = key; this.mediaTime = currentTime; this.paintAt = now;
      canvas.hidden = false; this.video.setAttribute('data-canvas-preview','');
    };
    this.frame = requestAnimationFrame(tick);
  }
}

export class LocalMedia {
  constructor(video, changed) {
    this.video = video; this.changed = changed;
    this.stream = new MediaStream(); this.previewStream = null; this.previewTrack = null; this.videoGeneration = this.audioGeneration = 0;
  }

  get videoOn() { return this.stream.getVideoTracks().some(track => track.readyState !== 'ended'); }
  get audioOn() { return this.stream.getAudioTracks().some(track => track.readyState !== 'ended'); }

  get previewSize() {
    if (!this.videoOn || this.video.srcObject !== this.previewStream || this.video.readyState < 2) return null;
    const { videoWidth, videoHeight } = this.video;
    return videoWidth > 0 && videoHeight > 0 ? [videoWidth, videoHeight] : null;
  }

  get previewResolution() { return this.previewSize?.join(' × ') ?? ''; }

  fitPreview(frame) {
    const dimensions = this.previewSize;
    const {width,height} = frame.getBoundingClientRect();
    const {style} = this.video;
    const fitted = !!dimensions && width > 0 && height > 0;
    this.video.toggleAttribute('data-awaiting-camera-frame', this.videoOn && !fitted);
    this.video.toggleAttribute('data-preview-fitted', fitted);
    if (!fitted) {
      style.removeProperty('width'); style.removeProperty('height');
      return;
    }
    const scale = Math.min(width/dimensions[0], height/dimensions[1]);
    style.width = (dimensions[0]*scale)+'px';
    style.height = (dimensions[1]*scale)+'px';
  }

  async setVideo(on, deviceId = '') {
    const generation = ++this.videoGeneration;
    if (on && this.videoOn && (!deviceId || deviceId === this.deviceId)) return;
    this.remove('video'); this.refresh();
    if (!on) return;
    if (globalThis.isSecureContext === false || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('請使用 HTTPS，並在 Safari 或 Chrome 開啟此網頁。');
    }
    const media = await withMediaDeadline(navigator.mediaDevices.getUserMedia({ audio: false, video: {
      frameRate: { ideal: 30, max: 30 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }),
    } }), 12000, '等待相機權限或鏡頭啟動逾時，請確認權限後再試。', late => late.getTracks().forEach(track => track.stop()));
    if (generation !== this.videoGeneration) { media.getTracks().forEach(track => track.stop()); return; }
    const track = media.getVideoTracks()[0];
    this.deviceId = track.getSettings().deviceId || deviceId;
    this.videoLabel = track.label || '';
    this.attach(track); this.refresh();
    try {
      await withMediaDeadline(this.video.play(), 6000, '相機未能開始播放，請重新開啟相機。');
    } catch (error) {
      if (generation !== this.videoGeneration) return;
      this.remove('video'); this.refresh();
      throw error;
    }
  }

  async setAudio(on) {
    const generation = ++this.audioGeneration;
    if (on && this.audioOn) return;
    this.remove('audio'); this.refresh();
    if (!on) return;
    const media = await navigator.mediaDevices.getUserMedia({ video: false, audio: { echoCancellation: true, noiseSuppression: true } });
    if (generation !== this.audioGeneration) { media.getTracks().forEach(track => track.stop()); return; }
    this.attach(media.getAudioTracks()[0]); this.refresh();
  }

  attach(track) {
    this.stream.addTrack(track);
    track.onended = () => { this.stream.removeTrack(track); this.refresh(); };
  }

  remove(kind) {
    for (const track of this.stream.getTracks().filter(track => track.kind === kind)) {
      track.onended = null; track.stop(); this.stream.removeTrack(track);
    }
  }

  refresh() {
    const track = this.stream.getVideoTracks().find(t => t.readyState !== 'ended');
    // Keep the camera preview on a video-only stream. Some browsers restart
    // playback when audio tracks are added to or removed from its source.
    if (track !== this.previewTrack) {
      this.previewTrack = track;
      this.previewStream = track ? new MediaStream([track]) : null;
    }
    const source = this.previewStream;
    this.video.classList?.toggle('unmirrored', track?.getSettings().facingMode === 'environment');
    if (this.video.srcObject !== source) this.video.srcObject = source;
    this.changed?.({ video: this.videoOn, audio: this.audioOn, stream: this.stream });
  }

  stop() {
    ++this.videoGeneration; ++this.audioGeneration;
    this.remove('video'); this.remove('audio'); this.refresh();
  }
}
