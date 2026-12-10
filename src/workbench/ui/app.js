'use strict';

const ui = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), (element) => [element.id, element]));
const state = {
  feature: '',
  current: null,
  versions: [],
  samples: [],
  runs: [],
  result: null,
  busy: '',
  fields: new Map(),
  memories: new Map(),
};
const tokenKey = 'ai-gateway-workbench-token';
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
const fieldLabels = {
  question: '客户问题',
  facts: '已知业务信息',
  method: '请求方法',
  url: '接口地址',
  status: '状态码',
  response: '响应内容',
  apiDoc: '接口说明',
  json: 'JSON 数据',
};
const resultLabels = {
  ok: '校验通过',
  output_invalid: '输出异常',
  upstream_error: '调用失败',
};
const answerLabels = {
  answered: '已回答',
  needs_info: '需补充信息',
  handoff: '转人工',
};

function make(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function option(value, label) {
  const element = make('option', '', label);
  element.value = value;
  return element;
}

function timestamp(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date);
}

function versionLabel(version) {
  if (version?.startsWith('wb-')) return version.slice(0, 11);
  return /^v/i.test(version || '') ? version : 'v' + (version || '');
}

function storedToken() {
  try {
    return sessionStorage.getItem(tokenKey) || '';
  } catch {
    return '';
  }
}

let accessToken = storedToken();

function rememberToken(token) {
  accessToken = token;
  try {
    if (token) sessionStorage.setItem(tokenKey, token);
    else sessionStorage.removeItem(tokenKey);
  } catch {
    // The active page can still use the token when the browser blocks storage.
  }
}

