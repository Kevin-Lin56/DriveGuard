import { CameraStream, TARGET_FPS, preloadDeviceModels, resetDeviceModels } from './device-camera.mjs?v=1.1.1';
import { ALERT_SECONDS } from './device-alert-logic.mjs?v=1.0.2-preview01';
import { AmbientBackground, THEME_IDS } from './background.mjs?v=0.1.6-theme01';
import { detailTone } from './detail-tone.mjs?v=0.1.5-ui2';
import { LocalMedia, CameraInventory, PortraitPreview } from './media.mjs?v=1.0.3-camera01';
import { FriendsClient } from './friends.mjs?v=1.1.1';
import { bindFloatingWindow } from './floating-window.mjs';
import { LandmarkOverlay } from './landmarks.mjs?v=0.1.6-points01';

import { independentFrontend, apiFetch, setSession, forgetSession, setCsrf } from './transport.mjs';
const $ = id => document.getElementById(id);
const state = { csrf: '', user: null, register: false, heartbeat: null, lastActivity: Date.now(), alertEvent: null, soundLoop: null };
let localMedia, social;
const preferences = (() => {
  try { return JSON.parse(localStorage.getItem('driveguard-appearance')) || {}; } catch { return {}; }
})();
const background = new AmbientBackground($('ambient-canvas'));
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
preferences.theme = THEME_IDS.includes(preferences.theme) ? preferences.theme : 'grid';
preferences.mode = ['dark', 'light', 'system'].includes(preferences.mode) ? preferences.mode : 'system';
preferences.motion = preferences.motion ?? !reducedMotion.matches;
preferences.volume = Number.isFinite(preferences.volume) ? Math.min(100, Math.max(0, preferences.volume)) : 50;

function applyAppearance() {
  document.documentElement.dataset.theme = preferences.theme;
  document.documentElement.dataset.mode = preferences.mode === 'system' ? (systemDark.matches ? 'dark' : 'light') : preferences.mode;
  document.documentElement.dataset.motion = preferences.motion && !reducedMotion.matches ? 'on' : 'off';
  background.setAppearance({ theme: preferences.theme, dark: document.documentElement.dataset.mode === 'dark', motion: preferences.motion && !reducedMotion.matches });
  const dark = document.documentElement.dataset.mode === 'dark';
  $('mode-sun').toggleAttribute('hidden', dark); $('mode-moon').toggleAttribute('hidden', !dark);
  $('mode-toggle').setAttribute('aria-pressed', String(dark));
  $('mode-toggle').title = dark ? '目前為暗色模式，按一下切換亮色模式' : '目前為亮色模式，按一下切換暗色模式';
  $('theme').value = preferences.theme; $('motion').checked = preferences.motion;
  $('volume').value = preferences.volume; $('volume-value').textContent = `${preferences.volume}%`;
  try { localStorage.setItem('driveguard-appearance', JSON.stringify(preferences)); } catch { /* Private browsing may disable storage. */ }
}
systemDark.addEventListener('change', applyAppearance);
reducedMotion.addEventListener('change', applyAppearance);
for (const id of ['theme', 'motion', 'volume']) $(id).addEventListener('input', () => {
  preferences[id] = id === 'motion' ? $(id).checked : id === 'volume' ? Number($(id).value) : $(id).value;
  applyAppearance();
  if (id === 'volume') $('sound-message').textContent = preferences.volume === 0 ? '目前音量為 0，重度疲勞仍會顯示紅色警示。' : '';
});
$('mode-toggle').onclick = () => {
  preferences.mode = document.documentElement.dataset.mode === 'dark' ? 'light' : 'dark';
  applyAppearance();
};
applyAppearance();

function toast(message) {
  clearTimeout(state.toastTimer); $('toast').textContent = message; $('toast').hidden = false;
  state.toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000);
}

