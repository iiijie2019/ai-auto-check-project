'use strict';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map((element) => [element.id, element]));
const state = {
  config: null,
  files: new Map(),
  folder: '',
  batch: null,
  starting: false,
  transfer: null,
  timer: null,
  notice: '',
  pendingErrors: new Map(),
};

const mediaExtensions = /\.(mp4|mov|m4v|mkv|avi|webm|mts|m2ts)$/i;
const apiRoot = '/api/video-review';
const statusLabels = {
  awaiting_file: ['等待读取', ''],
  queued: ['待审核', ''],
  running: ['审核中', 'active'],
  completed: ['审核完成', 'good'],
  failed: ['审核失败', 'bad'],
  skipped: ['已跳过', ''],
};
const conclusionLabels = {
  clear: ['未发现异常', 'good'],
  review: ['需复核', 'warn'],
  rerecord: ['建议重录', 'bad'],
};
const coverageLabels = {
  local_rules: '本机规则检测',
  vision: '本机规则检测与 DeepSeek 关键帧复核',
  vision_failed: 'DeepSeek 关键帧复核未完成',
};
const sourceLabels = { rule: '本机检测', vision: 'DeepSeek 复核', inventory: '机位清点' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  timeZone: 'Asia/Shanghai',
});
const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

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
    throw new Error('无法连接本机视频预审服务。');
  }
  if (response.status === 401) {
    window.location.replace('/login/');
    throw new Error('请重新登录。');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.code !== 0) {
    const message = Array.isArray(payload.message) ? payload.message.join('；') : payload.message;
    throw new Error(message || '请求失败（' + response.status + '）');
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

function isBusy() {
  return state.starting || (state.batch !== null && state.batch.phase !== 'completed');
}

function renderActions() {
  const busy = isBusy();
  const completed = state.batch?.phase === 'completed';
  ui['choose-folder'].disabled = busy;
  ui['start-review'].disabled = busy || !state.config?.mediaAvailable || !state.files.size || completed;
  setText(ui['start-label'], state.starting && !state.batch ? '正在准备' : busy ? '审核中' : '开始审核');
  ui['export-xlsx'].setAttribute('aria-disabled', String(!completed));
  ui['export-xlsx'].classList.toggle('button-primary', Boolean(completed));
  ui['export-xlsx'].classList.toggle('button-outline', !completed);
  if (completed) ui['export-xlsx'].href = endpoint(state.batch, '/xlsx');
  else ui['export-xlsx'].removeAttribute('href');
}

function renderFolder() {
  setText(ui['folder-name'], state.folder || '尚未选择目录');
  ui['folder-name'].title = state.folder;
  const totalBytes = [...state.files.values()].reduce((sum, file) => sum + file.size, 0);
  setText(ui['folder-description'], state.files.size
    ? state.files.size + ' 个视频 · ' + sizeText(totalBytes)
    : '支持 MP4、MOV、MKV 等视频，自动扫描子目录。');
  renderActions();
}

function renderCoverage() {
  const { config } = state;
  if (!config) return;
  setPill(ui['media-state'], config.mediaAvailable ? '已就绪' : '不可用', config.mediaAvailable ? 'good' : 'bad');
  setPill(ui['vision-state'], config.visionEnabled ? '已启用' : '未启用', config.visionEnabled ? 'good' : '');
  setText(ui['vision-text'], config.visionEnabled
    ? config.visionLabel || 'DeepSeek Flash · 关键帧复核'
    : config.visionLabel?.includes('不可用') ? config.visionLabel : '可先运行本机规则检测');
}

async function loadConfig() {
  ui['retry-config'].disabled = true;
  try {
    state.config = await request(apiRoot + '/config');
    renderCoverage();
    if (!state.config.mediaAvailable) {
      showNotice(state.config.mediaError || '本机媒体检测暂不可用。', 'config');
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
  const done = batch?.phase === 'completed';
  const active = isBusy() && !done;
  const summary = batch?.summary;
  const total = summary?.total ?? state.files.size;
  const processed = summary ? summary.completed + summary.failed + summary.skipped : 0;
  const running = batch?.files.find((file) => file.status === 'running');
  const queued = batch?.files.find((file) => file.status === 'queued');

  ui['batch-overview'].dataset.state = done ? 'done' : active ? 'active' : 'idle';
  setText(ui['progress-title'], done ? '审核结束' : active ? '审核中' : '待审核');
  ui['progress-count'].hidden = !total;
  setText(ui['progress-count'], '已处理 ' + processed + ' / ' + total);
  ui['batch-progress'].hidden = !total || (!active && !done);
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

  let activity = '';
  if (active) {
    if (state.transfer) activity = '正在读取 · ' + state.transfer;
    else if (running) activity = '正在审核 · ' + running.name;
    else if (queued) activity = '排队待审 · ' + queued.name;
    else activity = batch ? '等待下一段视频…' : '正在准备本批次…';
  }
  setText(ui['transfer-caption'], activity);
  ui['transfer-caption'].hidden = !activity;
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
  const conclusion = conclusionLabels[file.conclusion];
  const problemText = issueSummary(file);
  row.append(
    fileCell,
    cell('审核状态', pill(...status)),
    cell('审核结论', conclusion ? pill(...conclusion) : '—'),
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
  if (conclusionLabels[file.conclusion]) meta.append(pill(...conclusionLabels[file.conclusion]));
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
  if (JSON.stringify(state.batch) !== JSON.stringify(batch)) {
    state.batch = batch;
    renderRecords();
    renderProgress();
    renderActions();
  }
}

function pollBatch(delay = 900) {
  window.clearTimeout(state.timer);
  if (!state.batch || state.batch.phase === 'completed') return;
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
    applyBatch(latest);
    state.pendingErrors.delete(fileId);
  } catch {
    state.pendingErrors.set(fileId, message);
  }
}

async function retryFailures() {
  ui['retry-report'].disabled = true;
  try {
    for (const [fileId, message] of state.pendingErrors) await reportFileError(state.batch, fileId, message);
    if (!state.pendingErrors.size && state.notice === 'transfer') showNotice();
  } finally {
    ui['retry-report'].disabled = false;
  }
}

async function waitForScan(batchId, fileId) {
  while (state.batch?.id === batchId) {
    const file = state.batch.files.find((entry) => entry.id === fileId);
    if (['completed', 'failed', 'skipped'].includes(file?.status)) return;
    await new Promise((resolve) => window.setTimeout(resolve, 250));
  }
}

async function transferFiles(batch) {
  const files = batch.files.filter((file) => file.status === 'awaiting_file');
  for (const file of files) {
    state.transfer = file.name;
    renderProgress();
    try {
      const selected = state.files.get(file.path);
      if (!selected) throw new Error('本机选中的文件列表里找不到这条记录。');
      const latest = await request(endpoint(batch, '/files/' + encodeURIComponent(file.id)), 'PUT', selected, true);
      applyBatch(latest);
      state.transfer = null;
      renderProgress();
      await waitForScan(batch.id, file.id);
    } catch (error) {
      await reportFileError(batch, file.id, error.message);
    }
  }
  state.transfer = null;
  renderProgress();
  if (state.pendingErrors.size) {
    showNotice('部分视频的读取失败还未记录，连接恢复后可重试。', 'transfer');
  }
}

async function startBatch() {
  if (isBusy() || !state.config?.mediaAvailable || !state.files.size) return;
  state.starting = true;
  showNotice();
  renderProgress();
  renderActions();
  try {
    const files = [...state.files].map(([path, file]) => ({ path, size: file.size }));
    const batch = await request(apiRoot + '/batches', 'POST', { files });
    applyBatch(batch);
    pollBatch();
    await transferFiles(batch);
  } catch (error) {
    showNotice(error.message);
  } finally {
    state.starting = false;
    renderProgress();
    renderActions();
  }
}

ui.logout.addEventListener('click', async () => {
  ui.logout.disabled = true;
  try {
    await request('/api/auth/logout', 'POST');
    window.location.replace('/login/');
  } catch (error) {
    showNotice(error.message);
    ui.logout.disabled = false;
  }
});
ui['choose-folder'].addEventListener('click', () => ui['folder-picker'].click());
ui['folder-picker'].addEventListener('change', (event) => {
  if (isBusy()) return;
  const picked = [...event.target.files];
  if (!picked.length) return;
  event.target.value = '';
  const videos = picked.filter((file) => mediaExtensions.test(file.name));
  if (!videos.length) {
    showNotice('这个目录未找到支持的视频文件。请重新选择。');
    return;
  }
  const paths = videos.map((file) => [(file.webkitRelativePath || file.name).replace(/\\/g, '/'), file]);
  const selected = new Map(paths);
  if (selected.size !== paths.length) {
    showNotice('部分视频的相对路径重复，请更名后重新选择。');
    return;
  }
  state.folder = paths[0][0].includes('/') ? paths[0][0].split('/')[0] : '已选择的目录';
  state.files = selected;
  state.batch = null;
  state.pendingErrors.clear();
  ui['result-filter'].value = 'all';
  showNotice();
  renderFolder();
  renderProgress();
  renderRecords();
});
ui['result-filter'].addEventListener('change', renderRecords);
ui['start-review'].addEventListener('click', () => void startBatch());
ui['retry-config'].addEventListener('click', () => void loadConfig());
ui['retry-report'].addEventListener('click', () => void retryFailures());
void loadConfig();
