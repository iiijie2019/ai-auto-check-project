'use strict';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((element) => [element.id, element]));
const batchStorageKey = 'video-review:last-batch';
const state = {
  config: null,
  files: new Map(),
  chunks: [],
  folder: '',
  batch: null,
  resumeId: storedBatchId(),
  restoring: false,
  starting: false,
  transfers: new Set(),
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
};
const coverageLabels = {
  local_rules: '服务端规则检测',
  vision: '服务端规则检测与 DeepSeek 关键帧复核',
  vision_failed: 'DeepSeek 关键帧复核未完成',
};
const sourceLabels = { rule: '服务端检测', vision: 'DeepSeek 复核', inventory: '机位清点' };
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
  const tenths = Math.round(seconds * 10);
  const wholeSeconds = Math.floor(tenths / 10);
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor(wholeSeconds / 60) % 60;
  const remainder = wholeSeconds % 60;
  const minuteText = String(minutes).padStart(2, '0');
  const secondText = String(remainder).padStart(2, '0');
  const fraction = tenths % 10 ? '.' + (tenths % 10) : '';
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

async function request(path, method = 'GET', body, binary = false) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = binary ? 'application/octet-stream' : 'application/json';
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      signal: binary ? undefined : AbortSignal.timeout(15000),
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

function canUpload(file) {
  return file?.status === 'awaiting_file' || (file?.status === 'failed' && file.uploadRetryable);
}

function uploadWork(batch = state.batch) {
  return batch?.files.filter((file) => canUpload(file) || file.status === 'receiving_file') ?? [];
}

function canChooseFolder() {
  if (state.starting || state.restoring) return false;
  if (!state.batch) return !state.resumeId;
  return state.batch.phase === 'completed' || uploadWork().length > 0;
}

function renderActions() {
  const { batch } = state;
  const continuation = uploadWork().length > 0;
  const pendingRestore = Boolean(state.resumeId && !batch);
  const completed = batch?.phase === 'completed' && !state.starting;
  const working = state.starting || state.restoring;
  ui['choose-folder'].disabled = !canChooseFolder();
  setText(ui['choose-folder'], continuation ? '选择原文件夹' : '选择文件夹');
  ui['start-review'].disabled = working || pendingRestore || !state.config?.mediaAvailable || !state.files.size ||
    Boolean(batch && !continuation);
  setText(ui['start-label'], state.starting ? (batch ? '审核中' : '正在准备') : continuation ? '继续审核' : '开始审核');
  ui['restore-batch'].hidden = !pendingRestore || state.restoring;
  ui['new-batch'].hidden = !state.resumeId || (batch && !continuation && !completed);
  ui['new-batch'].disabled = working;
  const guidance = state.restoring ? '正在恢复上次批次…' : continuation && !state.starting
    ? state.files.size ? '可以继续审核剩余视频。' : '请选择原采集文件夹，继续上传剩余视频。'
    : '';
  setText(ui['batch-guidance'], guidance);
  ui['batch-guidance'].hidden = !guidance;
  ui['export-xlsx'].setAttribute('aria-disabled', String(!completed));
  ui['export-xlsx'].classList.toggle('button-primary', Boolean(completed));
  ui['export-xlsx'].classList.toggle('button-outline', !completed);
  if (completed) ui['export-xlsx'].href = endpoint(state.batch, '/xlsx');
  else ui['export-xlsx'].removeAttribute('href');
}

