const path = require('path');
const { spawn } = require('child_process');
const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  shell,
  dialog,
  Tray,
  Menu,
  nativeImage,
  screen,
  session,
} = require('electron');

const { EDUCATION_OFFICES, getOfficeByCode } = require('../data/educationOffices');
const { COLOR_PRESETS, THEMES } = require('../data/defaults');
const { ConfigStore } = require('./store');
const { runKeepAliveCheck, scanMenusInView, navigateToMenuInView } = require('./webAutomation');

const PARTITION = 'persist:my-neis-remote';

let mainWindow = null;
let tray = null;
let store = null;
let isQuitting = false;

let windowMode = 'expanded'; // 'expanded' | 'mini' | 'fold'
let lastNonFoldMode = 'mini';
let isModalOpen = false;
let powerBarOpen = false;
let activeTabId = null; // null = 온보딩/홈 화면
const tabs = new Map(); // tabId -> { id, key, title, url, isService, view, canGoBack, canGoForward, isLoading }

const keepAliveStatus = {
  enabled: true,
  lastCheckAt: null,
  lastExtendedAt: null,
  lastReason: '',
  remainingSeconds: null,
  extendCount: 0,
  lastFallbackAt: 0,
};

let keepAliveTimer = null;

// 단일 인스턴스 보장
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

/**
 * 외부 이미지 파일 없이 깔끔한 32x32 앱/트레이 아이콘 생성 (BGRA 비트맵)
 */
function createAppIcon() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dx = x - 15.5;
      const dy = y - 15.5;
      const dist = Math.sqrt(dx * dx + dy * dy);

      if (dist <= 14.5) {
        // 외곽 짙은 테두리 (#1e293b)
        if (dist > 12.6) {
          buf[idx] = 0x3b;
          buf[idx + 1] = 0x29;
          buf[idx + 2] = 0x1e;
          buf[idx + 3] = 0xff;
        } else if (dist > 9.5) {
          // 에메랄드 링 (#10b981)
          buf[idx] = 0x81;
          buf[idx + 1] = 0xb9;
          buf[idx + 2] = 0x10;
          buf[idx + 3] = 0xff;
        } else {
          // 내부 화이트 서클
          buf[idx] = 0xff;
          buf[idx + 1] = 0xff;
          buf[idx + 2] = 0xff;
          buf[idx + 3] = 0xff;
        }
      } else {
        buf[idx + 3] = 0x00;
      }
    }
  }

  // 중앙 체크마크 그리기
  const drawDot = (cx, cy) => {
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const px = cx + ox;
        const py = cy + oy;
        if (px >= 0 && px < size && py >= 0 && py < size) {
          const idx = (py * size + px) * 4;
          buf[idx] = 0x3b;
          buf[idx + 1] = 0x29;
          buf[idx + 2] = 0x1e;
          buf[idx + 3] = 0xff;
        }
      }
    }
  };
  for (let i = 0; i <= 4; i++) drawDot(11 + i, 16 + i);
  for (let i = 0; i <= 7; i++) drawDot(15 + i, 20 - i);

  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function getCleanChromeUserAgent() {
  const defaultUa = session.defaultSession.getUserAgent();
  return defaultUa
    .replace(/\sElectron\/[^\s]+/g, '')
    .replace(/\smy-neis-remote\/[^\s]+/gi, '');
}

function getToolbarHeight() {
  const cfg = store ? store.getAll() : { theme: 'cartoon', buttonSize: 'normal' };
  if (cfg.theme === 'slim') return 44;
  if (cfg.buttonSize === 'compact') return 48;
  if (cfg.buttonSize === 'large') return 60;
  return 54;
}

function getPowerBarHeight() {
  return (powerBarOpen && !isModalOpen && windowMode !== 'fold') ? 54 : 0;
}

function getSubBarHeight() {
  return activeTabId ? 38 : 0;
}

function sendToast(message, type = 'info') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:toast', { message, type, ts: Date.now() });
  }
}

function getSerializedTabs() {
  const list = [];
  for (const t of tabs.values()) {
    list.push({
      id: t.id,
      key: t.key,
      title: t.title,
      url: t.url,
      isService: t.isService,
      canGoBack: t.canGoBack,
      canGoForward: t.canGoForward,
      isLoading: t.isLoading,
    });
  }
  return list;
}

