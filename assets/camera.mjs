import { openSocket } from './transport.mjs';
import { withMediaDeadline } from './media.mjs?v=0.1.6-stable01';
export const TARGET_FPS = 30;
const LANDMARKS_FLAG = 0x80000000;
const MAX_JPEG = 512 * 1024;

function encodeJpeg(canvas, preferSync, active, onFallback) {
  function sync() {
    if (!active()) return null;
    onFallback();
    const encoded = canvas.toDataURL('image/jpeg', 0.8);
    if (!encoded.startsWith('data:image/jpeg;base64,') || encoded.length > 4 * Math.ceil(MAX_JPEG / 3) + 24) return null;
    const bytes = Uint8Array.from(atob(encoded.slice(23)), ch => ch.charCodeAt(0));
    return bytes.buffer;
  }
  if (preferSync || typeof canvas.toBlob !== 'function') return Promise.resolve().then(sync);
  return new Promise(resolve => {
    let finished = false;
    const finish = blob => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(blob);
    };
    const timer = setTimeout(() => finish(null), 350);
    try { canvas.toBlob(finish, 'image/jpeg', 0.8); }
    catch { finish(null); }
  }).then(blob => {
    if (!active()) return null;
    if (!blob) return sync();
    return blob.size <= MAX_JPEG ? blob.arrayBuffer() : null;
  });
}

export class CameraStream {
  constructor(video, callbacks = {}) {
    this.video = video;
    this.callbacks = callbacks;
    this.canvas = document.createElement('canvas');
    this.context = this.canvas.getContext('2d', { alpha: false });
    this.generation = 0;
    this.active = false;
    this.showLandmarks = false;
  }

