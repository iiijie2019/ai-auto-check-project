'use strict';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((element) => [element.id, element]));
const batchStorageKey = 'video-review:last-batch';
const uploadPauseKey = 'video-review:upload-pause';
const state = {
  config: null,
  savingKey: false,
  promptedForKey: false,
  files: new Map(),
  chunks: [],
  folder: '',
  batch: null,
  resumeId: storedBatchId(),
  uploadPause: storedUploadPause(),
  restoring: false,
  starting: false,
  stopping: false,
  transfers: new Map(),
  timer: null,
  notice: '',
  pendingErrors: new Map(),
};

const mediaExtensions = /.+\.(mp4|mov|m4v|mkv|avi|webm|mts|m2ts)$/i;
const cameras = ['vst_left', 'vst_right', 'cv_upper', 'cv_lower'];
const captureChunkPath = /^([^/]+\/chunk[^/]*)\/[^/]+/i;
const captureCameraPath = /^[^/]+\/chunk[^/]*\/(vst_left|vst_right|cv_upper|cv_lower)\/[^/]+$/i;
const folderHint = ui['folder-description'].textContent;
const apiRoot = '/api/video-review';
const statusLabels = {
  awaiting_file: ['等待读取', ''],
  receiving_file: ['正在上传', 'active'],
  queued: ['待审核', ''],
  running: ['审核中', 'active'],
  completed: ['审核完成', 'good'],
  failed: ['审核失败', 'bad'],
  skipped: ['已跳过', ''],
  unreviewed: ['未审核', ''],
  inventory_only: ['已清点', ''],
};
const clipKindLabels = { fragment: '碎片', tail: '尾片' };
const inProgressStatuses = ['receiving_file', 'queued', 'running'];
const coverageLabels = {
  local_rules: '服务端文件与解码检查',
  vision: 'DeepSeek 画面复核完成',
  vision_failed: 'DeepSeek 画面复核未完成',
};
const sourceLabels = { rule: '服务端文件与时长检查', vision: 'DeepSeek 画面复核', inventory: '机位清点' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  timeZone: 'Asia/Shanghai',
});
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const chunkOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function storedBatchId() {
  try {
    return localStorage.getItem(batchStorageKey);
  } catch {
    return null;
  }
}

function rememberBatch(id) {
  const previous = state.resumeId;
  state.resumeId = id;
  try {
    if (id) localStorage.setItem(batchStorageKey, id);
    else if (previous === storedBatchId()) localStorage.removeItem(batchStorageKey);
  } catch {
    // The current page can still review files when browser storage is unavailable.
  }
}

function storedUploadPause() {
  try {
    const pause = JSON.parse(localStorage.getItem(uploadPauseKey));
    if (typeof pause?.id === 'string' && typeof pause.legacy === 'boolean') return pause;
  } catch {
    // Uploads are still paused in the current page when storage is unavailable.
  }
  return null;
}

function rememberUploadPause(pause) {
  state.uploadPause = pause;
  try {
    if (pause) localStorage.setItem(uploadPauseKey, JSON.stringify(pause));
    else localStorage.removeItem(uploadPauseKey);
  } catch {
    // Keep using the current page state if storage is unavailable.
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node, text) {
  if (node.textContent !== String(text)) node.textContent = text;
}

function setPill(node, text, tone = '') {
  setText(node, text);
  node.dataset.tone = tone;
}

function pill(label, tone) {
  const node = element('span', 'pill');
  setPill(node, label, tone);
  return node;
}

function sizeText(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const order = bytes > 0 ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1) : 0;
  return numberFormat.format(bytes / 1024 ** order) + ' ' + units[order];
}

function timeText(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const rounded = Math.round(seconds * 10) / 10;
  // Avoid displaying a clip just below a minute boundary as having reached it.
  const displayed = Math.floor(rounded / 60) === Math.floor(seconds / 60) ? rounded : seconds;
  const wholeSeconds = Math.floor(displayed);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor(wholeSeconds / 60) % 60;
  const remainder = wholeSeconds % 60;
  const minuteText = String(minutes).padStart(2, '0');
  const secondText = String(remainder).padStart(2, '0');
  const fraction = String(displayed).slice(String(wholeSeconds).length);
  return (hours ? String(hours) + ':' : '') + minuteText + ':' + secondText + fraction;
}

function auditedAt(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}

function endpoint(batch, suffix = '') {
  return apiRoot + '/batches/' + encodeURIComponent(batch.id) + suffix;
}

async function request(path, method = 'GET', body, binary = false, signal) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = binary ? 'application/octet-stream' : 'application/json';
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      signal: signal ?? (binary ? undefined : AbortSignal.timeout(15000)),
      body: body === undefined || binary ? body : JSON.stringify(body),
    });
  } catch {
    throw new Error('无法连接视频预审服务。');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.code !== 0) {
    const message = Array.isArray(payload.message) ? payload.message.join('；') : payload.message;
    const error = new Error(message || '请求失败（' + response.status + '）');
    error.status = response.status;
    throw error;
  }
  return payload.data;
}