async function api(path, data, method = data === undefined ? 'GET' : 'POST', retry = true) {
  if (independentFrontend && data !== undefined && !state.csrf) await ensureBootstrap();
  const response = await apiFetch(path, {
    method,
    headers: data === undefined ? {} : { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  let body;
  try { body = await response.json(); } catch { throw new Error('伺服器未回傳有效資料，請稍後再試。'); }
  if (!response.ok) {
    // A request rejected by the CSRF middleware did not reach the handler.
    if (body.code === 'CSRF_REJECTED' && data !== undefined && retry) {
      state.csrf = (await api('/api/bootstrap')).csrf; setCsrf(state.csrf);
      return api(path, data, method, false);
    }
    const error = new Error(body.message || (response.status === 422 ? '請檢查輸入內容。' : '操作失敗，請稍後再試。'));
    error.code = body.code; error.status = response.status;
    if (state.user && error.code === 'SESSION_REPLACED') entry(error.message);
    throw error;
  }
  if (path === '/api/auth/login' || path === '/api/auth/register') setSession(body.access_token);
  return body;
}

let bootstrapPending;
async function ensureBootstrap() {
  if (state.csrf) return;
  bootstrapPending ||= api('/api/bootstrap').then(data => {
    state.csrf=data.csrf; setCsrf(state.csrf);
    state.emailResetAvailable=data.email_reset_available;
    if (!$('reset-panel').hidden) showEmailResetStatus();
    $('version').textContent=data.version; $('setup-notice').hidden=data.admin_initialized;
  }).finally(()=>{bootstrapPending=null;});
  return bootstrapPending;
}

async function submit(form, messageId, action) {
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach(b => { b.disabled = true; });
  if (messageId) $(messageId).textContent = '';
  try { await action(); }
  catch (error) { if (messageId) $(messageId).textContent = error.message; else toast(error.message); }
  finally { buttons.forEach(b => { b.disabled = false; }); }
}

function entry(message = '') {
  cancelCameraResume();
  camera.stop(); stopFriendSharing(); social?.disconnect(); localMedia?.stop(); clearInterval(state.heartbeat); state.user = null;
  if (independentFrontend) { forgetSession(); state.csrf=''; resetDeviceModels(); if(qrObjectUrl) URL.revokeObjectURL(qrObjectUrl); qrObjectUrl=''; $('qrcode').removeAttribute('src'); }
  $('remote-view').hidden = true; $('remote-camera').srcObject = null; state.remoteUserId = null;
  state.shareRequests = []; state.friends = [];
  renderFriendRequests([]); renderShareRequests([]); renderFriendRows([]);
  $('friends-notification').hidden = true; $('friends-toggle').setAttribute('aria-label', '好友');
  setLandmarks(false);
  showFriends(false); showRules(false);
  $('workspace').hidden = true; $('entrance').hidden = false; $('logout').hidden = true;
  $('admin-button').hidden = true; $('password-settings').hidden = true;
  document.body.classList.remove('signed-in');
  $('entry-error').textContent = message;
  setSettings(false); setReset(false); $('admin-dialog').close(); $('friends-dialog').close(); hideSecret();
  $('password').value = $('confirm-password').value = $('registrationCode').value = $('newRegistrationCode').value = '';
}

function loggedIn(user) {
  state.user = user; state.lastActivity = Date.now(); backgroundPresenceSent = false;
  document.body.classList.add('signed-in');
  $('entrance').hidden = true; $('workspace').hidden = false; $('logout').hidden = false;
  $('password-settings').hidden = false; $('admin-button').hidden = user.role !== 'admin';
  $('welcome').textContent = user.name;
  $('auth-form').reset(); authMode(false);
  stopFriendSharing(); social.connect();
  clearInterval(state.heartbeat);
  state.heartbeat = setInterval(() => { void refreshPresence(); }, 15000);
}

let backgroundPresenceSent = false, foregroundPresence = null;
function markBackgroundPresence() {
  if (!state.user || backgroundPresenceSent) return;
  backgroundPresenceSent = true;
  // A single keepalive records when the page was left, without extending online presence.
  void apiFetch('/api/presence/heartbeat', {
    method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': state.csrf },
    body: JSON.stringify({ active: true, foreground: false }),
  }).catch(() => {});
}
async function refreshPresence(returning = false) {
  const user = state.user;
  if (!user || document.hidden || !navigator.onLine) return false;
  if (foregroundPresence?.user === user && !returning) return foregroundPresence.promise;
  const pending = { user, promise: null };
  foregroundPresence = pending;
  pending.promise = (async () => {
    try {
      await api('/api/presence/heartbeat', { active: returning || camera.active || Date.now() - state.lastActivity < 16000 });
      return state.user === user && !document.hidden;
    } catch (error) {
      if (state.user === user && error.status === 401) entry(error.message);
      // A temporary network or server error is not a logout.
      return false;
    }
  })();
  try { return await pending.promise; }
  finally { if (foregroundPresence === pending) foregroundPresence = null; }
}
async function returnToPage() {
  const returning = backgroundPresenceSent;
  backgroundPresenceSent = false;
  if (await refreshPresence(returning)) await resumePreview();
}

function authMode(register) {
  state.register = register;
  setReset(false);
  $('reset-toggle').hidden = register;
  $('entry-title').textContent = register ? '註冊帳號' : '開啟你的偵測工作台';
  $('entry-description').textContent = register ? '請向管理者取得 6 位數授權碼。' : '登入你的帳號即可開始；新朋友請向管理者取得 6 位數授權碼。';
  $('name-field').hidden = $('confirm-field').hidden = $('registration-code-field').hidden = !register;
  $('registrationCode').required = register; $('registrationCode').disabled = !register;
  if (!register) $('registrationCode').value = '';
  $('display-name').required = $('confirm-password').required = register;
  $('password').minLength = register ? 6 : 1;
  $('password').autocomplete = register ? 'new-password' : 'current-password';
  $('auth-submit').textContent = register ? '建立帳號' : '登入工作台';
  $('login-tab').classList.toggle('selected', !register); $('register-tab').classList.toggle('selected', register);
  $('entry-error').textContent = '';
}
$('login-tab').onclick = () => authMode(false); $('register-tab').onclick = () => authMode(true);
$('auth-form').onsubmit = event => {
  event.preventDefault();
  if (!state.csrf && !independentFrontend) { $('entry-error').textContent = '正在連線，請稍候再試。'; return; }
  submit(event.currentTarget, 'entry-error', async () => {
    const data = { email: $('email').value.trim(), password: $('password').value };
    if (state.register && data.password !== $('confirm-password').value) throw new Error('兩次密碼不相同。');
    if (independentFrontend) await ensureBootstrap();
    if (state.register) {
      if (data.password !== $('confirm-password').value) throw new Error('兩次密碼不相同。');
      const registration_code = $('registrationCode').value;
      if (!/^[0-9]{6}$/.test(registration_code)) throw new Error('請輸入 6 位數授權碼。');
      const result = await api('/api/auth/register', { ...data, name: $('display-name').value, registration_code });
      loggedIn(result.user);
    } else {
      const result = await api('/api/auth/login', data);
      $('password').value = '';
      loggedIn(result.user);
    }
  });
};
$('logout').onclick = async () => {
  cancelCameraResume();
  camera.stop(); stopFriendSharing(); localMedia.stop(); social.disconnect();
  try { await api('/api/auth/logout', {}); entry('已安全登出。'); }
  catch (error) { entry(error.message); }
};
function setReset(open, focus = false) {
  $('entrance').dataset.authView = open ? 'reset' : state.register ? 'register' : 'login';
  $('reset-panel').hidden = !open;
  $('reset-toggle').setAttribute('aria-expanded', String(open));
  $('reset-request').reset();
  if (open) {
    $('entry-error').textContent = '';
    $('reset-email').value = $('email').value.trim();
  }
  resetStep('legacy');
  if (focus) $(open ? 'reset-title' : 'reset-toggle').focus({ preventScroll: true });
}
$('reset-toggle').onclick = async () => {
  const opening=$('reset-panel').hidden; setReset(opening,true);
  if(opening && independentFrontend) try {await ensureBootstrap();} catch(error) {if(!$('reset-panel').hidden) $('reset-message').textContent=error.message;}
};
$('reset-close').onclick = () => setReset(false, true);
let resetMode = 'legacy';
function showEmailResetStatus(message = '') {
  $('reset-info').toggleAttribute('data-email-disabled', !state.emailResetAvailable);
  $('reset-info').textContent = !state.emailResetAvailable ? 'Email 寄送服務尚未啟用' : message;
  $('reset-send').disabled = !state.emailResetAvailable;
}
function resetStep(mode, message = '') {
  resetMode = mode;
  const emailCode = mode === 'email';
  const recovery = mode === 'recovery';
  const field = $('reset-token');
  $('reset-form').reset();
  $('reset-request').hidden = mode !== 'request';
  $('reset-send').disabled = !state.emailResetAvailable;
  $('reset-form').hidden = mode === 'request';
  $('reset-form').querySelector('button[type=submit]').disabled = false;
  $('reset-back').hidden = mode === 'request';
  for (const [key, button] of [['legacy','reset-legacy'],['recovery','reset-recovery']]) {
    $(button).hidden = false;
    $(button).setAttribute('aria-pressed', String(key === mode));
  }
  $('reset-recovery-email-group').hidden = !recovery;
  $('reset-recovery-email').disabled = !recovery;
  $('reset-recovery-email').required = recovery;
  if (recovery) $('reset-recovery-email').value = $('reset-email').value.trim();
  $('reset-token-label').textContent = mode === 'legacy' ? '管理者重設憑證' : recovery ? '救援碼' : '重設驗證碼';
  field.type = emailCode ? 'text' : 'password';
  field.inputMode = emailCode ? 'numeric' : 'text';
  field.autocomplete = emailCode ? 'one-time-code' : 'off';
  field.maxLength = emailCode ? 8 : recovery ? 25 : 128;
  if (emailCode) field.pattern = '[0-9]{8}';
  else if (recovery) field.pattern = 'DG-[A-Za-z0-9_\\-]{22}';
  else field.removeAttribute('pattern');
  showEmailResetStatus(message);
  $('reset-message').textContent = '';
}
$('reset-recovery').onclick = () => { resetStep('recovery'); $('reset-recovery-email').focus({preventScroll:true}); };
$('reset-legacy').onclick = () => { resetStep('legacy'); $('reset-token').focus({preventScroll:true}); };
$('reset-back').onclick = () => { resetStep('request'); $('reset-email').focus({preventScroll:true}); };
$('reset-request').onsubmit = async event => {
  event.preventDefault();
  const email = $('reset-email').value.trim();
  if (!state.emailResetAvailable) return;
  $('reset-send').disabled = true;
  $('reset-message').textContent = '';
  try {
    const result = await api('/api/auth/forgot-password', {email});
    if (!$('reset-panel').hidden && resetMode === 'request' && email === $('reset-email').value.trim()) {
      state.resetEmail = email;
      resetStep('email', result.message);
      $('reset-token').focus({preventScroll:true});
    }
  } catch (error) {
    if (!$('reset-panel').hidden) $('reset-message').textContent = error.message;
  } finally { $('reset-send').disabled = !state.emailResetAvailable; }
};
$('reset-form').onsubmit = event => {
  event.preventDefault();
  const mode = resetMode, email = mode === 'recovery' ? $('reset-recovery-email').value.trim() : state.resetEmail;
  submit(event.currentTarget, 'reset-message', async () => {
    if ($('reset-new').value !== $('reset-confirm').value) throw new Error('兩次新密碼不相同。');
    const new_password = $('reset-new').value;
    const code = $('reset-token').value.trim();
    if (mode === 'email') await api('/api/auth/reset-password/email', {email, code, new_password});
    else if (mode === 'recovery') await api('/api/auth/reset-password/recovery', {email, code, new_password});
    else await api('/api/auth/reset-password', {token: code, new_password});
    if ($('reset-panel').hidden || resetMode !== mode) return;
    setReset(false, true);
    if (mode !== 'legacy') $('email').value = email;
    $('password').value = '';
    $('entry-error').textContent = '已重設密碼，請使用新密碼登入。';
  });
};

let audio;
const activeTones = new Set();
async function unlockAudio() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    await audio.resume();
    if (audio.state !== 'running') throw new Error();
    return true;
  } catch {
    $('sound-message').textContent = '瀏覽器尚未啟用聲音，請點擊測試提示音；重度疲勞仍會顯示紅色警示。';
    toast('聲音未啟用，請測試提示音並確認裝置音量。');
    return false;
  }
}
function beep() {
  if (!audio || audio.state !== 'running' || preferences.volume === 0) return;
  const now = audio.currentTime;
  for (const delay of [0, 0.26]) {
    const oscillator = audio.createOscillator(), gain = audio.createGain();
    oscillator.frequency.value = 880; oscillator.type = 'sine';
    gain.gain.setValueAtTime(0, now + delay);
    gain.gain.linearRampToValueAtTime(preferences.volume / 100 * 0.25, now + delay + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + delay + 0.22);
    oscillator.connect(gain); gain.connect(audio.destination);
    activeTones.add(oscillator);
    oscillator.start(now + delay); oscillator.stop(now + delay + 0.24);
    oscillator.onended = () => { activeTones.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
  }
}
async function testSound() {
  if (await unlockAudio()) {
    if (preferences.volume === 0) { $('sound-message').textContent = '目前音量為 0，請提高音量後再測試。'; toast('目前提示音音量為 0。'); return; }
    beep(); $('sound-message').textContent = '已發出測試音，請確認裝置音量與靜音設定。'; toast('已發出測試提示音。');
  }
}
$('sound-test').onclick = testSound;
function clearAlert() {
  state.alertEvent = null; clearInterval(state.soundLoop); state.soundLoop = null;
  $('fatigue-alert').hidden = true;
  for (const tone of activeTones) { try { tone.stop(); } catch { /* Already ended. */ } }
  activeTones.clear();
}
function showAlert(alert) {
  if (!alert.event_id) { clearAlert(); return; }
  $('fatigue-alert').dataset.level = alert.level; $('alert-text').textContent = alert.message;
  $('fatigue-alert').hidden = false;
  if (state.alertEvent !== alert.event_id) {
    clearInterval(state.soundLoop); state.soundLoop = null; state.alertEvent = alert.event_id;
    if (alert.sound) { beep(); state.soundLoop = setInterval(beep, 2000); }
  }
}

const levelNames = { Normal: '正常駕駛', Mild: '輕度疲勞', Severe: '重度疲勞', Unknown: '無法判斷' };
const modelNames = { OpenEyes: '睜眼', CloseEyes: '閉眼', NOyawn: '未打哈欠', yawn: '打哈欠', Normal: '正常', Abnormal: '異常', Unknown: '無法判斷' };
function number(value, precision = 3) { return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(precision) : '—'; }
function confidence(value) { return value == null ? '—' : `${number(value, 1)}%`; }
function resetResult(label = '等待開始', description = '開啟攝影機後，這裡會顯示辨識結果。') {
  landmarks.clear();
  clearAlert(); $('level-label').textContent = label; $('level-description').textContent = description;
  $('level-symbol').textContent = '◎'; document.querySelector('.status-panel').dataset.level = 'Unknown';
  $('duration').textContent = '0.0'; $('duration-progress').style.width = '0%';
  for (const id of ['confidence', 'left-ear', 'right-ear', 'avg-ear', 'mar', 'pitch', 'yaw', 'roll', 'eye-confidence', 'mouth-confidence', 'head-confidence', 'image-source']) $(id).textContent = '—';
  for (const id of ['eye-label', 'mouth-label', 'head-label']) {
    $(id).textContent = '尚無資料'; $(id).removeAttribute('data-tone');
  }
  setMetric('result-fps', null, ' FPS'); setMetric('latency', null, ' ms');
}
function setMetric(id, value, unit) {
  $(id).replaceChildren(document.createTextNode(value == null ? '—' : number(value, unit.includes('ms') ? 0 : 1)));
  const small = document.createElement('small'); small.textContent = unit; $(id).append(small);
}
const modelRetry = $('model-retry');
addEventListener('driveguard:model-stage', event => {
  const badge = $('connection');
  if (document.hidden || $('workspace').hidden || !badge.hasAttribute('data-model-loading')) return;
  badge.textContent = event.detail + '…';
});
const landmarks = new LandmarkOverlay($('face-landmarks'), $('camera'));
const camera = new CameraStream($('camera'), {
  frame: renderEnhancedFrame,
  state(text, phase) {
    const badge = $('connection');
    badge.toggleAttribute('data-model-loading', phase === 'model-loading');
    modelRetry.hidden = true;
    badge.textContent = text;
    $('start').disabled = true; $('stop').disabled = false;
  },
  media(settings) {
    $('camera-placeholder').hidden = true; $('camera-overlay').hidden = false;
    updatePreviewResolution();
    $('camera-message').textContent = `攝影機設定 ${number(settings.frameRate, 1)} FPS；辨識更新目標 ${TARGET_FPS} FPS。`;
  },
  preview(fps) { setMetric('preview-fps', fps, ' FPS'); },
  result(data) {
    const { result, alert } = data;
    landmarks.update(alert.error ? null : result.landmarks, data.preview_size);
    const level = result.level;
    $('connection').textContent = '裝置端偵測中';
    document.querySelector('.status-panel').dataset.level = level;
    $('level-label').textContent = levelNames[level] || '無法判斷';
    $('level-symbol').textContent = level === 'Normal' ? '✓' : level === 'Unknown' ? '◎' : '!';
    $('level-description').textContent = ({ Normal: '保持專注，持續留意自己的精神狀態。', Mild: '持續兩秒後將顯示休息提醒。', Severe: '持續兩秒後將顯示警示並播放提示音。', Unknown: '請將臉部移至畫面中央，並確認光線。' })[level];
    $('duration').textContent = number(alert.continuous_seconds, 1);
    $('duration-progress').style.width = `${Math.min(100, alert.continuous_seconds / ALERT_SECONDS * 100)}%`;
    $('confidence').textContent = confidence(result.confidence);
    for (const [field, id] of Object.entries({ left_ear: 'left-ear', right_ear: 'right-ear', avg_ear: 'avg-ear', mar: 'mar', pitch: 'pitch', yaw: 'yaw', roll: 'roll' })) {
      $(id).textContent = number(result.features[field], ['pitch', 'yaw', 'roll'].includes(field) ? 1 : 3) + (['pitch', 'yaw', 'roll'].includes(field) && result.features[field] != null ? '°' : '');
    }
    for (const field of ['eye', 'mouth', 'head']) {
      const label = result.models[field].label;
      const badge = $(`${field}-label`);
      badge.textContent = modelNames[label] || '無法判斷';
      badge.dataset.tone = detailTone(field, label);
      $(`${field}-confidence`).textContent = confidence(result.models[field].confidence);
    }
    setMetric('result-fps', data.actual_fps, ' FPS'); setMetric('latency', data.client_latency, ' ms');
    $('image-source').textContent = result.source;
    $('camera-message').textContent = alert.error ? '影格過期，警示已重置。' : '影格在此裝置辨識；好友分享可獨立切換。';
    showAlert(alert);
  },
  stale() { hideEnhancedFrame(); resetResult('辨識暫停', '等待新的有效結果，連續時間已重置。'); },
  message(text) { $('camera-message').textContent = text; },
  stopped() {
    hideEnhancedFrame();
    clearAlert(); resetResult(); $('start').disabled = false; $('stop').disabled = true;
    $('camera-placeholder').hidden = false; $('camera-overlay').hidden = true;
    modelRetry.hidden = true;
    $('connection').removeAttribute('data-model-loading');
    $('connection').textContent = '尚未開始'; setMetric('preview-fps', null, ' FPS');
    if (localMedia?.videoOn) { $('camera-placeholder').hidden = true; $('camera-overlay').hidden = false; }
  },
  error(message, code) {
    modelRetry.hidden = code !== 'MODEL_LOAD_FAILED' || !localMedia?.videoOn;
    $('camera-message').textContent = message; $('connection').textContent = '已停止';
    if (code === 'AUTH_REQUIRED' || code === 'SESSION_REPLACED') entry(message); else toast(message);
  },
});
function setLandmarks(on) {
  camera.showLandmarks = on;
  landmarks.setEnabled(on);
  $('landmark-toggle').setAttribute('aria-pressed', String(on));
  $('landmark-toggle').textContent = on ? '關閉臉部特徵點' : '顯示臉部特徵點';
}
$('landmark-toggle').onclick = () => setLandmarks(!camera.showLandmarks);
const portraitViewport = matchMedia('(max-width: 760px) and (orientation: portrait)');
const portraitPreview = new PortraitPreview($('camera'), $('camera-pixels'));
const enhancedCanvas = $('camera-enhanced');
const enhancedContext = enhancedCanvas.getContext('2d', { alpha: false });
let enhancedKey = '';
function hideEnhancedFrame() {
  enhancedCanvas.hidden = true;
  enhancedKey = '';
}
function renderEnhancedFrame(frame) {
  if (!frame || !enhancedContext) { hideEnhancedFrame(); return; }
  const video = $('camera');
  const mirror = !video.classList.contains('unmirrored');
  const {width,height,pixels} = frame;
  try {
    if (enhancedCanvas.width !== width) enhancedCanvas.width = width;
    if (enhancedCanvas.height !== height) enhancedCanvas.height = height;
    enhancedContext.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
    enhancedKey = [video.videoWidth, video.videoHeight, mirror].join(':');
    enhancedCanvas.classList.toggle('mirrored', mirror);
    enhancedCanvas.hidden = false;
  } catch { hideEnhancedFrame(); }
}
function updatePreviewResolution() {
  $('resolution').textContent = localMedia?.previewResolution ?? '';
  localMedia?.fitPreview($('camera-view'));
  const video = $('camera'), canvas = $('camera-pixels');
  canvas.style.width = video.style.width;
  canvas.style.height = video.style.height;
  enhancedCanvas.style.width = video.style.width;
  enhancedCanvas.style.height = video.style.height;
  if (!localMedia?.videoOn || document.hidden || enhancedKey !==
      [video.videoWidth, video.videoHeight, !video.classList.contains('unmirrored')].join(':')) hideEnhancedFrame();
  portraitPreview.sync(portraitViewport.matches && !!localMedia?.videoOn && !document.hidden);
}
portraitViewport.addEventListener?.('change', updatePreviewResolution);
new ResizeObserver(updatePreviewResolution).observe($('camera-view'));
for (const event of ['loadedmetadata', 'loadeddata', 'resize', 'playing', 'emptied']) {
  $('camera').addEventListener(event, updatePreviewResolution);
}

let previewAttemptTrack;
function preloadWhenPreviewIsReady() {
  const video = $('camera');
  const track = localMedia?.stream.getVideoTracks().find(item => item.readyState === 'live');
  if (!track || document.hidden || $('workspace').hidden || camera.active ||
      video.srcObject !== localMedia.previewStream || video.readyState < 2 || !video.videoWidth) return;
  if (previewAttemptTrack === track) return;
  previewAttemptTrack = track;
  modelRetry.hidden = true;
  const badge = $('connection');
  const currentPreview = () => !camera.active && !document.hidden && !$('workspace').hidden &&
    track.readyState === 'live' && localMedia.stream.getVideoTracks().includes(track);
  badge.textContent = '正在載入裝置端模型…';
  badge.setAttribute('data-model-loading', '');
  void preloadDeviceModels().then(() => {
    if (!currentPreview()) return;
    badge.removeAttribute('data-model-loading');
    badge.textContent = '模型就緒';
    $('camera-message').textContent = '模型已載入，可開始偵測。';
  }, error => {
    if (!currentPreview()) return;
    badge.removeAttribute('data-model-loading');
    badge.textContent = '模型載入失敗';
    $('camera-message').textContent = error.message;
    modelRetry.hidden = false;
  });
}

for (const event of ['loadeddata', 'playing', 'resize']) {
  $('camera').addEventListener(event, preloadWhenPreviewIsReady);
}
document.addEventListener('visibilitychange', preloadWhenPreviewIsReady);
modelRetry.onclick = () => {
  if (camera.active || !localMedia?.videoOn) return;
  previewAttemptTrack = null;
  preloadWhenPreviewIsReady();
};
const cameraSelect = $('camera-select');
let cameraSelectionBusy = false;
const inventory = new CameraInventory(navigator.mediaDevices, (entries) => {
  const previous = cameraSelect.value;
  const active = localMedia.videoOn ? localMedia.deviceId : '';
  // Some browsers expose a synthetic "default" alias alongside actual cameras.
  const options = new Map(entries.filter(({id}) => id !== 'default').map(({id, label}) => [id, label]));
  if (active && active !== 'default' && !options.has(active)) options.set(active, localMedia.videoLabel || '目前使用的攝影機');
  const selected = options.has(active) ? active : options.has(previous) ? previous : options.keys().next().value || '';
  const expected = options.size ? [...options] : [['', '尚未列出鏡頭']];
  const current = [...cameraSelect.options];
  if (current.length !== expected.length || !expected.every(([id, label], i) =>
    current[i].value === id && current[i].textContent === label && current[i].disabled === !id)) {
    cameraSelect.replaceChildren(...expected.map(([id, label]) => {
      const option = new Option(label, id);
      option.disabled = !id;
      return option;
    }));
  }
  cameraSelect.value = selected;
  cameraSelect.disabled = cameraSelectionBusy || !options.size;
});
const refreshCameras = () => { void inventory.refresh(); };
navigator.mediaDevices?.addEventListener?.('devicechange', refreshCameras);
cameraSelect.addEventListener('focus', refreshCameras);
let lastPreviewTrack = null;
localMedia = new LocalMedia($('camera'), ({ video, audio, stream }) => {
  const track = stream.getVideoTracks()[0] || null;
  if (track !== lastPreviewTrack) {
    hideEnhancedFrame();
    lastPreviewTrack = track;
    refreshCameras();
  }
  updatePreviewResolution();
  $('camera-toggle').setAttribute('aria-pressed', String(video));
  $('microphone-toggle').setAttribute('aria-pressed', String(audio));
  $('camera-toggle').title = video ? '關閉攝影機' : '開啟本機攝影機';
  $('microphone-toggle').title = audio ? '關閉麥克風' : '開啟麥克風';
  $('camera-toggle-label').textContent = video ? '相機開' : '相機關';
  $('microphone-toggle-label').textContent = audio ? '麥克風開' : '麥克風關';
  $('camera-placeholder').hidden = video;
  $('camera-overlay').hidden = !video;
  if (!video && camera.active) camera.stop();
  if (!video && social?.peers.size && !social.paused && !cameraSelectionBusy) social.hangupAll();
  if (video) preloadWhenPreviewIsReady();
  else {
    const badge = $('connection');
    modelRetry.hidden = true;
    if (badge.hasAttribute('data-model-loading') || ['模型就緒', '模型載入失敗'].includes(badge.textContent)) {
      badge.removeAttribute('data-model-loading');
      badge.textContent = '尚未開始';
    }
  }
  if (!audio) social?.clearAudio().catch(error => toast(error.message));
  else social?.updateMedia().catch(error => toast(error.message));
  if (social) syncShareButtons();
});
refreshCameras();
$('start').onclick = async () => {
  cancelCameraResume();
  camera.retries = 0; $('start').disabled = true; $('stop').disabled = false;
  const generation = camera.generation;
  const device = $('camera-select').value;
  $('connection').textContent = '正在開啟攝影機';
  // Some mobile browsers leave AudioContext.resume() pending. Never gate video on it.
  void unlockAudio();
  try {
    await localMedia.setVideo(true, device);
    if (generation !== camera.generation || document.hidden) return;
    if (localMedia.videoOn) await camera.start(localMedia.deviceId, localMedia.previewStream);
  } catch (error) {
    if (generation !== camera.generation) return;
    $('start').disabled = false; $('stop').disabled = true;
    const message = error.name === 'NotAllowedError'
      ? '攝影機權限未開啟。請在 Safari 或 Chrome 允許此網站使用攝影機。'
      : `攝影機無法開啟：${error.message}`;
    $('connection').textContent = '已停止';
    $('camera-message').textContent = message;
    toast(message);
  }
};
$('stop').onclick = () => { camera.stop(); if (!localMedia.videoOn) void localMedia.setVideo(false); $('camera-message').textContent = '已停止疲勞偵測與提示音；攝影機及麥克風可用左下角圖示關閉。'; };
$('camera-toggle').onclick = async () => {
  cancelCameraResume();
  const on = !localMedia.videoOn;
  if (!on) { cancelCameraResume(); camera.stop(); endAllFriendSessions(); }
  try { await localMedia.setVideo(on, $('camera-select').value); $('camera-message').textContent = on ? '相機已開啟。可按開始偵測分析疲勞；要分享請使用好友列的分享鍵。' : '攝影機已關閉，疲勞偵測與視訊已停止。'; }
  catch (error) { toast(`攝影機無法開啟：${error.message}`); }
};
$('microphone-toggle').onclick = async () => {
  try { await localMedia.setAudio(!localMedia.audioOn); }
  catch (error) { toast(`麥克風無法開啟，請確認裝置及瀏覽器權限：${error.message}`); }
};
function endAllFriendSessions() {
  social?.hangupAll();
  // Closing the signaling connection also withdraws unanswered requests.
  social?.disconnect();
  if (state.user && !document.hidden && navigator.onLine) social?.connect();
  syncShareButtons();
}
function stopFriendSharing() {
  social?.clearSharing();
  syncShareButtons();
}
$('camera-select').onchange = async () => {
  const detecting = camera.active;
  if (!localMedia.videoOn) return;
  const device = cameraSelect.value;
  cameraSelectionBusy = true;
  cameraSelect.disabled = true;
  camera.stop();
  $('start').disabled = true;
  const generation = camera.generation;
  try {
    await localMedia.setVideo(true, device);
    if (detecting && localMedia.videoOn && generation === camera.generation && !document.hidden) {
      await camera.start(localMedia.deviceId, localMedia.previewStream);
    }
  }
  catch (error) { toast(error.message); }
  finally {
    cameraSelectionBusy = false;
    cameraSelect.disabled = !cameraSelect.value;
    refreshCameras();
    if (!camera.active) $('start').disabled = false;
  }
};
let resumeCamera = null, resumeVersion = 0, resumeInFlight = null;
function cancelCameraResume() {
  resumeCamera = null; ++resumeVersion;
  $('camera-paused').hidden = true;
}
function pauseCamera(remember) {
  ++resumeVersion;
  if (remember && state.user && localMedia.videoOn) {
    resumeCamera = {user:state.user, device:localMedia.deviceId};
  } else if (!remember) resumeCamera = null;
  camera.stop();
  const preserve = remember && !!resumeCamera && !!social?.peers.size && social.setPaused(true);
  if (!preserve) social?.disconnect();
  localMedia.stop();
  if (preserve) {
    state.shareRequests = [];
    renderShareRequests([]);
    syncShareButtons();
    $('remote-camera').muted = true;
    $('remote-camera').pause();
    $('remote-paused').hidden = false;
  } else showEndedShare();
  $('camera-paused').hidden = !resumeCamera;
  if (resumeCamera) {
    $('connection').textContent = '暫停';
    $('camera-message').textContent = '已暫停攝影機，回到網站時會恢復本機預覽；原分享如果仍連線也會恢復。';
  }
}
function showEndedShare() {
  state.shareRequests = [];
  renderShareRequests([]);
  $('remote-view').hidden = true; $('remote-camera').srcObject = null; state.remoteUserId = null;
  syncShareButtons();
}
async function resumePreview() {
  refreshCameras();
  if (!state.user || document.hidden || !navigator.onLine) return;
  if (!social?.running) social?.connect();
  const intent = resumeCamera, version = resumeVersion;
  if (!intent || intent.user !== state.user || resumeInFlight === version) return;
  resumeInFlight = version;
  // Keep the intent during a pending permission result so another tab switch
  // pauses it again; a manual camera action or logout invalidates this attempt.
  try {
    await localMedia.setVideo(true, intent.device);
    if (version !== resumeVersion || document.hidden || intent.user !== state.user) return;
    if (!localMedia.videoOn) throw new Error('攝影機未啟動');
    if (social.paused) social.setPaused(false);
    $('remote-camera').muted = false;
    const currentPeer = social.peerFor(state.remoteUserId);
    paintFriendPause(currentPeer?.remotePaused);
    $('camera-message').textContent = social.peers.size
      ? '本機攝影機與原本的好友分享已恢復；麥克風仍關閉。'
      : '本機攝影機已恢復。若分享已斷線，請重新發送請求。';
    cancelCameraResume();
  } catch {
    if (version !== resumeVersion || document.hidden || intent.user !== state.user) return;
    cancelCameraResume();
    social?.hangupAll(); if (social?.paused) social.setPaused(false);
    $('connection').textContent = '相機未開啟';
    $('camera-message').textContent = '未能自動恢復攝影機，請確認權限後點擊相機圖示。';
  } finally { if (resumeInFlight === version) resumeInFlight = null; }
}
document.addEventListener('visibilitychange', () => {
  document.body.classList.toggle('backgrounded', document.hidden);
  if (document.hidden) { markBackgroundPresence(); pauseCamera(true); } else void returnToPage();
});
window.addEventListener('pagehide', event => { markBackgroundPresence(); pauseCamera(event.persisted); });
window.addEventListener('pageshow', event => { if (event.persisted) void returnToPage(); });
window.addEventListener('offline', () => {
  pauseCamera(false);
  $('camera-message').textContent = '網路已中斷，影音已關閉，請恢復連線後自行重新開啟。';
});
window.addEventListener('online', () => { void returnToPage(); });
screen.orientation?.addEventListener('change', () => {
  landmarks.clear();
  requestAnimationFrame(updatePreviewResolution);
});
for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, () => { state.lastActivity = Date.now(); }, { passive: true });

let settingsCycle = 0;
const overlayHomes = ['fatigue-alert', 'toast'].map(id => {
  const element = $(id);
  const anchor = document.createComment(id);
  element.before(anchor);
  return { element, anchor };
});
function finishSettings() {
  settingsCycle++;
  clearRecoveryOutput();
  $('password-form').reset();
  $('password-message').textContent = '';
  for (const { element, anchor } of overlayHomes) anchor.after(element);
}
function setSettings(open, focus = false) {
  const dialog = $('settings-panel');
  if (open && !dialog.open) {
    showFriends(false); showRules(false);
    for (const { element } of overlayHomes) dialog.append(element);
    dialog.showModal();
    $('settings-title').focus({ preventScroll: true });
  } else if (!open && dialog.open) {
    dialog.close();
    finishSettings();
    if (focus) $('personal-settings').focus({ preventScroll: true });
  }
}
$('settings-panel').addEventListener('cancel', event => {
  event.preventDefault();
  setSettings(false, true);
});
function clearRecoveryOutput() {
  $('recovery-issue').reset();
  $('recovery-value').value = '';
  $('recovery-output').hidden = true;
  $('recovery-message').textContent = '';
}
$('recovery-issue').onsubmit = event => {
  event.preventDefault();
  const password = $('recovery-current').value;
  const user = state.user, cycle = settingsCycle;
  clearRecoveryOutput();
  submit(event.currentTarget, 'recovery-message', async () => {
    const result = await api('/api/auth/recovery-code', {current_password: password});
    if (!$('settings-panel').open || state.user !== user || cycle !== settingsCycle) return;
    $('recovery-value').value = result.code;
    $('recovery-output').hidden = false;
    $('recovery-value').focus();
    $('recovery-value').select();
  });
};
$('recovery-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('recovery-value').value);
    toast('已複製救援碼，請安全保存。');
  } catch {
    $('recovery-value').select();
    toast('請手動複製選取的救援碼。');
  }
};
$('personal-settings').onclick = () => setSettings(true);
$('settings-close').onclick = () => setSettings(false, true);
document.querySelectorAll('.close-dialog').forEach(button => { button.onclick = () => button.closest('dialog').close(); });
$('password-form').onsubmit = event => {
  event.preventDefault(); submit(event.currentTarget, 'password-message', async () => {
    if ($('new-password').value !== $('new-password-confirm').value) throw new Error('兩次新密碼不相同。');
    await api('/api/auth/change-password', { current_password: $('current-password').value, new_password: $('new-password').value });
    $('password-form').reset(); entry('密碼已修改，請以新密碼重新登入。');
  });
};

