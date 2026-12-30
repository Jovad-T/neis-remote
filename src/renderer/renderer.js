/* global neisRemote */

const state = {
  config: null,
  offices: [],
  colorPresets: [],
  themes: [],
  windowMode: 'expanded',
  powerBarOpen: false,
  downloadBarOpen: false,
  downloads: [],
  activeTabId: null,
  tabs: [],
  keepAliveStatus: null,
  updateInfo: null,
  isMaximized: false,

  // 모달 & 편집기 UI 상태
  modalOpen: false,
  modalTab: 'editor', // 'editor' | 'menus' | 'settings'
  selectedButtonId: null,
  selectedColorId: 'sky',
  menuFilterService: 'neis',
  menuSearchQuery: '',
  lastToolbarSig: '',
  lastReportedToolbarH: 0,
};

// DOM 참조 헬퍼
const $ = (id) => document.getElementById(id);

let subStatusTimer = null;

function showToast(message, type = 'info') {
  // 웹뷰가 열려 있을 때도 가려지지 않도록 상단 서브바에 상태 배지 표시
  const subMsg = $('subStatusMsg');
  if (subMsg) {
    subMsg.textContent = message;
    subMsg.title = message;
    subMsg.className = `sub-status-msg ${type}`;
    if (subStatusTimer) clearTimeout(subStatusTimer);
    subStatusTimer = setTimeout(() => {
      subMsg.classList.add('hidden');
    }, 6500);
  }

  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

function shadeHex(hex, amount) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const num = parseInt(m[1], 16);
  const clamp = (v) => Math.max(0, Math.min(255, v));
  const r = clamp((num >> 16) + amount);
  const g = clamp(((num >> 8) & 0xff) + amount);
  const b = clamp((num & 0xff) + amount);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function getPresetById(colorId) {
  // 참고 저장소처럼 '#9bb8ff' 같은 직접 색상값도 지원
  if (typeof colorId === 'string' && colorId.startsWith('#')) {
    return {
      id: colorId,
      bg: colorId,
      darkBg: shadeHex(colorId, -90),
      text: '#0f172a',
      darkText: '#f8fafc',
    };
  }
  return state.colorPresets.find((c) => c.id === colorId) || state.colorPresets[0] || {
    id: 'sky', bg: '#93c5fd', darkBg: '#1d4ed8', text: '#0f172a', darkText: '#eff6ff',
  };
}

function getTypeLabel(type) {
  const map = {
    'neis-menu': '나이스',
    'edufine-menu': '에듀파인',
    'tool-placeholder': '내장 도구',
    portal: '업무포털',
    'web-inapp': '웹(내장)',
    'web-external': '웹(외부)',
    'local-app': 'PC 실행',
  };
  return map[type] || type;
}

function formatSeconds(sec) {
  if (typeof sec !== 'number' || sec < 0) return null;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* ==========================================================================
   렌더링 함수들
   ========================================================================== */

function applyBodyAttributes() {
  const cfg = state.config;
  if (!cfg) return;
  document.body.dataset.theme = cfg.theme || 'cartoon';
  document.body.dataset.size = cfg.buttonSize || 'normal';
  document.body.dataset.toolbarLayout = cfg.toolbarLayout || 'single-row';
  document.body.dataset.mode = state.windowMode || 'expanded';
  document.body.dataset.powerbar = state.powerBarOpen ? 'open' : 'closed';

  const isFold = state.windowMode === 'fold';
  $('foldShell').classList.toggle('hidden', !isFold);
  $('appShell').classList.toggle('hidden', isFold);
  $('powerBar').classList.toggle('hidden', !state.powerBarOpen || isFold || state.modalOpen);
}

const POWER_SVG = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5v8.5" /><path d="M17.6 5.6a8.5 8.5 0 1 1-11.2 0" /></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 13 10 18 19 7" /></svg>`;

function renderPowerBar() {
  const cfg = state.config;
  if (!cfg) return;

  const sel = $('powerOfficeSelect');
  if (sel.options.length <= 1) {
    for (const o of state.offices) {
      const opt = document.createElement('option');
      opt.value = o.code;
      opt.textContent = `${o.shortName} (${o.name})`;
      sel.appendChild(opt);
    }
  }
  sel.value = cfg.officeCode || '';
  $('powerEvpnCheck').checked = Boolean(cfg.useEvpn);
  $('btnPowerEvpn').classList.toggle('hidden', !cfg.useEvpn);
  $('powerLoginText').textContent = cfg.useEvpn ? '2. 업무포털 로그인' : '업무포털 로그인';
}

function renderToolbar() {
  const cfg = state.config;
  if (!cfg) return;

  // 좌측 전원 버튼 (클릭 시 교육청 선택 & 업무포털 로그인 바 토글)
  const hasPortalOpen = state.tabs.some((t) => t.key === 'portal' || t.key === 'neis' || t.key === 'edufine');
  const office = state.offices.find((o) => o.code === cfg.officeCode);
  const portalBtn = $('btnPortalStatus');
  portalBtn.classList.toggle('needs-setup', !cfg.officeCode && !state.powerBarOpen);
  portalBtn.classList.toggle('is-active', hasPortalOpen && !state.powerBarOpen);
  portalBtn.classList.toggle('drawer-open', state.powerBarOpen);
  $('portalCircleIcon').innerHTML = (hasPortalOpen && !state.powerBarOpen) ? CHECK_SVG : POWER_SVG;
  portalBtn.title = office
    ? `전원 버튼 · 현재 ${office.shortName}${cfg.useEvpn ? '(EVPN)' : ''} — 클릭하여 교육청 변경 / 업무포털 로그인`
    : '전원 버튼 — 클릭하여 내 교육청 선택 및 업무포털 로그인';

  renderPowerBar();

  // 중앙 그룹 + 커스텀 버튼 렌더링 (구성/테마가 바뀐 경우에만 DOM 재생성해 리렌더 부하 제거)
  const toolbarSig = JSON.stringify([cfg.theme, cfg.groups, cfg.buttons]);
  if (toolbarSig !== state.lastToolbarSig) {
    state.lastToolbarSig = toolbarSig;
    const container = $('toolbarButtons');
    container.innerHTML = '';

    const isDark = cfg.theme === 'dark';
    const groups = cfg.groups || [];
    const allButtons = cfg.buttons || [];

    groups.forEach((group, idx) => {
      const groupBtns = allButtons.filter((b) => b.groupId === group.id && b.enabled !== false);
      if (groupBtns.length === 0) return;

      if (idx > 0 || container.children.length > 0) {
        const dot = document.createElement('span');
        dot.className = 'group-dot';
        dot.style.background = group.dotColor || '#3b82f6';
        dot.title = group.name;
        container.appendChild(dot);
      }

      for (const btn of groupBtns) {
        const preset = getPresetById(btn.color);
        const pill = document.createElement('button');
        pill.className = 'remote-pill';
        pill.style.background = isDark ? preset.darkBg : preset.bg;
        pill.style.color = isDark ? preset.darkText : preset.text;
        const pathHint = Array.isArray(btn.menuPath) && btn.menuPath.length > 0 ? ` · ${btn.menuPath.join(' > ')}` : '';
        pill.title = `${btn.label} (${getTypeLabel(btn.type)}${pathHint}) — Shift+클릭: 기본 브라우저`;

        if (btn.icon) {
          const ic = document.createElement('span');
          ic.className = 'pill-icon';
          ic.textContent = btn.icon;
          pill.appendChild(ic);
        }
        const lbl = document.createElement('span');
        lbl.textContent = btn.label;
        pill.appendChild(lbl);

        pill.dataset.btnId = btn.id;
        pill.addEventListener('click', (ev) => {
          neisRemote.triggerButton(btn.id, { shift: Boolean(ev.shiftKey) });
        });
        container.appendChild(pill);
      }
    });
  }

  // GitHub 최신 릴리즈 새 버전 알림 배지 (가정통신문 메이커 바로 옆에 표시!)
  renderUpdatePill();

  // 우측 로그인 유지 상태 (1초 단위 실시간 카운트다운 + 2차인증 잔여시간 표시)
  updateKeepAliveBadgeNow();

  // 미니/큰화면 토글 버튼 표시
  $('btnToggleMini').title = state.windowMode === 'mini' ? '큰 화면으로 펼치기' : '상단 미니 바로 전환';
  $('btnWinMax').textContent = state.isMaximized ? '❐' : '□';

  // 창 너비에 맞춰 상단 리모컨 버튼 크기 자동 조절 (홈 버튼 옆 잘림 방지)
  requestAnimationFrame(fitToolbarButtons);
}

function fitToolbarButtons() {
  const container = $('toolbarButtons');
  if (!container) return;
  const cfg = state.config || {};
  if (cfg.toolbarLayout === 'two-row' || state.windowMode === 'fold') {
    container.style.setProperty('--pill-scale', '1');
    return;
  }
  const availW = container.clientWidth;
  if (availW <= 40) return;

  // 1) 기준 배율(1)에서 자연 전체 너비 측정
  container.style.setProperty('--pill-scale', '1');
  const naturalW = container.scrollWidth;
  if (naturalW <= 0) return;

  let scale = 1;
  if (naturalW > availW) {
    // 좁은 창: 잘리지 않도록 비례 축소 (최소 0.64배)
    scale = Math.max(0.64, Math.min(1, (availW - 4) / naturalW));
  } else if (naturalW < availW * 0.90) {
    // 넓은 창: 여유 공간에 맞춰 보기 좋게 확대 (최대 1.12배)
    scale = Math.min(1.12, (availW - 6) / naturalW);
  }

  container.style.setProperty('--pill-scale', scale.toFixed(3));

  // 서브픽셀 반올림으로 1~2px 넘칠 경우 미세 보정해 끝까지 딱 맞춤
  let guard = 0;
  while (container.scrollWidth > availW && scale > 0.64 && guard++ < 6) {
    scale = Math.max(0.64, scale - 0.02);
    container.style.setProperty('--pill-scale', scale.toFixed(3));
  }
}

function renderUpdatePill() {
  const container = $('toolbarButtons');
  if (!container) return;
  const info = state.updateInfo;
  let pill = $('btnUpdatePill');

  if (!info || !info.hasUpdate) {
    if (pill) pill.remove();
    return;
  }

  if (!pill) {
    pill = document.createElement('button');
    pill.id = 'btnUpdatePill';
    pill.type = 'button';
    pill.className = 'remote-pill update-alert-pill';
    pill.addEventListener('click', () => {
      neisRemote.downloadUpdate();
    });
    // 가정통신문 메이커 버튼 바로 오른쪽에 배치 (없으면 툴바 맨 끝에 추가)
    const noticeBtn = container.querySelector('[data-btn-id="btn-tool-notice-maker"]');
    if (noticeBtn && noticeBtn.nextSibling) {
      container.insertBefore(pill, noticeBtn.nextSibling);
    } else if (noticeBtn) {
      container.appendChild(pill);
    } else {
      container.appendChild(pill);
    }
  }

  pill.classList.toggle('is-downloading', Boolean(info.downloading));
  pill.classList.toggle('is-ready', Boolean(info.downloadedPath && !info.downloading));

  if (info.downloading) {
    pill.innerHTML = `<span class="pill-icon">📥</span><span>받는 중 ${info.downloadPercent || 0}%</span>`;
    pill.title = `새 버전 v${info.latestVersion} 다운로드 중 (${info.downloadPercent || 0}%)`;
  } else if (info.downloadedPath) {
    pill.innerHTML = `<span class="pill-icon">✅</span><span>v${info.latestVersion} 설치</span>`;
    pill.title = `다운로드 완료! 클릭하여 새 버전(v${info.latestVersion})을 실행합니다.`;
  } else {
    pill.innerHTML = `<span class="pill-icon">🆕</span><span>새버전 v${info.latestVersion}</span>`;
    const notes = info.releaseNotes ? `\n\n${info.releaseNotes}` : '';
    pill.title = `현재 v${info.currentVersion} → 최신 v${info.latestVersion}\n클릭하면 GitHub 최신 배포 파일을 바로 다운로드하고 실행합니다.${notes}`;
  }
}

function updateKeepAliveBadgeNow() {
  const cfg = state.config || {};
  const kaEnabled = Boolean(cfg.keepAlive && cfg.keepAlive.enabled);
  const kaDot = $('toolbarKaDot');
  const foldDot = $('foldKeepAliveDot');
  if (kaDot) kaDot.classList.toggle('off', !kaEnabled);
  if (foldDot) foldDot.style.background = kaEnabled ? '#10b981' : '#94a3b8';

  const kaTextEl = $('toolbarKaText');
  const kaBtnEl = $('btnKeepAliveNow');
  if (!kaTextEl) return;

  if (!kaEnabled) {
    kaTextEl.textContent = '유지 꺼짐';
    return;
  }
  const st = state.keepAliveStatus || {};
  const elapsedSec = st.syncedAt ? Math.max(0, Math.floor((Date.now() - st.syncedAt) / 1000)) : 0;
  const liveLogin = typeof st.remainingSeconds === 'number' ? Math.max(0, st.remainingSeconds - elapsedSec) : null;
  const live2fa = typeof st.secondAuthSeconds === 'number' ? Math.max(0, st.secondAuthSeconds - elapsedSec) : null;
  const remText = formatSeconds(liveLogin);
  const auth2Text = formatSeconds(live2fa);

  if (remText && auth2Text) {
    kaTextEl.textContent = `${remText} · 2차 ${auth2Text}`;
  } else if (auth2Text) {
    kaTextEl.textContent = `2차 ${auth2Text}`;
  } else if (remText) {
    kaTextEl.textContent = remText;
  } else {
    kaTextEl.textContent = '유지 ON';
  }
  if (kaBtnEl) {
    const parts = [];
    if (remText) parts.push(`로그인 잔여 ${remText} (15분 이내 자동연장)`);
    if (auth2Text) parts.push(`2차인증 잔여 ${auth2Text} (10분 이내 자동연장)`);
    kaBtnEl.title = parts.length > 0
      ? `${parts.join(' · ')} — 클릭 시 지금 연장`
      : '로그인 유지 상태 (클릭 시 즉시 연장 시도)';
  }
}

setInterval(() => {
  if (state && state.config) updateKeepAliveBadgeNow();
}, 1000);

function renderSubBarAndContent() {
  const isExpanded = state.windowMode === 'expanded';
  const hasActiveTab = Boolean(state.activeTabId);

  $('subBar').classList.toggle('hidden', !isExpanded || !hasActiveTab);
  $('homeView').classList.toggle('hidden', !isExpanded || hasActiveTab);
  $('webPlaceholder').classList.toggle('hidden', !isExpanded || !hasActiveTab);

  if (!hasActiveTab) return;

  const activeTab = state.tabs.find((t) => t.id === state.activeTabId);
  $('btnNavBack').disabled = !activeTab || !activeTab.canGoBack;
  $('btnNavForward').disabled = !activeTab || !activeTab.canGoForward;

  if (activeTab && document.activeElement !== $('urlInput')) {
    $('urlInput').value = activeTab.url || '';
  }

  const strip = $('tabStrip');
  strip.innerHTML = '';
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = `browser-tab${tab.id === state.activeTabId ? ' active' : ''}`;
    el.addEventListener('click', () => neisRemote.tabAction('switch', tab.id));

    const label = document.createElement('span');
    label.textContent = `${tab.isLoading ? '⏳ ' : ''}${tab.title}`;
    el.appendChild(label);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = '탭 닫기';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      neisRemote.tabAction('close', tab.id);
    });
    el.appendChild(closeBtn);

    strip.appendChild(el);
  }
}

function renderHomeDashboard() {
  const cfg = state.config;
  if (!cfg) return;

  // 교육청 드롭다운 동기화
  const sel = $('homeOfficeSelect');
  if (sel.options.length <= 1) {
    for (const o of state.offices) {
      const opt = document.createElement('option');
      opt.value = o.code;
      opt.textContent = o.name;
      sel.appendChild(opt);
    }
  }
  sel.value = cfg.officeCode || '';
  $('homeEvpnCheck').checked = Boolean(cfg.useEvpn);
  $('btnHomeEvpn').classList.toggle('hidden', !cfg.useEvpn);
  $('btnHomePortal').textContent = cfg.useEvpn
    ? '🔑 2. 업무포털 로그인 열기'
    : '🔑 업무포털 로그인 열기';

  // 테마 카드 렌더링
  const grid = $('homeThemeGrid');
  grid.innerHTML = '';
  for (const theme of state.themes) {
    const card = document.createElement('button');
    card.className = `theme-card${cfg.theme === theme.id ? ' active' : ''}`;
    card.innerHTML = `<strong>${theme.name}</strong><span>${theme.description}</span>`;
    card.addEventListener('click', () => {
      neisRemote.updateConfig({ theme: theme.id });
    });
    grid.appendChild(card);
  }

  // 로그인 유지 상태
  const ka = cfg.keepAlive || {};
  $('homeKeepAliveToggle').checked = Boolean(ka.enabled);
  const kaStat = state.keepAliveStatus || {};
  let summary = `남은 시간이 ${ka.thresholdMinutes || 15}분 이하일 때 자동으로 [연장]·[예]를 누르며, 시간을 못 읽는 화면에서도 ${ka.fallbackIntervalMinutes || 20}분마다 연장합니다.`;
  if (kaStat.lastExtendedAt) {
    const t = new Date(kaStat.lastExtendedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
    summary += ` (최근 연장: ${t}, 총 ${kaStat.extendCount}회)`;
  }
  $('homeKeepAliveSummary').textContent = summary;
}

/* ==========================================================================
   통합 모달 (버튼·그룹 편집 / 메뉴 스캔 관리 / 환경 설정)
   ========================================================================== */

async function openModal(tabName = 'editor', selectBtnId = null) {
  state.modalOpen = true;
  state.modalTab = tabName;
  if (selectBtnId) state.selectedButtonId = selectBtnId;

  await neisRemote.setModalOpen(true);
  $('modalOverlay').classList.remove('hidden');
  switchModalTab(tabName);
}

async function closeModal() {
  state.modalOpen = false;
  $('modalOverlay').classList.add('hidden');
  await neisRemote.setModalOpen(false);
}

function switchModalTab(tabName) {
  state.modalTab = tabName;
  document.querySelectorAll('.modal-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tabPanel-${tabName}`);
  });

  if (tabName === 'editor') renderEditorPanel();
  if (tabName === 'menus') renderMenuManagerPanel();
  if (tabName === 'downloads') renderDownloadHistoryPanel();
  if (tabName === 'settings') renderSettingsPanel();
}

function formatFileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderDownloadBarAndBadge() {
  const list = Array.isArray(state.downloads) ? state.downloads : [];
  const btn = $('btnDownloads');
  const badge = $('dlBadgeCount');
  const activeDl = list.find((d) => d.state === 'progressing');
  const latest = activeDl || list[0] || null;

  if (btn && badge) {
    btn.classList.toggle('is-progressing', Boolean(activeDl));
    if (activeDl) {
      badge.textContent = `${activeDl.percent || 0}%`;
      badge.classList.remove('hidden');
      btn.title = `다운로드 중: ${activeDl.fileName} (${activeDl.percent || 0}%)`;
    } else if (list.length > 0) {
      badge.textContent = String(list.length);
      badge.classList.remove('hidden');
      btn.title = `최근 다운로드 ${list.length}건 (최신: ${list[0].fileName}) — 클릭해 바/목록 열기`;
    } else {
      badge.classList.add('hidden');
      btn.title = '다운로드 목록 / 파일·폴더 열기';
    }
  }

  const bar = $('downloadBar');
  if (!bar) return;
  const shouldShow = state.windowMode === 'expanded' && !state.modalOpen && state.downloadBarOpen && Boolean(latest);
  bar.classList.toggle('hidden', !shouldShow);
  if (!shouldShow || !latest) return;

  const isProg = latest.state === 'progressing';
  const isDone = latest.state === 'completed';
  const isFail = !isProg && !isDone;
  bar.classList.toggle('is-progressing', isProg);
  bar.classList.toggle('is-failed', isFail);

  $('dlBarIcon').textContent = isProg ? '📥' : (isDone ? '✅' : '⚠️');
  $('dlBarStatus').textContent = isProg ? '다운로드 중' : (isDone ? '다운로드 완료' : '다운로드 실패');
  $('dlBarFileName').textContent = latest.fileName || '';
  $('dlBarFileName').title = latest.filePath || latest.fileName || '';

  const sizeStr = formatFileSize(latest.totalBytes || latest.receivedBytes);
  $('dlBarMeta').textContent = isProg
    ? `${latest.percent || 0}%${sizeStr ? ` (${sizeStr})` : ''}`
    : (sizeStr ? `(${sizeStr})` : '');

  const progWrap = $('dlBarProgressWrap');
  const progFill = $('dlBarProgressFill');
  if (progWrap && progFill) {
    progWrap.classList.toggle('hidden', !isProg);
    progFill.style.width = `${Math.max(4, latest.percent || 0)}%`;
  }

  const openBtn = $('btnDlOpenFile');
  const folderBtn = $('btnDlShowFolder');
  if (openBtn) {
    openBtn.disabled = !isDone;
    openBtn.dataset.path = latest.filePath || '';
  }
  if (folderBtn) {
    folderBtn.disabled = isFail;
    folderBtn.dataset.path = latest.filePath || '';
  }
  const histBtn = $('btnDlOpenHistory');
  if (histBtn) histBtn.textContent = `📋 목록 (${list.length})`;
}