function showNotice(message = '', kind = '') {
  state.notice = kind;
  setText(ui['notice-text'], message);
  ui.notice.hidden = !message;
  ui['retry-config'].hidden = kind !== 'config';
  ui['retry-report'].hidden = kind !== 'transfer';
}

function isPrimaryPath(path) {
  return captureCameraPath.exec(path)?.[1].toLowerCase() === 'vst_left';
}

function isPrimaryFile(file) {
  return file && (file.camera ? file.camera === 'vst_left' : isPrimaryPath(file.path));
}

function canUpload(file) {
  return isPrimaryFile(file) && (file.status === 'awaiting_file' || (file.status === 'failed' && file.uploadRetryable));
}

function pauseFor(batch) {
  return batch && state.uploadPause?.id === batch.id ? state.uploadPause : null;
}

function isLegacyBatch(batch) {
  return batch && !Number.isSafeInteger(batch.summary.unreviewed);
}

function isLegacyServer() {
  return Boolean(state.config && state.config.auxiliaryCameraMode !== 'inventory_only');
}

function renderWorkflowNotice() {
  const legacy = isLegacyServer() || isLegacyBatch(state.batch);
  const link = ui['current-review-link'];
  ui['workflow-notice'].hidden = !legacy;
  const url = new URL(window.location.href);
  const localEntry = url.protocol === 'http:' && url.port === '3000' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  link.hidden = !legacy || !localEntry;
  if (!link.hidden) {
    url.port = '3001';
    url.pathname = '/video-review/';
    url.search = '';
    url.hash = '';
    link.href = url.href;
  }
}

function uploadWork(batch = state.batch) {
  if (!batch || isLegacyBatch(batch) || isLegacyServer() || batch.phase === 'stopped' || pauseFor(batch)) return [];
  return batch.files.filter((file) => isPrimaryFile(file) && (canUpload(file) || file.status === 'receiving_file'));
}

function batchOpen(id) {
  return state.batch?.id === id && state.batch.phase !== 'stopped';
}

function uploadsOpen(id) {
  return batchOpen(id) && !isLegacyBatch(state.batch) && !isLegacyServer() && !pauseFor(state.batch);
}

function canStopBatch(batch) {
  return batch && !isLegacyServer() && !isLegacyBatch(batch) && batch.phase !== 'stopped' && !pauseFor(batch)?.legacy &&
    (batch.phase !== 'completed' || batch.files.some(canUpload));
}

function canChooseFolder() {
  if (isLegacyServer() || isLegacyBatch(state.batch) || state.starting || state.restoring || state.stopping) return false;
  if (!state.batch) return !state.resumeId;
  return ['completed', 'stopped'].includes(state.batch.phase) || Boolean(pauseFor(state.batch)) || uploadWork().length > 0;
}

function renderActions() {
  const { batch } = state;
  const pause = pauseFor(batch);
  const legacy = isLegacyBatch(batch);
  const legacyServer = isLegacyServer() || legacy;
  const continuation = uploadWork().length > 0;
  const hasSelection = state.files.size > 0 || (!batch && state.chunks.length > 0);
  const mediaRequired = continuation || [...state.files].some(([path, file]) => isPrimaryPath(path) && file.size > 0);
  const pendingRestore = Boolean(state.resumeId && !batch);
  const finished = batch && (pause || ['completed', 'stopped'].includes(batch.phase));
  const working = state.starting || state.restoring || state.stopping;
  ui['key-settings'].hidden = !state.config?.desktopSession;
  ui['key-settings'].disabled = state.savingKey;
  const stoppable = canStopBatch(batch);
  ui['choose-folder'].disabled = !canChooseFolder();
  setText(ui['choose-folder'], continuation ? '选择原文件夹' : '选择文件夹');
  ui['start-review'].disabled = working || pendingRestore || !state.config || legacyServer ||
    (mediaRequired && !state.config?.mediaAvailable) || !hasSelection ||
    Boolean(batch && !continuation);
  setText(ui['start-label'], state.starting ? (batch ? '审核中' : '正在准备') : continuation ? '继续审核' :
    hasSelection && !mediaRequired ? '开始清点' : '开始审核');
  ui['stop-review'].hidden = !stoppable;
  ui['stop-review'].disabled = state.stopping;
  setText(ui['stop-review'], state.stopping ? '正在停止…' : pause ? '重试停止' : '停止审核');
  ui['restore-batch'].hidden = !pendingRestore || state.restoring;
  ui['new-batch'].hidden = legacyServer || !state.resumeId || (batch && !continuation && !finished);
  ui['new-batch'].disabled = working;
  let guidance = '';
  if (state.restoring) guidance = '正在恢复上次批次…';
  else if (legacy) guidance = '';
  else if (pause?.legacy) {
    guidance = '本页已停止上传。后台已接收的视频可继续审核。' +
      (legacy ? '当前旧版服务在整批结束后提供导出。' : '可导出当前已处理的结果。');
  } else if (pause) guidance = '本页已停止上传，后台停止状态待确认。可点击「重试停止」。';
  else if (continuation && !working) {
    guidance = state.files.size ? '可以继续审核剩余的 vst_left 视频。' : '请选择原采集文件夹，继续上传剩余的 vst_left 视频。';
  }
  setText(ui['batch-guidance'], guidance);
  ui['batch-guidance'].hidden = !guidance;
  const canExport = batch && (!legacy || batch.phase === 'completed');
  ui['export-xlsx'].setAttribute('aria-disabled', String(!canExport));
  ui['export-xlsx'].classList.toggle('button-primary', Boolean(canExport));
  ui['export-xlsx'].classList.toggle('button-outline', !canExport);
  ui['export-xlsx'].title = legacy ? '旧版服务在整批结束后提供导出' : '导出当前已处理的视频结果';
  if (canExport) ui['export-xlsx'].href = endpoint(batch, '/xlsx');
  else ui['export-xlsx'].removeAttribute('href');
  renderWorkflowNotice();
}