async function request(path, method = 'GET', body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (path.startsWith('/api/workbench/') && accessToken) headers.Authorization = 'Bearer ' + accessToken;

  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('连接服务失败，请检查网络后重试。');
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

function featurePath(suffix = '', feature = state.feature) {
  return '/api/workbench/features/' + encodeURIComponent(feature) + suffix;
}

function showNotice(message, error = false, retry = false) {
  ui['notice-text'].textContent = message;
  ui.notice.dataset.state = error ? 'error' : 'info';
  ui.notice.hidden = !message;
  ui['retry-load'].hidden = !retry;
}

function formError(element, message = '') {
  element.textContent = message;
  element.hidden = !message;
}

function handleError(error, element) {
  if (error.status === 401) {
    rememberToken('');
    formError(ui['token-error'], ui['token-dialog'].open ? '令牌无效或已失效，请重新输入。' : '');
    if (!ui['token-dialog'].open) {
      ui.token.value = '';
      ui['token-dialog'].showModal();
    }
  } else if (element) {
    formError(element, error.message);
  } else {
    showNotice(error.message, true);
  }
}

async function action(name, callback, onError = handleError) {
  if (state.busy) return;
  state.busy = name;
  updateActions();
  try {
    return await callback();
  } catch (error) {
    onError(error);
  } finally {
    state.busy = '';
    updateActions();
  }
}

function readDraft() {
  return {
    system: ui.system.value,
    userTemplate: ui['user-template'].value,
    temperature: ui.temperature.valueAsNumber,
  };
}

function setDraft(draft) {
  ui.system.value = draft.system;
  ui['user-template'].value = draft.userTemplate;
  ui.temperature.value = draft.temperature ?? 0.3;
  updateTemperature();
}

function updateTemperature() {
  ui['temperature-value'].textContent = ui.temperature.valueAsNumber.toFixed(1);
}

function draftChanged() {
  if (!state.current) return false;
  const draft = readDraft();
  return draft.system !== state.current.system
    || draft.userTemplate !== state.current.userTemplate
    || draft.temperature !== (state.current.temperature ?? 0.3);
}

function updateActions() {
  const idle = !state.busy;
  const ready = Boolean(state.current) && idle;
  for (const id of ['open-versions', 'compare', 'sample', 'open-save-sample', 'editor-fields', 'sample-fields']) {
    ui[id].disabled = !ready;
  }
  ui.feature.disabled = !idle || ui.feature.options[0]?.value === '正在载入';
  ui.publish.disabled = !ready || !draftChanged();
  ui['open-history'].disabled = !ready || !state.runs.length;
  ui['save-review'].disabled = !ready || !state.result;
  ui['save-sample'].disabled = !idle;
  ui['submit-token'].disabled = !idle;
  ui['retry-load'].disabled = !idle;
  ui['compare-label'].textContent = state.busy === 'compare' ? '运行中…' : '运行对比';
  ui['workspace-content'].setAttribute('aria-busy', String(Boolean(state.busy)));
}

function rememberFeature() {
  if (!state.current) return;
  state.memories.set(state.feature, {
    draft: readDraft(),
    values: Object.fromEntries(Array.from(state.fields, ([key, field]) => [key, field.element.value])),
    sample: ui.sample.value,
    run: state.result?.id,
  });
}

function makeField(key, definition, required) {
  let element;
  if (definition.enum) {
    element = make('select');
    element.append(option('', '请选择'));
    for (const value of definition.enum) element.append(option(String(value), String(value)));
  } else if (definition.type === 'integer' || definition.type === 'number') {
    element = make('input');
    element.type = 'number';
    element.step = definition.type === 'integer' ? '1' : 'any';
    if (definition.minimum !== undefined) element.min = definition.minimum;
    if (definition.maximum !== undefined) element.max = definition.maximum;
  } else if (definition.type === 'boolean') {
    element = make('select');
    element.append(option('', '请选择'), option('true', '是'), option('false', '否'));
  } else if (key === 'url') {
    element = make('input');
    element.type = 'text';
  } else {
    element = make('textarea', key === 'facts' ? 'facts-field' : '');
    element.rows = key === 'facts' ? 3 : 2;
    element.spellcheck = false;
  }
  if (key === 'question') element.placeholder = '输入客户的原始问题';
  if (key === 'facts') element.placeholder = '填写已确认的订单状态、政策或其他相关事实';
  if (definition.maxLength != null && definition.type === 'string' && !definition.enum) {
    element.maxLength = definition.maxLength;
  }
  if (definition.minLength && definition.type === 'string' && !definition.enum) {
    element.minLength = definition.minLength;
  }
  element.required = required && (element.tagName === 'SELECT' || definition.type !== 'string' || definition.minLength > 0);
  element.id = 'input-field-' + state.fields.size;
  element.name = key;
  return element;
}

function renderFields(schema) {
  state.fields.clear();
  ui['input-fields'].replaceChildren();
  ui.variables.replaceChildren();
  for (const [key, definition] of Object.entries(schema.properties || {})) {
    const required = schema.required?.includes(key);
    const label = make('label', '', definition.title || fieldLabels[key] || key);
    const element = makeField(key, definition, required);
    const wrapper = make('div');
    label.htmlFor = element.id;
    if (!required) label.append(make('span', 'field-optional', '选填'));
    wrapper.append(label, element);
    if (definition.description) {
      const description = make('p', 'field-description', definition.description);
      description.id = element.id + '-description';
      element.setAttribute('aria-describedby', description.id);
      wrapper.append(description);
    }
    ui['input-fields'].append(wrapper);
    state.fields.set(key, { element, definition, required });

    const variable = '{{' + key + '}}';
    const button = make('button', 'variable-button', variable);
    button.type = 'button';
    button.setAttribute('aria-label', '插入 ' + variable);
    button.addEventListener('click', () => {
      const editor = ui['user-template'];
      editor.setRangeText(variable, editor.selectionStart, editor.selectionEnd, 'end');
      editor.focus();
      updateActions();
    });
    ui.variables.append(button);
  }
}

function fieldValue(value) {
  return value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

function renderSamples(selected = '') {
  ui.sample.replaceChildren(option('', '自定义输入'));
  for (const sample of state.samples) {
    ui.sample.append(option(sample.id, sample.name));
  }
  ui.sample.value = selected;
  renderExpectation();
}

function renderExpectation() {
  const expected = state.samples.find(({ id }) => id === ui.sample.value)?.expected;
  ui['expectation-text'].textContent = expected || '';
  ui.expectation.hidden = !expected;
}

function loadSample() {
  const sample = state.samples.find(({ id }) => id === ui.sample.value);
  for (const [key, { element }] of state.fields) {
    element.value = fieldValue(sample?.input[key]);
    element.setCustomValidity('');
  }
  renderExpectation();
}

function readInput() {
  for (const { element } of state.fields.values()) element.setCustomValidity('');
  if (!ui['sample-form'].reportValidity()) return null;
  const values = [];
  for (const [key, { element, definition, required }] of state.fields) {
    if (!required && element.value === '') continue;
    let value = element.value;
    if (element.type === 'number') value = element.valueAsNumber;
    if (definition.type === 'boolean') value = element.value === 'true';
    if (definition.type === 'object' || definition.type === 'array') {
      try {
        value = JSON.parse(element.value);
      } catch {
        element.setCustomValidity('请输入有效的 JSON。');
        element.reportValidity();
        return null;
      }
    }
    values.push([key, value]);
  }
  return Object.fromEntries(values);
}

function readExperiment() {
  const draft = readDraft();
  if (!draft.system.trim() || !draft.userTemplate.trim()) {
    const tab = draft.system.trim() ? ui['template-tab'] : ui['system-tab'];
    selectTab(tab);
    (tab === ui['system-tab'] ? ui.system : ui['user-template']).focus();
    showNotice('填写系统提示词和用户模板后再试。', true);
    return null;
  }
  const input = readInput();
  return input && { draft, input };
}

function renderCurrentVersion() {
  ui['current-version'].textContent = '当前 ' + versionLabel(state.current.version);
  ui['current-version'].title = state.current.version;
  if (!state.result) ui['baseline-title'].textContent = '当前版本 ' + versionLabel(state.current.version);
  ui['baseline-title'].title = state.result?.version || state.current.version;
}

function setCurrentVersion(current) {
  state.current = current;
  if (!state.versions.some(({ version }) => version === current.version)) {
    state.versions.unshift({ version: current.version, createdAt: new Date().toISOString() });
  }
  renderCurrentVersion();
}

async function loadFeature(feature) {
  showNotice('');
  const details = await request(featurePath('', feature));
  const memory = state.memories.get(feature);
  state.feature = feature;
  state.current = details.current;
  state.versions = details.versions || [];
  state.samples = details.samples || [];
  state.runs = details.runs || [];
  ui.feature.value = feature;
  selectTab(ui['system-tab']);
  setDraft(memory?.draft || state.current);
  renderFields(state.current.inputSchema);
  renderSamples(memory ? memory.sample : state.samples[0]?.id);
  if (memory) {
    for (const [key, { element }] of state.fields) {
      element.value = memory.values[key] ?? '';
    }
  } else {
    loadSample();
  }
  showRun(state.runs.find(({ id }) => id === memory?.run) || null);
  renderCurrentVersion();
}

async function initialize() {
  let feature = state.feature || ui.feature.value;
  await action('load', async () => {
    const features = await request('/api/features');
    ui.feature.replaceChildren(...features.map(({ id, name }) => option(id, name)));
    feature = features.find(({ id }) => id === feature)?.id
      || features.find(({ id }) => id === 'customer-answer')?.id
      || features[0]?.id;
    if (!feature) throw new Error('服务当前没有可用的业务场景。');
    ui.feature.value = feature;
    await loadFeature(feature);
  }, (error) => {
    if (error.status === 401) {
      showNotice('此工作台需要访问令牌。', false, true);
      handleError(error);
    } else {
      showNotice(error.message, true, true);
    }
  });
}

function selectTab(tab) {
  for (const item of [ui['system-tab'], ui['template-tab']]) {
    const selected = item === tab;
    item.setAttribute('aria-selected', String(selected));
    item.tabIndex = selected ? 0 : -1;
    ui[item.getAttribute('aria-controls')].hidden = !selected;
  }
}

function renderMessages(title, messages, heading = 'h3') {
  const column = make('section');
  column.append(make(heading, '', title));
  const list = make('div', 'message-preview');
  for (const { role, content } of messages) {
    const figure = make('figure');
    figure.append(make('figcaption', '', role), make('pre', '', content));
    list.append(figure);
  }
  column.append(list);
  return column;
}

function details(summary, value) {
  const element = make('details');
  element.append(make('summary', '', summary), make('pre', '', value));
  return element;
}

function renderResult(side, result, emptyMessage) {
  const container = ui[side + '-result'];
  const status = ui[side + '-status'];
  container.replaceChildren();
  status.dataset.state = result?.status || '';
  status.textContent = result ? resultLabels[result.status] || result.status : '待运行';
  if (!result) {
    container.append(make('p', 'empty-result', emptyMessage));
    return;
  }

  const answer = typeof result.answer === 'string' && result.answer
    ? result.answer
    : typeof result.data?.answer === 'string' ? result.data.answer : '';
  if (result.status === 'ok' && (answer || result.data !== undefined)) {
    const content = make('div');
    const heading = make('div', 'answer-heading');
    heading.append(make('p', 'answer-label', answer ? '客户可见答复' : '解析后的结果'));
    const businessStatus = answerLabels[result.data?.status];
    if (answer && businessStatus) heading.append(make('span', 'version-pill', businessStatus));
    content.append(heading);
    content.append(answer ? make('p', 'answer-text', answer) : make('pre', '', JSON.stringify(result.data, null, 2)));
    container.append(content);
  }
  if (result.error) container.append(make('p', 'answer-error', result.error));

  const metrics = make('div', 'run-metrics');
  if (result.model) metrics.append(make('span', '', result.model));
  if (Number.isFinite(result.durationMs)) metrics.append(make('span', '', result.durationMs + ' ms'));
  if (Number.isFinite(result.promptTokens) && Number.isFinite(result.completionTokens)) {
    metrics.append(make('span', '', 'Token ' + result.promptTokens + ' 输入 / ' + result.completionTokens + ' 输出'));
  }
  if (metrics.childNodes.length) container.append(metrics);
  if (typeof result.raw === 'string') {
    const raw = result.raw.trim() ? result.raw : result.raw.length ? '仅包含空白字符（' + result.raw.length + ' 字符）' : '模型返回空内容';
    container.append(details('查看原始输出', raw));
  }
}

function renderRunContext(run) {
  const content = ui['run-context-content'];
  content.replaceChildren(make('h4', '', '样例输入'), make('pre', '', JSON.stringify(run.input, null, 2)));
  if (!run.prompts) return;
  const prompts = make('div', 'dialog-columns');
  for (const [key, title] of [['baseline', '基准提示词'], ['draft', '草稿提示词']]) {
    const section = make('section');
    const prompt = run.prompts[key];
    section.append(
      make('h4', '', title),
      renderMessages('温度 ' + prompt.temperature, [
        { role: '系统提示词', content: prompt.system },
        { role: '用户模板', content: prompt.userTemplate },
      ], 'p'),
    );
    prompts.append(section);
  }
  content.append(prompts);
}

function showRun(run) {
  if (state.result?.id !== run?.id) ui['run-context'].open = false;
  state.result = run;
  renderResult('baseline', run?.baseline, '运行对比后查看客户答复');
  renderResult('draft', run?.draft, '与基准使用同一份样例');
  ui['baseline-title'].textContent = run ? '版本 ' + versionLabel(run.version) : '当前版本';
  ui['baseline-title'].title = run?.version || state.current?.version || '';
  ui['review-panel'].hidden = !run;
  if (run) {
    renderRunContext(run);
    ui['baseline-review'].value = run.review?.baseline || '';
    ui['draft-review'].value = run.review?.draft || '';
    ui['review-note'].value = run.review?.note || '';
    ui['run-time'].textContent = timestamp(run.createdAt);
  }
}

function renderVersions() {
  ui['version-list'].replaceChildren();
  formError(ui['version-error']);
  for (const entry of state.versions) {
    const row = make('div', 'record-row');
    const title = make('div');
    const version = make('strong', '', versionLabel(entry.version));
    version.title = entry.version;
    title.append(version);
    if (entry.createdAt) title.append(make('time', '', timestamp(entry.createdAt)));
    row.append(title);
    if (entry.version === state.current.version) {
      row.append(make('span', 'version-pill', '当前版本'));
    } else {
      const rollback = make('button', 'button button-outline button-small', '恢复此版本');
      rollback.type = 'button';
      rollback.addEventListener('click', () => {
        rollback.disabled = true;
        void action('rollback', async () => {
          const current = await request(featurePath('/rollback'), 'POST', {
            version: entry.version,
            expectedVersion: state.current.version,
          });
          setCurrentVersion(current);
          ui['versions-dialog'].close();
          showNotice('已根据 ' + versionLabel(entry.version) + ' 恢复为 ' + versionLabel(current.version) + '。');
        }, (error) => handleError(error, ui['version-error'])).finally(() => {
          rollback.disabled = false;
        });
      });
      row.append(rollback);
    }
    ui['version-list'].append(row);
  }
}

function renderHistory() {
  ui['history-list'].replaceChildren();
  for (const run of state.runs) {
    const row = make('div', 'record-row');
    const title = make('div');
    title.title = run.version;
    const name = run.input?.question || '基准 ' + versionLabel(run.version) + ' / 草稿';
    title.append(make('strong', '', name), make('time', '', timestamp(run.createdAt)));
    const open = make('button', 'button button-outline button-small', '查看结果');
    open.type = 'button';
    open.addEventListener('click', () => {
      showRun(run);
      updateActions();
      ui['history-dialog'].close();
      ui['comparison-title'].scrollIntoView({ block: 'start' });
    });
    row.append(title, open);
    ui['history-list'].append(row);
  }
}

for (const tab of [ui['system-tab'], ui['template-tab']]) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const other = tab === ui['system-tab'] ? ui['template-tab'] : ui['system-tab'];
    const target = event.key === 'Home' ? ui['system-tab'] : event.key === 'End' ? ui['template-tab'] : other;
    selectTab(target);
    target.focus();
  });
}