function broadcastState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('app:stateUpdate', {
    config: store.getAll(),
    windowMode,
    powerBarOpen,
    activeTabId,
    tabs: getSerializedTabs(),
    keepAliveStatus,
    isMaximized: mainWindow.isMaximized(),
    headerHeight: getToolbarHeight(),
  });
}

function layoutActiveView() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  for (const [id, tab] of tabs.entries()) {
    const shouldShow = windowMode === 'expanded' && !isModalOpen && id === activeTabId;
    if (shouldShow) {
      const bounds = mainWindow.getContentBounds();
      const topOffset = getToolbarHeight() + getPowerBarHeight() + getSubBarHeight();
      tab.view.setBounds({
        x: 0,
        y: topOffset,
        width: Math.max(0, bounds.width),
        height: Math.max(0, bounds.height - topOffset),
      });
      tab.view.setVisible(true);
    } else {
      tab.view.setVisible(false);
    }
  }
}

function getServiceUrl(serviceKey) {
  const cfg = store.getAll();
  const office = getOfficeByCode(cfg.officeCode);
  if (!office) return null;

  const learned = (cfg.learnedUrls && cfg.learnedUrls[cfg.officeCode]) || {};
  if (serviceKey === 'portal') {
    if (cfg.useEvpn) return learned.evpnUrl || office.evpnUrl;
    return learned.portalUrl || office.portalUrl;
  }
  if (serviceKey === 'evpn') return learned.evpnUrl || office.evpnUrl;
  if (serviceKey === 'neis') return learned.neisUrl || office.neisUrl;
  if (serviceKey === 'edufine') return learned.edufineUrl || office.edufineUrl;
  return null;
}

// 나이스 / K-에듀파인(klef.{code}.go.kr 또는 {code}.klef.go.kr) / 업무포털 호스트 판별
function classifyServiceHost(host) {
  const h = (host || '').toLowerCase();
  if (h.endsWith('neis.go.kr')) return 'neis';
  if (/(^|\.)klef\./.test(h) || h.includes('edufine')) return 'edufine';
  if (h.endsWith('eduptl.kr')) return 'portal';
  return null;
}