  async start(deviceId = '', externalMedia = null) {
    this.stop();
    const generation = ++this.generation;
    this.active = true;
    this.deviceId = deviceId;
    this.externalMedia = externalMedia;
    this.ownsMedia = !externalMedia;
    this.callbacks.state?.('正在開啟攝影機');
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
        throw new Error('攝影機需要 HTTPS 或本機 localhost。請使用 Chrome、Edge 或 Safari 開啟。');
      }
      const video = {
        frameRate: { ideal: TARGET_FPS, max: TARGET_FPS },
        ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }),
      };
      const media = externalMedia || await navigator.mediaDevices.getUserMedia({ video, audio: false });
      if (generation !== this.generation) { if (!externalMedia) media.getTracks().forEach(track => track.stop()); return; }
      this.media = media;
      if (this.video.srcObject !== media) this.video.srcObject = media;
      if (this.video.paused !== false) await withMediaDeadline(this.video.play(), 6000, '相機未能開始播放，請重新開啟相機。');
      if (generation !== this.generation) return;
      const track = media.getVideoTracks()[0];
      const settings = track.getSettings();
      if (this.ownsMedia) this.video.classList.toggle('unmirrored', settings.facingMode === 'environment');
      if (this.ownsMedia) track.onended = () => this.fail('攝影機已中斷，請檢查裝置後重新開始。');
      this.callbacks.media?.(settings);
      this.callbacks.state?.('正在連線至偵測服務');
      this.seq = this.lastResultSeq = this.lastSend = 0;
      this.sent = new Map();
      this.resultTimes = [];
      this.lastResult = performance.now();
      this.previewStart = this.previewFrames = this.lastVideoTime = null;
      this.fallbackFrames = 0;
      this.encodeBusy = false;
      this.ready = false;
      this.ws = openSocket('/api/detection/stream');
      const ws = this.ws;
      this.connectTimer = setTimeout(() => this.reconnect('等候偵測服務逾時，正在重新連線。'), 15000);
      ws.onopen = () => {
        if (generation !== this.generation) return;
        this.callbacks.state?.('正在初始化辨識');
        ws.send(JSON.stringify({ type: 'hello', client_time: performance.now(), model_status: true }));
      };
      ws.onmessage = event => {
        if (generation !== this.generation) return;
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        if (data.type === 'model_loading' && !this.ready) {
          this.callbacks.state?.('正在載入模型…', 'model-loading');
        } else if (data.type === 'ready') {
          clearTimeout(this.connectTimer);
          this.lastResult = performance.now();
          this.detectorId = data.detector_id;
          this.landmarksSupported = data.landmarks === true;
          this.ready = true;
          this.callbacks.state?.('等待辨識結果');
          this.firstResultTimer = setTimeout(() => this.reconnect('尚未收到辨識結果，正在重新連線。'), 6500);
        } else if (data.type === 'result' && data.detector_id === this.detectorId && data.seq > this.lastResultSeq) {
          const first = this.lastResultSeq === 0;
          this.lastResultSeq = data.seq;
          if (first) this.callbacks.state?.('偵測中');
          clearTimeout(this.firstResultTimer);
          this.retries = 0;
          const now = performance.now();
          this.lastResult = now;
          this.resultTimes.push(now);
          this.resultTimes = this.resultTimes.filter(t => t > now - 1000);
          const frame = this.sent.get(data.seq);
          data.client_latency = frame ? now - frame.captured : null;
          data.preview_size = frame?.previewSize;
          data.actual_fps = this.resultTimes.length >= 2 ? (this.resultTimes.length - 1) * 1000 / (now - this.resultTimes[0]) : 0;
          for (const seq of this.sent.keys()) if (seq <= data.seq) this.sent.delete(seq);
          this.callbacks.result?.(data);
        } else if (data.type === 'error') {
          this.callbacks.stale?.();
          if (data.recoverable) this.callbacks.message?.(data.message);
          else if (data.code === 'DETECTOR_IN_USE' && performance.now() - (this.lastOwnSocketClose ?? -Infinity) < 4000) {
            this.reconnect('正在接續本分頁的偵測，請稍候。');
          }
          else if (data.code === 'CAMERA_PAUSED' && this.media?.getVideoTracks().some(track => track.readyState !== 'ended')) {
            this.reconnect('攝影機仍開啟，正在重新接收影格。');
          }
          else if (data.code === 'RECONNECT_REQUIRED') this.reconnect('正在更新偵測連線，警示計時已重置。');
          else this.fail(data.message, data.code);
        }
      };
      ws.onclose = () => {
        if (generation === this.generation && this.active) this.reconnect('偵測連線中斷，正在重新連線。');
      };
      ws.onerror = () => this.callbacks.message?.('正在檢查偵測連線…');
      let rafMode = typeof this.video.requestVideoFrameCallback !== 'function';
      let lastNewFrame = performance.now();
      let syncJpeg = false;
      const schedule = () => {
        if (generation !== this.generation) return;
        this.rafMode = rafMode;
        this.frameId = rafMode
          ? requestAnimationFrame(now => tick(now, null))
          : this.video.requestVideoFrameCallback(tick);
      };
      const tick = (now, metadata) => {
        if (generation !== this.generation || Boolean(metadata) === rafMode) return;
        schedule();
        const mediaTime = metadata?.mediaTime ?? this.video.currentTime;
        if (!Number.isFinite(mediaTime) || mediaTime === this.lastVideoTime
            || (rafMode && (this.video.paused || this.video.readyState < 2))) return;
        this.lastVideoTime = mediaTime;
        lastNewFrame = performance.now();
        const frames = metadata?.presentedFrames ?? (this.fallbackFrames = (this.fallbackFrames ?? 0) + 1);
        if (this.previewStart === null) { this.previewStart = mediaTime; this.previewFrames = frames; }
        if (mediaTime - this.previewStart >= 1) {
          this.callbacks.preview?.((frames - this.previewFrames) / (mediaTime - this.previewStart));
          this.previewStart = mediaTime; this.previewFrames = frames;
        }
        // Small jitter tolerance prevents 30 Hz video callbacks being accidentally sampled at 15 Hz.
        if (!this.ready || this.encodeBusy || now - this.lastSend < 1000 / TARGET_FPS - 3 || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 65536) return;
        const width = this.video.videoWidth, height = this.video.videoHeight;
        if (!width || !height) return;
        const ratio = Math.min(1, 640 / Math.max(width, height));
        const w = Math.round(width * ratio), h = Math.round(height * ratio);
        if (this.canvas.width !== w) this.canvas.width = w;
        if (this.canvas.height !== h) this.canvas.height = h;
        const captured = performance.now();
        try { this.context.drawImage(this.video, 0, 0, w, h); }
        catch { this.callbacks.message?.('無法讀取相機影格，請關閉相機後重新開啟。'); return; }
        this.lastSend = now; this.encodeBusy = true;
        void (async () => {
          try {
            const jpeg = await encodeJpeg(this.canvas, syncJpeg, () => generation === this.generation, () => { syncJpeg = true; });
            if (!jpeg?.byteLength || jpeg.byteLength > MAX_JPEG || generation !== this.generation || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 65536) return;
            const seq = ++this.seq;
            const packet = new ArrayBuffer(12 + jpeg.byteLength);
            const header = new DataView(packet);
            header.setUint32(0, seq + (this.showLandmarks && this.landmarksSupported ? LANDMARKS_FLAG : 0), false); header.setFloat64(4, captured, false);
            new Uint8Array(packet, 12).set(new Uint8Array(jpeg));
            this.sent.set(seq, { captured, previewSize: [width, height] });
            while (this.sent.size > 60) this.sent.delete(this.sent.keys().next().value);
            ws.send(packet);
          } catch {
            if (generation === this.generation) this.callbacks.message?.('影格轉換或傳送失敗，請重新開始。');
          } finally { if (generation === this.generation) this.encodeBusy = false; }
        })();
      };
      schedule();
      this.watchdog = setInterval(() => {
        if (!rafMode && performance.now() - lastNewFrame > 400) {
          this.video.cancelVideoFrameCallback?.(this.frameId);
          rafMode = true;
          this.lastVideoTime = this.previewStart = null;
          this.fallbackFrames = 0;
          schedule();
        }
        if (this.ready && this.lastResultSeq > 0 && performance.now() - this.lastResult > 1000) {
          this.callbacks.stale?.();
          this.callbacks.message?.('超過一秒未收到有效辨識結果，警示已暫停。');
        }
      }, 250);
    } catch (error) {
      if (generation !== this.generation) return;
      const messages = {
        NotAllowedError: '攝影機權限未開啟。請在瀏覽器允許此網站使用攝影機。',
        NotFoundError: '找不到攝影機，請連接裝置後重試。',
        NotReadableError: '攝影機可能正被其他程式使用，請關閉占用程式後重試。',
        OverconstrainedError: '此鏡頭不支援要求的設定，請改選其他鏡頭。',
        AbortError: '攝影機啟動中斷，請重新開始。',
      };
      this.fail(messages[error.name] || error.message || '攝影機無法啟動。');
    }
  }

  reconnect(message) {
    const attempts = (this.retries || 0) + 1;
    const deviceId = this.deviceId;
    const externalMedia = this.externalMedia;
    this.stop();
    this.retries = attempts;
    this.callbacks.stale?.();
    if (attempts > 3) { this.fail('已嘗試重新連線三次，請確認網路後再開始。'); return; }
    this.callbacks.state?.('重新連線中');
    this.callbacks.message?.(message);
    this.reconnectTimer = setTimeout(() => this.start(deviceId, externalMedia), 1500);
  }

  fail(message, code) {
    this.stop();
    this.callbacks.error?.(message, code);
  }

  stop() {
    ++this.generation;
    const wasReady = this.ready;
    this.active = this.ready = false;
    clearTimeout(this.connectTimer); clearTimeout(this.firstResultTimer); clearTimeout(this.reconnectTimer); clearInterval(this.watchdog);
    if (this.frameId != null) {
      if (this.rafMode) cancelAnimationFrame(this.frameId);
      else this.video.cancelVideoFrameCallback?.(this.frameId);
      this.frameId = null;
    }
    if (this.ws) {
      if (wasReady) this.lastOwnSocketClose = performance.now();
      this.ws.onclose = null; this.ws.close(); this.ws = null;
    }
    if (this.media && this.ownsMedia) this.media.getTracks().forEach(track => { track.onended = null; track.stop(); });
    if (this.ownsMedia && this.media && this.video.srcObject === this.media) this.video.srcObject = null;
    this.media = null;
    this.callbacks.stopped?.();
  }
}