function renderDownloadHistoryPanel() {
  const wrap = $('downloadHistoryList');
  if (!wrap) return;
  const list = Array.isArray(state.downloads) ? state.downloads : [];
  wrap.innerHTML = '';

  if (list.length === 0) {
    wrap.innerHTML = `<div class="editor-empty">
      <p>아직 다운로드한 파일이 없습니다.</p>
      <p class="muted">나이스·K-에듀파인에서 첨부파일을 내려받거나 공문/가정통신문/점검기 파일을 저장하면 여기에 자동으로 표시됩니다.</p>
    </div>`;
    return;
  }

  list.forEach((dl) => {
    const card = document.createElement('div');
    card.className = 'dl-item-card';

    const icon = dl.state === 'progressing' ? '📥' : (dl.state === 'completed' ? '✅' : '⚠️');
    const timeStr = dl.completedAt
      ? new Date(dl.completedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      : '진행 중';
    const sizeStr = formatFileSize(dl.totalBytes || dl.receivedBytes);
    const meta = [dl.state === 'progressing' ? `${dl.percent || 0}%` : '완료', sizeStr, timeStr].filter(Boolean).join(' · ');

    const info = document.createElement('div');
    info.className = 'dl-item-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'dl-item-title';
    titleEl.textContent = `${icon} ${dl.fileName}`;
    titleEl.title = dl.filePath || dl.fileName;
    const subEl = document.createElement('div');
    subEl.className = 'dl-item-sub';
    subEl.textContent = `${meta}  |  ${dl.filePath || ''}`;
    subEl.title = dl.filePath || '';
    info.append(titleEl, subEl);

    const btns = document.createElement('div');
    btns.className = 'dl-item-btns';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'dl-act-btn primary';
    openBtn.textContent = '📄 파일 열기';
    openBtn.disabled = dl.state !== 'completed';
    openBtn.addEventListener('click', () => neisRemote.openDownloadedFile(dl.filePath));

    const folderBtn = document.createElement('button');
    folderBtn.type = 'button';
    folderBtn.className = 'dl-act-btn';
    folderBtn.textContent = '📁 폴더 열기';
    folderBtn.addEventListener('click', () => neisRemote.showDownloadedInFolder(dl.filePath));

    btns.append(openBtn, folderBtn);
    card.append(info, btns);
    wrap.appendChild(card);
  });
}

/* --- TAB 1: 버튼·그룹 편집 --- */

function renderEditorPanel() {
  const cfg = state.config;
  if (!cfg) return;

  const listEl = $('editorGroupList');
  listEl.innerHTML = '';

  const groups = cfg.groups || [];
  const buttons = cfg.buttons || [];

  groups.forEach((group, gIdx) => {
    const block = document.createElement('div');
    block.className = 'group-block';

    const head = document.createElement('div');
    head.className = 'group-block-head';

    const left = document.createElement('div');
    left.className = 'g-left';
    const dot = document.createElement('span');
    dot.className = 'group-color-dot';
    dot.style.background = group.dotColor || '#3b82f6';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = group.name;
    left.append(dot, nameSpan);

    const actions = document.createElement('div');
    actions.className = 'group-head-btns';

    const btnRename = document.createElement('button');
    btnRename.className = 'tiny-icon-btn';
    btnRename.textContent = '✎';
    btnRename.title = '그룹 이름 변경';
    btnRename.addEventListener('click', () => {
      const next = window.prompt('새 그룹 이름을 입력하세요:', group.name);
      if (!next || !next.trim()) return;
      const nextGroups = groups.map((g) => (g.id === group.id ? { ...g, name: next.trim() } : g));
      neisRemote.updateConfig({ groups: nextGroups });
    });

    const btnUp = document.createElement('button');
    btnUp.className = 'tiny-icon-btn';
    btnUp.textContent = '▲';
    btnUp.title = '그룹 위로';
    btnUp.disabled = gIdx === 0;
    btnUp.addEventListener('click', () => moveGroup(gIdx, -1));

    const btnDown = document.createElement('button');
    btnDown.className = 'tiny-icon-btn';
    btnDown.textContent = '▼';
    btnDown.title = '그룹 아래로';
    btnDown.disabled = gIdx === groups.length - 1;
    btnDown.addEventListener('click', () => moveGroup(gIdx, 1));

    const btnDel = document.createElement('button');
    btnDel.className = 'tiny-icon-btn';
    btnDel.textContent = '✕';
    btnDel.title = '그룹 삭제';
    btnDel.disabled = groups.length <= 1;
    btnDel.addEventListener('click', () => {
      if (!window.confirm(`"${group.name}" 그룹과 소속 버튼을 삭제할까요?`)) return;
      const nextGroups = groups.filter((g) => g.id !== group.id);
      const nextButtons = buttons.filter((b) => b.groupId !== group.id);
      if (state.selectedButtonId && !nextButtons.some((b) => b.id === state.selectedButtonId)) {
        state.selectedButtonId = null;
      }
      neisRemote.updateConfig({ groups: nextGroups, buttons: nextButtons });
    });

    actions.append(btnRename, btnUp, btnDown, btnDel);
    head.append(left, actions);
    block.appendChild(head);

    const gButtons = buttons.filter((b) => b.groupId === group.id);
    if (gButtons.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding: 10px; font-size: 11.5px; color: var(--text-muted); text-align: center;';
      empty.textContent = '버튼이 없습니다';
      block.appendChild(empty);
    } else {
      gButtons.forEach((btn, bIdx) => {
        const preset = getPresetById(btn.color);
        const item = document.createElement('div');
        item.className = `editor-btn-item${state.selectedButtonId === btn.id ? ' selected' : ''}${btn.enabled === false ? ' disabled-btn' : ''}`;
        item.addEventListener('click', () => {
          state.selectedButtonId = btn.id;
          renderEditorPanel();
        });

        const itemLeft = document.createElement('div');
        itemLeft.className = 'item-left';
        const sw = document.createElement('span');
        sw.className = 'item-swatch';
        sw.style.background = preset.bg;
        const lbl = document.createElement('span');
        lbl.textContent = `${btn.icon ? `${btn.icon} ` : ''}${btn.label}`;
        const tag = document.createElement('span');
        tag.className = 'item-type-tag';
        tag.textContent = btn.url && (btn.type === 'neis-menu' || btn.type === 'edufine-menu')
          ? `${getTypeLabel(btn.type)}·링크`
          : getTypeLabel(btn.type);
        itemLeft.append(sw, lbl, tag);

        const itemRight = document.createElement('div');
        itemRight.className = 'group-head-btns';

        const upB = document.createElement('button');
        upB.className = 'tiny-icon-btn';
        upB.textContent = '▲';
        upB.disabled = bIdx === 0;
        upB.addEventListener('click', (e) => {
          e.stopPropagation();
          moveButtonInGroup(group.id, btn.id, -1);
        });

        const downB = document.createElement('button');
        downB.className = 'tiny-icon-btn';
        downB.textContent = '▼';
        downB.disabled = bIdx === gButtons.length - 1;
        downB.addEventListener('click', (e) => {
          e.stopPropagation();
          moveButtonInGroup(group.id, btn.id, 1);
        });

        itemRight.append(upB, downB);
        item.append(itemLeft, itemRight);
        block.appendChild(item);
      });
    }

    listEl.appendChild(block);
  });

  renderButtonForm();
}

function moveGroup(idx, delta) {
  const groups = [...(state.config.groups || [])];
  const target = idx + delta;
  if (target < 0 || target >= groups.length) return;
  [groups[idx], groups[target]] = [groups[target], groups[idx]];
  neisRemote.updateConfig({ groups });
}

function moveButtonInGroup(groupId, btnId, delta) {
  const all = [...(state.config.buttons || [])];
  const indices = all
    .map((b, i) => (b.groupId === groupId ? i : -1))
    .filter((i) => i !== -1);
  const pos = indices.findIndex((i) => all[i].id === btnId);
  const targetPos = pos + delta;
  if (pos === -1 || targetPos < 0 || targetPos >= indices.length) return;
  const idxA = indices[pos];
  const idxB = indices[targetPos];
  [all[idxA], all[idxB]] = [all[idxB], all[idxA]];
  neisRemote.updateConfig({ buttons: all });
}

function renderButtonForm() {
  const cfg = state.config;
  const form = $('buttonEditorForm');
  const empty = $('buttonEditorEmpty');

  const btn = (cfg.buttons || []).find((b) => b.id === state.selectedButtonId);
  if (!btn) {
    form.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  form.classList.remove('hidden');

  $('editorFormHeading').textContent = `버튼 편집 · ${btn.label}`;
  $('editBtnId').value = btn.id;
  $('editBtnLabel').value = btn.label || '';
  $('editBtnIcon').value = btn.icon || '';

  const grpSelect = $('editBtnGroup');
  grpSelect.innerHTML = '';
  for (const g of cfg.groups || []) {
    const opt = document.createElement('option');
    opt.value = g.id;
    opt.textContent = g.name;
    grpSelect.appendChild(opt);
  }
  grpSelect.value = btn.groupId || (cfg.groups[0] && cfg.groups[0].id);

  $('editBtnType').value = btn.type || 'neis-menu';
  state.selectedColorId = btn.color || 'sky';
  renderColorSwatches();

  $('editBtnMenuPath').value = Array.isArray(btn.menuPath) ? btn.menuPath.join(' > ') : '';
  $('editBtnMenuId').value = btn.menuId || '';
  $('editBtnKeywords').value = Array.isArray(btn.keywords) ? btn.keywords.join(', ') : '';
  $('editBtnAutoSearch').checked = Boolean(btn.autoClickSearch);
  $('editBtnUrl').value = btn.url || '';
  $('editBtnLocalPath').value = btn.localPath || '';
  $('editBtnEnabled').checked = btn.enabled !== false;

  updateConditionalFormFields();
}

function renderColorSwatches() {
  const wrap = $('editBtnColorSwatches');
  wrap.innerHTML = '';
  for (const preset of state.colorPresets) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = `swatch-btn${state.selectedColorId === preset.id ? ' active' : ''}`;
    sw.style.background = preset.bg;
    sw.title = preset.name;
    sw.addEventListener('click', () => {
      state.selectedColorId = preset.id;
      renderColorSwatches();
    });
    wrap.appendChild(sw);
  }

  // 직접 색상 고르기 (#hex)
  const isCustom = typeof state.selectedColorId === 'string' && state.selectedColorId.startsWith('#');
  const picker = document.createElement('input');
  picker.type = 'color';
  picker.className = `swatch-btn swatch-picker${isCustom ? ' active' : ''}`;
  picker.title = '직접 색상 고르기';
  picker.value = isCustom ? state.selectedColorId : '#9bb8ff';
  picker.addEventListener('input', (e) => {
    state.selectedColorId = e.target.value;
  });
  picker.addEventListener('change', () => renderColorSwatches());
  wrap.appendChild(picker);
}

function updateConditionalFormFields() {
  const type = $('editBtnType').value;
  const isMenu = type === 'neis-menu' || type === 'edufine-menu';
  const isTool = type === 'tool-placeholder';
  $('fieldsMenu').classList.toggle('hidden', !isMenu);
  // 메뉴 버튼·내장 도구 버튼도 직접 링크(선택)를 넣을 수 있도록 URL 칸 표시
  $('fieldsUrl').classList.toggle('hidden', !(isMenu || isTool || type === 'web-inapp' || type === 'web-external'));
  $('editBtnUrlLabel').textContent = isMenu
    ? '직접 링크 (선택 — 적으면 메뉴 탐색 대신 이 주소를 나이스/에듀파인 탭에서 엽니다)'
    : isTool
      ? '연결할 웹 링크 (선택 — 추후 내장 도구 연결 전 임시 URL 지정 가능)'
      : '웹 주소 (URL)';
  $('fieldsLocal').classList.toggle('hidden', !(type === 'local-app' || isTool));
}

function createNewButton(overrides = {}) {
  const cfg = state.config;
  const defaultGroupId = overrides.groupId
    || (cfg.groups[cfg.groups.length - 1] && cfg.groups[cfg.groups.length - 1].id)
    || 'grp-custom';

  const newBtn = {
    id: `btn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    groupId: defaultGroupId,
    label: '새 버튼',
    icon: '⭐',
    color: 'sky',
    type: 'web-inapp',
    url: 'https://',
    menuId: '',
    keywords: [],
    autoClickSearch: false,
    localPath: '',
    enabled: true,
    ...overrides,
  };

  const nextButtons = [...(cfg.buttons || []), newBtn];
  state.selectedButtonId = newBtn.id;
  neisRemote.updateConfig({ buttons: nextButtons });
  return newBtn;
}

/* --- TAB 2: 메뉴 스캔 관리 --- */

function renderMenuManagerPanel() {
  const cfg = state.config;
  if (!cfg) return;

  document.querySelectorAll('.filter-pill').forEach((el) => {
    el.classList.toggle('active', el.dataset.service === state.menuFilterService);
  });

  const menus = (cfg.discoveredMenus && cfg.discoveredMenus[state.menuFilterService]) || [];
  const q = (state.menuSearchQuery || '').trim().toLowerCase();
  const filtered = q
    ? menus.filter((m) => (m.title || '').toLowerCase().includes(q) || (m.menuId || '').toLowerCase().includes(q))
    : menus;

  const grid = $('discoveredMenuList');
  grid.innerHTML = '';

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="editor-empty" style="grid-column: 1 / -1;">
        <p>${menus.length === 0 ? '아직 스캔된 메뉴가 없습니다.' : '검색 결과가 없습니다.'}</p>
        <p class="muted">나이스 또는 K-에듀파인에 로그인한 뒤 상단의 <strong>🔍 현재 열린 화면 스캔</strong>을 눌러 보세요.</p>
      </div>`;
    return;
  }

  for (const m of filtered) {
    const card = document.createElement('div');
    card.className = 'menu-item-card';

    const info = document.createElement('div');
    info.className = 'menu-item-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'menu-item-title';
    titleEl.textContent = m.title;
    titleEl.title = m.title;
    const idEl = document.createElement('div');
    idEl.className = 'menu-item-id';
    idEl.textContent = m.menuId ? `ID: ${m.menuId}` : '텍스트 자동 매칭';
    info.append(titleEl, idEl);

    const addBtn = document.createElement('button');
    addBtn.className = 'small-btn primary';
    addBtn.textContent = '☆ 추가';
    addBtn.addEventListener('click', () => {
      const isEdufine = state.menuFilterService === 'edufine';
      const targetGroup = (cfg.groups || []).find((g) => (isEdufine ? g.id === 'grp-edufine' : g.id === 'grp-neis'))
        || cfg.groups[0];
      createNewButton({
        groupId: targetGroup ? targetGroup.id : 'grp-neis',
        label: m.title.slice(0, 12),
        icon: '',
        color: isEdufine ? 'lavender' : 'sky',
        type: isEdufine ? 'edufine-menu' : 'neis-menu',
        menuId: m.menuId || '',
        keywords: [m.title],
        autoClickSearch: false,
      });
      showToast(`"${m.title}" 메뉴를 상단 바에 추가했습니다!`, 'success');
    });

    card.append(info, addBtn);
    grid.appendChild(card);
  }
}

/* --- TAB 3: 환경 설정 --- */

function renderSettingsPanel() {
  const cfg = state.config;
  if (!cfg) return;

  const offSel = $('setOfficeSelect');
  if (offSel.options.length <= 1) {
    for (const o of state.offices) {
      const opt = document.createElement('option');
      opt.value = o.code;
      opt.textContent = o.name;
      offSel.appendChild(opt);
    }
  }
  offSel.value = cfg.officeCode || '';
  $('setUseEvpn').checked = Boolean(cfg.useEvpn);

  const learned = (cfg.learnedUrls && cfg.learnedUrls[cfg.officeCode]) || {};
  const office = state.offices.find((o) => o.code === cfg.officeCode);
  $('setUrlPortal').placeholder = office ? office.portalUrl : '자동 기본값';
  $('setUrlNeis').placeholder = office ? office.neisUrl : '자동 기본값';
  $('setUrlEdufine').placeholder = office ? office.edufineUrl : '자동 기본값';
  $('setUrlEvpn').placeholder = office ? office.evpnUrl : '자동 기본값';

  $('setUrlPortal').value = learned.portalUrl || '';
  $('setUrlNeis').value = learned.neisUrl || '';
  $('setUrlEdufine').value = learned.edufineUrl || '';
  $('setUrlEvpn').value = learned.evpnUrl || '';

  const themeSel = $('setTheme');
  if (themeSel.options.length === 0) {
    for (const t of state.themes) {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = `${t.name} — ${t.description}`;
      themeSel.appendChild(opt);
    }
  }
  themeSel.value = cfg.theme || 'cartoon';
  $('setButtonSize').value = cfg.buttonSize || 'normal';
  $('setToolbarLayout').value = cfg.toolbarLayout || 'single-row';
  $('setStartMode').value = cfg.startMode || 'expanded';
  $('setAlwaysOnTop').checked = Boolean(cfg.alwaysOnTop);
  $('setMinimizeToTray').checked = Boolean(cfg.minimizeToTray);
  if ($('setAutoLaunchAtLogin')) $('setAutoLaunchAtLogin').checked = Boolean(cfg.autoLaunchAtLogin);

  const ka = cfg.keepAlive || {};
  $('setKeepAliveEnabled').checked = Boolean(ka.enabled);
  $('setKeepAliveAutoConfirm').checked = Boolean(ka.autoConfirmDialog);
  $('setThresholdMin').value = ka.thresholdMinutes || 15;
  $('setFallbackMin').value = ka.fallbackIntervalMinutes || 20;
}

function reportToolbarMetrics() {
  const cfg = state.config;
  if (!cfg || cfg.toolbarLayout !== 'two-row') return;
  const bar = $('toolbar');
  if (!bar || state.windowMode === 'fold') return;
  const h = Math.ceil(bar.getBoundingClientRect().height);
  if (h >= 40 && h !== state.lastReportedToolbarH && typeof neisRemote.reportToolbarHeight === 'function') {
    state.lastReportedToolbarH = h;
    neisRemote.reportToolbarHeight(h);
  }
}

function renderAll() {
  if (!state.config) return;
  applyBodyAttributes();
  renderToolbar();
  renderSubBarAndContent();
  renderDownloadBarAndBadge();

  // 웹 탭이 열려 홈 화면이 숨겨져 있을 때는 홈 DOM 재렌더 생략
  if (state.windowMode === 'expanded' && !state.activeTabId) {
    renderHomeDashboard();
  }

  if (state.modalOpen) {
    if (state.modalTab === 'editor') renderEditorPanel();
    if (state.modalTab === 'menus') renderMenuManagerPanel();
    if (state.modalTab === 'downloads') renderDownloadHistoryPanel();
    if (state.modalTab === 'settings') renderSettingsPanel();
  }
  if (state.config.toolbarLayout === 'two-row') {
    requestAnimationFrame(reportToolbarMetrics);
  }
}

/* ==========================================================================
   이벤트 바인딩
   ========================================================================== */

function bindEvents() {
  // 마우스 휠로 상단 버튼 바 좌우 스크롤
  $('toolbarButtons').addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > 0) {
      e.preventDefault();
      $('toolbarButtons').scrollLeft += e.deltaY;
    }
  }, { passive: false });

  // 접기 모드 해제
  $('btnUnfold').addEventListener('click', () => neisRemote.setWindowMode('unfold'));
  $('btnFoldExpand').addEventListener('click', () => neisRemote.setWindowMode('expanded'));

  // 상단 툴바 액션 — 전원 버튼 클릭 시 내 교육청 선택 & 업무포털 로그인 바 토글
  $('btnPortalStatus').addEventListener('click', () => {
    neisRemote.setPowerBarOpen(!state.powerBarOpen);
  });
  $('btnClosePowerBar').addEventListener('click', () => {
    neisRemote.setPowerBarOpen(false);
  });
  $('powerOfficeSelect').addEventListener('change', (e) => {
    neisRemote.updateConfig({ officeCode: e.target.value });
  });
  $('powerEvpnCheck').addEventListener('change', (e) => {
    neisRemote.updateConfig({ useEvpn: e.target.checked });
  });
  $('btnPowerEvpn').addEventListener('click', () => {
    const selectedCode = $('powerOfficeSelect').value || (state.config && state.config.officeCode);
    if (!selectedCode) {
      showToast('먼저 내 교육청을 선택해 주세요!', 'warn');
      return;
    }
    neisRemote.openService('evpn');
  });
  $('btnPowerLogin').addEventListener('click', () => {
    const selectedCode = $('powerOfficeSelect').value || (state.config && state.config.officeCode);
    if (!selectedCode) {
      const sel = $('powerOfficeSelect');
      sel.classList.remove('shake');
      void sel.offsetWidth;
      sel.classList.add('shake');
      sel.focus();
      showToast('먼저 왼쪽에서 내 교육청을 선택해 주세요!', 'warn');
      return;
    }
    neisRemote.openService('portal');
  });
  $('btnOpenHome').addEventListener('click', () => neisRemote.openService('home'));
  $('btnQuickReload').addEventListener('click', (e) => neisRemote.refreshApp({ relaunch: Boolean(e.shiftKey) }));
  $('btnDownloads').addEventListener('click', () => {
    const list = Array.isArray(state.downloads) ? state.downloads : [];
    if (list.length > 0 && !state.downloadBarOpen && state.windowMode === 'expanded') {
      neisRemote.setDownloadBarOpen(true);
    } else {
      openModal('downloads');
    }
  });
  $('btnDlOpenFile').addEventListener('click', (e) => {
    const p = e.currentTarget.dataset.path;
    if (p) neisRemote.openDownloadedFile(p);
  });
  $('btnDlShowFolder').addEventListener('click', (e) => {
    neisRemote.showDownloadedInFolder(e.currentTarget.dataset.path || '');
  });
  $('btnDlOpenHistory').addEventListener('click', () => openModal('downloads'));
  $('btnDlCloseBar').addEventListener('click', () => neisRemote.setDownloadBarOpen(false));
  $('btnDlOpenDownloadsFolder').addEventListener('click', () => neisRemote.showDownloadedInFolder(''));
  $('btnDlClearHistory').addEventListener('click', () => neisRemote.clearDownloads());
  $('btnKeepAliveNow').addEventListener('click', () => neisRemote.extendSessionNow());
  $('btnOpenSettings').addEventListener('click', () => openModal('settings'));

  $('btnFoldMode').addEventListener('click', () => neisRemote.setWindowMode('fold'));
  $('btnToggleMini').addEventListener('click', () => {
    neisRemote.setWindowMode(state.windowMode === 'mini' ? 'expanded' : 'mini');
  });
  $('btnWinMin').addEventListener('click', () => neisRemote.windowAction('minimize'));
  $('btnWinMax').addEventListener('click', () => neisRemote.windowAction('maximize'));
  $('btnWinClose').addEventListener('click', () => neisRemote.windowAction('close'));

  // 서브 탭 바
  $('btnNavBack').addEventListener('click', () => neisRemote.tabAction('back'));
  $('btnNavForward').addEventListener('click', () => neisRemote.tabAction('forward'));
  $('btnNavReload').addEventListener('click', () => neisRemote.tabAction('reload'));
  if ($('btnPrintPreview')) $('btnPrintPreview').addEventListener('click', () => neisRemote.tabAction('print'));
  $('btnOpenExternal').addEventListener('click', () => neisRemote.tabAction('openExternal'));
  $('urlForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const val = $('urlInput').value.trim();
    if (val) neisRemote.tabAction('navigate', val);
  });
  $('btnScanMenus').addEventListener('click', async () => {
    const res = await neisRemote.scanCurrentMenus();
    if (res && res.ok) {
      state.menuFilterService = res.service || 'neis';
      openModal('menus');
    }
  });

  // 홈 온보딩 카드 이벤트
  $('homeOfficeSelect').addEventListener('change', async (e) => {
    const code = e.target.value;
    await neisRemote.updateConfig({ officeCode: code });
    if (code && !(state.config && state.config.useEvpn)) {
      neisRemote.openService('portal');
    }
  });
  $('homeEvpnCheck').addEventListener('change', (e) => {
    neisRemote.updateConfig({ useEvpn: e.target.checked });
  });
  $('btnHomeEvpn').addEventListener('click', () => neisRemote.openService('evpn'));
  $('btnHomePortal').addEventListener('click', () => neisRemote.openService('portal'));
  $('homeKeepAliveToggle').addEventListener('change', (e) => {
    neisRemote.updateConfig({
      keepAlive: { ...state.config.keepAlive, enabled: e.target.checked },
    });
  });
  $('btnHomeOpenEditor').addEventListener('click', () => openModal('editor'));
  $('btnHomeMiniMode').addEventListener('click', () => neisRemote.setWindowMode('mini'));
  $('btnHomeAddButton').addEventListener('click', () => {
    const created = createNewButton();
    openModal('editor', created.id);
  });
  $('btnHomeSettings').addEventListener('click', () => openModal('settings'));

  // 모달 탭 전환 & 닫기
  $('btnCloseModal').addEventListener('click', closeModal);
  $('modalOverlay').addEventListener('click', (e) => {
    if (e.target === $('modalOverlay')) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.modalOpen) closeModal();
  });
  document.querySelectorAll('.modal-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => switchModalTab(tabBtn.dataset.tab));
  });

  // 버튼 편집기 액션
  $('btnNewGroup').addEventListener('click', () => {
    const name = window.prompt('새 그룹 이름을 입력하세요 (예: 학급경영, 자주 쓰는 폴더):');
    if (!name || !name.trim()) return;
    const palette = ['#3b82f6', '#8b5cf6', '#f59e0b', '#10b981', '#ec4899', '#06b6d4'];
    const nextGroup = {
      id: `grp-${Date.now()}`,
      name: name.trim(),
      dotColor: palette[(state.config.groups || []).length % palette.length],
    };
    neisRemote.updateConfig({ groups: [...(state.config.groups || []), nextGroup] });
    showToast(`"${nextGroup.name}" 그룹을 추가했습니다.`, 'success');
  });

  $('btnNewButton').addEventListener('click', () => {
    createNewButton();
    renderEditorPanel();
  });

  $('editBtnType').addEventListener('change', updateConditionalFormFields);

  $('emojiQuickPick').querySelectorAll('button').forEach((eb) => {
    eb.addEventListener('click', () => {
      $('editBtnIcon').value = eb.dataset.emoji;
    });
  });

  $('btnPickFile').addEventListener('click', async () => {
    const picked = await neisRemote.pickLocalFile('file');
    if (picked) $('editBtnLocalPath').value = picked;
  });
  $('btnPickFolder').addEventListener('click', async () => {
    const picked = await neisRemote.pickLocalFile('folder');
    if (picked) $('editBtnLocalPath').value = picked;
  });

  $('buttonEditorForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = $('editBtnId').value;
    const menuPathRaw = $('editBtnMenuPath').value || '';
    const menuPath = menuPathRaw.split(/[>-]/).map((s) => s.trim()).filter(Boolean);
    const keywordsRaw = $('editBtnKeywords').value || '';
    const keywords = keywordsRaw.split(',').map((s) => s.trim()).filter(Boolean);

    const updatedButtons = (state.config.buttons || []).map((b) => {
      if (b.id !== id) return b;
      return {
        ...b,
        label: $('editBtnLabel').value.trim() || '버튼',
        icon: $('editBtnIcon').value.trim(),
        groupId: $('editBtnGroup').value,
        type: $('editBtnType').value,
        color: state.selectedColorId,
        menuId: $('editBtnMenuId').value.trim(),
        menuPath,
        keywords,
        autoClickSearch: $('editBtnAutoSearch').checked,
        url: $('editBtnUrl').value.trim(),
        localPath: $('editBtnLocalPath').value.trim(),
        enabled: $('editBtnEnabled').checked,
      };
    });

    neisRemote.updateConfig({ buttons: updatedButtons });
    showToast('버튼 변경 사항을 저장했습니다.', 'success');
  });

  $('btnDuplicateButton').addEventListener('click', () => {
    const src = (state.config.buttons || []).find((b) => b.id === state.selectedButtonId);
    if (!src) return;
    createNewButton({ ...src, id: undefined, label: `${src.label} 복사본` });
    showToast('버튼을 복제했습니다.', 'success');
  });

  $('btnDeleteButton').addEventListener('click', () => {
    const src = (state.config.buttons || []).find((b) => b.id === state.selectedButtonId);
    if (!src) return;
    if (!window.confirm(`"${src.label}" 버튼을 삭제할까요?`)) return;
    const nextButtons = (state.config.buttons || []).filter((b) => b.id !== src.id);
    state.selectedButtonId = null;
    neisRemote.updateConfig({ buttons: nextButtons });
    showToast('버튼을 삭제했습니다.', 'info');
  });

  // 메뉴 관리 탭 액션
  document.querySelectorAll('.filter-pill').forEach((el) => {
    el.addEventListener('click', () => {
      state.menuFilterService = el.dataset.service;
      renderMenuManagerPanel();
    });
  });
  $('menuSearchInput').addEventListener('input', (e) => {
    state.menuSearchQuery = e.target.value;
    renderMenuManagerPanel();
  });
  $('btnModalScanNow').addEventListener('click', async () => {
    const res = await neisRemote.scanCurrentMenus();
    if (res && res.ok && res.service) {
      state.menuFilterService = res.service;
      renderMenuManagerPanel();
    }
  });

  // 설정 탭 변경 즉시 반영
  const saveLearnedUrls = () => {
    const code = $('setOfficeSelect').value;
    if (!code) return;
    const nextLearned = { ...(state.config.learnedUrls || {}) };
    nextLearned[code] = {
      portalUrl: $('setUrlPortal').value.trim(),
      neisUrl: $('setUrlNeis').value.trim(),
      edufineUrl: $('setUrlEdufine').value.trim(),
      evpnUrl: $('setUrlEvpn').value.trim(),
    };
    neisRemote.updateConfig({ learnedUrls: nextLearned });
  };

  $('setOfficeSelect').addEventListener('change', (e) => {
    neisRemote.updateConfig({ officeCode: e.target.value });
  });
  $('setUseEvpn').addEventListener('change', (e) => {
    neisRemote.updateConfig({ useEvpn: e.target.checked });
  });
  ['setUrlPortal', 'setUrlNeis', 'setUrlEdufine', 'setUrlEvpn'].forEach((id) => {
    $(id).addEventListener('change', saveLearnedUrls);
  });

  $('setTheme').addEventListener('change', (e) => {
    neisRemote.updateConfig({ theme: e.target.value });
  });
  $('setButtonSize').addEventListener('change', (e) => {
    neisRemote.updateConfig({ buttonSize: e.target.value });
  });
  $('setToolbarLayout').addEventListener('change', (e) => {
    neisRemote.updateConfig({ toolbarLayout: e.target.value });
  });
  $('setStartMode').addEventListener('change', (e) => {
    neisRemote.updateConfig({ startMode: e.target.value });
  });
  $('setAlwaysOnTop').addEventListener('change', (e) => {
    neisRemote.updateConfig({ alwaysOnTop: e.target.checked });
  });
  $('setMinimizeToTray').addEventListener('change', (e) => {
    neisRemote.updateConfig({ minimizeToTray: e.target.checked });
  });
  if ($('setAutoLaunchAtLogin')) {
    $('setAutoLaunchAtLogin').addEventListener('change', (e) => {
      neisRemote.updateConfig({ autoLaunchAtLogin: e.target.checked });
    });
  }

  const saveKeepAlive = () => {
    neisRemote.updateConfig({
      keepAlive: {
        enabled: $('setKeepAliveEnabled').checked,
        autoConfirmDialog: $('setKeepAliveAutoConfirm').checked,
        thresholdMinutes: Math.max(1, parseInt($('setThresholdMin').value, 10) || 15),
        fallbackIntervalMinutes: Math.max(5, parseInt($('setFallbackMin').value, 10) || 20),
      },
    });
  };
  ['setKeepAliveEnabled', 'setKeepAliveAutoConfirm', 'setThresholdMin', 'setFallbackMin'].forEach((id) => {
    $(id).addEventListener('change', saveKeepAlive);
  });

  $('btnExportConfig').addEventListener('click', () => neisRemote.exportConfig());
  $('btnImportConfig').addEventListener('click', () => neisRemote.importConfig());
  const btnCheckUpd = $('btnCheckUpdateNow');
  if (btnCheckUpd) btnCheckUpd.addEventListener('click', () => neisRemote.checkUpdate());
  $('btnResetConfig').addEventListener('click', () => {
    if (window.confirm('모든 버튼 구성과 설정을 처음 상태로 되돌릴까요?')) {
      neisRemote.resetConfig();
    }
  });
}