ui.feature.addEventListener('change', () => {
  rememberFeature();
  void action('load', () => loadFeature(ui.feature.value), (error) => {
    if (state.feature) ui.feature.value = state.feature;
    handleError(error);
  });
});

for (const element of [ui.system, ui['user-template'], ui.temperature]) {
  element.addEventListener('input', () => {
    updateTemperature();
    updateActions();
  });
}

ui.sample.addEventListener('change', loadSample);
ui['sample-form'].addEventListener('input', (event) => {
  event.target.setCustomValidity('');
  ui.sample.value = '';
  renderExpectation();
});
ui['sample-form'].addEventListener('submit', (event) => event.preventDefault());

ui['open-preview'].addEventListener('click', () => {
  const experiment = readExperiment();
  if (!experiment) return;
  void action('preview', async () => {
    const preview = await request(featurePath('/preview'), 'POST', experiment);
    ui['preview-content'].replaceChildren(
      renderMessages('当前版本 ' + versionLabel(state.current.version), preview.baseline),
      renderMessages('草稿', preview.draft),
    );
    ui['preview-dialog'].showModal();
  });
});

ui.compare.addEventListener('click', () => {
  const experiment = readExperiment();
  if (!experiment) return;
  showNotice('');
  void action('compare', async () => {
    const run = await request(featurePath('/compare'), 'POST', experiment);
    state.runs.unshift(run);
    showRun(run);
  });
});