function maybeLearnUrlFromNavigation(url) {
  const cfg = store.getAll();
  if (!cfg.officeCode || !url || !/^https?:\/\//i.test(url)) return;
  try {
    const u = new URL(url);
    const service = classifyServiceHost(u.hostname);
    if (!service) return;

    const office = getOfficeByCode(cfg.officeCode);
    const field = `${service}Url`;
    const learned = (cfg.learnedUrls && cfg.learnedUrls[cfg.officeCode]) || {};
    const defaultUrl = office ? office[field] : '';

    // 기본 주소와 같은 호스트면 굳이 덮어쓰지 않음 (강원 /keris_ui/login.do 같은 경로 보존)
    if (defaultUrl && new URL(defaultUrl).hostname === u.hostname) return;
    if (learned[field] && new URL(learned[field]).hostname === u.hostname) return;

    store.setLearnedUrl(cfg.officeCode, field, u.origin);
  } catch {
    // ignore invalid URL
  }
}

function createOrFocusTab({ id, key, title, url, isService = false }) {
  if (tabs.has(id)) {
    const existing = tabs.get(id);
    activeTabId = id;
    if (url && existing.url === 'about:blank') {
      existing.view.webContents.loadURL(url);
    }
    if (windowMode !== 'expanded') {
      applyWindowMode('expanded');
    } else {
      layoutActiveView();
    }
    broadcastState();
    return existing;
  }

  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(getCleanChromeUserAgent());

  const view = new WebContentsView({
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const wc = view.webContents;
  wc.setUserAgent(getCleanChromeUserAgent());

  const tabObj = {
    id,
    key: key || id,
    title: title || '웹 페이지',
    url: url || 'about:blank',
    isService,
    view,
    canGoBack: false,
    canGoForward: false,
    isLoading: true,
  };

  tabs.set(id, tabObj);
  mainWindow.contentView.addChildView(view);

  const syncTabNavState = () => {
    if (wc.isDestroyed()) return;
    tabObj.url = wc.getURL() || tabObj.url;
    tabObj.canGoBack = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
    tabObj.canGoForward = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
    if (!isService && wc.getTitle()) {
      tabObj.title = wc.getTitle().slice(0, 26);
    }
    broadcastState();
  };

  wc.on('did-start-loading', () => {
    tabObj.isLoading = true;
    broadcastState();
  });

  wc.on('did-stop-loading', () => {
    tabObj.isLoading = false;
    syncTabNavState();
  });

  wc.on('did-navigate', (_e, navUrl) => {
    maybeLearnUrlFromNavigation(navUrl);
    syncTabNavState();
  });

  wc.on('did-navigate-in-page', (_e, navUrl) => {
    maybeLearnUrlFromNavigation(navUrl);
    syncTabNavState();
  });

  wc.on('page-title-updated', (_e, pageTitle) => {
    if (!isService && pageTitle) {
      tabObj.title = pageTitle.slice(0, 26);
      broadcastState();
    }
  });

  wc.on('did-fail-load', (_e, errorCode, errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // ERR_ABORTED 무시
    tabObj.isLoading = false;
    broadcastState();
    sendToast(`페이지 연결 실패 (${errorDesc}): 학교 교육망 연결 또는 주소를 확인하세요.`, 'warn');
  });

  // 업무포털 → 나이스 / K-에듀파인 팝업 지능형 라우팅 + 인증/출력 팝업 허용
  wc.setWindowOpenHandler(({ url: popupUrl, features }) => {
    const isSmallDialog = /width\s*=\s*\d+/i.test(features || '') && !/width\s*=\s*(9\d\d|1\d\d\d)/i.test(features || '');
    const lowerUrl = (popupUrl || '').toLowerCase();

    let popupService = null;
    try {
      popupService = classifyServiceHost(new URL(popupUrl).hostname);
    } catch {
      popupService = null;
    }

    if (!isSmallDialog && popupService === 'neis') {
      maybeLearnUrlFromNavigation(popupUrl);
      createOrFocusTab({ id: 'neis', key: 'neis', title: '나이스', url: popupUrl, isService: true });
      if (tabs.get('neis')) {
        tabs.get('neis').view.webContents.loadURL(popupUrl);
      }
      sendToast('나이스 주소를 자동 기억하고 탭으로 열었습니다.', 'success');
      return { action: 'deny' };
    }

    if (!isSmallDialog && popupService === 'edufine') {
      maybeLearnUrlFromNavigation(popupUrl);
      createOrFocusTab({ id: 'edufine', key: 'edufine', title: 'K-에듀파인', url: popupUrl, isService: true });
      if (tabs.get('edufine')) {
        tabs.get('edufine').view.webContents.loadURL(popupUrl);
      }
      sendToast('K-에듀파인 주소를 자동 기억하고 탭으로 열었습니다.', 'success');
      return { action: 'deny' };
    }

    // 인증서, 2차인증, 출력, Google OAuth 등 팝업은 동일 세션으로 자연스럽게 허용
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        autoHideMenuBar: true,
        webPreferences: {
          partition: PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
        },
      },
    };
  });

  activeTabId = id;
  if (url) {
    wc.loadURL(url).catch(() => {});
  }

  if (windowMode !== 'expanded') {
    applyWindowMode('expanded');
  } else {
    layoutActiveView();
  }
  broadcastState();
  return tabObj;
}

function closeTab(tabId) {
  const tab = tabs.get(tabId);
  if (!tab) return;
  try {
    mainWindow.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) {
      tab.view.webContents.close();
    }
  } catch {
    // ignore
  }
  tabs.delete(tabId);
  if (activeTabId === tabId) {
    const remaining = Array.from(tabs.keys());
    activeTabId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
  }
  layoutActiveView();
  broadcastState();
}

function saveCurrentModeBounds() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized()) return;
  const b = mainWindow.getBounds();
  const cfg = store.getAll();
  const wb = Object.assign({}, cfg.windowBounds);
  if (windowMode === 'expanded') {
    wb.expanded = { x: b.x, y: b.y, width: b.width, height: b.height };
  } else if (windowMode === 'mini') {
    wb.mini = { x: b.x, y: b.y, width: b.width };
  } else if (windowMode === 'fold') {
    wb.fold = { x: b.x, y: b.y };
  }
  store.update({ windowBounds: wb });
}