function renderFolder() {
  const activeFolder = state.folder || state.batch?.files[0]?.path.split('/')[0] || '';
  setText(ui['folder-name'], activeFolder || '尚未选择目录');
  ui['folder-name'].title = activeFolder;
  const chunks = state.batch?.chunks ?? state.chunks;
  const files = state.batch?.files ?? [...state.files.values()];
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const primaryCount = state.batch
    ? files.filter(isPrimaryFile).length
    : [...state.files.keys()].filter(isPrimaryPath).length;
  const inventoryCount = files.length - primaryCount;
  setText(ui['folder-description'], chunks.length
    ? chunks.length + ' 个分片，' + primaryCount + ' 个主机位，' + inventoryCount + ' 个辅助机位仅清点' +
      (totalBytes ? '，共 ' + sizeText(totalBytes) : '')
    : folderHint);
  const incomplete = chunks.filter((chunk) => chunk.missingCameras.length);
  const missingCount = incomplete.reduce((count, chunk) => count + chunk.missingCameras.length, 0);
  ui['chunk-inventory'].hidden = !incomplete.length;
  setText(ui['chunk-inventory-summary'], incomplete.length + ' 个分片缺机位 · 缺 ' + missingCount + ' 个机位视频');
  ui['missing-chunks'].replaceChildren(...incomplete.map((chunk) => {
    const row = element('li');
    row.append(
      element('strong', '', chunk.path),
      element('span', '', '找到 ' + chunk.videoCount + ' 个视频 · 缺少 ' + chunk.missingCameras.join('、')),
    );
    return row;
  }));
  renderActions();
}

function renderCoverage() {
  const { config } = state;
  if (!config) return;
  ui['key-settings'].dataset.configured = String(config.visionEnabled);
  ui['key-settings'].title = config.visionEnabled ? '查看或更换 DeepSeek 密钥' : '配置 DeepSeek 密钥';
  setText(ui['key-state'], config.visionEnabled ? '密钥已配置' : '密钥未配置');
  const legacy = isLegacyServer();
  setPill(ui['media-state'], config.mediaAvailable ? '已就绪' : '不可用', config.mediaAvailable ? 'good' : 'bad');
  setPill(ui['vision-state'], legacy ? '旧版' : config.visionEnabled ? '已启用' : '未启用',
    !legacy && config.visionEnabled ? 'good' : '');
  setText(ui['vision-text'], config.visionEnabled
    ? config.visionLabel || 'DeepSeek Flash · 连续抽样复核'
    : config.visionLabel?.includes('不可用') ? config.visionLabel : '当前仅检查目录、文件和视频解码');
}

function keyFeedback(message, failed = false) {
  const feedback = ui['key-feedback'];
  feedback.classList.toggle('failure', failed);
  setText(feedback, message);
  feedback.hidden = !message;
}

let keySuccessTimer;
let revealRequest;
const keyUpdates = typeof BroadcastChannel === 'function' ? new BroadcastChannel('video-review:key') : null;

function setKeyVisible(button, visible) {
  const saved = button === ui['show-saved-key'];
  const label = (visible ? '隐藏' : '显示') + (saved ? '当前密钥' : '输入的密钥');
  button.dataset.visible = String(visible);
  button.setAttribute('aria-label', label);
  button.title = label;
  if (!saved) ui['deepseek-key'].type = visible ? 'text' : 'password';
  else if (!visible) ui['saved-key'].value = '';
}

function maskKeys() {
  revealRequest?.abort();
  setKeyVisible(ui['show-saved-key'], false);
  setKeyVisible(ui['show-input-key'], false);
}

function closeKeySettings() {
  maskKeys();
  ui['deepseek-key'].value = '';
  ui['key-dialog'].close();
}