let copyNoticeTimer;
let adminPanelGeneration = 0;
let codeSavedInPanel = '';
function clearAdminCopyNotice() {
  clearTimeout(copyNoticeTimer);
  $('admin-copy-notice').textContent = '';
}
function showAdminCopyNotice(message) {
  clearAdminCopyNotice();
  if (!$('admin-dialog').open) return;
  $('admin-copy-notice').textContent = message;
  copyNoticeTimer = setTimeout(clearAdminCopyNotice, 2800);
}
function hideSecret() { $('secret-value').textContent = ''; $('one-time-secret').hidden = true; }
function showSecret(value) { $('secret-value').textContent = value; $('one-time-secret').hidden = false; $('one-time-secret').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
$('dismiss-secret').onclick = hideSecret;
$('copy-secret').onclick = async () => {
  const secret = $('secret-value');
  if (!secret.textContent) return;
  try { await navigator.clipboard.writeText(secret.textContent); showAdminCopyNotice('已複製，請存放於安全位置。'); }
  catch {
    secret.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(secret);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    showAdminCopyNotice('請手動複製選取的內容。');
  }
};
$('admin-dialog').addEventListener('close', () => {
  adminPanelGeneration++;
  codeSavedInPanel = '';
  $('registrationCodeStatus').replaceChildren();
  $('registrationCodeFeedback').hidden = true;
  $('registrationCodeFeedback').textContent = '';
  hideSecret();
  clearAdminCopyNotice();
  $('qrcode').removeAttribute('src');
  $('registrationCodeForm').reset();
});
function adminRow(title, subtitle, actions) {
  const row = document.createElement('div'); row.className = 'admin-row';
  const content = document.createElement('div'), strong = document.createElement('strong'), small = document.createElement('small');
  strong.textContent = title; small.textContent = subtitle; content.append(strong, small); row.append(content);
  const buttons = document.createElement('div'); buttons.className = 'row-actions';
  for (const [label, action] of actions) {
    const button = document.createElement('button'); button.textContent = label;
    button.onclick = async () => {
      button.disabled = true;
      try { await action(); await refreshAdmin(); } catch (error) { $('admin-message').textContent = error.message; }
      finally { button.disabled = false; }
    };
    buttons.append(button);
  }
  row.append(buttons); return row;
}
async function refreshAdmin() {
  const data = await api('/api/admin/online');
  if (!$('admin-dialog').open) return;
  adminEntry = { external: data.external_entry_url, local: data.local_entry_url };
  renderAdminEntry();
  $('online-list').replaceChildren(); $('user-list').replaceChildren();
  $('admin-message').textContent = `${data.online.length} 人上線。停用帳號或強制登出後，該使用者的偵測會停止。`;
  for (const online of data.online) $('online-list').append(adminRow(online.name, online.email, [['強制登出', () => api(`/api/admin/sessions/${online.id}/revoke`, {})]]));
  if (!data.online.length) $('online-list').textContent = '目前沒有使用者上線。';
  for (const user of data.users) {
    const actions = [['重設憑證', async () => { const result = await api(`/api/admin/users/${user.id}/reset`, {}); showSecret(result.token); toast('憑證十分鐘內有效，僅可使用一次。'); }]];
    if (user.id !== state.user.user_id) actions.push([user.enabled ? '停用帳號' : '啟用帳號', () => api(`/api/admin/users/${user.id}/enabled`, { enabled: !user.enabled })]);
    if (user.id !== state.user.user_id) actions.push(['註銷帳號', async () => {
      if (await confirmDeletion(user)) await api(`/api/admin/users/${user.id}/delete`, {});
    }]);
    $('user-list').append(adminRow(`${user.name} · ${user.role === 'admin' ? '管理者' : '使用者'}`, `${user.email} · ${user.enabled ? '啟用' : '停用'}`, actions));
  }

}
let adminEntry = null;
let qrObjectUrl = '', qrGeneration=0;
let entryMode = 'external';
function renderAdminEntry() {
  const img = $('qrcode'), link = $('entry-link'), status = $('entry-status'), download = $('entry-download');
  const local = entryMode === 'local';
  const url = adminEntry?.[entryMode];
  const qrUrl = '/api/admin/qrcode?mode=' + entryMode;
  const toggle = $('entry-toggle');
  toggle.disabled = !adminEntry;
  toggle.textContent = local ? '切換成外部連線' : '切換成本機';
  toggle.setAttribute('aria-pressed', String(local));
  $('entry-label').textContent = local ? '本機連線網址：' : '外部網路連線網址：';
  $('entry-url').hidden = download.hidden = img.hidden = !url;
  status.hidden = !!url && !local;
  if (url) {
    if (link.textContent !== url || !img.getAttribute('src') || img.dataset.mode !== entryMode) {
      img.dataset.mode = entryMode;
      if (independentFrontend) {
        const generation=++qrGeneration;
        img.removeAttribute('src'); download.removeAttribute('href');
        void apiFetch(qrUrl).then(async response=>{
          if(!response.ok) throw new Error('QR Code 讀取失敗');
          const blob=await response.blob();
          if(generation!==qrGeneration || !$('admin-dialog').open || entryMode!==(local?'local':'external'))return;
          if(qrObjectUrl) URL.revokeObjectURL(qrObjectUrl);
          qrObjectUrl=URL.createObjectURL(blob); img.src=qrObjectUrl; download.href=qrObjectUrl;
        }).catch(error=>{if(generation===qrGeneration)status.textContent=error.message;});
      }else img.src=qrUrl;
    }
    img.alt = local ? '本機連線 QR Code' : '外部網路入口 QR Code';
    link.href = url;
    link.textContent = url;
    if(!independentFrontend) download.href = qrUrl;
    download.download = local ? 'driveguard-local.svg' : 'driveguard-external.svg';
    if (local) status.textContent = '本機網址只能在執行網站的電腦開啟。';
  } else {
    ++qrGeneration;
    if(qrObjectUrl) {URL.revokeObjectURL(qrObjectUrl); qrObjectUrl='';}
    img.removeAttribute('src'); download.removeAttribute('href');
    link.removeAttribute('href');
    link.textContent = '';
    status.textContent = !adminEntry ? '正在讀取入口設定。' : '尚未設定外部 HTTPS 入口，無法產生對外 QR Code。';
  }
}
$('entry-toggle').onclick = () => {
  entryMode = entryMode === 'local' ? 'external' : 'local';
  renderAdminEntry();
};
$('admin-button').onclick = async () => {
  adminEntry = null;
  entryMode = 'external';
  renderAdminEntry();
  $('admin-dialog').showModal();
  try { await Promise.all([refreshAdmin(), refreshRegistrationCode()]); }
  catch (error) { $('entry-status').textContent = '無法讀取入口設定。'; $('admin-message').textContent = error.message; }
};
$('refresh-admin').onclick = async () => { try { await refreshAdmin(); } catch (error) { $('admin-message').textContent = error.message; } };
function displayRegistrationCode(configured, feedback = '') {
  state.registrationCodeConfigured = configured;
  const status = $('registrationCodeStatus');
  status.replaceChildren();
  if (!configured) {
    status.textContent = '尚未設定授權碼，新使用者暫時無法註冊。';
  } else {
    const value = document.createElement('span');
    const warning = document.createElement('span');
    value.textContent = codeSavedInPanel ? ('目前授權碼：' + codeSavedInPanel + '。') : '目前授權碼：已設定，無法讀回。';
    warning.textContent = '儲存「新」授權碼時，「舊」授權碼會失效。';
    status.append(value, warning);
  }
  const result = $('registrationCodeFeedback');
  result.hidden = !feedback;
  result.textContent = feedback;
}
async function refreshRegistrationCode() {
  const result = await api('/api/admin/registration-code');
  if ($('admin-dialog').open) displayRegistrationCode(result.configured);
}
$('cancelRegistrationCode').onclick = () => {
  $('registrationCodeForm').reset();
  displayRegistrationCode(state.registrationCodeConfigured, '已取消，授權碼未變更。');
};
$('registrationCodeForm').onsubmit = event => {
  event.preventDefault();
  const generation = adminPanelGeneration;
  const feedback = $('registrationCodeFeedback');
  feedback.hidden = false;
  submit(event.currentTarget, 'registrationCodeFeedback', async () => {
    const code = $('newRegistrationCode').value;
    if (!/^[0-9]{6}$/.test(code)) throw new Error('請輸入 6 位數授權碼。');
    const result = await api('/api/admin/registration-code', { code }, 'PUT');
    if (generation !== adminPanelGeneration || !$('admin-dialog').open) return;
    codeSavedInPanel = code;
    $('registrationCodeForm').reset();
    displayRegistrationCode(result.configured, '已儲存新的授權碼。');
  });
};

async function boot() {
  if (independentFrontend) { $('auth-submit').disabled=false; return; }
  try {
    const data = await api('/api/bootstrap'); state.csrf = data.csrf; setCsrf(state.csrf);
    state.emailResetAvailable = data.email_reset_available;
    if (!$('reset-panel').hidden) showEmailResetStatus();
    $('version').textContent = data.version; $('setup-notice').hidden = data.admin_initialized;
    try { loggedIn(await api('/api/me')); } catch (error) { if (error.status !== 401 && error.status !== 403) throw error; }
    $('auth-submit').disabled = false;
  } catch (error) { $('entry-error').textContent = `網站尚未連上服務：${error.message}`; }
}

function confirmDeletion(user) {
  const dialog = $('delete-dialog');
  $('delete-account-name').textContent = `${user.name}（${user.email}）`;
  dialog.returnValue = ''; dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'delete'), { once: true }));
}

