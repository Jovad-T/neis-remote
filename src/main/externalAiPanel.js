/**
 * 교무ON 외부 웹 AI(Gemini · ChatGPT · Claude) 임베디드 패널
 * - 도구 화면 오른쪽 영역 좌표에 네이티브 WebContentsView를 겹쳐 띄움 (API 키 · 할당량 불필요)
 * - 로그인 세션은 공용 persist 파티션에 저장되어 한 번만 로그인하면 계속 유지
 * - 프롬프트 자동 입력(붙여넣기) · 마지막 답변 자동 가져오기 지원
 */
const { WebContentsView, clipboard, shell, session } = require('electron');

const PARTITION = 'persist:gyomu-ext-ai';
const AUTH_URL_RE = /(?:accounts\.google\.com|auth\.openai\.com|auth0\.com|login\.microsoftonline\.com|appleid\.apple\.com|\/(?:login|signin|sign-in|auth|oauth)(?:[/?#]|$))/i;

function isAuthOrLoginUrl(url) {
  return AUTH_URL_RE.test(String(url || ''));
}

function toCleanChromeUa(rawUa) {
  return String(rawUa || '')
    .replace(/\s*Electron\/[\d.]+/i, '')
    .replace(/\s[\w.-]+\/\d+\.\d+\.\d+(?=\sChrome\/)/, '');
}

const DEFAULT_SITES = {
  gemini: { label: 'Gemini', url: 'https://gemini.google.com/app' },
  chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com/' },
  claude: { label: 'Claude', url: 'https://claude.ai/new' },
};

const FOCUS_INPUT_SCRIPT = `(() => {
  if (/accounts\\.google\\.com|auth\\.openai\\.com|auth0\\.com|login\\.microsoftonline\\.com|appleid\\.apple\\.com/i.test(location.hostname)) {
    return false;
  }
  const sels = [
    '#prompt-textarea',
    'rich-textarea .ql-editor',
    'div.ql-editor[contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'textarea:not([readonly])',
    'div[contenteditable="true"]',
  ];
  const vis = (el) => {
    if (el.tagName === 'INPUT') return false;
    const r = el.getBoundingClientRect();
    return r.width > 120 && r.height > 18;
  };
  for (const s of sels) {
    const els = Array.from(document.querySelectorAll(s)).filter(vis);
    if (els.length === 0) continue;
    const el = els[els.length - 1];
    el.focus();
    try {
      if (el.isContentEditable) {
        const sel = window.getSelection();
        const rg = document.createRange();
        rg.selectNodeContents(el);
        rg.collapse(false);
        sel.removeAllRanges();
        sel.addRange(rg);
      }
    } catch (e) { /* ignore */ }
    return true;
  }
  return false;
})()`;

const ACTIVE_TEXT_LEN_SCRIPT = `(() => {
  const el = document.activeElement;
  if (!el) return 0;
  const t = (el.value !== undefined ? el.value : el.innerText) || '';
  return String(t).trim().length;
})()`;

const GRAB_ANSWER_SCRIPT = `(() => {
  const sel = String((window.getSelection && window.getSelection().toString()) || '').trim();
  if (sel.length >= 10) return { text: sel, source: 'selection' };
  const groups = [
    '[data-message-author-role="assistant"]',
    'model-response message-content',
    'message-content .markdown',
    '.model-response-text',
    '[data-testid="assistant-message"]',
    '.font-claude-message',
    'div[class*="font-claude-response"]',
  ];
  for (const g of groups) {
    const nodes = Array.from(document.querySelectorAll(g));
    if (nodes.length === 0) continue;
    const last = nodes[nodes.length - 1];
    const text = String(last.innerText || '').trim();
    if (text) return { text, source: 'last-answer' };
  }
  return { text: '', source: '' };
})()`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createExternalAiPanel({ getMainWindow, getTab, canShow, sites = DEFAULT_SITES, partition = PARTITION }) {
  const views = new Map(); // provider -> WebContentsView
  const started = new Set(); // 이미 URL을 로드한 provider
  const attached = new Set(); // 현재 화면 최상단에 올라간 provider
  let ownerTabId = null;
  let activeProvider = null;
  let rect = null;
  let wanted = false;

  function normalizeRect(r) {
    if (!r) return null;
    const x = Math.max(0, Math.round(Number(r.x) || 0));
    const y = Math.max(0, Math.round(Number(r.y) || 0));
    const width = Math.round(Number(r.width) || 0);
    const height = Math.round(Number(r.height) || 0);
    if (width < 40 || height < 40) return null;
    return { x, y, width, height };
  }

  function ensureView(provider) {
    const existing = views.get(provider);
    if (existing && !existing.webContents.isDestroyed()) return existing;

    const view = new WebContentsView({
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const wc = view.webContents;
    try {
      // 구글 등 로그인 화면이 임베디드 브라우저로 차단되지 않도록 세션·뷰 모두 일반 Chrome UA 사용
      const ua = toCleanChromeUa(wc.getUserAgent());
      wc.setUserAgent(ua);
      const ses = session.fromPartition(partition);
      if (ses && typeof ses.setUserAgent === 'function') ses.setUserAgent(ua);
    } catch {
      // ignore
    }
    const flushCookiesSafe = () => {
      try {
        const ses = wc.session;
        if (ses && typeof ses.flushStorageData === 'function') ses.flushStorageData();
      } catch {
        // ignore
      }
    };
    const emitState = (urlOverride = '') => {
      const tab = ownerTabId ? getTab(ownerTabId) : null;
      if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return;
      const curUrl = String(urlOverride || (!wc.isDestroyed() ? wc.getURL() : '') || '');
      const isGoogleAuth = /accounts\.google\.com/i.test(curUrl);
      const isLoginPage = isAuthOrLoginUrl(curUrl);
      try {
        tab.view.webContents.send('extAi:state', {
          provider,
          url: curUrl,
          isGoogleAuth,
          isLoginPage,
        });
      } catch {
        // ignore
      }
    };
    wc.on('did-navigate', (_ev, url) => {
      if (url && !isAuthOrLoginUrl(url)) flushCookiesSafe();
      emitState(url);
    });
    wc.on('did-navigate-in-page', (_ev, url) => {
      emitState(url);
    });
    wc.on('did-finish-load', () => {
      emitState();
    });
    wc.on('did-create-window', (childWin) => {
      try {
        const ua = toCleanChromeUa(childWin.webContents.getUserAgent());
        childWin.webContents.setUserAgent(ua);
        childWin.on('closed', flushCookiesSafe);
      } catch {
        // ignore
      }
    });
    wc.setWindowOpenHandler(({ url }) => {
      if (url && /^https?:\/\//i.test(url)) {
        // Google/OpenAI/Apple/Microsoft OAuth 로그인 팝업은 같은 세션 파티션으로 팝업 허용 (window.opener 유지!)
        if (/accounts\.google\.com|auth\.openai\.com|auth0\.com|appleid\.apple\.com|login\.microsoftonline\.com|oauth|signin|login/i.test(url)) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 520,
              height: 680,
              autoHideMenuBar: true,
              webPreferences: {
                partition,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
              },
            },
          };
        }
        wc.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });
    view.setVisible(false);
    views.set(provider, view);
    return view;
  }

  function reposition() {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    const tab = ownerTabId ? getTab(ownerTabId) : null;
    const allowed = Boolean(wanted && rect && tab && tab.view && canShow(ownerTabId));

    for (const [provider, view] of views.entries()) {
      if (view.webContents.isDestroyed()) continue;
      const show = allowed && provider === activeProvider;
      if (!show) {
        if (attached.has(provider)) attached.delete(provider);
        view.setVisible(false);
        continue;
      }
      const ob = tab.view.getBounds();
      view.setBounds({
        x: ob.x + rect.x,
        y: ob.y + rect.y,
        width: rect.width,
        height: rect.height,
      });
      if (!attached.has(provider)) {
        win.contentView.addChildView(view); // 이미 자식이면 최상단으로 재정렬됨
        attached.add(provider);
      }
      view.setVisible(true);
    }
  }

  function show({ tabId, provider, rect: nextRect }) {
    const key = sites[provider] ? provider : 'gemini';
    ownerTabId = tabId;
    activeProvider = key;
    rect = normalizeRect(nextRect);
    wanted = true;
    const view = ensureView(key);
    if (!started.has(key)) {
      started.add(key);
      view.webContents.loadURL(sites[key].url).catch(() => {});
    }
    reposition();
    const curUrl = view.webContents.getURL() || sites[key].url;
    return {
      ok: true,
      provider: key,
      label: sites[key].label,
      url: curUrl,
      isGoogleAuth: /accounts\.google\.com/i.test(curUrl),
      isLoginPage: isAuthOrLoginUrl(curUrl),
    };
  }

  function setRect(nextRect) {
    rect = normalizeRect(nextRect);
    reposition();
  }

  function hide() {
    wanted = false;
    reposition();
  }

  function onTabClosed(tabId) {
    if (ownerTabId === tabId) {
      wanted = false;
      ownerTabId = null;
      reposition();
    }
  }

  async function waitLoaded(wc, timeoutMs = 20000) {
    const t0 = Date.now();
    while (!wc.isDestroyed() && wc.isLoading() && Date.now() - t0 < timeoutMs) {
      await sleep(250);
    }
  }

  async function insertPrompt({ provider, promptText, waitMs = 25000 }) {
    const key = provider || activeProvider || 'gemini';
    const view = views.get(key);
    const text = String(promptText || '');
    if (!view || view.webContents.isDestroyed()) return { ok: false, reason: 'no_view' };
    if (!text) return { ok: false, reason: 'empty' };
    const wc = view.webContents;

    clipboard.writeText(text);
    await waitLoaded(wc);

    // 로그인 페이지(Google/OpenAI/Claude 인증 화면)에서는 이메일 입력창 등에 프롬프트를 넣지 않고 안내 반환
    if (isAuthOrLoginUrl(wc.getURL())) {
      return { ok: false, reason: 'login_required', url: wc.getURL() };
    }

    const t0 = Date.now();
    let focused = false;
    while (Date.now() - t0 < waitMs && !wc.isDestroyed()) {
      if (isAuthOrLoginUrl(wc.getURL())) {
        return { ok: false, reason: 'login_required', url: wc.getURL() };
      }
      try {
        focused = Boolean(await wc.executeJavaScript(FOCUS_INPUT_SCRIPT, true));
      } catch {
        focused = false;
      }
      if (focused) break;
      await sleep(700);
    }
    if (!focused) return { ok: false, reason: 'no_input' };

    try {
      wc.focus();
      wc.paste();
      await sleep(350);
      let len = Number(await wc.executeJavaScript(ACTIVE_TEXT_LEN_SCRIPT, true)) || 0;
      if (len < Math.min(20, text.trim().length)) {
        await wc.executeJavaScript(`document.execCommand('insertText', false, ${JSON.stringify(text)})`, true);
        await sleep(250);
        len = Number(await wc.executeJavaScript(ACTIVE_TEXT_LEN_SCRIPT, true)) || 0;
      }
      return { ok: len > 0, reason: len > 0 ? 'ok' : 'paste_failed', length: len };
    } catch (err) {
      return { ok: false, reason: 'paste_error', error: err && err.message ? err.message : String(err) };
    }
  }

  async function grabAnswer({ provider } = {}) {
    const key = provider || activeProvider || 'gemini';
    const view = views.get(key);
    if (!view || view.webContents.isDestroyed()) return { ok: false, text: '', reason: 'no_view' };
    try {
      const res = await view.webContents.executeJavaScript(GRAB_ANSWER_SCRIPT, true);
      const text = String((res && res.text) || '').trim();
      return { ok: Boolean(text), text, source: (res && res.source) || '' };
    } catch (err) {
      return { ok: false, text: '', reason: 'script_error', error: err && err.message ? err.message : String(err) };
    }
  }

  function reload({ provider } = {}) {
    const key = provider || activeProvider || 'gemini';
    const view = views.get(key);
    if (view && !view.webContents.isDestroyed()) {
      const cur = view.webContents.getURL();
      if (cur) view.webContents.reload();
      else view.webContents.loadURL(sites[key].url).catch(() => {});
    }
    return { ok: true };
  }

  async function openInBrowser({ provider, promptText = '' } = {}) {
    const key = provider || activeProvider || 'gemini';
    const view = views.get(key);
    const cur = view && !view.webContents.isDestroyed() ? view.webContents.getURL() : '';
    const defaultUrl = (sites[key] && sites[key].url) || sites.gemini.url;
    // ChatGPT · Claude는 공식 ?q= URL 파라미터로 프롬프트 바로 채우기 지원 (초장문 일괄 제외)
    const promptStr = String(promptText || '').trim();
    if ((key === 'chatgpt' || key === 'claude') && promptStr) {
      const encoded = encodeURIComponent(promptStr);
      if (encoded.length <= 3600) {
        const prefillUrl = `${defaultUrl}${defaultUrl.includes('?') ? '&' : '?'}q=${encoded}`;
        await shell.openExternal(prefillUrl);
        return { ok: true, url: prefillUrl, prefilled: true };
      }
    }
    // 내장 창이 구글/OAuth 로그인 차단 화면에 머물러 있으면 오류 URL 대신 AI 서비스 정상 주소를 염
    const url = /^https?:\/\//i.test(cur) && !isAuthOrLoginUrl(cur) ? cur : defaultUrl;
    await shell.openExternal(url);
    return { ok: true, url, prefilled: false };
  }

  function destroy() {
    const win = getMainWindow();
    for (const view of views.values()) {
      try {
        if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
        if (!view.webContents.isDestroyed()) view.webContents.close();
      } catch {
        // ignore
      }
    }
    views.clear();
    attached.clear();
    started.clear();
  }

  return { show, setRect, hide, reposition, onTabClosed, insertPrompt, grabAnswer, reload, openInBrowser, destroy, sites };
}

module.exports = { createExternalAiPanel, DEFAULT_SITES, PARTITION };