function renderFolder() {
  const activeFolder = state.folder || state.batch?.files[0]?.path.split('/')[0] || '';
  setText(ui['folder-name'], activeFolder || '尚未选择目录');
  ui['folder-name'].title = activeFolder;
  const chunks = state.batch?.chunks ?? state.chunks;
  const files = state.batch?.files ?? [...state.files.values()];
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  setText(ui['folder-description'], chunks.length
    ? chunks.length + ' 个分片 · ' + files.length + ' 个视频' + (totalBytes ? ' · ' + sizeText(totalBytes) : '')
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
  setPill(ui['media-state'], config.mediaAvailable ? '已就绪' : '不可用', config.mediaAvailable ? 'good' : 'bad');
  setPill(ui['vision-state'], config.visionEnabled ? '已启用' : '未启用', config.visionEnabled ? 'good' : '');
  setText(ui['vision-text'], config.visionEnabled
    ? config.visionLabel || 'DeepSeek Flash · 关键帧复核'
    : config.visionLabel?.includes('不可用') ? config.visionLabel : '可先运行服务端规则检测');
}

async function loadConfig() {
  ui['retry-config'].disabled = true;
  try {
    state.config = await request(apiRoot + '/config');
    renderCoverage();
    if (!state.config.mediaAvailable) {
      showNotice(state.config.mediaError || '服务端视频检测暂不可用。', 'config');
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
  const done = batch?.phase === 'completed' && !state.starting;
  const active = Boolean(state.starting || batch?.files.some((file) => ['receiving_file', 'queued', 'running'].includes(file.status)));
  const paused = !active && uploadWork(batch).length > 0;
  const summary = batch?.summary;
  const total = summary?.total ?? state.files.size;
  const processed = summary ? summary.completed + summary.failed + summary.skipped : 0;

  ui['batch-overview'].dataset.state = done ? 'done' : active ? 'active' : 'idle';
  setText(ui['progress-title'], active ? '审核中' : paused ? '待续传' : done ? '审核结束' : '待审核');
  ui['progress-count'].hidden = !total;
  setText(ui['progress-count'], '已处理 ' + processed + ' / ' + total + ' 个视频');
  ui['batch-progress'].hidden = !total || (!active && !done && !paused);
  ui['batch-progress'].max = total || 1;
  ui['batch-progress'].value = processed;
  ui['batch-summary'].hidden = !summary;
  if (summary) {
    setText(ui['completed-count'], summary.completed);
    setText(ui['failed-count'], summary.failed);
    setText(ui['skipped-count'], summary.skipped);
    setText(ui['issue-count'], summary.issues);
  }
  const showEstimate = done && summary.estimatedDurationSeconds > 0;
  ui['estimated-rate-summary'].hidden = !showEstimate;
  if (showEstimate) {
    setText(ui['estimated-rate'], (100 * summary.estimatedValidSeconds / summary.estimatedDurationSeconds).toFixed(1) + '%');
  }

  const activity = [];
  if (active) {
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
  if (!file.issues.length) return '—';
  const labels = [...new Set(file.issues.map((issue) => issue.label || issue.type))];
  const name = labels.slice(0, 2).join('、');
  return labels.length > 2 ? name + ' 等 ' + labels.length + ' 类' : name;
}

function qualificationRate(file) {
  const { status, durationSeconds, estimatedValidSeconds } = file;
  if (status !== 'completed' || !Number.isFinite(durationSeconds) || durationSeconds <= 0 ||
      !Number.isFinite(estimatedValidSeconds) || estimatedValidSeconds < 0 ||
      estimatedValidSeconds > durationSeconds) return null;
  return (100 * estimatedValidSeconds / durationSeconds).toFixed(1) + '%';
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

  const status = statusLabels[file.status] || [file.status, ''];
  const problemText = issueSummary(file);
  row.append(
    fileCell,
    cell('审核状态', pill(...status)),
    cell('合格率', element('span', 'mono', qualificationRate(file) ?? '—')),
    cell('视频时长', element('span', 'mono', timeText(file.durationSeconds))),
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
      return file.status === 'failed' || ['review', 'rerecord'].includes(file.conclusion);
    }
    return file.status === filter;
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
  meta.append(pill(...(statusLabels[file.status] || [file.status, ''])));
  const rate = qualificationRate(file);
  if (rate !== null) meta.append(element('span', 'mono', '合格率 ' + rate));
  if (Number.isFinite(file.durationSeconds)) meta.append(element('span', 'mono', '时长 ' + timeText(file.durationSeconds)));
  if (Number.isFinite(file.estimatedValidSeconds)) meta.append(element('span', 'mono', '预估有效 ' + timeText(file.estimatedValidSeconds)));
  if (file.longestInvalidSeconds > 0) meta.append(element('span', 'mono', '最长连续异常 ' + timeText(file.longestInvalidSeconds)));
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
      heading.append(element('span', 'mono', [interval, sourceLabels[issue.source]].filter(Boolean).join(' · ')));
      item.append(heading, element('p', '', evidence));
      list.append(item);
    }
    ui['detail-content'].append(list);
  } else if (!file.error) {
    const text = file.status === 'completed' ? '当前检测范围内未发现异常。' : '暂无问题明细。';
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
  if (!state.batch || (state.batch.phase === 'completed' && !state.starting)) return;
  const currentId = state.batch.id;
  state.timer = window.setTimeout(async () => {
    try {
      const latest = await request(endpoint({ id: currentId }));
      if (currentId !== state.batch?.id) return;
      applyBatch(latest);
      if (state.notice === 'poll') showNotice();
    } catch (error) {
      if (currentId !== state.batch?.id) return;
      if (!state.notice || state.notice === 'poll') showNotice(error.message + ' 正在重新连接。', 'poll');
    }
    pollBatch();
  }, delay);
}

async function reportFileError(batch, fileId, message) {
  try {
    const latest = await request(endpoint(batch, '/files/' + encodeURIComponent(fileId) + '/failure'), 'POST', { message });
    if (state.batch?.id !== batch.id) return;
    applyBatch(latest);
    state.pendingErrors.delete(fileId);
  } catch {
    if (state.batch?.id === batch.id) state.pendingErrors.set(fileId, message);
  }
}

async function retryFailures() {
  const batch = state.batch;
  if (!batch) return;
  ui['retry-report'].disabled = true;
  try {
    for (const [fileId, message] of state.pendingErrors) await reportFileError(batch, fileId, message);
    if (!state.pendingErrors.size && state.notice === 'transfer') showNotice();
  } finally {
    ui['retry-report'].disabled = false;
  }
}

async function waitForFile(batchId, fileId, statuses) {
  while (state.batch?.id === batchId) {
    const file = state.batch.files.find((entry) => entry.id === fileId);
    if (!statuses.includes(file?.status)) return file;
    await new Promise((resolve) => window.setTimeout(resolve, 250));
  }
}

async function transferFile(batch, fileId) {
  const activeStatuses = ['receiving_file', 'queued', 'running'];
  for (let attempt = 0; attempt < 2; attempt++) {
    const file = await waitForFile(batch.id, fileId, activeStatuses);
    if (!canUpload(file)) return;

    state.transfers.add(fileId);
    renderProgress();
    let conflict = false;
    try {
      const selected = state.files.get(file.path);
      if (!selected) throw new Error('选中的文件列表里找不到这条记录。');
      const latest = await request(endpoint(batch, '/files/' + encodeURIComponent(fileId)), 'PUT', selected, true);
      applyBatch(latest);
    } catch (error) {
      conflict = error.status === 409;
      if (!conflict) await reportFileError(batch, fileId, error.message);
    } finally {
      state.transfers.delete(fileId);
      renderProgress();
    }

    if (!conflict) {
      await waitForFile(batch.id, fileId, activeStatuses);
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
    while (next < files.length) {
      await transferFile(batch, files[next++].id);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, transferNext));
  if (state.pendingErrors.size) {
    showNotice('部分视频的上传失败还未记录，连接恢复后可重试。', 'transfer');
  }
}

async function startBatch() {
  if (ui['start-review'].disabled) return;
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
  showNotice(selected.size ? '' : '已找到采集分片，但没有可提交的视频。');
  renderFolder();
  renderProgress();
  renderRecords();
});
ui['new-batch'].addEventListener('click', () => {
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
ui['retry-config'].addEventListener('click', () => void loadConfig());
ui['retry-report'].addEventListener('click', () => void retryFailures());
void loadConfig();
void restoreBatch();