function applyWindowMode(nextMode) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const prevMode = windowMode;
  if (prevMode !== nextMode) {
    saveCurrentModeBounds();
  }
  if (nextMode !== 'fold') {
    lastNonFoldMode = nextMode;
  }
  windowMode = nextMode;

  const cfg = store.getAll();
  const primary = screen.getPrimaryDisplay().workArea;

  if (nextMode === 'expanded') {
    mainWindow.setMinimumSize(820, 520);
    mainWindow.setMaximumSize(10000, 10000);
    mainWindow.setResizable(true);
    mainWindow.setAlwaysOnTop(false);

    const saved = (cfg.windowBounds && cfg.windowBounds.expanded) || {};
    const width = Math.min(saved.width || 1320, primary.width);
    const height = Math.min(saved.height || 860, primary.height);
    const x = typeof saved.x === 'number' ? saved.x : Math.round(primary.x + (primary.width - width) / 2);
    const y = typeof saved.y === 'number' ? saved.y : Math.round(primary.y + (primary.height - height) / 2);
    mainWindow.setBounds({ x, y, width, height }, false);
  } else if (nextMode === 'mini') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    const h = getToolbarHeight() + getPowerBarHeight();
    const saved = (cfg.windowBounds && cfg.windowBounds.mini) || {};
    const width = Math.min(saved.width || 1200, primary.width - 24);
    const x = typeof saved.x === 'number' ? saved.x : Math.round(primary.x + (primary.width - width) / 2);
    const y = typeof saved.y === 'number' ? saved.y : primary.y + 8;

    mainWindow.setMinimumSize(460, h);
    mainWindow.setMaximumSize(primary.width, h);
    mainWindow.setResizable(true);
    mainWindow.setBounds({ x, y, width, height: h }, false);
    mainWindow.setAlwaysOnTop(Boolean(cfg.alwaysOnTop), 'screen-saver');
  } else if (nextMode === 'fold') {
    powerBarOpen = false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    const w = 220;
    const h = 34;
    const saved = (cfg.windowBounds && cfg.windowBounds.fold) || {};
    const x = typeof saved.x === 'number' ? saved.x : Math.round(primary.x + (primary.width - w) / 2);
    const y = typeof saved.y === 'number' ? saved.y : primary.y + 4;

    mainWindow.setMinimumSize(w, h);
    mainWindow.setMaximumSize(w, h);
    mainWindow.setResizable(false);
    mainWindow.setBounds({ x, y, width: w, height: h }, false);
    mainWindow.setAlwaysOnTop(Boolean(cfg.alwaysOnTop), 'screen-saver');
  }

  layoutActiveView();
  broadcastState();
}

async function runKeepAliveAcrossServices(manualTrigger = false) {
  const cfg = store.getAll();
  keepAliveStatus.enabled = Boolean(cfg.keepAlive && cfg.keepAlive.enabled);
  if (!keepAliveStatus.enabled && !manualTrigger) return;

  const serviceIds = ['portal', 'neis', 'edufine'];
  const fallbackMs = Math.max(5, Number(cfg.keepAlive.fallbackIntervalMinutes) || 20) * 60 * 1000;
  const now = Date.now();
  const forceFallback = manualTrigger || (now - keepAliveStatus.lastFallbackAt >= fallbackMs);

  let anyExtended = false;
  let bestRemaining = null;
  let sawAnyTimer = false;
  let reason = '';

  for (const sid of serviceIds) {
    const tab = tabs.get(sid);
    if (!tab || tab.view.webContents.isDestroyed()) continue;
    try {
      const res = await runKeepAliveCheck(tab.view.webContents, {
        thresholdMinutes: cfg.keepAlive.thresholdMinutes,
        autoConfirmDialog: cfg.keepAlive.autoConfirmDialog,
        forceFallback,
      });
      if (res.sawTimer) sawAnyTimer = true;
      if (res.remainingSeconds !== null && (bestRemaining === null || res.remainingSeconds < bestRemaining)) {
        bestRemaining = res.remainingSeconds;
      }
      if (res.extended) {
        anyExtended = true;
        reason = `[${tab.title}] ${res.reason}`;
      }
    } catch {
      // ignore
    }
  }

  keepAliveStatus.lastCheckAt = now;
  keepAliveStatus.remainingSeconds = bestRemaining;
  if (forceFallback && !sawAnyTimer) {
    keepAliveStatus.lastFallbackAt = now;
  }
  if (anyExtended) {
    keepAliveStatus.lastExtendedAt = now;
    keepAliveStatus.lastReason = reason;
    keepAliveStatus.extendCount += 1;
    sendToast(`로그인 자동 연장 완료: ${reason}`, 'success');
  } else if (manualTrigger) {
    const hasOpen = serviceIds.some((id) => tabs.has(id));
    sendToast(
      hasOpen
        ? '현재 화면에서 연장할 버튼이나 확인창이 아직 없습니다. (정상 유지 중)'
        : '먼저 업무포털·나이스·K-에듀파인을 열어 주세요.',
      'info',
    );
  }
  broadcastState();
}

