// Static Pages front end, with a pinned API origin. No cookie or durable bearer storage.
const endpoint = globalThis.document?.documentElement?.dataset.apiOrigin || '';
export const independentFrontend = !!endpoint;
let bearer = '', csrf = '';
export function setSession(value) {
  if (independentFrontend && !/^[A-Za-z0-9_-]{64}$/.test(value || '')) throw new Error('帳號服務未回傳有效登入憑證。');
  bearer = independentFrontend ? value : '';
}
export function forgetSession() { bearer=''; csrf=''; }
export function setCsrf(value) { csrf=value || ''; }
function apiUrl(path) {
  if (!path.startsWith('/api/') || path.startsWith('//')) throw new Error('無效 API 路徑。');
  return independentFrontend ? new URL(path,endpoint).href : path;
}
export function apiFetch(path, options={}) {
  const headers=new Headers(options.headers || {});
  if (independentFrontend && bearer) headers.set('Authorization','Bearer '+bearer);
  return fetch(apiUrl(path), {...options, headers, credentials:independentFrontend?'omit':'same-origin', cache:'no-store'});
}
export function openSocket(path) {
  const url=new URL(path,independentFrontend?endpoint:(location.protocol+"//"+location.host));
  url.protocol=url.protocol==='https:'?'wss:':'ws:';
  if (!independentFrontend) return new WebSocket(url);
  if (!bearer) throw new Error('請先登入。');
  return new WebSocket(url,['driveguard-v1','auth.'+bearer]);
}
export async function deviceFrameUrl() {
  if (!independentFrontend) return null;
  if (!bearer) throw new Error('請先登入。');
  const response=await apiFetch('/api/device/frame-ticket',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:'{}'});
  if (!response.ok) throw new Error('無法取得模型載入憑證。');
  const {path}=await response.json();
  if (!/^\/__device_frame\/[A-Za-z0-9_-]{43}$/.test(path)) throw new Error('無效模型憑證。');
  return new URL(path,endpoint).href;
}
