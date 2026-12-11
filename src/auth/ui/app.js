'use strict';

const form = document.getElementById('login-form');
const account = document.getElementById('account');
const password = document.getElementById('password');
const submit = document.getElementById('login-submit');
const error = document.getElementById('login-error');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;

  error.hidden = true;
  submit.disabled = true;
  submit.textContent = '正在登录…';
  form.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(form.action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ account: account.value.trim(), password: password.value }),
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.code === 0) {
      window.location.replace('/video-review/');
      return;
    }

    const message = Array.isArray(payload.message) ? payload.message.join('，') : payload.message;
    error.textContent = typeof message === 'string' && message ? message : '登录失败，请重试。';
    error.hidden = false;
  } catch {
    error.textContent = '无法连接登录服务，请稍后重试。';
    error.hidden = false;
  } finally {
    submit.disabled = false;
    submit.textContent = '登录';
    form.removeAttribute('aria-busy');
  }
});