function startKeepAliveScheduler() {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  keepAliveTimer = setInterval(() => {
    runKeepAliveAcrossServices(false);
  }, 30 * 1000);
}

function createTray() {
  const icon = createAppIcon();
  tray = new Tray(icon);
  tray.setToolTip('마이 나이스리모컨');

  const buildMenu = () => Menu.buildFromTemplate([
    {
      label: '큰 화면 열기',
      click: () => {
        mainWindow.show();
        applyWindowMode('expanded');
      },
    },
    {
      label: '상단 미니 바 모드',
      click: () => {
        mainWindow.show();
        applyWindowMode('mini');
      },
    },
    {
      label: '접기 모드',
      click: () => {
        mainWindow.show();
        applyWindowMode('fold');
      },
    },
    { type: 'separator' },
    {
      label: '로그인 유지 지금 연장 시도',
      click: () => runKeepAliveAcrossServices(true),
    },
    { type: 'separator' },
    {
      label: '완전히 종료',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(buildMenu());
  tray.on('click', () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) {
      mainWindow.focus();
    } else {
      mainWindow.show();
    }
  });
}

function createMainWindow() {
  const cfg = store.getAll();
  const initialMode = cfg.officeCode ? (cfg.startMode || 'expanded') : 'expanded';

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    frame: false,
    backgroundColor: '#f8fafc',
    icon: createAppIcon(),
    show: !process.argv.includes('--smoke-test'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    applyWindowMode(initialMode);
    if (process.argv.includes('--smoke-test')) {
      setTimeout(async () => {
        try {
          const check = await mainWindow.webContents.executeJavaScript(`(async () => {
            document.getElementById('btnPortalStatus').click();
            await new Promise((r) => setTimeout(r, 250));
            return {
              pills: document.querySelectorAll('.remote-pill').length,
              offices: document.getElementById('powerOfficeSelect').options.length,
              powerBarVisible: !document.getElementById('powerBar').classList.contains('hidden'),
              themes: document.querySelectorAll('.theme-card').length,
              title: document.title,
            };
          })()`);
          console.log('[SMOKE-TEST] OK:', JSON.stringify(check));
          isQuitting = true;
          app.exit(check.pills > 0 && check.offices === 18 && check.powerBarVisible && check.themes === 4 ? 0 : 1);
        } catch (err) {
          console.error('[SMOKE-TEST] FAIL:', err);
          isQuitting = true;
          app.exit(1);
        }
      }, 1200);
    } else {
      mainWindow.show();
      mainWindow.restore();
      mainWindow.focus();
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
      }, 400);
    }
  });

  mainWindow.on('resize', () => {
    layoutActiveView();
    broadcastState();
  });
  mainWindow.on('maximize', () => {
    layoutActiveView();
    broadcastState();
  });
  mainWindow.on('unmaximize', () => {
    layoutActiveView();
    broadcastState();
  });

  mainWindow.on('close', (e) => {
    saveCurrentModeBounds();
    const curCfg = store.getAll();
    if (!isQuitting && curCfg.minimizeToTray) {
      e.preventDefault();
      mainWindow.hide();
      sendToast('트레이에서 로그인 유지 기능이 계속 실행 중입니다.', 'info');
    }
  });
}

async function openLocalAppOrPath(targetPath) {
  const cleaned = (targetPath || '').trim();
  if (!cleaned) {
    sendToast('실행할 파일 또는 프로그램 경로가 비어 있습니다.', 'warn');
    return;
  }

  // notepad.exe 같은 PATH 상 명령어 지원
  if (!cleaned.includes('\\') && !cleaned.includes('/') && /\.(exe|bat|cmd|msc)$/i.test(cleaned)) {
    try {
      const child = spawn(cleaned, [], { detached: true, stdio: 'ignore', shell: true });
      child.unref();
      sendToast(`프로그램 실행: ${cleaned}`, 'success');
      return;
    } catch (err) {
      sendToast(`실행 실패: ${err.message}`, 'error');
      return;
    }
  }

  const errMsg = await shell.openPath(cleaned);
  if (errMsg) {
    sendToast(`열기 실패: ${errMsg}`, 'error');
  } else {
    sendToast(`실행했습니다: ${path.basename(cleaned)}`, 'success');
  }
}