async function toggleSavedKey() {
  const button = ui['show-saved-key'];
  if (button.dataset.visible === 'true') {
    setKeyVisible(button, false);
    return;
  }
  const controller = new AbortController();
  revealRequest = controller;
  button.disabled = true;
  keyFeedback('');
  try {
    const { apiKey } = await request(apiRoot + '/settings/deepseek/reveal', 'POST',
      { session: state.config.desktopSession }, false, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
    if (controller.signal.aborted || !ui['key-dialog'].open) return;
    ui['saved-key'].value = apiKey;
    setKeyVisible(button, true);
  } catch (error) {
    if (!controller.signal.aborted) keyFeedback(error.message, true);
  } finally {
    revealRequest = null;
    button.disabled = false;
  }
}

function renderKeyForm() {
  const configured = state.config.visionEnabled;
  setText(ui['key-title'], configured ? '管理 DeepSeek 密钥' : '配置 DeepSeek 密钥');
  ui['saved-key-row'].hidden = !configured;
  setText(ui['key-input-label'], configured ? '新密钥' : 'DeepSeek API Key');
  ui['deepseek-key'].placeholder = configured ? '粘贴新密钥以更换' : '粘贴 API Key';
  setText(ui['key-cancel'], configured ? '取消' : '稍后设置');
  setText(ui['key-save'], configured ? '更新密钥' : '保存密钥');
}

function openKeySettings() {
  if (!state.config?.desktopSession || ui['key-dialog'].open) return;
  if (location.hash === '#settings') history.replaceState(null, '', location.pathname + location.search);
  state.promptedForKey = true;
  renderKeyForm();
  ui['key-save'].disabled = true;
  ui['deepseek-key'].value = '';
  maskKeys();
  keyFeedback('');
  ui['key-dialog'].showModal();
}

async function saveKey(event) {
  event.preventDefault();
  if (state.savingKey) return;
  const input = ui['deepseek-key'];
  const session = state.config.desktopSession;
  state.savingKey = true;
  maskKeys();
  input.disabled = ui['key-cancel'].disabled = ui['key-save'].disabled = true;
  keyFeedback('正在保存密钥…');
  try {
    const vision = await request(apiRoot + '/settings/deepseek', 'PUT', { session, apiKey: input.value.trim() });
    Object.assign(state.config, vision);
    renderCoverage();
    closeKeySettings();
    keyUpdates?.postMessage('saved');
    ui['key-success'].hidden = false;
    window.clearTimeout(keySuccessTimer);
    keySuccessTimer = window.setTimeout(() => { ui['key-success'].hidden = true; }, 2400);
  } catch (error) {
    keyFeedback(error.message, true);
  } finally {
    state.savingKey = false;
    input.disabled = ui['key-cancel'].disabled = ui['key-save'].disabled = false;
    renderActions();
  }
}

async function loadConfig() {
  ui['retry-config'].disabled = true;
  try {
    state.config = await request(apiRoot + '/config');
    renderCoverage();
    if (location.hash === '#settings' || (!state.config.visionEnabled && !state.promptedForKey)) {
      openKeySettings();
    }
    if (!state.config.mediaAvailable && !isLegacyServer()) {
      showNotice((state.config.mediaError || '服务端视频读取与抽帧暂不可用。') + '仍可清点辅助机位文件。', 'config');
    } else if (state.notice === 'config') {
      showNotice();
    }
  } catch (error) {
    state.config = null;
    setPill(ui['media-state'], '连接失败', 'bad');
    setPill(ui['vision-state'], '未检查');
    showNotice(error.message, 'config');
  } finally {
    ui['retry-config'].disabled = false;
    renderActions();
  }
}

function renderProgress() {
  const batch = state.batch;
  const legacy = isLegacyBatch(batch);
  const uploadPause = pauseFor(batch);
  const stopped = batch?.phase === 'stopped';
  const done = batch?.phase === 'completed' && !state.starting;
  const active = !legacy && !stopped && Boolean((state.starting && !uploadPause) ||
    batch?.files.some((file) => inProgressStatuses.includes(file.status)));
  const paused = !legacy && !active && uploadWork(batch).length > 0;
  const summary = batch?.summary;
  const total = batch ? batch.files.filter(isPrimaryFile).length : [...state.files.keys()].filter(isPrimaryPath).length;
  const processed = legacy
    ? batch.files.filter((file) => isPrimaryFile(file) && ['completed', 'failed', 'skipped'].includes(file.status)).length
    : summary ? summary.completed + summary.failed + summary.skipped : 0;

  ui['batch-overview'].dataset.state = legacy || stopped || uploadPause ? 'stopped' : done ? 'done' : active ? 'active' : 'idle';
  let title = '待审核';
  if (legacy) title = '旧版批次';
  else if (stopped) title = '已停止';
  else if (state.stopping) title = '正在停止…';
  else if (uploadPause) title = '已停止上传';
  else if (active) title = '审核中';
  else if (done) title = '审核结束';
  else if (paused) title = '待续传';
  setText(ui['progress-title'], title);
  ui['progress-count'].hidden = !total;
  setText(ui['progress-count'], '主机位已处理 ' + processed + ' / ' + total + ' 个视频');
  ui['batch-progress'].hidden = !total || (!active && !done && !paused && !stopped && !uploadPause && !legacy);
  ui['batch-progress'].max = total || 1;
  ui['batch-progress'].value = processed;
  ui['batch-summary'].hidden = !summary;
  if (summary) {
    setText(ui['total-count'], summary.total);
    setText(ui['completed-count'], summary.reviewed ?? summary.completed);
    setText(ui['failed-count'], summary.failed);
    setText(ui['unreviewed-count'], summary.unreviewed ?? Math.max(0, total - processed));
    setText(ui['inventory-count'], summary.inventoryOnly ?? batch.files.filter((file) => !isPrimaryFile(file)).length);
    setText(ui['issue-count'], summary.issues);
  }
  const showEstimate = summary?.estimatedDurationSeconds > 0 && Number.isFinite(summary.estimatedValidSeconds);
  ui['estimated-rate-summary'].hidden = !showEstimate;
  if (showEstimate) {
    setText(ui['estimated-rate'], (100 * summary.estimatedValidSeconds / summary.estimatedDurationSeconds).toFixed(1) + '%');
  }

  const activity = [];
  if (active && !state.stopping) {
    for (const file of batch?.files ?? []) {
      if (file.status === 'running') activity.push('正在审核 · ' + file.path);
      else if (file.status === 'queued') activity.push('排队待审 · ' + file.path);
      else if (file.status === 'receiving_file' || state.transfers.has(file.id)) {
        activity.push('正在上传 · ' + file.path);
      }
    }
    if (!activity.length) activity.push(batch ? '等待下一段视频…' : '正在准备本批次…');
  }
  setText(ui['transfer-caption'], activity.join('\n'));
  ui['transfer-caption'].hidden = !activity.length;
}

function cell(label, child) {
  const node = element('td');
  node.dataset.label = label;
  node.append(child);
  return node;
}

function issueSummary(file) {
  if (file.error) return file.error;
  if (!file.issues.length) return file.reviewCoverage === 'vision_failed' ? 'AI 复核未完成' : '—';
  const labels = [...new Set(file.issues.map((issue) => issue.label || issue.type))];
  const name = labels.slice(0, 2).join('、');
  return labels.length > 2 ? name + ' 等 ' + labels.length + ' 类' : name;
}

function qualificationRate(file) {
  const { status, reviewCoverage, durationSeconds, estimatedValidSeconds } = file;
  if (status !== 'completed' || reviewCoverage !== 'vision' || !Number.isFinite(durationSeconds) || durationSeconds <= 0 ||
      !Number.isFinite(estimatedValidSeconds) || estimatedValidSeconds < 0 ||
      estimatedValidSeconds > durationSeconds) return null;
  return (100 * estimatedValidSeconds / durationSeconds).toFixed(1) + '%';
}

function displayStatus(file) {
  if (isLegacyBatch(state.batch) && !isPrimaryFile(file) && file.status === 'awaiting_file' && file.size > 0) {
    return 'inventory_only';
  }
  return file.status;
}

function recordRow(file) {
  const row = element('tr');
  const result = file.status === 'failed' ? 'failed' : (file.conclusion || '');
  if (result) row.dataset.result = result;
  const detailLink = element('button', 'detail-link', file.name);
  detailLink.type = 'button';
  detailLink.setAttribute('aria-label', '查看视频详情 ' + file.path);
  detailLink.addEventListener('click', () => openDetail(file));
  const fileCell = cell('视频名称', detailLink);
  if (file.path !== file.name) fileCell.append(element('small', 'filepath', file.path));

  const statusKey = displayStatus(file);
  const status = statusLabels[statusKey] || [statusKey, ''];
  const problemText = issueSummary(file);
  const duration = cell('视频时长', element('span', 'mono', timeText(file.durationSeconds)));
  const clipKind = clipKindLabels[file.clipKind];
  if (clipKind) duration.append(' ', pill(clipKind));
  row.append(
    fileCell,
    cell('审核状态', pill(...status)),
    cell('合格率', element('span', 'mono', qualificationRate(file) ?? '—')),
    duration,
    cell('审核时间', element('span', 'mono', auditedAt(file.auditedAt))),
    cell('存在的问题', element('span', file.error ? 'problems failure' : 'problems', problemText)),
  );
  return row;
}

function renderRecords() {
  const files = state.batch?.files || [];
  ui['records-toolbar'].hidden = !files.length;
  const filter = ui['result-filter'].value;
  const visible = files.filter((file) => {
    if (filter === 'all') return true;
    if (filter === 'attention') {
      return Boolean(file.error) || file.status === 'failed' || ['review', 'rerecord'].includes(file.conclusion);
    }
    if (filter === 'unreviewed') {
      return isPrimaryFile(file) && !['completed', 'failed', 'skipped'].includes(file.status);
    }
    return displayStatus(file) === filter;
  });
  ui['result-table'].hidden = !visible.length;
  ui['empty-results'].hidden = Boolean(visible.length);
  ui['records-body'].replaceChildren(...visible.map(recordRow));
  setText(ui['empty-title'], files.length ? '当前筛选下没有视频' : '暂无审核结果');
  setText(ui['empty-description'], files.length ? '更换筛选条件查看其他视频。' : '选择采集目录后，点击开始审核。');
}

function openDetail(file) {
  setText(ui['detail-title'], file.name);
  setText(ui['detail-path'], file.path !== file.name ? file.path : '');
  const meta = element('div', 'detail-metadata');
  const status = displayStatus(file);
  meta.append(pill(...(statusLabels[status] || [status, ''])));
  const clipKind = clipKindLabels[file.clipKind];
  if (clipKind) meta.append(pill(clipKind));
  const rate = qualificationRate(file);
  if (rate !== null) meta.append(element('span', 'mono', '合格率 ' + rate));
  if (Number.isFinite(file.durationSeconds)) meta.append(element('span', 'mono', '时长 ' + timeText(file.durationSeconds)));
  if (rate !== null) {
    meta.append(
      element('span', 'mono', '预估不合格 ' + timeText(file.durationSeconds - file.estimatedValidSeconds)),
      element('span', 'mono', '预估有效 ' + timeText(file.estimatedValidSeconds)),
    );
  }
  if (coverageLabels[file.reviewCoverage]) meta.append(element('span', '', coverageLabels[file.reviewCoverage]));
  ui['detail-content'].replaceChildren(meta);
  if (file.error) ui['detail-content'].append(element('p', 'failure', file.error));
  if (file.reviewNote) ui['detail-content'].append(element('p', 'detail-note', file.reviewNote));
  if (file.issues.length) {
    const list = element('ul', 'findings');
    for (const issue of file.issues) {
      const item = element('li', 'finding');
      const heading = element('div', 'finding-heading');
      const evidence = issue.evidence || '';
      const interval = issue.startSeconds === undefined
        ? ''
        : timeText(issue.startSeconds) + (issue.endSeconds === undefined ? '' : '–' + timeText(issue.endSeconds));
      const severity = issue.severity === 'critical' ? 'bad' : issue.severity === 'review' ? 'warn' : '';
      heading.append(pill(issue.label || issue.type, severity));
      const duration = Number.isFinite(issue.endSeconds - issue.startSeconds) && issue.endSeconds > issue.startSeconds
        ? '时长 ' + timeText(issue.endSeconds - issue.startSeconds) : '';
      heading.append(element('span', 'mono', [interval, duration, sourceLabels[issue.source]].filter(Boolean).join(' · ')));
      item.append(heading, element('p', '', evidence));
      list.append(item);
    }
    ui['detail-content'].append(list);
  } else if (!file.error && file.reviewCoverage !== 'vision_failed') {
    const text = file.reviewCoverage === 'vision' ? 'DeepSeek 复核未发现画面异常。'
      : status === 'inventory_only' ? '文件已通过存在性与空文件清点。' : '暂无问题明细。';
    ui['detail-content'].append(element('p', '', text));
  }
  ui['detail-dialog'].showModal();
}

function applyBatch(batch) {
  const current = state.batch;
  if (current) {
    if (current.id !== batch.id) return;
    if (Number.isSafeInteger(current.revision) && Number.isSafeInteger(batch.revision)) {
      if (batch.revision <= current.revision) return;
    } else if (JSON.stringify(current) === JSON.stringify(batch)) {
      return;
    }
  }
  state.batch = batch;
  if (batch.phase === 'stopped') {
    if (pauseFor(batch)) rememberUploadPause(null);
    for (const controller of state.transfers.values()) controller.abort();
    state.pendingErrors.clear();
    if (state.notice === 'poll' || state.notice === 'transfer') showNotice();
  }
  renderRecords();
  renderProgress();
  if (!current) renderFolder();
  else renderActions();
}

async function restoreBatch() {
  const id = state.resumeId;
  if (!id || state.batch || state.restoring) return;
  state.restoring = true;
  showNotice();
  renderActions();
  try {
    const batch = await request(endpoint({ id }));
    applyBatch(batch);
    pollBatch();
  } catch (error) {
    if (error.status === 404) {
      rememberBatch(null);
      showNotice('上次批次已失效，请重新选择采集文件夹。');
    } else {
      showNotice('暂时无法恢复上次批次，请重试恢复。');
    }
  } finally {
    state.restoring = false;
    renderActions();
  }
}

function pollBatch(delay = 900) {
  window.clearTimeout(state.timer);
  const { batch } = state;
  if (!batch || batch.phase === 'stopped' || (batch.phase === 'completed' && !state.starting) ||
      (isLegacyBatch(batch) && !batch.files.some((file) => inProgressStatuses.includes(file.status)))) return;
  const currentId = state.batch.id;
  state.timer = window.setTimeout(async () => {
    try {
      const latest = await request(endpoint({ id: currentId }));
      if (!batchOpen(currentId)) return;
      applyBatch(latest);
      if (state.notice === 'poll') showNotice();
    } catch (error) {
      if (!batchOpen(currentId)) return;
      if (!state.notice || state.notice === 'poll') showNotice(error.message + ' 正在重新连接。', 'poll');
    }
    pollBatch();
  }, delay);
}

async function reportFileError(batch, fileId, message) {
  try {
    const latest = await request(endpoint(batch, '/files/' + encodeURIComponent(fileId) + '/failure'), 'POST', { message });
    if (!uploadsOpen(batch.id)) return;
    applyBatch(latest);
    state.pendingErrors.delete(fileId);
  } catch {
    if (uploadsOpen(batch.id)) state.pendingErrors.set(fileId, message);
  }
}

async function retryFailures() {
  const batch = state.batch;
  if (!batch) return;
  ui['retry-report'].disabled = true;
  try {
    for (const [fileId, message] of state.pendingErrors) {
      if (!uploadsOpen(batch.id) || state.stopping) break;
      await reportFileError(batch, fileId, message);
    }
    if (!state.pendingErrors.size && state.notice === 'transfer') showNotice();
  } finally {
    ui['retry-report'].disabled = false;
  }
}

async function waitForFile(batchId, fileId, statuses = []) {
  while (uploadsOpen(batchId)) {
    const file = state.batch.files.find((entry) => entry.id === fileId);
    if (!file || (!state.stopping && !statuses.includes(file.status))) return file;
    await new Promise((resolve) => window.setTimeout(resolve, 250));
  }
}

async function transferFile(batch, fileId) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const file = await waitForFile(batch.id, fileId, inProgressStatuses);
    if (!canUpload(file) || !uploadsOpen(batch.id)) return;

    const controller = new AbortController();
    state.transfers.set(fileId, controller);
    renderProgress();
    let conflict = false;
    try {
      const selected = state.files.get(file.path);
      if (!selected) throw new Error('选中的文件列表里找不到这条记录。');
      const latest = await request(endpoint(batch, '/files/' + encodeURIComponent(fileId)), 'PUT', selected, true, controller.signal);
      applyBatch(latest);
    } catch (error) {
      if (controller.signal.aborted || !uploadsOpen(batch.id)) return;
      conflict = error.status === 409;
      if (!conflict) {
        await waitForFile(batch.id, fileId);
        if (uploadsOpen(batch.id)) await reportFileError(batch, fileId, error.message);
      }
    } finally {
      state.transfers.delete(fileId);
      renderProgress();
    }

    if (!conflict) {
      await waitForFile(batch.id, fileId, inProgressStatuses);
      return;
    }
    try {
      applyBatch(await request(endpoint(batch)));
    } catch {
      return;
    }
  }
}

