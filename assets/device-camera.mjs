import { FatigueAlert } from './device-alert-logic.mjs?v=1.0.2-preview01';
import { withMediaDeadline } from './media.mjs?v=0.1.6-stable01';
import { openSocket, deviceFrameUrl } from './transport.mjs';
export const TARGET_FPS = 30;
const BOOT_MS=12000, LOAD_IDLE_MS=65000, LOAD_LIMIT_MS=150000, LOAD_ATTEMPTS=2;
const WARM_PROBE_MS=3500, FIRST_FRAME_MS=5000;
let ready, loaded=false, loadPhase=0, frameElement, frameWindow, frameSequence=0, serial=0, queue=Promise.resolve();
const pending=new Map();
const stages={bridge:'連線至模型載入器',download:'下載模型資源',mediapipe:'載入 MediaPipe',onnx:'載入 ONNX Runtime',opencv:'載入 OpenCV'};
let modelStage='bridge';
function reportModelStage(stage) {
  if (!Object.hasOwn(stages,stage)) return;
  modelStage=stage;
  const phase=Object.keys(stages).indexOf(stage);
  if(phase>loadPhase) {
    loadPhase=phase;
    for(const item of pending.values()) if(item.type==='load') item.extend();
  }
  dispatchEvent(new CustomEvent('driveguard:model-stage',{detail:stages[stage]}));
}
function modelFailure(stage, {timeout=false, status=''}={}) {
  const detail = timeout ? '逾時' : '失敗';
  return Object.assign(new Error((stages[stage] || stages.bridge) + detail +
    (/^[45]\d\d$/.test(status) ? '（HTTP '+status+'）' : '') + '。'), {code:'MODEL_LOAD_FAILED'});
}
function disposeBridge(){
  loaded=false;
  for(const [id,item] of pending){
    clearTimeout(item.timer);pending.delete(id);item.reject(new Error('裝置端辨識連線已重設。'));
  }
  const obsolete=frameElement;
  frameElement=frameWindow=null;
  obsolete?.remove();
}
async function startBridge(){
  const remoteUrl=await deviceFrameUrl();
  return new Promise((resolve,reject)=>{
    loadPhase=0;reportModelStage('bridge');
    const frame=frameElement=document.createElement('iframe');
    frame.hidden=true;frame.title='裝置端辨識';frame.sandbox='allow-scripts';
    const url=new URL(remoteUrl || './device/frame.html?v=1.0.4-modelrestart01',import.meta.url);if(!remoteUrl)url.searchParams.set('attempt',String(++frameSequence));frame.referrerPolicy='no-referrer';frame.src=url.href;
    function done(error){
      clearTimeout(timer);removeEventListener('message',hello);
      frame.removeEventListener('error',failed);
      if(error)reject(error); else resolve();
    }
    function hello(event){
      if(event.source!==frameWindow||event.origin!=='null'||event.data?.bridge!=='ready')return;
      done();
    }
    const failed=()=>done(modelFailure('bridge'));
    const timer=setTimeout(()=>done(modelFailure('bridge',{timeout:true})),BOOT_MS);
    addEventListener('message',hello);
    frame.addEventListener('error',failed,{once:true});
    try{document.body.append(frame);frameWindow=frame.contentWindow;}catch(error){done(error);}
  }).then(()=>request('load',{},[],LOAD_IDLE_MS));
}
function initBridge(){
  ready??=(async()=>{
    for(let attempt=0;attempt<LOAD_ATTEMPTS;attempt++){
      try{const result=await startBridge();loaded=true;return result;}catch(error){
        disposeBridge();
        // A fresh frame makes a fresh model authorization request and avoids reusing a failed module cache.
        if(attempt+1===LOAD_ATTEMPTS)throw error;
        await new Promise(resolve=>setTimeout(resolve,250));
      }
    }
  })().catch(error=>{ready=null;throw error;});
  return ready;
}
// Keep the loaded engine across ordinary stops. Verify the cached bridge after
// the previous frame drains, since a retained iframe can stop responding.
function prepareForDetection(isCurrent) {
  const prepare=queue.then(async()=>{
    if(!isCurrent())return;
    if(loaded){
      try {
        if(await request('load',{},[],WARM_PROBE_MS,'probe')===true)return;
      } catch {}
      ready=null;disposeBridge();
      if(!isCurrent())return;
    }
    await initBridge();
  });
  queue=prepare.catch(()=>{});
  return prepare;
}
export const preloadDeviceModels = () => initBridge();
export function resetDeviceModels(){ready=null;disposeBridge();}
addEventListener('message',event=>{
  if(event.source!==frameWindow||event.origin!=='null')return;
  if (event.data?.modelStage) { reportModelStage(event.data.modelStage); return; }
  const id=event.data?.id,item=pending.get(id);
  if(!item)return;
  pending.delete(id);clearTimeout(item.timer);
  if (event.data.error && item.type==='load') item.reject(modelFailure(event.data.modelErrorStage,{status:event.data.httpStatus}));
  else if(event.data.error)item.reject(new Error(event.data.error));else item.resolve(event.data.result);
});
function request(type, params, transfer, timeout, kind=type){
  const id=++serial;
  return new Promise((resolve,reject)=>{
    const limit=performance.now()+(kind==='load'?LOAD_LIMIT_MS:timeout);
    const item={resolve,reject,type:kind,timer:null,extend(){
      clearTimeout(this.timer);
      this.timer=setTimeout(()=>{
        pending.delete(id);
        reject(kind==='load'?modelFailure(modelStage,{timeout:true}):
          Object.assign(new Error('裝置端處理逾時。'),{code:'MODEL_BRIDGE_TIMEOUT'}));
      },Math.max(0,Math.min(timeout,limit-performance.now())));
    }};
    pending.set(id,item);item.extend();
    try{frameWindow.postMessage({id,type,...params},'*',transfer);}
    catch(error){clearTimeout(item.timer);pending.delete(id);params.bitmap?.close();reject(error);}
  });
}
export class CameraStream {
  constructor(video, callbacks = {}) {
    this.video=video; this.callbacks=callbacks;
    this.alert=new FatigueAlert(); this.generation=0; this.active=false; this.showLandmarks=false;
    this.retries=0; this.eventSequence=0;
  }
  async start(_deviceId='', media=null) {
    this.stop();
    const token=++this.generation;
    this.active=true;
    this.lastDraw=-Infinity; this.lastVideo=-1; this.frameTimes=[]; this.resultTimes=[];
    this.lastResult=performance.now();
    try {
      if (!window.isSecureContext || !media?.getVideoTracks().length) throw new Error('請先開啟此頁面的相機權限。');
      this.media=media; const track=media.getVideoTracks()[0];
      this.callbacks.media?.(track.getSettings());
      this.recovered=false;this.recovering=false;
      this.callbacks.state?.(loaded?'正在確認裝置端模型…':'正在載入裝置端模型…','model-loading');
      await prepareForDetection(()=>this.current(token));
      if (!this.current(token)) return;
      this.callbacks.state?.('正在確認登入…');
      await this.connect(token);
      if (!this.current(token)) return;
      this.lastResult=performance.now(); this.firstResult=false;
      this.callbacks.state?.('等待第一個辨識結果…');
      this.watchdog=setInterval(()=> {
        if (!this.current(token)) return;
        if (track.readyState==='ended') { this.fail('攝影機已中斷，請重新開啟。'); return; }
        if (this.recovering) return;
        if (!this.firstResult) {
          if (performance.now()-this.lastResult>12000) this.fail('模型已就緒，但等待第一個辨識結果逾時。請確認畫面後重試。');
          return;
        }
        if (performance.now()-this.lastResult>500 && !this.stale) {
          this.stale=true;this.alert.reset();this.event=null;this.level='Online';this.callbacks.stale?.();
        }
      },120);
      this.schedule(token);
    } catch (error) {
      if (this.current(token)) this.fail(error.message,error.code);
    }
  }
  current(token) { return this.active && token===this.generation && !document.hidden; }
  async connect(token) {
    const ws=this.ws=openSocket('/api/detection/device-status');
    await withMediaDeadline(new Promise((resolve,reject)=>{
      let ready=false;
      ws.onmessage=({data})=>{
        if (!this.current(token)) return;
        try {
          const m=JSON.parse(data);
          if (m.type==='ready' && !ready) {
            ready=true;this.level='Online';
            const send=()=>{
              if(this.current(token)&&ws.readyState===WebSocket.OPEN) ws.send(this.level);
            };
            send(); this.heartbeat=setInterval(send,1000);
            resolve();
          } else if(m.type==='error') {
            const error=Object.assign(new Error(m.message),{code:m.code});
            if(ready)this.fail(error.message,error.code);else reject(error);
          }
        } catch { if(!ready)reject(new Error('無法驗證偵測會話。')); }
      };
      ws.onclose=()=>{
        if(!this.current(token))return;
        if(ready)this.fail('與網站的狀態連線已中斷，請重新開始。');
        else reject(new Error('與網站的登入驗證連線未建立。'));
      };
      ws.onerror=()=>{if(!ready)reject(new Error('無法連線至網站。'));};
    }), 6500, '網站狀態連線逾時。');
  }
  schedule(token) {
    if(!this.current(token))return;
    const next=()=> {
      if(!this.current(token))return;
      this.frame=null;
      queue=queue.then(()=>this.process(token)).catch(async error=>{
        if(!this.current(token))return;
        if(error.code==='MODEL_BRIDGE_TIMEOUT'){
          ready=null;disposeBridge();
          if(!this.firstResult&&!this.recovered){
            this.recovered=true;this.recovering=true;
            this.callbacks.state?.('模型沒有回應，正在重新載入…','model-loading');
            try{
              await initBridge();
              if(!this.current(token))return;
              this.recovering=false;this.lastResult=performance.now();this.lastVideo=-1;
              this.callbacks.state?.('等待第一個辨識結果…');
              return;
            } catch(retryError){
              if(this.current(token))this.fail(retryError.message,retryError.code);
              return;
            }
          }
          this.fail('裝置端模型回應逾時，可重試載入模型。','MODEL_LOAD_FAILED');
        } else if(!this.firstResult) this.fail('模型已就緒，但首個影格無法辨識。可重新開始偵測。');
        else this.fail('裝置端辨識中止，未切換至伺服器。可以重新開始。');
      });
      queue.then(()=>this.schedule(token));
    };
    this.frame=this.video.requestVideoFrameCallback ? this.video.requestVideoFrameCallback(next) : requestAnimationFrame(next);
  }
  async process(token) {
    const v=this.video;
    const captured=performance.now();
    if(!this.current(token)||v.readyState<2||v.currentTime===this.lastVideo||captured-this.lastDraw<1000/TARGET_FPS-2)return;
    const w=v.videoWidth,h=v.videoHeight;
    if(!w||!h)return;
    this.lastDraw=captured;this.lastVideo=v.currentTime;
    const track=this.media.getVideoTracks()[0];
    const bitmap=await createImageBitmap(v);
    if(!this.current(token)){bitmap.close();return;}
    const result=await request('frame',{bitmap,captured,landmarks:this.showLandmarks,sourceKey:token},[bitmap],this.firstResult?2000:FIRST_FRAME_MS);
    if(!this.current(token)||v.videoWidth!==w||v.videoHeight!==h||this.media.getVideoTracks()[0]!==track)return;
    const done=performance.now();
    if(done-captured>1000){
      this.alert.reset();this.event=null;this.level='Online';this.callbacks.stale?.();return;
    }
    this.lastResult=done;this.stale=false;this.firstResult=true;
    const {enhanced, ...analysis}=result;
    this.callbacks.frame?.(enhanced);
    const level=analysis.level;
    const alertLevel=this.alert.observe(level,captured,done);
    const newLevel=alertLevel??'Online';
    if(newLevel!==this.level){
      this.level=newLevel;
      this.event=alertLevel ? 'local-'+(++this.eventSequence) : null;
    }
    const fps=(arr, time)=>{
      arr.push(time);while(arr[0]<time-1000)arr.shift();
      return arr.length>1?1000*(arr.length-1)/(time-arr[0]):null;
    };
    this.callbacks.preview?.(fps(this.frameTimes,captured));
    this.callbacks.result?.({
      result: this.showLandmarks?analysis:{...analysis,landmarks:null},
      alert:{event_id:this.event,level:alertLevel,message:alertLevel==='Severe'?'起床了～':'該休息了～',
        continuous_seconds:this.alert.since===null?0:(captured-this.alert.since)/1000,sound:alertLevel==='Severe'},
      preview_size:[w,h],actual_fps:fps(this.resultTimes,done),client_latency:done-captured,
    });
  }
  fail(message,code) { this.stop();this.callbacks.error?.(message,code); }
  stop() {
    this.generation++;this.active=false;this.alert.reset();this.event=null;this.stale=false;
    if(this.frame!=null){if(this.video.cancelVideoFrameCallback)this.video.cancelVideoFrameCallback(this.frame);else cancelAnimationFrame(this.frame);}
    this.frame=null;clearInterval(this.heartbeat);clearInterval(this.watchdog);
    if(this.ws){this.ws.onclose=this.ws.onerror=this.ws.onmessage=null;this.ws.close();this.ws=null;}
    this.callbacks.stopped?.();
  }
}