async function handleButtonTrigger(buttonId, opts = {}) {
  const forceExternal = Boolean(opts && opts.shift);
  const cfg = store.getAll();
  const btn = (cfg.buttons || []).find((b) => b.id === buttonId);
  if (!btn) return;

  const normalizeUrl = (u) => {
    const t = (u || '').trim();
    if (!t || t === 'https://' || t === 'http://') return '';
    return /^https?:\/\//i.test(t) ? t : `https://${t}`;
  };
  const btnUrl = normalizeUrl(btn.url);

  if (btn.type === 'tool-placeholder') {
    if (btnUrl) {
      if (forceExternal) {
        await shell.openExternal(btnUrl);
      } else {
        createOrFocusTab({
          id: `web-${btn.id}`,
          key: 'web',
          title: btn.label,
          url: btnUrl,
          isService: false,
        });
      }
      return;
    }
    if ((btn.localPath || '').trim()) {
      await openLocalAppOrPath(btn.localPath);
      return;
    }
    sendToast(`🛠️ '${btn.label}' 도구는 연결 대기 중입니다. 추후 내장 도구를 연결하거나 ≡ 편집에서 링크·프로그램을 지정할 수 있습니다.`, 'info');
    return;
  }

  if (btn.type === 'local-app') {
    await openLocalAppOrPath(btn.localPath);
    return;
  }

  if (btn.type === 'web-external' || (btn.type === 'web-inapp' && forceExternal)) {
    if (!btnUrl) {
      sendToast('연결된 웹 주소가 없습니다. ≡ 편집에서 링크를 넣어 주세요.', 'warn');
      return;
    }
    await shell.openExternal(btnUrl);
    return;
  }

  if (btn.type === 'web-inapp') {
    if (!btnUrl) {
      sendToast('연결된 웹 주소가 없습니다. ≡ 편집에서 링크를 넣어 주세요.', 'warn');
      return;
    }
    createOrFocusTab({
      id: `web-${btn.id}`,
      key: 'web',
      title: btn.label,
      url: btnUrl,
      isService: false,
    });
    return;
  }

  if (!cfg.officeCode) {
    setPowerBarState(true);
    sendToast('먼저 내 교육청을 고르고 [⏻ 업무포털 로그인]을 눌러 주세요!', 'warn');
    return;
  }

  if (btn.type === 'portal') {
    const url = getServiceUrl('portal');
    createOrFocusTab({ id: 'portal', key: 'portal', title: cfg.useEvpn ? '원격업무포털' : '업무포털', url, isService: true });
    return;
  }

  if (btn.type === 'neis-menu' || btn.type === 'edufine-menu') {
    const serviceKey = btn.type === 'neis-menu' ? 'neis' : 'edufine';
    const serviceTitle = serviceKey === 'neis' ? '나이스' : 'K-에듀파인';
    const url = getServiceUrl(serviceKey);

    // Shift+클릭: 직접 링크(없으면 교육청 서비스 주소)를 기본 브라우저로
    if (forceExternal) {
      await shell.openExternal(btnUrl || url);
      return;
    }

    // 버튼에 직접 링크가 있으면 메뉴 탐색 대신 해당 주소를 같은 로그인 세션 탭에서 열기
    if (btnUrl) {
      const linkTab = createOrFocusTab({
        id: serviceKey,
        key: serviceKey,
        title: serviceTitle,
        url: btnUrl,
        isService: true,
      });
      if (linkTab.view.webContents.getURL() !== btnUrl) {
        linkTab.view.webContents.loadURL(btnUrl).catch(() => {});
      }
      sendToast(`[${serviceTitle}] '${btn.label}' 링크를 열었습니다.`, 'success');
      return;
    }

    const alreadyOpen = tabs.has(serviceKey);
    const tab = createOrFocusTab({
      id: serviceKey,
      key: serviceKey,
      title: serviceTitle,
      url,
      isService: true,
    });

    const tryNavigate = async () => {
      const res = await navigateToMenuInView(tab.view.webContents, {
        menuId: btn.menuId,
        keywords: btn.keywords,
        label: btn.label,
        autoClickSearch: Boolean(btn.autoClickSearch),
      });
      if (res && res.matched) {
        sendToast(`[${serviceTitle}] "${res.matchedText || btn.label}" 메뉴를 열었습니다.`, 'success');
      } else if (res && res.status === 'searched') {
        sendToast(`[${serviceTitle}] 메뉴 검색창에 '${res.keyword}'을(를) 입력했습니다.`, 'info');
      } else if (res && res.status === 'login_required') {
        sendToast(`[${serviceTitle}] 먼저 로그인한 뒤 '${btn.label}' 버튼을 다시 눌러 주세요.`, 'warn');
      } else {
        sendToast(
          `[${serviceTitle}] '${btn.label}' 메뉴가 현재 화면에 없습니다. ≡ 편집에서 키워드나 직접 링크를 넣어 보세요.`,
          'info',
        );
      }
    };

    if (alreadyOpen && !tab.isLoading) {
      await tryNavigate();
    } else {
      tab.view.webContents.once('did-finish-load', () => {
        setTimeout(tryNavigate, 900);
      });
    }
  }
}