async function transferFiles(batch) {
  const files = uploadWork(batch);
  const requested = state.config?.reviewConcurrency;
  const concurrency = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  let next = 0;

  async function transferNext() {
    while (next < files.length && uploadsOpen(batch.id)) {
      await transferFile(batch, files[next++].id);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, transferNext));
  if (uploadsOpen(batch.id) && state.pendingErrors.size) {
    showNotice('部分视频的上传失败还未记录，连接恢复后可重试。', 'transfer');
  }
}

async function startBatch() {
  if (isLegacyServer() || ui['start-review'].disabled) return;
  if (state.config.desktopSession && !state.config.visionEnabled &&
      [...state.files].some(([path, file]) => isPrimaryPath(path) && file.size > 0)) {
    openKeySettings();
    return;
  }
  state.starting = true;
  showNotice();
  renderProgress();
  renderActions();
  try {
    const batch = state.batch ? await request(endpoint(state.batch)) : await request(apiRoot + '/batches', 'POST', {
      files: [...state.files].map(([path, file]) => ({ path, size: file.size })),
      chunkPaths: state.chunks.map((chunk) => chunk.path),
    });
    rememberBatch(batch.id);
    applyBatch(batch);
    if (!uploadWork(state.batch).every((file) => state.files.get(file.path)?.size === file.size)) {
      state.files.clear();
      showNotice('请重新选择本批次的原采集文件夹，核对剩余视频后再继续。');
      return;
    }
    pollBatch();
    await transferFiles(state.batch);
  } catch (error) {
    showNotice(error.message);
  } finally {
    state.starting = false;
    renderProgress();
    renderActions();
    pollBatch();
  }
}