const friendStatus = { Online: '上線', Mild: '輕度疲勞已滿兩秒', Severe: '重度疲勞已滿兩秒', Offline: '離線' };
const friendRows = new Map();
const makeFriendButton = (className, icon) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = className; b.textContent = icon;
  return b;
};
const friendCameraIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/><path class="friend-camera-slash-outline" d="M3 3l18 18"/><path class="friend-camera-slash" d="M3 3l18 18"/></svg>';
const friendMicIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-4 0h8"/><path class="friend-mic-slash" d="M3 3l18 18"/></svg>';
$('remote-share-camera').innerHTML = friendCameraIcon;
$('remote-share-mic').innerHTML = friendMicIcon;
function syncRemoteControls() {
  const row = friendRows.get(state.remoteUserId);
  const peer = social?.peerFor(state.remoteUserId);
  for (const [id,control] of [['remote-share-camera',row?.camera],['remote-share-mic',row?.mic]]) {
    const b=$(id);
    const active=!!peer && !social.paused && control?.getAttribute('aria-pressed')==='true';
    b.setAttribute('aria-pressed',String(active));
    b.disabled=!peer || !!social.paused || !control || control.disabled;
    b.title=b.disabled && !peer ? '好友同意後才可開啟' : control?.title || '尚未連線';
    b.setAttribute('aria-label',b.title);
  }
}
$('remote-share-camera').onclick=()=>friendRows.get(state.remoteUserId)?.camera.click();
$('remote-share-mic').onclick=()=>friendRows.get(state.remoteUserId)?.mic.click();
function syncShareButtons() {
  for (const [id, row] of friendRows) {
    const active = !social?.paused && social?.sharing.has(id) && localMedia.videoOn;
    const peer = social?.peerFor(id);
    const connected = !!peer;
    const audioActive = !social?.paused && social?.audioSharing.has(id) && localMedia.audioOn;
    const streaming = peer?.pc.connectionState === 'connected' && (active || peer.remoteVideo || audioActive || peer.remoteAudio);
    row.share.classList.toggle('is-sharing', !!streaming);
    const pending = state.shareRequests?.some(r => r.sender === id || r.recipient === id);
    row.camera.dataset.mediaState = active ? 'sharing' : connected ? 'paused' : 'idle';
    row.mic.dataset.mediaState = audioActive ? 'sharing' : connected ? 'paused' : 'idle';
    row.camera.setAttribute('aria-pressed', String(!!active));
    row.camera.title = !connected ? '開啟本機相機並向好友發送分享請求' :
      (active ? '停止分享攝影機給 ' : '分享攝影機給 ') + row.name.textContent;
    row.camera.setAttribute('aria-label', row.camera.title);
    row.camera.disabled = row.busy || !!social?.paused || (!connected && (row.offline || !!pending));
    row.mic.disabled = !connected || row.micBusy || !!social?.paused;
    row.mic.setAttribute('aria-pressed', String(!!audioActive));
    row.mic.title = !connected ? '好友同意後才能分享語音' :
      (audioActive ? '停止分享語音給 ' : '分享語音給 ') + row.name.textContent;
    row.mic.setAttribute('aria-label', row.mic.title);
    row.share.disabled = row.offline || row.busy || (!!pending && !connected);
    row.share.textContent = connected ? '結束分享' : pending ? '待回覆' : '分享';
    row.share.title = connected ? (streaming ? '分享中，' : '') + '結束與 ' + row.name.textContent + ' 的分享' : '向 ' + row.name.textContent + ' 發送分享請求';
    row.share.setAttribute('aria-label', row.share.title);
  }
  syncRemoteControls();
}
function selectFriendPreview(userId) {
  if (state.remoteUserId !== userId) {
    $('remote-camera').srcObject = null;
    $('remote-play').hidden = true;
  }
  state.remoteUserId = userId;
  $('remote-view').removeAttribute('data-friend-camera-off');
  syncRemoteControls();
  $('remote-paused').hidden = true;
  $('remote-ice-state').textContent = 'STUN：等待連線資訊';
  social.select(userId);
}
function renderFriendRows(friends) {
  const list = $('friends-list');
  for (const [id, row] of friendRows) {
    if (!friends.some(friend => friend.id === id)) { row.root.remove(); friendRows.delete(id); }
  }
  if (!friends.length) { list.textContent = '還沒有好友，輸入對方 Email 送出邀請。'; return; }
  if (!friendRows.size) list.replaceChildren();
  friends.forEach((friend, index) => {
    let row = friendRows.get(friend.id);
    if (!row) {
      const root = document.createElement('div'); root.className = 'friend-chip';
      const dot = document.createElement('span'); dot.className = 'friend-dot';
      const name = document.createElement('span'); name.className = 'friend-name';
      const share = makeFriendButton('friend-watch', '分享');
      const cameraButton = makeFriendButton('friend-share', '');
      cameraButton.innerHTML = friendCameraIcon;
      const mic = makeFriendButton('friend-mic', '');
      mic.innerHTML = friendMicIcon;
      row = { root, dot, name, share, camera: cameraButton, mic, busy: false, micBusy: false }; friendRows.set(friend.id, row);
      const switchShare = async () => {
        const user=state.user, socket=social.ws;
        if (!user || document.hidden || row.busy || row.offline) return;
        const peer=social.peerFor(friend.id);
        if (peer) {
          for (const [id, value] of social.peers) if (value===peer) social.hangup(id);
          $('friends-message').textContent = '分享已結束。再次分享需要重新發送請求。';
          syncShareButtons();
          return;
        }
        if (state.shareRequests?.some(r=>r.sender===friend.id || r.recipient===friend.id) ||
            social.outgoing.has(friend.id)) return;
        row.busy = true; syncShareButtons();
        try {
          if (!localMedia.videoOn) await localMedia.setVideo(true, $('camera-select').value);
          if (document.hidden || state.user!==user || social.ws!==socket || !localMedia.videoOn) return;
          social.requestShare(friend.id);
        } catch (error) { $('friends-message').textContent = '未送出分享請求：' + error.message; }
        finally { row.busy = false; syncShareButtons(); }
      };
      share.onclick = switchShare;
      cameraButton.onclick = async () => {
        const peer=social.peerFor(friend.id);
        if (!peer) { await switchShare(); return; }
        if (row.busy || social.paused || document.hidden) return;
        const enabled=!social.sharing.has(friend.id);
        row.busy=true; syncShareButtons();
        try {
          if(enabled && !localMedia.videoOn) await localMedia.setVideo(true,$('camera-select').value);
          if(!document.hidden && !social.paused && social.peerFor(friend.id)===peer)
            await social.setVideoSharing(friend.id,enabled,peer);
        } catch(error) { $('friends-message').textContent='無法切換分享相機：'+error.message; }
        finally { row.busy=false; syncShareButtons(); }
      };
      mic.onclick = async () => {
        const peer = social.peerFor(friend.id);
        if (!peer || row.micBusy) return;
        const enable = !social.audioSharing.has(friend.id);
        row.micBusy = true; syncShareButtons();
        const wasOn = localMedia.audioOn;
        try {
          if (enable && !wasOn) await localMedia.setAudio(true);
          if (document.hidden || social.peerFor(friend.id) !== peer || (enable && !localMedia.audioOn)) {
            if (enable && !wasOn && !social.audioSharing.size) await localMedia.setAudio(false);
            return;
          }
          await social.setAudioSharing(friend.id, enable);
        } catch (error) { $('friends-message').textContent = '無法分享語音：' + error.message; }
        finally { row.micBusy = false; syncShareButtons(); }
      };
      root.append(dot, name, share, cameraButton, mic);
    }
    if (list.children[index] !== row.root) list.insertBefore(row.root, list.children[index] || null);
    row.dot.dataset.status = friend.status;
    row.dot.title = friendStatus[friend.status];
    row.name.textContent = friend.name;
    row.offline = friend.status === 'Offline';
  });
  syncShareButtons();
}
let friendRequestSignature = '';
let visibleFriendRequests = new Set();
const busyFriendRequests = new Set();
function renderFriendRequests(incoming) {
  const list = $('friend-incoming-requests');
  const signature = JSON.stringify(incoming.map(({id, name}) => [id, name]));
  if (signature === friendRequestSignature) return;
  friendRequestSignature = signature;
  const added = incoming.some(({id}) => !visibleFriendRequests.has(id));
  visibleFriendRequests = new Set(incoming.map(({id}) => id));
  list.hidden = !incoming.length;
  list.replaceChildren();
  if (!incoming.length) return;
  const heading = document.createElement('h3');
  heading.textContent = '好友申請';
  list.append(heading);
  for (const request of incoming) {
    const row = document.createElement('div'); row.className = 'friend-share-request friend-incoming-request';
    const label = document.createElement('span'); label.textContent = request.name + ' 邀請你成為好友';
    const controls = document.createElement('div');
    const accept = makeFriendButton('primary', '同意');
    const decline = makeFriendButton('quiet', '拒絕');
    accept.disabled = decline.disabled = busyFriendRequests.has(request.id);
    const respond = async approved => {
      if (busyFriendRequests.has(request.id) || !visibleFriendRequests.has(request.id)) return;
      const user = state.user;
      busyFriendRequests.add(request.id); accept.disabled = decline.disabled = true;
      try {
        await api(`/api/friends/requests/${encodeURIComponent(request.id)}/respond`, { accept: approved });
        if (state.user === user) await refreshFriends();
      } catch (error) {
        if (state.user === user) $('friends-message').textContent = '無法回覆好友申請：' + error.message;
      } finally {
        busyFriendRequests.delete(request.id); accept.disabled = decline.disabled = false;
      }
    };
    accept.onclick = () => respond(true);
    decline.onclick = () => respond(false);
    controls.append(accept, decline); row.append(label, controls); list.append(row);
  }
  if (added) { showRules(false); showFriends(true); }
}
let shareRequestSignature = '';
const busyShareRequests = new Set();
function renderShareRequests(incoming) {
  const list = $('friend-share-requests');
  const signature = JSON.stringify(incoming);
  if (signature === shareRequestSignature) return;
  shareRequestSignature = signature;
  list.hidden = !incoming.length;
  list.replaceChildren();
  for (const request of incoming) {
    const root = document.createElement('div'); root.className = 'friend-share-request';
    const label = document.createElement('span');
    label.textContent = request.name + ' 想與你互相分享畫面';
    const hint = document.createElement('small'); hint.textContent = '接受會開啟並分享你的攝影機';
    const controls = document.createElement('div');
    const accept = makeFriendButton('primary', '接受');
    const decline = makeFriendButton('quiet', '婉拒');
    accept.disabled = decline.disabled = busyShareRequests.has(request.id);
    accept.onclick = async () => {
      busyShareRequests.add(request.id); accept.disabled = decline.disabled = true;
      try {
        if (!globalThis.RTCPeerConnection) throw new Error('此瀏覽器不支援 WebRTC。');
        if (!localMedia.videoOn) await localMedia.setVideo(true, $('camera-select').value);
        if (!document.hidden && localMedia.videoOn &&
            state.shareRequests?.some(r => r.id === request.id)) social.respond(request, true);
      } catch (error) { $('friends-message').textContent = '未接受分享：' + error.message; }
      finally { busyShareRequests.delete(request.id); accept.disabled = decline.disabled = false; }
    };
    decline.onclick = () => {
      if (social.respond(request, false)) { accept.disabled = decline.disabled = true; }
    };
    controls.append(accept, decline);
    root.append(label, hint, controls);
    list.append(root);
  }
}
function setDisclosure(id, open) {
  $(id + '-popover').hidden = !open;
  $(id + '-toggle').setAttribute('aria-expanded', String(open));
}
function showFriends(open) { setDisclosure('friends', open); }
function showRules(open) { setDisclosure('rules', open); }
for (const [id, other] of [['friends', 'rules'], ['rules', 'friends']]) {
  $(id + '-toggle').onclick = () => {
    const open = $(id + '-popover').hidden;
    if (open) setDisclosure(other, false);
    setDisclosure(id, open);
  };
}
document.addEventListener('pointerdown', event => {
  if ($('friends-dialog').open) return;
  for (const id of ['friends', 'rules']) {
    if (!event.target.closest('#' + id + '-popover,#' + id + '-toggle')) setDisclosure(id, false);
  }
});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.key !== 'Escape' ||
      document.querySelector('dialog[open]')) return;
  for (const id of ['friends', 'rules']) {
    if ($(id + '-popover').hidden) continue;
    setDisclosure(id, false);
    $(id + '-toggle').focus();
  }
});
bindFloatingWindow($('remote-view'), $('remote-heading'), $('remote-resize'), $('remote-reset'));
function renderFriends(data) {
  state.friends = data.friends;
  state.shareRequests = data.share_requests || [];
  const shareIncoming = state.shareRequests.filter(r => r.recipient === data.user_id);
  renderShareRequests(shareIncoming);
  renderFriendRows(data.friends);
  $('friend-requests').replaceChildren();
  const incoming = data.requests.filter(r => r.recipient === data.user_id);
  renderFriendRequests(incoming);
  const count = incoming.length + shareIncoming.length;
  $('friends-notification').textContent = count ? String(count) : '';
  $('friends-notification').hidden = !count;
  $('friends-toggle').setAttribute('aria-label', count ? '好友，' + count + ' 筆待處理請求' : '好友');
  for (const request of data.requests) {
    const actions = request.recipient === data.user_id ? [
      ['同意', async () => { await api(`/api/friends/requests/${request.id}/respond`, { accept: true }); await refreshFriends(); }],
      ['拒絕', async () => { await api(`/api/friends/requests/${request.id}/respond`, { accept: false }); await refreshFriends(); }],
    ] : [];
    $('friend-requests').append(adminRow(request.name, `${request.email} · ${request.recipient === data.user_id ? '邀請你成為好友' : '等待對方同意'}`, actions));
  }
  if (!data.requests.length) $('friend-requests').textContent = '目前沒有待處理邀請。';
  $('friends-manage-list').replaceChildren();
  for (const friend of data.friends) $('friends-manage-list').append(adminRow(friend.name, `${friend.email} · ${friendStatus[friend.status]}`, [
    ['移除好友', async () => { await api(`/api/friends/${friend.id}/remove`, {}); await refreshFriends(); }],
  ]));
  const selected = data.friends.find(u => u.id === state.remoteUserId);
  if (selected) {
    paintFriendPause(selected.video_paused === true);
    $('remote-view').toggleAttribute('data-friend-camera-off', !selected.video);
    $('remote-name').textContent = selected.name;
    $('remote-media-state').textContent = `${selected.video ? '相機開' : '相機關'} · ${selected.audio ? '麥克風開' : '麥克風關'}`;
  }
}
async function refreshFriends() {
  const user = state.user;
  const data = await api('/api/friends');
  if (user && state.user === user) renderFriends(data);
}
function paintFriendPause(remotePaused) {
  const paused = !!remotePaused || !!social?.paused;
  const view=$('remote-camera');
  $('remote-paused').hidden = !paused;
  if (paused) view.pause();
  else if (!document.hidden && view.srcObject && view.paused) view.play().then(() => {
    $('remote-play').hidden = true;
  }).catch(() => { $('remote-play').hidden = false; });
}
social = new FriendsClient({
  media: localMedia, snapshot: renderFriends, connectionState: syncShareButtons,
  connected(userId) { $('friends-message').textContent = '好友分享已接受。'; syncShareButtons(); selectFriendPreview(userId); },
  icePath(userId,path) { if (state.remoteUserId===userId) $('remote-ice-state').textContent = 'STUN：'+(path || '等待連線資訊'); },
  declined(data) { $('friends-message').textContent = data.request_id ? '已婉拒分享請求。' : '好友已婉拒分享請求。'; },
  replaced(message) { if (state.user) entry(message); },
  message(text) { $('friends-message').textContent = text; },
  closed() { state.shareRequests = []; renderShareRequests([]); syncShareButtons(); $('friends-message').textContent = '好友影音連線已中斷。'; },
  remote(data) {
    if (data.closed) {
      syncShareButtons();
      if (data.userId === state.remoteUserId) { $('remote-view').hidden = true; $('remote-camera').srcObject = null; state.remoteUserId = null; }
      return;
    }
    if (data.media) syncShareButtons();
    // Incoming viewers do not open a preview unless the local user selects that friend.
    if (state.remoteUserId !== data.userId) return;
    $('remote-view').hidden = false;
    $('remote-name').textContent = state.friends?.find(u => u.id === data.userId)?.name || '好友';
    if (data.stream) {
      if ($('remote-camera').srcObject !== data.stream) $('remote-camera').srcObject = data.stream;
      paintFriendPause(social.peerFor(data.userId)?.remotePaused);
    }
    if (data.media) {
      $('remote-view').toggleAttribute('data-friend-camera-off', !data.media.video);
      paintFriendPause(data.media.paused);
    }
    if (data.media) $('remote-media-state').textContent = `${data.media.video ? '相機開' : '相機關'} · ${data.media.audio ? '麥克風開' : '麥克風關'}`;
  },
});
$('friends-button').onclick = async () => { $('friends-dialog').showModal(); try { await refreshFriends(); } catch (error) { $('friend-message').textContent = error.message; } };
$('friend-form').onsubmit = event => {
  event.preventDefault(); submit(event.currentTarget, 'friend-message', async () => {
    await api('/api/friends/requests', { email: $('friend-email').value.trim() });
    $('friend-email').value = ''; $('friend-message').textContent = '邀請已送出，等待對方同意。'; await refreshFriends();
  });
};
$('remote-close').onclick = () => {
  for (const [id, peer] of social.peers) if (peer.userId === state.remoteUserId) social.hangup(id);
  $('remote-view').hidden = true; $('remote-camera').srcObject = null; state.remoteUserId = null;
};
$('remote-play').onclick = async () => { try { await $('remote-camera').play(); $('remote-play').hidden = true; } catch { toast('請確認瀏覽器允許音訊播放。'); } };
boot();