/* ==========================================================================
   초기화
   ========================================================================== */

async function init() {
  const initial = await neisRemote.getInitialState();
  state.config = initial.config;
  state.offices = initial.offices || [];
  state.colorPresets = initial.colorPresets || [];
  state.themes = initial.themes || [];
  state.windowMode = initial.windowMode;
  state.powerBarOpen = Boolean(initial.powerBarOpen);
  state.downloadBarOpen = Boolean(initial.downloadBarOpen);
  state.downloads = initial.downloads || [];
  state.activeTabId = initial.activeTabId;
  state.tabs = initial.tabs || [];
  state.keepAliveStatus = initial.keepAliveStatus;
  state.updateInfo = initial.updateInfo || null;
  state.isMaximized = initial.isMaximized;

  bindEvents();
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      reportToolbarMetrics();
      fitToolbarButtons();
    });
    ro.observe($('toolbar'));
  }
  window.addEventListener('resize', () => requestAnimationFrame(fitToolbarButtons));
  renderAll();

  neisRemote.onStateUpdate((next) => {
    state.config = next.config;
    state.windowMode = next.windowMode;
    state.powerBarOpen = Boolean(next.powerBarOpen);
    if (next.downloadBarOpen !== undefined) state.downloadBarOpen = Boolean(next.downloadBarOpen);
    if (Array.isArray(next.downloads)) state.downloads = next.downloads;
    state.activeTabId = next.activeTabId;
    state.tabs = next.tabs || [];
    state.keepAliveStatus = next.keepAliveStatus;
    if (next.updateInfo !== undefined) state.updateInfo = next.updateInfo;
    state.isMaximized = next.isMaximized;
    renderAll();
  });

  neisRemote.onToast((toast) => {
    showToast(toast.message, toast.type);
  });
}

init();