async function stopBatch() {
  const { batch } = state;
  if (state.stopping || !canStopBatch(batch)) return;
  state.stopping = true;
  showNotice();
  renderProgress();
  renderActions();
  try {
    applyBatch(await request(endpoint(batch, '/stop'), 'POST'));
  } catch (error) {
    if (batchOpen(batch.id)) {
      const legacy = error.status === 405 || (error.status === 404 && /^Cannot POST\b/i.test(error.message));
      pauseUploads(batch, legacy);
    }
  } finally {
    state.stopping = false;
    renderProgress();
    renderActions();
    pollBatch();
  }
}

function pauseUploads(batch, legacy) {
  rememberUploadPause({ id: batch.id, legacy });
  for (const controller of state.transfers.values()) controller.abort();
  state.pendingErrors.clear();
}

function resetBatch() {
  window.clearTimeout(state.timer);
  rememberBatch(null);
  state.batch = null;
  state.files = new Map();
  state.folder = '';
  state.chunks = [];
  state.pendingErrors.clear();
  ui['result-filter'].value = 'all';
  ui['chunk-inventory'].open = false;
}

// The Start menu can open settings in a second tab. Never broadcast the key.
keyUpdates?.addEventListener('message', async ({ data }) => {
  if (data !== 'saved' || !state.config?.desktopSession || state.savingKey) return;
  maskKeys();
  if (state.config.visionEnabled) return;
  await loadConfig();
  if (ui['key-dialog'].open && state.config?.visionEnabled) {
    if (ui['deepseek-key'].value) renderKeyForm();
    else closeKeySettings();
  }
});
ui['key-settings'].addEventListener('click', openKeySettings);
ui['show-saved-key'].addEventListener('click', toggleSavedKey);
ui['show-input-key'].addEventListener('click', () => {
  setKeyVisible(ui['show-input-key'], ui['deepseek-key'].type === 'password');
});
ui['deepseek-key'].addEventListener('input', () => {
  ui['key-save'].disabled = !ui['deepseek-key'].value.trim();
  keyFeedback('');
});
ui['key-form'].addEventListener('submit', saveKey);
ui['key-cancel'].addEventListener('click', closeKeySettings);
ui['key-dialog'].addEventListener('cancel', (event) => {
  event.preventDefault();
  if (!state.savingKey) closeKeySettings();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && ui['key-dialog'].open) maskKeys();
});
window.addEventListener('hashchange', () => {
  if (location.hash === '#settings') openKeySettings();
});
ui['choose-folder'].addEventListener('click', () => ui['folder-picker'].click());
ui['folder-picker'].addEventListener('change', (event) => {
  if (!canChooseFolder()) return;
  const picked = [...event.target.files];
  if (!picked.length) return;
  event.target.value = '';
  const discovered = new Map();
  const selected = new Map();
  for (const file of picked) {
    const path = file.webkitRelativePath.replace(/\\/g, '/');
    const match = captureChunkPath.exec(path);
    if (!match) continue;
    const chunkPath = match[1];
    if (!discovered.has(chunkPath)) discovered.set(chunkPath, { videoCount: 0, available: new Set() });

    const camera = captureCameraPath.exec(path)?.[1].toLowerCase();
    if (!camera || !mediaExtensions.test(file.name)) continue;
    if (selected.has(path)) {
      showNotice('部分视频的相对路径重复，请更名后重新选择。');
      return;
    }
    selected.set(path, file);
    const chunk = discovered.get(chunkPath);
    chunk.videoCount++;
    if (file.size > 0) chunk.available.add(camera);
  }
  if (!discovered.size) {
    showNotice('未找到 chunk 分片，请选择最外层采集文件夹。');
    return;
  }
  const remaining = uploadWork();
  if (remaining.length) {
    if (!remaining.every((file) => selected.get(file.path)?.size === file.size)) {
      showNotice('所选目录与上次批次不匹配，请重新选择原采集文件夹。');
      return;
    }
    state.files = selected;
    showNotice();
    renderFolder();
    return;
  }
  resetBatch();
  state.chunks = [...discovered].sort(([left], [right]) => chunkOrder.compare(left, right))
    .map(([path, chunk]) => ({
      path,
      videoCount: chunk.videoCount,
      missingCameras: cameras.filter((camera) => !chunk.available.has(camera)),
    }));
  state.folder = state.chunks[0].path.split('/')[0];
  state.files = selected;
  showNotice(selected.size ? '' : '已找到采集分片，可开始清点缺失机位。');
  renderFolder();
  renderProgress();
  renderRecords();
});
ui['new-batch'].addEventListener('click', () => {
  if (isLegacyServer()) return;
  resetBatch();
  showNotice();
  renderFolder();
  renderProgress();
  renderRecords();
  ui['folder-picker'].click();
});
ui['restore-batch'].addEventListener('click', () => void restoreBatch());
ui['result-filter'].addEventListener('change', renderRecords);
ui['start-review'].addEventListener('click', () => void startBatch());
ui['stop-review'].addEventListener('click', () => void stopBatch());
ui['retry-config'].addEventListener('click', () => void loadConfig());
ui['retry-report'].addEventListener('click', () => void retryFailures());
void loadConfig();
void restoreBatch();