ui['open-save-sample'].addEventListener('click', () => {
  if (!readInput()) return;
  ui['sample-name'].value = '';
  ui['sample-expected'].value = '';
  formError(ui['sample-error']);
  ui['sample-dialog'].showModal();
});

ui['save-sample-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  const input = readInput();
  if (!input) return;
  formError(ui['sample-error']);
  void action('save-sample', async () => {
    const sample = await request(featurePath('/samples'), 'POST', {
      input,
      name: ui['sample-name'].value.trim(),
      expected: ui['sample-expected'].value.trim(),
    });
    state.samples.push(sample);
    renderSamples(sample.id);
    ui['sample-dialog'].close();
    showNotice('已保存样例「' + sample.name + '」。');
  }, (error) => handleError(error, ui['sample-error']));
});

ui['review-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  if (!state.result) return;
  void action('review', async () => {
    const run = await request(featurePath('/runs/' + encodeURIComponent(state.result.id)), 'PATCH', {
      baseline: ui['baseline-review'].value,
      draft: ui['draft-review'].value,
      note: ui['review-note'].value.trim(),
    });
    state.runs = state.runs.map((entry) => entry.id === run.id ? run : entry);
    showRun(run);
    showNotice('评审已保存。');
  });
});

ui.publish.addEventListener('click', () => {
  const draft = readDraft();
  if (!draft.system.trim() || !draft.userTemplate.trim()) {
    showNotice('填写系统提示词和用户模板后再发布。', true);
    return;
  }
  void action('publish', async () => {
    const current = await request(featurePath('/publish'), 'POST', { draft, expectedVersion: state.current.version });
    setCurrentVersion(current);
    setDraft(current);
    showNotice('已发布 ' + versionLabel(current.version) + '。');
  });
});

ui['open-versions'].addEventListener('click', () => {
  renderVersions();
  ui['versions-dialog'].showModal();
});

ui['open-history'].addEventListener('click', () => {
  renderHistory();
  ui['history-dialog'].showModal();
});

ui['token-form'].addEventListener('submit', (event) => {
  event.preventDefault();
  rememberToken(ui.token.value.trim());
  formError(ui['token-error']);
  const selected = state.feature || ui.feature.value;
  void action('token', async () => {
    await loadFeature(selected);
    ui.token.value = '';
    ui['token-dialog'].close();
  }, (error) => handleError(error, ui['token-error']));
});

ui['retry-load'].addEventListener('click', () => void initialize());
void initialize();
