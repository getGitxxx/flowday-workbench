(() => {
  'use strict';

  const authScreen = document.querySelector('#authScreen');
  const appShell = document.querySelector('#appShell');
  const loginForm = document.querySelector('#loginForm');
  const passwordInput = document.querySelector('#loginPassword');
  const errorBox = document.querySelector('#loginError');
  const submitButton = document.querySelector('#loginSubmit');
  const heroActions = document.querySelector('.hero-actions');

  let currentUser = null;
  let logoutButton = null;

  function showLogin(message = '') {
    authScreen.hidden = false;
    appShell.hidden = true;
    document.body.classList.add('auth-open');
    if (message) {
      errorBox.textContent = message;
      errorBox.hidden = false;
    } else {
      errorBox.textContent = '';
      errorBox.hidden = true;
    }
    window.setTimeout(() => passwordInput?.focus(), 60);
  }

  function showApp(user) {
    currentUser = user;
    authScreen.hidden = true;
    appShell.hidden = false;
    document.body.classList.remove('auth-open');
    ensureLogoutButton(user);
    window.dispatchEvent(new CustomEvent('flowday:authenticated', { detail: { user } }));
  }

  function ensureLogoutButton(user) {
    if (logoutButton || !heroActions) return;

    logoutButton = document.createElement('button');
    logoutButton.type = 'button';
    logoutButton.className = 'btn btn-quiet auth-logout-button';
    logoutButton.title = `退出登录：${user.email || 'owner'}`;
    logoutButton.setAttribute('aria-label', '退出登录');
    logoutButton.innerHTML = `
      <svg class="icon icon-sm" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M8 4H4.8A1.8 1.8 0 0 0 3 5.8v8.4A1.8 1.8 0 0 0 4.8 16H8M12.5 6.5L16 10l-3.5 3.5M8.2 10H16"
          stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span>退出</span>
    `;
    logoutButton.addEventListener('click', logout);
    heroActions.insertBefore(logoutButton, heroActions.firstChild);
  }

  async function logout() {
    if (!window.confirm('确定退出 Flowday 吗？本地缓存会保留，云端数据不受影响。')) return;
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } finally {
      window.location.reload();
    }
  }

  async function login(event) {
    event.preventDefault();
    const password = passwordInput.value;
    if (!password) {
      showLogin('请输入密码。');
      return;
    }

    submitButton.disabled = true;
    submitButton.classList.add('is-loading');
    errorBox.hidden = true;

    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password })
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        showLogin(data?.error?.message || '登录失败，请稍后重试。');
        passwordInput.select();
        return;
      }

      passwordInput.value = '';
      showApp(data.user);
    } catch {
      showLogin('网络异常，请确认线上服务可访问后重试。');
    } finally {
      submitButton.disabled = false;
      submitButton.classList.remove('is-loading');
    }
  }

  async function restoreSession() {
    try {
      const response = await fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store'
      });

      if (response.ok) {
        const data = await response.json();
        if (data.user) {
          showApp(data.user);
          return;
        }
      }

      showLogin();
    } catch {
      showLogin('暂时无法连接服务器，请检查网络后刷新。');
    }
  }

  loginForm.addEventListener('submit', login);

  window.addEventListener('flowday:unauthorized', () => {
    currentUser = null;
    showLogin('登录已过期，请重新输入密码。');
  });

  window.FlowdayAuth = {
    getUser: () => currentUser,
    logout,
    async request(input, init = {}) {
      const headers = new Headers(init.headers || {});
      if (
        init.body
        && !(init.body instanceof FormData)
        && !headers.has('content-type')
      ) {
        headers.set('content-type', 'application/json');
      }

      const response = await fetch(input, {
        credentials: 'same-origin',
        ...init,
        headers
      });

      if (response.status === 401) {
        window.dispatchEvent(new Event('flowday:unauthorized'));
        throw new Error('UNAUTHORIZED');
      }

      return response;
    }
  };

  restoreSession();
})();
