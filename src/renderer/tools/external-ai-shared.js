/* global window, document, navigator, localStorage, ResizeObserver, requestAnimationFrame */
/**
 * 교무ON 공용 외부 웹 AI 도킹 패널 (API 키 · 할당량 걱정 제로)
 * - 도구 화면 오른쪽에 Gemini · ChatGPT · Claude 웹 화면을 직접 띄워(임베디드) 프롬프트를 자동 입력
 * - 생성된 답변은 [답변 자동 가져오기] 또는 클립보드 붙여넣기로 바로 각 메이커에 반영
 */
(() => {
  const AI_SITES = [
    { id: 'gemini', label: 'Gemini', icon: '💎', url: 'https://gemini.google.com/app', color: '#1d4ed8', soft: '#eff6ff', border: '#bfdbfe' },
    { id: 'chatgpt', label: 'ChatGPT', icon: '💬', url: 'https://chatgpt.com/', color: '#047857', soft: '#ecfdf5', border: '#a7f3d0' },
    { id: 'claude', label: 'Claude', icon: '🟠', url: 'https://claude.ai/new', color: '#b45309', soft: '#fffbeb', border: '#fde68a' },
  ];
  const LS_KEY = 'gyomuExtAiProvider';

  function injectStylesOnce() {
    if (document.getElementById('gyomuExternalAiStyles')) return;
    const style = document.createElement('style');
    style.id = 'gyomuExternalAiStyles';
    style.textContent = `
      .gai-dock {
        position: fixed; top: 0; right: 0; bottom: 0;
        width: clamp(460px, 52vw, 960px);
        z-index: 9999;
        background: #ffffff;
        border-left: 1px solid #cbd5e1;
        box-shadow: -10px 0 34px rgba(15, 23, 42, 0.22);
        display: flex; flex-direction: column;
        font-family: "Malgun Gothic", "Pretendard", "Segoe UI", sans-serif;
        color: #0f172a; font-size: 12px;
      }
      .gai-resizer {
        position: absolute; top: 0; left: -4px; bottom: 0; width: 8px;
        cursor: col-resize; z-index: 10001;
      }
      .gai-resizer:hover, .gai-resizer.dragging {
        background: rgba(37, 99, 235, 0.25);
      }
      .gai-dock.hidden { display: none !important; }
      .gai-head {
        display: flex; align-items: center; gap: 8px;
        padding: 8px 12px; border-bottom: 1px solid #e2e8f0;
        background: linear-gradient(135deg, #f8fafc, #f0f9ff); flex-shrink: 0;
      }
      .gai-head h3 { margin: 0; font-size: 13.5px; font-weight: 900; flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .gai-tag { font-size: 10.5px; font-weight: 800; color: #0f766e; background: #ccfbf1; border: 1px solid #99f6e4; padding: 2px 8px; border-radius: 999px; white-space: nowrap; }
      .gai-icon-btn {
        border: 1px solid #cbd5e1; background: #ffffff; color: #334155;
        border-radius: 8px; padding: 4px 9px; font-family: inherit; font-size: 12px; font-weight: 800; cursor: pointer; white-space: nowrap;
      }
      .gai-icon-btn:hover { background: #f1f5f9; }
      .gai-icon-btn.browser {
        background: linear-gradient(135deg, #0f766e, #0d9488); color: #ffffff; border-color: #0f766e;
      }
      .gai-icon-btn.browser:hover { filter: brightness(1.06); background: linear-gradient(135deg, #0f766e, #0d9488); }
      .gai-icon-btn.close { border-color: transparent; font-size: 15px; background: transparent; }
      .gai-auth-banner {
        margin: 6px 12px 0; padding: 8px 11px; border-radius: 9px;
        background: #fffbeb; border: 1px solid #fcd34d; color: #92400e;
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        font-size: 11.5px; font-weight: 700; line-height: 1.4; flex-shrink: 0;
      }
      .gai-auth-banner.hidden { display: none !important; }
      .gai-auth-banner .gai-banner-text { flex: 1; min-width: 200px; }
      .gai-auth-banner .gai-banner-sub { display: block; font-size: 10.5px; font-weight: 600; color: #b45309; margin-top: 2px; }
      .gai-clip-banner {
        margin: 0; padding: 6px 10px; border-radius: 8px;
        background: #ecfdf5; border: 1px solid #6ee7b7; color: #065f46;
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        font-size: 11.5px; font-weight: 800;
      }
      .gai-clip-banner.hidden { display: none !important; }
      .gai-result.flash { box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.35); border-color: #10b981; }
      .gai-provider-bar {
        display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
        padding: 7px 12px; border-bottom: 1px solid #e2e8f0; background: #f8fafc; flex-shrink: 0;
      }
      .gai-tab {
        border: 1.5px solid var(--sb-border, #cbd5e1); background: #ffffff; color: var(--sb-color, #334155);
        border-radius: 999px; padding: 5px 13px; font-family: inherit; font-size: 12px; font-weight: 900; cursor: pointer; transition: all 0.12s;
      }
      .gai-tab:hover { background: var(--sb-soft, #f1f5f9); }
      .gai-tab.active { background: var(--sb-color, #1d4ed8); color: #ffffff; border-color: var(--sb-color, #1d4ed8); box-shadow: 0 3px 10px rgba(15, 23, 42, 0.18); }
      .gai-spacer { flex: 1; }
      .gai-controls { padding: 6px 12px 0; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; }
      .gai-controls:empty { display: none; }
      .gai-instr-row { display: flex; align-items: center; gap: 6px; padding: 6px 12px; flex-shrink: 0; }
      .gai-instr-row label { font-size: 11px; font-weight: 800; color: #334155; white-space: nowrap; }
      .gai-instr-input { flex: 1; min-width: 0; border: 1px solid #cbd5e1; border-radius: 8px; padding: 5px 9px; font-family: inherit; font-size: 12px; outline: none; }
      .gai-instr-input:focus { border-color: #2563eb; box-shadow: 0 0 0 3px rgba(37,99,235,0.12); }
      .gai-prompt-box { padding: 0 12px 6px; flex-shrink: 0; }
      .gai-prompt-box.hidden { display: none; }
      .gai-prompt-box textarea {
        width: 100%; height: 130px; resize: vertical; border: 1px solid #cbd5e1; border-radius: 8px;
        padding: 8px 10px; font-family: inherit; font-size: 11.5px; line-height: 1.5; background: #f8fafc; color: #334155; outline: none;
      }
      .gai-host {
        flex: 1; min-height: 220px; margin: 0 12px; border: 1px solid #cbd5e1; border-radius: 10px;
        background: repeating-linear-gradient(45deg, #f8fafc, #f8fafc 12px, #f1f5f9 12px, #f1f5f9 24px);
        display: flex; align-items: center; justify-content: center; color: #64748b; font-weight: 700; text-align: center; padding: 20px;
      }
      .gai-status { padding: 5px 12px 0; font-size: 11px; font-weight: 700; color: #475569; min-height: 17px; flex-shrink: 0; }
      .gai-status.ok { color: #059669; }
      .gai-status.warn { color: #b45309; }
      .gai-foot { padding: 6px 12px 10px; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; border-top: 1px solid #e2e8f0; margin-top: 6px; background: #f8fafc; }
      .gai-foot-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; padding-top: 6px; }
      .gai-foot-head strong { font-size: 12px; font-weight: 900; }
      .gai-foot-btns { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; }
      .gai-badge { font-size: 10.5px; font-weight: 800; color: #475569; background: #e2e8f0; padding: 2px 9px; border-radius: 999px; }
      .gai-badge.ok { background: #ecfdf5; color: #059669; }
      .gai-badge.warn { background: #fffbeb; color: #d97706; }
      .gai-badge.err { background: #fef2f2; color: #dc2626; }
      .gai-result {
        width: 100%; height: 96px; resize: vertical; border: 1px solid #cbd5e1; border-radius: 8px;
        padding: 8px 10px; font-family: inherit; font-size: 12px; line-height: 1.5; outline: none; background: #ffffff;
      }
      .gai-result:focus { border-color: #2563eb; }
      .gai-btn { border: 1px solid #cbd5e1; background: #ffffff; color: #1e293b; border-radius: 8px; padding: 6px 11px; font-family: inherit; font-size: 12px; font-weight: 800; cursor: pointer; white-space: nowrap; }
      .gai-btn:hover { background: #f1f5f9; }
      .gai-btn.primary { background: linear-gradient(135deg, #2563eb, #1d4ed8); color: #ffffff; border-color: #1d4ed8; }
      .gai-btn.teal { background: linear-gradient(135deg, #0d9488, #0f766e); color: #ffffff; border-color: #0f766e; }
      .gai-btn:disabled { opacity: 0.55; cursor: default; }
      .gai-seg { display: inline-flex; background: #e2e8f0; border-radius: 8px; padding: 3px; gap: 3px; flex-wrap: wrap; }
      .gai-seg button { border: none; background: transparent; color: #475569; font-family: inherit; font-size: 11.5px; font-weight: 800; padding: 4px 10px; border-radius: 6px; cursor: pointer; }
      .gai-seg button.active { background: #ffffff; color: #0f172a; box-shadow: 0 1px 4px rgba(15,23,42,0.14); }
      .gai-seg button:disabled { opacity: 0.45; cursor: default; }
      .gai-ctrl-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-weight: 700; color: #334155; }
      .gai-ctrl-row label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; font-size: 11.5px; }
      .gai-pill { font-size: 11px; font-weight: 800; color: #1d4ed8; background: #eff6ff; border: 1px solid #bfdbfe; padding: 2px 9px; border-radius: 999px; }
    `;
    document.head.appendChild(style);
  }

  async function copyText(api, text) {
    const val = String(text || '');
    if (!val) return false;
    try {
      if (api && typeof api.copyText === 'function') {
        await api.copyText(val);
        return true;
      }
    } catch {}
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(val);
        return true;
      }
    } catch {}
    return false;
  }

  async function readClipboard(api) {
    try {
      if (api && typeof api.readClipboard === 'function') {
        const res = await api.readClipboard();
        if (res && res.ok) return String(res.text || '');
      }
    } catch {}
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        return String(await navigator.clipboard.readText() || '');
      }
    } catch {}
    return '';
  }

  // 구버전 호환: 프롬프트 복사 + 기본 브라우저로 사이트 열기
  async function launchSite(api, siteId, promptText, showToast) {
    const site = AI_SITES.find((s) => s.id === siteId) || AI_SITES[0];
    const text = String(promptText || '');
    if (api && typeof api.openExternalAi === 'function') {
      const res = await api.openExternalAi({ provider: site.id, promptText: text });
      if (res && res.ok) {
        if (showToast) showToast(`📋 프롬프트를 복사하고 ${site.label}을(를) 열었습니다! 입력창에서 Ctrl+V → Enter 하세요.`, 'success');
        return true;
      }
    }
    await copyText(api, text);
    if (showToast) showToast(`📋 프롬프트를 복사했습니다! ${site.label}에서 Ctrl+V 하세요.`, 'success');
    return true;
  }

  let dockEl = null;
  let cfg = null;
  let provider = 'gemini';
  let resizeObserver = null;
  let rectRaf = 0;
  let unsubExtAiState = null;
  let awaitingBrowserReturn = false;
  let lastCopiedPrompt = '';
  let lastHandledClip = '';
  let pendingClipText = '';
  let lastClipCheckAt = 0;
  const insertedFor = new Set();

  function getHost() { return dockEl && dockEl.querySelector('#gaiHost'); }
  function q(sel) { return dockEl.querySelector(sel); }

  function setAuthBanner(visible, siteLabel = '') {
    const el = q('#gaiAuthBanner');
    if (!el) return;
    const wasHidden = el.classList.contains('hidden');
    el.classList.toggle('hidden', !visible);
    const btn = q('#gaiBtnBannerBrowser');
    if (btn && siteLabel) btn.textContent = `🌐 크롬/엣지에서 ${siteLabel} 열기`;
    if (wasHidden !== !visible) syncRect();
  }

  function setPendingClipBanner(text) {
    pendingClipText = String(text || '');
    const el = q('#gaiClipBanner');
    if (!el) return;
    const wasHidden = el.classList.contains('hidden');
    el.classList.toggle('hidden', !pendingClipText);
    const msg = q('#gaiClipBannerMsg');
    if (msg && pendingClipText) {
      msg.textContent = `📋 브라우저에서 복사한 새 답변(${pendingClipText.length.toLocaleString('ko-KR')}자)이 감지되었습니다.`;
    }
    if (wasHidden !== !pendingClipText) syncRect();
  }

  function fillResultFromClipboard(text, autoMsg) {
    const ta = q('#gaiResultTa');
    if (!ta) return;
    ta.value = text;
    ta.classList.add('flash');
    setTimeout(() => ta.classList.remove('flash'), 1200);
    setPendingClipBanner('');
    updateResultBadge();
    setStatus(autoMsg || '✅ 크롬/엣지에서 복사한 AI 답변을 자동으로 채웠습니다! 확인 후 [✅ 본문에 적용]을 누르세요.', 'ok');
    if (cfg && cfg.showToast) cfg.showToast('✅ 복사한 AI 답변을 자동으로 불러왔습니다! 확인 후 [적용]을 누르세요.', 'success');
  }

  async function checkClipboardOnReturn() {
    if (!dockEl || dockEl.classList.contains('hidden') || !awaitingBrowserReturn) return;
    const now = Date.now();
    if (now - lastClipCheckAt < 500) return;
    lastClipCheckAt = now;
    const clip = String((await readClipboard(cfg && cfg.api)) || '').trim();
    if (!clip || clip.length < 12) return;
    if (clip === lastCopiedPrompt || clip === lastHandledClip) return;
    const curVal = q('#gaiResultTa') ? q('#gaiResultTa').value.trim() : '';
    if (clip === curVal) {
      lastHandledClip = clip;
      return;
    }
    lastHandledClip = clip;
    awaitingBrowserReturn = false;
    if (!curVal) {
      fillResultFromClipboard(clip);
    } else {
      setPendingClipBanner(clip);
    }
  }

  async function openCurrentInExternalBrowser() {
    const text = refreshPrompt();
    if (text) {
      await copyText(cfg && cfg.api, text);
      lastCopiedPrompt = text.trim();
      lastHandledClip = '';
    }
    awaitingBrowserReturn = true;
    setPendingClipBanner('');
    const site = AI_SITES.find((s) => s.id === provider) || AI_SITES[0];
    let openRes = null;
    if (cfg && cfg.api && cfg.api.extAiOpenBrowser) {
      openRes = await cfg.api.extAiOpenBrowser({ provider, promptText: text });
    }
    if (openRes && openRes.prefilled) {
      setStatus(`✅ 크롬/엣지에서 ${site.label}을(를) 프롬프트가 채워진 상태로 열었습니다! Enter만 누르고 답변을 [복사]해 돌아오시면 자동 입력됩니다.`, 'ok');
      if (cfg && cfg.showToast) {
        cfg.showToast(`✅ 크롬/엣지에 ${site.label} 프롬프트를 바로 채워 열었습니다! Enter → 답변 복사 후 돌아오세요.`, 'success');
      }
    } else {
      setStatus(`🌐 크롬/엣지에서 ${site.label}을(를) 열었습니다! 프롬프트가 복사되어 있으니 Ctrl+V → Enter 후 답변을 [복사]해 돌아오시면 자동 입력됩니다.`, 'ok');
      if (cfg && cfg.showToast) {
        cfg.showToast(`🌐 프롬프트 복사 완료! 크롬/엣지에서 ${site.label}에 Ctrl+V → 답변 복사 후 돌아오세요.`, 'success');
      }
    }
  }

  function currentRect() {
    const host = getHost();
    if (!host) return null;
    const r = host.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }

  function syncRect() {
    if (!dockEl || dockEl.classList.contains('hidden') || !cfg || !cfg.api || !cfg.api.extAiSetRect) return;
    if (rectRaf) return;
    rectRaf = requestAnimationFrame(() => {
      rectRaf = 0;
      const rect = currentRect();
      if (rect) cfg.api.extAiSetRect({ rect });
    });
  }

  function setStatus(text, level = '') {
    const el = q('#gaiStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = `gai-status${level ? ` ${level}` : ''}`;
  }

  function refreshPrompt() {
    if (!cfg || typeof cfg.promptBuilder !== 'function') return '';
    const instr = q('#gaiInstrInput').value.trim();
    const txt = String(cfg.promptBuilder(instr) || '');
    q('#gaiPromptTa').value = txt;
    q('#gaiPromptMeta').textContent = `${txt.length.toLocaleString('ko-KR')}자`;
    return txt;
  }

  function updateResultBadge() {
    const badge = q('#gaiBadge');
    const raw = q('#gaiResultTa').value.trim();
    let info = null;
    if (cfg && typeof cfg.onResultChange === 'function') {
      try { info = cfg.onResultChange(raw); } catch { info = null; }
    }
    if (!raw) {
      badge.className = 'gai-badge';
      badge.textContent = '답변 대기 중';
      return;
    }
    if (info && info.text) {
      badge.className = `gai-badge ${info.level || ''}`;
      badge.textContent = info.text;
    } else {
      badge.className = 'gai-badge ok';
      badge.textContent = `${raw.length.toLocaleString('ko-KR')}자 붙여넣음`;
    }
  }

  async function insertPrompt(force = false) {
    if (!cfg || !cfg.api || !cfg.api.extAiInsertPrompt) return;
    const text = refreshPrompt();
    if (!text) return;
    if (!force && insertedFor.has(provider)) return;
    const site = AI_SITES.find((s) => s.id === provider) || AI_SITES[0];
    setStatus(`⏳ ${site.label} 입력창에 프롬프트를 넣는 중… (처음이면 로그인이 필요할 수 있어요)`);
    const res = await cfg.api.extAiInsertPrompt({ provider, promptText: text });
    if (res && res.ok) {
      insertedFor.add(provider);
      setAuthBanner(false);
      setStatus(`✅ 프롬프트가 ${site.label} 입력창에 들어갔습니다. Enter(전송)만 누르세요! 답변이 나오면 아래 [🤖 답변 가져오기]`, 'ok');
    } else if (res && res.reason === 'login_required') {
      insertedFor.delete(provider);
      const isGoogle = /accounts\.google\.com/i.test(String(res.url || '')) || provider === 'gemini';
      if (isGoogle) setAuthBanner(true, site.label);
      setStatus(
        isGoogle
          ? `🔒 구글 정책상 내장 창 로그인이 차단됩니다. 상단 [🌐 크롬/엣지 열기]를 누르면 프롬프트가 복사되어 바로 열립니다!`
          : `🔐 ${site.label} 로그인이 필요합니다. 이메일 로그인은 한 번만 하면 계속 유지됩니다! (또는 [🌐 크롬/엣지 열기])`,
        'warn',
      );
    } else if (res && res.reason === 'no_input') {
      insertedFor.delete(provider);
      setStatus(`⚠ ${site.label} 입력창을 찾지 못했습니다. 로그인 후 [⤴ 프롬프트 넣기] 또는 [🌐 크롬/엣지 열기]를 이용해 주세요.`, 'warn');
    } else {
      insertedFor.delete(provider);
      setStatus('⚠ 자동 입력에 실패했습니다. 프롬프트가 클립보드에 복사되어 있으니 입력창에 Ctrl+V 해 주세요.', 'warn');
    }
  }

  async function selectProvider(id, { insert = true } = {}) {
    provider = AI_SITES.some((s) => s.id === id) ? id : 'gemini';
    try { localStorage.setItem(LS_KEY, provider); } catch {}
    dockEl.querySelectorAll('.gai-tab').forEach((b) => b.classList.toggle('active', b.dataset.site === provider));
    setAuthBanner(false);
    const site = AI_SITES.find((s) => s.id === provider) || AI_SITES[0];
    const host = getHost();
    if (host) host.textContent = `${site.label} 화면을 불러오는 중…`;
    const rect = currentRect();
    let showRes = null;
    if (cfg && cfg.api && cfg.api.extAiShow && rect) {
      showRes = await cfg.api.extAiShow({ provider, rect });
    }
    if (showRes && showRes.isGoogleAuth) {
      setAuthBanner(true, site.label);
    }
    syncRect();
    if (insert) await insertPrompt(false);
  }

  function ensureDock() {
    if (dockEl) return dockEl;
    injectStylesOnce();
    const el = document.createElement('div');
    el.className = 'gai-dock hidden';
    el.id = 'gyomuExternalAiDock';
    el.innerHTML = `
      <div class="gai-resizer" id="gaiResizer" title="드래그하여 AI 패널 너비 조절"></div>
      <div class="gai-head">
        <h3 id="gaiTitle">✨ 외부 AI 프롬프트 스튜디오</h3>
        <span class="gai-tag">API 키 · 할당량 제한 없음</span>
        <button type="button" class="gai-icon-btn close" id="gaiBtnClose" title="닫기 (Esc)">✕</button>
      </div>
      <div class="gai-provider-bar">
        ${AI_SITES.map((s) => `<button type="button" class="gai-tab" data-site="${s.id}" style="--sb-color:${s.color};--sb-soft:${s.soft};--sb-border:${s.border};">${s.icon} ${s.label}</button>`).join('')}
        <span class="gai-spacer"></span>
        <button type="button" class="gai-icon-btn browser" id="gaiBtnBrowser" title="프롬프트를 자동 복사하고 이미 로그인된 크롬/엣지 브라우저로 열기">🌐 크롬/엣지 열기</button>
        <button type="button" class="gai-icon-btn" id="gaiBtnInsert" title="현재 프롬프트를 내장 AI 입력창에 자동으로 넣기">⤴ 프롬프트 넣기</button>
        <button type="button" class="gai-icon-btn" id="gaiBtnCopyPrompt" title="프롬프트를 클립보드에 복사">📋 복사</button>
        <button type="button" class="gai-icon-btn" id="gaiBtnTogglePrompt" title="생성된 프롬프트 내용 보기/숨기기">📄 <small id="gaiPromptMeta">0자</small></button>
        <button type="button" class="gai-icon-btn" id="gaiBtnReload" title="AI 화면 새로고침">⟳</button>
      </div>
      <div class="gai-controls" id="gaiControls"></div>
      <div class="gai-instr-row">
        <label for="gaiInstrInput">요청·수정 지시</label>
        <input type="text" id="gaiInstrInput" class="gai-instr-input" />
        <button type="button" class="gai-icon-btn" id="gaiBtnRefresh" title="지시사항·대상 변경 후 프롬프트 다시 만들기">🔄 반영</button>
      </div>
      <div class="gai-prompt-box hidden" id="gaiPromptBox"><textarea id="gaiPromptTa" readonly></textarea></div>
      <div class="gai-auth-banner hidden" id="gaiAuthBanner">
        <div class="gai-banner-text">
          🔒 구글 정책상 앱 내장 창에서는 Google 로그인이 차단됩니다. 이미 로그인된 크롬/엣지에서 바로 작업하세요!
          <span class="gai-banner-sub">팁: 크롬/엣지에서 답변을 복사하고 돌아오면 아래 칸에 자동 입력됩니다 · ChatGPT/Claude는 이메일 로그인으로 내장 창 이용 가능</span>
        </div>
        <button type="button" class="gai-btn teal" id="gaiBtnBannerBrowser">🌐 크롬/엣지에서 열기</button>
      </div>
      <div class="gai-status" id="gaiStatus"></div>
      <div class="gai-host" id="gaiHost">AI 화면을 불러오는 중…</div>
      <div class="gai-foot">
        <div class="gai-clip-banner hidden" id="gaiClipBanner">
          <span id="gaiClipBannerMsg">📋 브라우저에서 복사한 새 답변이 감지되었습니다.</span>
          <div style="display:flex;gap:5px;">
            <button type="button" class="gai-btn teal" id="gaiBtnUseClip" style="padding:3px 9px;font-size:11px;">📥 답변 칸에 넣기</button>
            <button type="button" class="gai-btn" id="gaiBtnDismissClip" style="padding:3px 7px;font-size:11px;">닫기</button>
          </div>
        </div>
        <div class="gai-foot-head">
          <strong>AI 답변 → 문서에 반영</strong>
          <span class="gai-badge" id="gaiBadge">답변 대기 중</span>
        </div>
        <textarea id="gaiResultTa" class="gai-result"></textarea>
        <div class="gai-foot-btns">
          <button type="button" class="gai-btn teal" id="gaiBtnGrab" title="AI 화면의 마지막 답변(또는 드래그로 선택한 글)을 자동으로 가져옵니다">🤖 답변 가져오기</button>
          <button type="button" class="gai-btn" id="gaiBtnPaste" title="AI 사이트의 [복사] 버튼으로 복사한 내용을 붙여넣기">📥 클립보드 붙여넣기</button>
          <span class="gai-spacer"></span>
          <button type="button" class="gai-btn" id="gaiBtnCancel">닫기</button>
          <button type="button" class="gai-btn primary" id="gaiBtnApply">✅ 적용</button>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    dockEl = el;

    const close = () => closeDock();
    q('#gaiBtnClose').addEventListener('click', close);
    q('#gaiBtnCancel').addEventListener('click', close);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && dockEl && !dockEl.classList.contains('hidden')) closeDock();
    });

    dockEl.querySelectorAll('.gai-tab').forEach((b) => {
      b.addEventListener('click', () => selectProvider(b.dataset.site, { insert: true }));
    });
    q('#gaiBtnInsert').addEventListener('click', () => insertPrompt(true));
    q('#gaiBtnCopyPrompt').addEventListener('click', async () => {
      const text = refreshPrompt();
      if (!text) return;
      await copyText(cfg && cfg.api, text);
      setStatus('📋 프롬프트를 클립보드에 복사했습니다. 입력창에서 Ctrl+V 하세요.', 'ok');
      if (cfg && cfg.showToast) cfg.showToast('📋 프롬프트를 클립보드에 복사했습니다!', 'success');
    });
    q('#gaiBtnTogglePrompt').addEventListener('click', () => {
      q('#gaiPromptBox').classList.toggle('hidden');
      syncRect();
    });
    // 왼쪽 경계선 좌우 드래그로 AI 도킹 패널 너비 조절
    const resizer = q('#gaiResizer');
    if (resizer) {
      resizer.addEventListener('mousedown', (downEv) => {
        downEv.preventDefault();
        resizer.classList.add('dragging');
        const onMove = (mv) => {
          const nextW = Math.max(400, Math.min(window.innerWidth - 260, window.innerWidth - mv.clientX));
          el.style.width = `${Math.round(nextW)}px`;
          syncRect();
        };
        const onUp = () => {
          resizer.classList.remove('dragging');
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          syncRect();
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }
    q('#gaiBtnReload').addEventListener('click', () => {
      insertedFor.delete(provider);
      if (cfg && cfg.api && cfg.api.extAiReload) cfg.api.extAiReload({ provider });
    });
    q('#gaiBtnBrowser').addEventListener('click', () => { openCurrentInExternalBrowser(); });
    q('#gaiBtnBannerBrowser').addEventListener('click', () => { openCurrentInExternalBrowser(); });
    q('#gaiBtnUseClip').addEventListener('click', () => {
      if (pendingClipText) fillResultFromClipboard(pendingClipText);
    });
    q('#gaiBtnDismissClip').addEventListener('click', () => { setPendingClipBanner(''); });
    window.addEventListener('focus', () => { checkClipboardOnReturn(); });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkClipboardOnReturn();
    });
    el.addEventListener('mouseenter', () => { checkClipboardOnReturn(); });
    q('#gaiInstrInput').addEventListener('input', () => { refreshPrompt(); });
    q('#gaiBtnRefresh').addEventListener('click', async () => {
      if (cfg && typeof cfg.onRefreshClick === 'function') cfg.onRefreshClick();
      refreshPrompt();
      await insertPrompt(true);
    });

    q('#gaiBtnGrab').addEventListener('click', async () => {
      if (!cfg || !cfg.api || !cfg.api.extAiGrabAnswer) return;
      const res = await cfg.api.extAiGrabAnswer({ provider });
      if (res && res.ok && res.text) {
        q('#gaiResultTa').value = res.text;
        updateResultBadge();
        setStatus(res.source === 'selection' ? '✅ 선택한 글을 가져왔습니다. 확인 후 [✅ 적용]을 누르세요.' : '✅ AI의 마지막 답변을 가져왔습니다. 확인 후 [✅ 적용]을 누르세요.', 'ok');
      } else {
        setStatus('⚠ 답변을 찾지 못했습니다. AI 답변을 마우스로 드래그해 선택하거나, AI의 [복사] 버튼 → [📥 클립보드 붙여넣기]를 이용해 주세요.', 'warn');
      }
    });
    q('#gaiBtnPaste').addEventListener('click', async () => {
      const clip = await readClipboard(cfg && cfg.api);
      if (!clip.trim()) {
        setStatus('⚠ 클립보드에 붙여넣을 텍스트가 없습니다.', 'warn');
        return;
      }
      q('#gaiResultTa').value = clip;
      updateResultBadge();
      setStatus('✅ 클립보드 내용을 붙여넣었습니다. 확인 후 [✅ 적용]을 누르세요.', 'ok');
    });
    q('#gaiResultTa').addEventListener('input', updateResultBadge);

    q('#gaiBtnApply').addEventListener('click', () => {
      if (!cfg || typeof cfg.onApply !== 'function') return;
      const raw = q('#gaiResultTa').value.trim();
      if (!raw) {
        if (cfg.showToast) cfg.showToast('AI 답변을 먼저 아래 칸에 가져오거나 붙여넣어 주세요.', 'warn');
        setStatus('⚠ 아래 칸이 비어 있습니다. [🤖 답변 가져오기] 또는 [📥 클립보드 붙여넣기]를 눌러 주세요.', 'warn');
        return;
      }
      const applied = cfg.onApply(raw);
      if (applied !== false) closeDock();
    });

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => syncRect());
      resizeObserver.observe(q('#gaiHost'));
    }
    window.addEventListener('resize', syncRect);
    return el;
  }

  function closeDock() {
    if (!dockEl) return;
    awaitingBrowserReturn = false;
    setPendingClipBanner('');
    dockEl.classList.add('hidden');
    if (cfg && cfg.api && cfg.api.extAiHide) cfg.api.extAiHide();
    if (cfg && typeof cfg.onClose === 'function') {
      try { cfg.onClose(); } catch {}
    }
  }

  function openDock(nextCfg = {}) {
    cfg = nextCfg;
    const el = ensureDock();
    insertedFor.clear();
    q('#gaiTitle').textContent = `✨ ${cfg.title || '외부 AI 프롬프트 스튜디오'}`;
    const instrEl = q('#gaiInstrInput');
    instrEl.value = cfg.initialInstruction || '';
    instrEl.placeholder = cfg.instructionPlaceholder || '예: 더 정중하고 핵심이 잘 드러나게 다듬어 주세요.';
    q('#gaiResultTa').value = '';
    q('#gaiResultTa').placeholder = cfg.resultPlaceholder || 'AI 답변이 나오면 [🤖 답변 가져오기] 또는 AI의 복사 버튼 후 [📥 클립보드 붙여넣기]';
    q('#gaiBtnApply').textContent = cfg.applyLabel || '✅ 적용';
    q('#gaiPromptBox').classList.add('hidden');
    setAuthBanner(false);
    setPendingClipBanner('');
    awaitingBrowserReturn = false;
    setStatus('');

    if (typeof unsubExtAiState === 'function') {
      try { unsubExtAiState(); } catch {}
      unsubExtAiState = null;
    }
    if (cfg && cfg.api && typeof cfg.api.onExtAiState === 'function') {
      unsubExtAiState = cfg.api.onExtAiState((st) => {
        if (!dockEl || dockEl.classList.contains('hidden')) return;
        if (!st || (st.provider && st.provider !== provider)) return;
        const site = AI_SITES.find((s) => s.id === provider) || AI_SITES[0];
        if (st.isGoogleAuth) {
          setAuthBanner(true, site.label);
          setStatus(`🔒 구글 정책상 내장 창 로그인이 차단됩니다. [🌐 크롬/엣지 열기]로 바로 이어서 작업하세요!`, 'warn');
        } else if (!st.isLoginPage) {
          setAuthBanner(false);
        }
      });
    }

    const ctrl = q('#gaiControls');
    ctrl.innerHTML = '';
    if (typeof cfg.renderControls === 'function') {
      cfg.renderControls(ctrl, { refresh: () => { refreshPrompt(); updateResultBadge(); syncRect(); }, container: ctrl });
    }
    refreshPrompt();
    updateResultBadge();

    el.classList.remove('hidden');
    let initial = cfg.defaultProvider || 'gemini';
    try { initial = localStorage.getItem(LS_KEY) || initial; } catch {}
    // 레이아웃이 확정된 다음 프레임에 네이티브 AI 화면을 겹쳐 띄움
    requestAnimationFrame(() => requestAnimationFrame(() => selectProvider(initial, { insert: true })));

    return {
      refresh: () => { refreshPrompt(); updateResultBadge(); },
      resend: () => insertPrompt(true),
      close: closeDock,
      isOpen: () => dockEl && !dockEl.classList.contains('hidden'),
    };
  }

  window.GyomuExternalAi = {
    AI_SITES,
    launchSite,
    copyText,
    readClipboard,
    openDock,
    openStudioModal: openDock, // 구버전 호환
    closeDock,
    isOpen: () => Boolean(dockEl && !dockEl.classList.contains('hidden')),
    refresh: () => {
      if (dockEl && !dockEl.classList.contains('hidden')) {
        if (cfg && typeof cfg.onRefreshClick === 'function') cfg.onRefreshClick();
        refreshPrompt();
        updateResultBadge();
      }
    },
  };
})();