function setPowerBarState(open) {
  powerBarOpen = Boolean(open);
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (windowMode === 'fold' && powerBarOpen) {
      applyWindowMode('mini');
      return;
    }
    if (windowMode === 'mini') {
      const b = mainWindow.getBounds();
      const primary = screen.getPrimaryDisplay().workArea;
      const h = getToolbarHeight() + getPowerBarHeight();
      mainWindow.setMinimumSize(460, h);
      mainWindow.setMaximumSize(primary.width, h);
      mainWindow.setBounds({ x: b.x, y: b.y, width: b.width, height: h }, false);
    } else {
      layoutActiveView();
    }
  }
  broadcastState();
}

function registerIpcHandlers() {
  ipcMain.handle('app:getInitialState', () => ({
    config: store.getAll(),
    offices: EDUCATION_OFFICES,
    colorPresets: COLOR_PRESETS,
    themes: THEMES,
    windowMode,
    powerBarOpen,
    activeTabId,
    tabs: getSerializedTabs(),
    keepAliveStatus,
    isMaximized: mainWindow ? mainWindow.isMaximized() : false,
    headerHeight: getToolbarHeight(),
  }));

  ipcMain.handle('config:update', (_e, patch) => {
    const prevTheme = store.getAll().theme;
    const prevSize = store.getAll().buttonSize;
    const updated = store.update(patch);

    keepAliveStatus.enabled = Boolean(updated.keepAlive && updated.keepAlive.enabled);

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (windowMode === 'mini' || windowMode === 'fold') {
        mainWindow.setAlwaysOnTop(Boolean(updated.alwaysOnTop), 'screen-saver');
      }
      if (windowMode === 'mini' && (prevTheme !== updated.theme || prevSize !== updated.buttonSize)) {
        applyWindowMode('mini');
      } else {
        layoutActiveView();
      }
    }
    broadcastState();
    return updated;
  });

  ipcMain.handle('config:reset', () => {
    const reset = store.resetDefaults();
    applyWindowMode('expanded');
    broadcastState();
    sendToast('모든 설정과 버튼 구성을 기본값으로 초기화했습니다.', 'info');
    return reset;
  });

  ipcMain.handle('config:export', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '내 리모컨 설정 내보내기',
      defaultPath: 'my-neis-remote-backup.json',
      filters: [{ name: 'JSON 설정 파일', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false };
    store.exportToFile(filePath);
    sendToast('설정을 JSON 파일로 저장했습니다.', 'success');
    return { ok: true, filePath };
  });

  ipcMain.handle('config:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '리모컨 설정 불러오기',
      properties: ['openFile'],
      filters: [{ name: 'JSON 설정 파일', extensions: ['json'] }],
    });
    if (canceled || !filePaths || !filePaths[0]) return { ok: false };
    try {
      const imported = store.importFromFile(filePaths[0]);
      broadcastState();
      layoutActiveView();
      sendToast('설정을 성공적으로 불러왔습니다.', 'success');
      return { ok: true, config: imported };
    } catch (err) {
      sendToast(`불러오기 실패: ${err.message}`, 'error');
      return { ok: false };
    }
  });

  ipcMain.handle('dialog:pickLocal', async (_e, mode = 'file') => {
    const props = mode === 'folder' ? ['openDirectory'] : ['openFile'];
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: mode === 'folder' ? '열 폴더 선택' : '실행할 프로그램 또는 파일 선택',
      properties: props,
    });
    if (canceled || !filePaths || !filePaths[0]) return null;
    return filePaths[0];
  });

  ipcMain.handle('window:setMode', (_e, mode) => {
    if (mode === 'unfold') {
      applyWindowMode(lastNonFoldMode || 'mini');
    } else {
      applyWindowMode(mode);
    }
    return windowMode;
  });

  ipcMain.handle('window:setPowerBarOpen', (_e, open) => {
    setPowerBarState(open);
    return powerBarOpen;
  });

  ipcMain.handle('window:setModalOpen', (_e, open) => {
    isModalOpen = Boolean(open);
    if (isModalOpen) {
      powerBarOpen = false;
    }
    if (isModalOpen && windowMode !== 'expanded') {
      applyWindowMode('expanded');
    } else {
      layoutActiveView();
      broadcastState();
    }
    return isModalOpen;
  });

  ipcMain.handle('window:action', (_e, action) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (action === 'minimize') {
      mainWindow.minimize();
    } else if (action === 'maximize') {
      if (windowMode !== 'expanded') {
        applyWindowMode('expanded');
      } else if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
      } else {
        mainWindow.maximize();
      }
    } else if (action === 'close') {
      mainWindow.close();
    } else if (action === 'quit') {
      isQuitting = true;
      app.quit();
    } else if (action === 'hideToTray') {
      mainWindow.hide();
    }
  });

  ipcMain.handle('service:open', (_e, serviceKey) => {
    if (serviceKey === 'home') {
      activeTabId = null;
      if (windowMode !== 'expanded') {
        applyWindowMode('expanded');
      } else {
        layoutActiveView();
      }
      broadcastState();
      return { ok: true };
    }

    const cfg = store.getAll();
    if (!cfg.officeCode) {
      setPowerBarState(true);
      sendToast('먼저 내 교육청을 선택해 주세요!', 'warn');
      return { ok: false };
    }

    if (serviceKey === 'portal' || serviceKey === 'evpn') {
      powerBarOpen = false;
    }

    const titleMap = {
      portal: cfg.useEvpn ? '원격업무포털' : '업무포털',
      evpn: '원격업무포털(EVPN)',
      neis: '나이스',
      edufine: 'K-에듀파인',
    };
    const url = getServiceUrl(serviceKey);
    createOrFocusTab({
      id: serviceKey,
      key: serviceKey,
      title: titleMap[serviceKey] || serviceKey,
      url,
      isService: true,
    });
    return { ok: true };
  });

  ipcMain.handle('button:trigger', async (_e, buttonId, opts) => {
    await handleButtonTrigger(buttonId, opts || {});
    return { ok: true };
  });

  ipcMain.handle('tab:action', (_e, action, payload) => {
    if (action === 'switch') {
      activeTabId = payload || null;
      layoutActiveView();
      broadcastState();
      return;
    }
    if (action === 'close') {
      closeTab(payload);
      return;
    }

    const tab = tabs.get(activeTabId);
    if (!tab || tab.view.webContents.isDestroyed()) return;
    const wc = tab.view.webContents;

    if (action === 'back' && wc.canGoBack()) wc.goBack();
    if (action === 'forward' && wc.canGoForward()) wc.goForward();
    if (action === 'reload') wc.reload();
    if (action === 'openExternal') shell.openExternal(wc.getURL());
    if (action === 'navigate' && payload) {
      const formatted = /^https?:\/\//i.test(payload) ? payload : `https://${payload}`;
      wc.loadURL(formatted).catch(() => {});
    }
  });

  ipcMain.handle('menu:scanCurrent', async () => {
    const targetTab = tabs.get(activeTabId) || tabs.get('neis') || tabs.get('edufine');
    if (!targetTab) {
      sendToast('먼저 나이스 또는 K-에듀파인에 로그인한 상태에서 스캔해 주세요.', 'warn');
      return { ok: false, menus: [], service: null };
    }
    const service = targetTab.key === 'edufine' ? 'edufine' : 'neis';
    const menus = await scanMenusInView(targetTab.view.webContents);
    if (menus.length > 0) {
      store.saveDiscoveredMenus(service, menus);
      broadcastState();
      sendToast(`${menus.length}개의 메뉴를 읽어왔습니다! ☆ 버튼으로 즐겨찾기에 추가하세요.`, 'success');
    } else {
      sendToast('현재 화면에서 메뉴를 찾지 못했습니다. 로그인 후 메인 화면에서 다시 시도해 주세요.', 'info');
    }
    return { ok: true, menus, service };
  });

  ipcMain.handle('keepAlive:extendNow', async () => {
    await runKeepAliveAcrossServices(true);
    return keepAliveStatus;
  });
}

app.whenReady().then(() => {
  store = new ConfigStore(app.getPath('userData'));
  registerIpcHandlers();
  createTray();
  createMainWindow();
  startKeepAliveScheduler();
});

app.on('before-quit', () => {
  isQuitting = true;
  if (keepAliveTimer) clearInterval(keepAliveTimer);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
