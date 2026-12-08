const fs = require('fs');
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
  clipboard,
} = require('electron');

const { EDUCATION_OFFICES, getOfficeByCode } = require('../data/educationOffices');
const { COLOR_PRESETS, THEMES } = require('../data/defaults');
const { DOC_TYPES, BUILTIN_PRESETS, COMMON_PHRASES } = require('../data/docMakerDefaults');
const { ConfigStore } = require('./store');
const { buildDocxBuffer, listGeminiModels, generateAiDraft } = require('./docMakerService');
const {
  runKeepAliveCheck,
  scanMenusInView,
  navigateToMenuInView,
  launchServiceInPortalView,
  isServiceUiReady,
  fillEdufineFieldsInView,
  showNavCurtain,
  hideNavCurtain,
} = require('./webAutomation');

const PARTITION = 'persist:my-neis-remote';

let mainWindow = null;
let tray = null;
let store = null;
let isQuitting = false;

let windowMode = 'expanded'; // 'expanded' | 'mini' | 'fold'
let lastNonFoldMode = 'mini';
let isModalOpen = false;
let powerBarOpen = false;
let measuredToolbarHeight = null;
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
let keepAliveRunning = false;
let broadcastTimer = null;
let resizeLayoutTimer = null;
let navRequestSeq = 0;

// Windows 작업표시줄에 커스텀 앱 아이콘·그룹이 정확히 표시되도록 AppUserModelId 등록
if (process.platform === 'win32') {
  app.setAppUserModelId('com.custom.myneisremote');
}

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
 * 학교·나이스 리모컨 커스텀 앱/트레이 아이콘 로드 (src/assets/icon.png, icon.ico, icon-tray.png)
 */
function createAppIcon(forTray = false) {
  const assetsDir = path.join(__dirname, '..', 'assets');
  const candidates = forTray
    ? [path.join(assetsDir, 'icon-tray.png'), path.join(assetsDir, 'icon.png')]
    : [path.join(assetsDir, 'icon.ico'), path.join(assetsDir, 'icon.png')];

  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        const img = nativeImage.createFromPath(filePath);
        if (img && !img.isEmpty()) return img;
      }
    } catch {
      // ignore and fall back
    }
  }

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
  const cfg = store ? store.getAll() : { theme: 'cartoon', buttonSize: 'normal', toolbarLayout: 'single-row' };
  const isTwoRow = cfg.toolbarLayout === 'two-row';
  if (isTwoRow && typeof measuredToolbarHeight === 'number' && measuredToolbarHeight >= 40 && measuredToolbarHeight <= 240) {
    return measuredToolbarHeight;
  }
  if (cfg.theme === 'slim') return isTwoRow ? 74 : 44;
  if (cfg.buttonSize === 'compact') return isTwoRow ? 80 : 48;
  if (cfg.buttonSize === 'large') return isTwoRow ? 98 : 60;
  return isTwoRow ? 88 : 54;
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

function sendStateNow() {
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

function broadcastState(immediate = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (immediate) {
    if (broadcastTimer) {
      clearTimeout(broadcastTimer);
      broadcastTimer = null;
    }
    sendStateNow();
    return;
  }
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    sendStateNow();
  }, 40);
}

function layoutActiveView() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const bounds = mainWindow.getContentBounds();
  const topOffset = getToolbarHeight() + getPowerBarHeight() + getSubBarHeight();

  // 새 활성 탭을 먼저 표시해 탭 전환 시 흰 화면 깜빡임 제거
  if (windowMode === 'expanded' && !isModalOpen && activeTabId && tabs.has(activeTabId)) {
    const activeTab = tabs.get(activeTabId);
    activeTab.view.setBounds({
      x: 0,
      y: topOffset,
      width: Math.max(0, bounds.width),
      height: Math.max(0, bounds.height - topOffset),
    });
    activeTab.view.setVisible(true);
  }

  for (const [id, tab] of tabs.entries()) {
    const shouldShow = windowMode === 'expanded' && !isModalOpen && id === activeTabId;
    if (!shouldShow) {
      tab.view.setVisible(false);
    }
  }
}

function getServiceUrl(serviceKey) {
  const cfg = store.getAll();
  const office = getOfficeByCode(cfg.officeCode);
  if (!office) return null;

  const learned = (cfg.learnedUrls && cfg.learnedUrls[cfg.officeCode]) || {};
  if (serviceKey === 'portal') return learned.portalUrl || office.portalUrl;
  if (serviceKey === 'evpn') return learned.evpnUrl || office.evpnUrl;
  if (serviceKey === 'neis') return learned.neisUrl || office.neisUrl;
  if (serviceKey === 'edufine') return learned.edufineUrl || office.edufineUrl;
  return null;
}

// 나이스 / K-에듀파인 / 업무포털 호스트 및 타이틀 판별
function classifyServiceHost(host) {
  const h = (host || '').toLowerCase();
  if (h.endsWith('neis.go.kr')) return 'neis';
  if (/(^|\.)klef\./.test(h) || h.includes('edufine')) return 'edufine';
  if (h.endsWith('eduptl.kr')) return 'portal';
  return null;
}

function classifyServiceByUrlOrTitle(url, title) {
  try {
    const byHost = classifyServiceHost(new URL(url).hostname);
    if (byHost) return byHost;
  } catch {
    // ignore
  }
  const combined = `${url || ''} ${title || ''}`.toLowerCase();
  if (/evpn|ssl\s*vpn|axgate/.test(combined)) return 'evpn';
  if (/klef|edufine|에듀파인/.test(combined)) return 'edufine';
  if (/neis|나이스/.test(combined) && !/업무포털/.test(combined)) return 'neis';
  if (/eduptl|업무포털/.test(combined)) return 'portal';
  return null;
}

function getLiveTabUrl(tab) {
  try {
    if (tab && tab.view && !tab.view.webContents.isDestroyed()) {
      return tab.view.webContents.getURL() || tab.url || '';
    }
  } catch {
    // ignore
  }
  return (tab && tab.url) || '';
}

function getLiveTabService(tab) {
  const liveUrl = getLiveTabUrl(tab);
  try {
    const byHost = classifyServiceHost(new URL(liveUrl).hostname);
    if (byHost) return byHost;
  } catch {
    // ignore
  }
  // 호스트가 아직 about:blank 등일 때만 기존 key 참고
  if (!liveUrl || liveUrl === 'about:blank') {
    if (tab && (tab.key === 'portal' || tab.key === 'neis' || tab.key === 'edufine')) {
      return tab.key;
    }
  }
  return classifyServiceByUrlOrTitle(liveUrl, tab ? tab.title : '');
}

function findTabByService(serviceKey) {
  // 1순위: 실제 현재 URL 호스트가 정확히 해당 서비스인 탭 (eduptl.kr 탭이 나이스로 오인되는 버그 원천 차단)
  for (const tab of tabs.values()) {
    if (getLiveTabService(tab) === serviceKey) return tab;
  }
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

function wireTabEvents(tabObj) {
  const wc = tabObj.view.webContents;
  const serviceTitleMap = { portal: '업무포털', neis: '나이스', edufine: 'K-에듀파인' };

  const promoteServiceIfMatched = (navUrl, pageTitle) => {
    const urlToCheck = navUrl || getLiveTabUrl(tabObj);
    let detected = null;
    try {
      detected = classifyServiceHost(new URL(urlToCheck).hostname);
    } catch {
      detected = null;
    }
    if (!detected) {
      detected = classifyServiceByUrlOrTitle(urlToCheck, pageTitle || tabObj.title);
    }
    // portal(eduptl.kr)로 리다이렉트된 탭도 정확히 '업무포털'로 되돌림
    if (detected === 'portal' || detected === 'neis' || detected === 'edufine') {
      if (tabObj.key !== detected || tabObj.title !== serviceTitleMap[detected]) {
        tabObj.key = detected;
        tabObj.isService = true;
        tabObj.title = serviceTitleMap[detected];
      }
    }
  };

  const syncTabNavState = () => {
    if (wc.isDestroyed()) return;
    tabObj.url = wc.getURL() || tabObj.url;
    tabObj.canGoBack = wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
    tabObj.canGoForward = wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
    const curTitle = wc.getTitle();
    promoteServiceIfMatched(tabObj.url, curTitle);
    if (!tabObj.isService && curTitle) {
      tabObj.title = curTitle.slice(0, 26);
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
    promoteServiceIfMatched(navUrl, wc.getTitle());
    syncTabNavState();
  });

  wc.on('did-navigate-in-page', (_e, navUrl) => {
    maybeLearnUrlFromNavigation(navUrl);
    promoteServiceIfMatched(navUrl, wc.getTitle());
    syncTabNavState();
  });

  wc.on('page-title-updated', (_e, pageTitle) => {
    promoteServiceIfMatched(tabObj.url, pageTitle);
    if (!tabObj.isService && pageTitle) {
      tabObj.title = pageTitle.slice(0, 26);
      broadcastState();
    } else if (tabObj.isService) {
      broadcastState();
    }
  });

  wc.on('did-fail-load', (_e, errorCode, errorDesc, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // ERR_ABORTED 무시
    tabObj.isLoading = false;
    broadcastState();
    sendToast(`페이지 연결 실패 (${errorDesc}): 학교 교육망 연결 또는 주소를 확인하세요.`, 'warn');
  });

  wc.on('will-navigate', (event, navUrl) => {
    // 교육청 보안/인증서/VPN 로컬 프로토콜(magicline://, axgate:// 등)은 OS로 직접 전달
    if (navUrl && !/^(https?|about|javascript|blob|data):/i.test(navUrl)) {
      event.preventDefault();
      shell.openExternal(navUrl).catch(() => {});
    }
  });

  // 업무포털 → 나이스 / K-에듀파인 SSO POST 팝업의 인증 토큰을 100% 보존하면서 내장 탭으로 채택
  wc.setWindowOpenHandler(({ url: popupUrl, features }) => {
    if (popupUrl && !/^(https?|about|javascript|blob|data):/i.test(popupUrl)) {
      shell.openExternal(popupUrl).catch(() => {});
      return { action: 'deny' };
    }
    const feat = String(features || '');
    const widthMatch = feat.match(/width\s*=\s*(\d+)/i);
    const heightMatch = feat.match(/height\s*=\s*(\d+)/i);
    const isSmallBySize =
      (widthMatch && parseInt(widthMatch[1], 10) < 860) ||
      (heightMatch && parseInt(heightMatch[1], 10) < 620);
    const lowerUrl = (popupUrl || '').toLowerCase();
    const isAuthOrUtilityPopup = /cert|gpki|epki|sign|print|report|ozr|clip|oauth|accounts\.google|2fa|otp/i.test(lowerUrl);

    // 인증서·2차인증·출력 등 작은 팝업은 동일 세션의 독립 팝업 창으로 허용
    if (isSmallBySize || isAuthOrUtilityPopup) {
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
    }

    // 나이스·K-에듀파인·SSO POST 대상(about:blank 포함)은 POST 토큰·window.opener를 그대로 살려 내장 탭으로 채택
    return {
      action: 'allow',
      outlivesOpener: true,
      overrideBrowserWindowOptions: {
        webPreferences: {
          partition: PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
      createWindow: (options) => adoptPopupIntoTab(options, popupUrl),
    };
  });
}

function adoptPopupIntoTab(options, popupUrl) {
  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(getCleanChromeUserAgent());

  // Electron 35 WebContentsViewConstructorOptions: options.webContents가 있으면 명시적으로 채택해 SSO POST/opener 보존
  const viewOptions = (options && options.webContents)
    ? { webContents: options.webContents }
    : (options || {
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
  const view = new WebContentsView(viewOptions);

  const wc = view.webContents;
  wc.setUserAgent(getCleanChromeUserAgent());

  const detected = classifyServiceByUrlOrTitle(popupUrl, '');
  const serviceTitleMap = { portal: '업무포털', neis: '나이스', edufine: 'K-에듀파인' };

  // 기존에 동일 서비스 탭이 열려 있더라도, 같은 서비스 안에서 열린 하위 팝업(예: K-에듀파인 → 학교회계)은 새 탭으로 공존 허용
  if (detected === 'neis' || detected === 'edufine') {
    if (popupUrl && /^https?:\/\//i.test(popupUrl)) {
      maybeLearnUrlFromNavigation(popupUrl);
    }
  }

  const tabId = (detected && !tabs.has(detected)) ? detected : `popup-${Date.now()}`;
  const tabObj = {
    id: tabId,
    key: detected || 'web',
    title: (detected && serviceTitleMap[detected]) || '새 화면',
    url: popupUrl || 'about:blank',
    isService: detected === 'neis' || detected === 'edufine',
    view,
    canGoBack: false,
    canGoForward: false,
    isLoading: true,
  };

  tabs.set(tabId, tabObj);
  mainWindow.contentView.addChildView(view);
  wireTabEvents(tabObj);

  activeTabId = tabId;
  if (windowMode !== 'expanded') {
    applyWindowMode('expanded');
  } else {
    layoutActiveView();
  }
  broadcastState();
  return wc;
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
  wireTabEvents(tabObj);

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

function createOrFocusToolTab({ id, title, htmlPath, preloadPath }) {
  if (tabs.has(id)) {
    const existing = tabs.get(id);
    activeTabId = id;
    if (windowMode !== 'expanded') {
      applyWindowMode('expanded');
    } else {
      layoutActiveView();
    }
    broadcastState(true);
    return existing;
  }

  const view = new WebContentsView({
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const wc = view.webContents;
  const tabObj = {
    id,
    key: 'tool',
    title: title || '내장 도구',
    url: `tool://${id}`,
    isService: false,
    isTool: true,
    view,
    canGoBack: false,
    canGoForward: false,
    isLoading: true,
  };

  tabs.set(id, tabObj);
  mainWindow.contentView.addChildView(view);

  wc.on('did-finish-load', () => {
    tabObj.isLoading = false;
    broadcastState();
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (url && /^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  activeTabId = id;
  wc.loadFile(htmlPath).catch(() => {});

  if (windowMode !== 'expanded') {
    applyWindowMode('expanded');
  } else {
    layoutActiveView();
  }
  broadcastState(true);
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
  if (keepAliveRunning) return;
  const cfg = store.getAll();
  keepAliveStatus.enabled = Boolean(cfg.keepAlive && cfg.keepAlive.enabled);
  if (!keepAliveStatus.enabled && !manualTrigger) return;

  const serviceTabs = Array.from(tabs.values()).filter(
    (t) => !t.isLoading && (t.isService || t.key === 'portal' || t.key === 'neis' || t.key === 'edufine'),
  );
  if (serviceTabs.length === 0) {
    if (manualTrigger) {
      sendToast('먼저 업무포털·나이스·K-에듀파인을 열어 주세요.', 'info');
    }
    return;
  }

  keepAliveRunning = true;
  try {
    const fallbackMs = Math.max(5, Number(cfg.keepAlive.fallbackIntervalMinutes) || 20) * 60 * 1000;
    const now = Date.now();
    const forceFallback = manualTrigger || (now - keepAliveStatus.lastFallbackAt >= fallbackMs);

    let anyExtended = false;
    let bestRemaining = null;
    let sawAnyTimer = false;
    let reason = '';

    for (const tab of serviceTabs) {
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
      sendToast('현재 화면에서 연장할 버튼이나 확인창이 아직 없습니다. (정상 유지 중)', 'info');
    }
    broadcastState();
  } finally {
    keepAliveRunning = false;
  }
}

function startKeepAliveScheduler() {
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  keepAliveTimer = setInterval(() => {
    runKeepAliveAcrossServices(false);
  }, 60 * 1000);
}

function createTray() {
  const icon = createAppIcon(true);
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
    icon: createAppIcon(false),
    show: !process.argv.includes('--smoke-test'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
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
    // 드래그 리사이즈 중 불필요한 IPC broadcastState 제거 → 프리징 방지
    if (resizeLayoutTimer) clearTimeout(resizeLayoutTimer);
    resizeLayoutTimer = setTimeout(() => {
      resizeLayoutTimer = null;
      layoutActiveView();
    }, 16);
  });
  mainWindow.on('maximize', () => {
    layoutActiveView();
    broadcastState(true);
  });
  mainWindow.on('unmaximize', () => {
    layoutActiveView();
    broadcastState(true);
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
    if (btn.toolId === 'doc-maker') {
      createOrFocusToolTab({
        id: 'tool-doc-maker',
        title: '📝 공문/품의 메이커',
        htmlPath: path.join(__dirname, '..', 'renderer', 'tools', 'doc-maker.html'),
        preloadPath: path.join(__dirname, '..', 'preload', 'docMakerPreload.js'),
      });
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
    createOrFocusTab({ id: 'portal', key: 'portal', title: '업무포털', url, isService: true });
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

    const mySeq = ++navRequestSeq;
    const isCancelled = () => mySeq !== navRequestSeq;

    const buildNavTitle = () => {
      const firstStep = Array.isArray(btn.menuPath) && btn.menuPath[0] ? String(btn.menuPath[0]).trim() : '';
      if (serviceKey === 'edufine') {
        if (firstStep === '학교회계') return `학교회계 · ${btn.label}(으)로 이동 중입니다…`;
        return `업무관리 · ${btn.label}(으)로 이동 중입니다…`;
      }
      return `${serviceTitle} · ${btn.label}(으)로 이동 중입니다…`;
    };

    const runNavOnTab = async (targetTab, navOpts = {}) => {
      if (isCancelled() || !targetTab || targetTab.view.webContents.isDestroyed()) return;
      const getCurrentWc = () => {
        // 같은 서비스에서 열린 새 탭(예: 에듀파인 하위 팝업)만 따라가고, 내장 도구 탭(공문 메이커 등)이나 다른 서비스 탭은 절대 오인하지 않음
        const active = activeTabId ? tabs.get(activeTabId) : null;
        if (active && !active.isTool && !active.view.webContents.isDestroyed() && getLiveTabService(active) === serviceKey) {
          return active.view.webContents;
        }
        if (targetTab && !targetTab.view.webContents.isDestroyed()) return targetTab.view.webContents;
        return null;
      };

      const startWc = getCurrentWc();
      const subtitle = Array.isArray(btn.menuPath) && btn.menuPath.length > 0 ? btn.menuPath.join(' › ') : '';
      const navTitle = buildNavTitle();
      sendToast(navTitle, 'info');
      // 안내 오버레이는 비동기 병렬 표시해 탐색 시작 지연(0ms) 제거
      showNavCurtain(startWc, { title: navTitle, subtitle }).catch(() => {});

      let res = null;
      try {
        res = await navigateToMenuInView(getCurrentWc, {
          menuId: btn.menuId,
          menuPath: btn.menuPath,
          keywords: btn.keywords,
          label: btn.label,
          autoClickSearch: Boolean(btn.autoClickSearch),
          isFreshLaunch: Boolean(navOpts.isFreshLaunch),
          isCancelled,
        });
      } finally {
        const endWc = getCurrentWc();
        // 새 버튼 클릭으로 취소된 경우에는 새 요청의 오버레이를 유지하고, 완료/종료 시에만 즉시 페이드아웃
        if (!isCancelled()) {
          hideNavCurtain(startWc).catch(() => {});
          if (endWc && endWc !== startWc) hideNavCurtain(endWc).catch(() => {});
        }
      }

      if (!res || res.status === 'cancelled' || isCancelled()) return;
      if (res.matched) {
        sendToast(`[${serviceTitle}] "${res.matchedText || btn.label}" 메뉴를 열었습니다.`, 'success');
      } else if (res.status === 'searched') {
        sendToast(`[${serviceTitle}] 메뉴 검색창에 '${res.keyword}'을(를) 입력했습니다.`, 'info');
      } else if (res.status === 'login_required') {
        sendToast(`[${serviceTitle}] 먼저 업무포털에 로그인한 뒤 '${btn.label}' 버튼을 눌러 주세요.`, 'warn');
      } else if (res.status === 'partial_stop') {
        sendToast(
          `[${serviceTitle}] '${(res.clickedSteps || []).join(' > ')}'까지 열었지만 '${res.stoppedAt}' 항목을 찾지 못했습니다.`,
          'info',
        );
      } else if (res.status === 'first_not_found') {
        sendToast(
          `[${serviceTitle}] 첫 단계 '${res.stoppedAt}' 메뉴를 화면에서 찾지 못했습니다.`,
          'warn',
        );
      } else {
        sendToast(
          `[${serviceTitle}] '${btn.label}' 메뉴가 현재 화면에 없습니다. ≡ 편집에서 경로나 키워드를 확인해 보세요.`,
          'info',
        );
      }
    };

    // SSO 리다이렉트(login.do / sso 등)와 넥사크로·eXBuilder6 초기 부팅이 끝나 실제 메뉴가 뜰 때까지 대기
    const waitForServiceUiReady = async (tab, maxWaitMs = 15000) => {
      const t0 = Date.now();
      let comboSeenAt = 0;
      let loginPageSeenAt = 0;
      let lastCurtainUrl = '';
      const navTitle = buildNavTitle();
      const subtitle = Array.isArray(btn.menuPath) && btn.menuPath.length > 0 ? btn.menuPath.join(' › ') : '';

      while (Date.now() - t0 < maxWaitMs) {
        if (isCancelled()) return { ready: false, cancelled: true };
        const liveSvcTab = findTabByService(serviceKey);
        if (liveSvcTab && (!tab || tab.view.webContents.isDestroyed() || getLiveTabService(tab) !== serviceKey)) {
          tab = liveSvcTab;
        }
        if (!tab || tab.view.webContents.isDestroyed()) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }

        const curUrl = getLiveTabUrl(tab);
        const curSvc = getLiveTabService(tab);
        const isRedirectLike = !curUrl || curUrl === 'about:blank'
          || (curSvc !== serviceKey)
          || (/sso|redirect|authcheck/i.test(curUrl) && !/main\.(do|jsp)/i.test(curUrl));

        if (!isRedirectLike) {
          if (!tab.isLoading && curUrl !== lastCurtainUrl) {
            lastCurtainUrl = curUrl;
            showNavCurtain(tab.view.webContents, { title: navTitle, subtitle }).catch(() => {});
          }
          const probe = await isServiceUiReady(tab.view.webContents, serviceKey);
          if (isCancelled()) return { ready: false, cancelled: true };
          if (probe && probe.ready) {
            await new Promise((r) => setTimeout(r, tab.isLoading ? 120 : 60));
            return { ready: true, tab };
          }
          if (probe && probe.comboMounted) {
            if (!comboSeenAt) comboSeenAt = Date.now();
            if (Date.now() - comboSeenAt >= 300) {
              return { ready: true, tab };
            }
          }
          if (!tab.isLoading && probe && probe.loginPage && /login/i.test(curUrl)) {
            if (!loginPageSeenAt) loginPageSeenAt = Date.now();
            // 자동 SSO 리다이렉트가 아닌 실제 로그인 입력창에 3.5초 이상 머물면 조기 종료
            if (Date.now() - loginPageSeenAt >= 3500) {
              return { ready: false, loginPage: true, tab };
            }
          } else {
            loginPageSeenAt = 0;
          }
        }
        await new Promise((r) => setTimeout(r, 90));
      }
      return { ready: false, timeout: true, tab };
    };

    // 1) 이미 열려 있고 실제 호스트가 해당 서비스(neis.go.kr / klef.*)인 탭이 있으면 지연 없이 즉시 전환 후 메뉴 이동
    const targetTab = findTabByService(serviceKey);
    if (targetTab) {
      activeTabId = targetTab.id;
      if (windowMode !== 'expanded') applyWindowMode('expanded');
      else layoutActiveView();
      broadcastState(true);

      if (!targetTab.isLoading) {
        await runNavOnTab(targetTab);
      } else {
        await waitForServiceUiReady(targetTab, 12000);
        if (!isCancelled()) await runNavOnTab(targetTab, { isFreshLaunch: true });
      }
      return;
    }

    // 2) 업무포털(*.eduptl.kr) 탭이 열려 있으면 업무포털 안의 [나이스] / [K-에듀파인] SSO 버튼을 눌러 실행!
    const portalTab = findTabByService('portal');
    if (portalTab && !portalTab.view.webContents.isDestroyed()) {
      activeTabId = portalTab.id;
      if (windowMode !== 'expanded') applyWindowMode('expanded');
      else layoutActiveView();
      broadcastState(true);

      const prevTabIds = new Set(tabs.keys());
      const launched = await launchServiceInPortalView(portalTab.view.webContents, serviceKey);
      if (isCancelled()) return;

      if (launched && launched.matched) {
        sendToast(`업무포털에서 [${launched.matchedText || serviceTitle}]을(를) 여는 중…`, 'info');
        // 새 SSO 팝업 탭이 채택되고 리다이렉트·넥사크로/나이스 메뉴 부팅이 끝날 때까지 대기 후 1클릭 자동 이동
        const start = Date.now();
        const waitForSsoTab = async () => {
          let adoptedTab = null;
          while (Date.now() - start < 10000) {
            if (isCancelled()) return;
            adoptedTab = findTabByService(serviceKey)
              || Array.from(tabs.values()).find((t) => !prevTabIds.has(t.id));
            if (adoptedTab) break;
            await new Promise((r) => setTimeout(r, 140));
          }
          if (isCancelled()) return;

          if (adoptedTab) {
            const uiState = await waitForServiceUiReady(adoptedTab, 16000);
            if (isCancelled()) return;
            const finalTab = (uiState && uiState.tab) || adoptedTab;
            if (uiState.loginPage) {
              await hideNavCurtain(finalTab.view.webContents);
              sendToast(`[${serviceTitle}] 로그인이 필요합니다. 로그인 후 '${btn.label}' 버튼을 눌러 주세요.`, 'warn');
              return;
            }
            await runNavOnTab(finalTab, { isFreshLaunch: true });
            return;
          }

          // SSO 팝업이 뜨지 않았다면 동일 로그인 세션 쿠키로 직접 서비스 탭 열기
          const fallbackDirect = createOrFocusTab({
            id: `${serviceKey}-${Date.now()}`,
            key: serviceKey,
            title: serviceTitle,
            url,
            isService: true,
          });
          await waitForServiceUiReady(fallbackDirect, 15000);
          if (!isCancelled()) await runNavOnTab(fallbackDirect, { isFreshLaunch: true });
        };
        waitForSsoTab();
        return;
      }

      if (launched && launched.loginLike) {
        sendToast(`먼저 업무포털에 로그인해 주세요! 로그인 후 '${btn.label}' 버튼을 누르면 바로 이동합니다.`, 'warn');
        return;
      }
    }

    // 3) 업무포털 자체가 아직 안 열려 있으면 암호 중복 입력을 막기 위해 업무포털부터 열기
    if (!portalTab) {
      const portalUrl = getServiceUrl('portal');
      createOrFocusTab({
        id: 'portal',
        key: 'portal',
        title: cfg.useEvpn ? '원격업무포털' : '업무포털',
        url: portalUrl,
        isService: true,
      });
      sendToast(`암호 재입력을 막기 위해 업무포털을 먼저 열었습니다. 로그인 후 '${btn.label}'을 다시 눌러 주세요.`, 'info');
      return;
    }

    // 4) 업무포털에서 SSO 버튼을 못 찾았을 때는 동일 세션 쿠키로 직접 서비스 탭 열기
    const directTab = createOrFocusTab({
      id: `${serviceKey}-${Date.now()}`,
      key: serviceKey,
      title: serviceTitle,
      url,
      isService: true,
    });
    waitForServiceUiReady(directTab, 15000).then(() => {
      if (!isCancelled()) runNavOnTab(directTab, { isFreshLaunch: true });
    });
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
    const prevLayout = store.getAll().toolbarLayout;
    const updated = store.update(patch);

    if (prevLayout !== updated.toolbarLayout) {
      measuredToolbarHeight = null;
    }
    keepAliveStatus.enabled = Boolean(updated.keepAlive && updated.keepAlive.enabled);

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (windowMode === 'mini' || windowMode === 'fold') {
        mainWindow.setAlwaysOnTop(Boolean(updated.alwaysOnTop), 'screen-saver');
      }
      if (windowMode === 'mini' && (prevTheme !== updated.theme || prevSize !== updated.buttonSize || prevLayout !== updated.toolbarLayout)) {
        applyWindowMode('mini');
      } else {
        layoutActiveView();
      }
    }
    broadcastState(true);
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

  ipcMain.on('layout:toolbarHeight', (_e, height) => {
    const cfg = store.getAll();
    if (cfg.toolbarLayout !== 'two-row') return;
    const h = Math.round(Number(height) || 0);
    if (h < 40 || h > 240 || h === measuredToolbarHeight) return;
    measuredToolbarHeight = h;
    if (windowMode === 'mini' && mainWindow && !mainWindow.isDestroyed()) {
      const primary = screen.getPrimaryDisplay().workArea;
      const cur = mainWindow.getBounds();
      const targetH = measuredToolbarHeight + getPowerBarHeight();
      mainWindow.setMinimumSize(460, targetH);
      mainWindow.setMaximumSize(primary.width, targetH);
      mainWindow.setBounds({ x: cur.x, y: cur.y, width: cur.width, height: targetH }, false);
    } else {
      layoutActiveView();
    }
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

    if (serviceKey === 'evpn') {
      const evpnUrl = getServiceUrl('evpn');
      if (evpnUrl) {
        shell.openExternal(evpnUrl);
        sendToast('기본 브라우저에서 EVPN을 열었습니다. VPN 연결 완료 후 [업무포털 로그인]을 눌러 주세요!', 'info');
      }
      return { ok: true };
    }

    if (serviceKey === 'portal') {
      powerBarOpen = false;
    }

    const titleMap = {
      portal: '업무포털',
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

  // ==================== 내장 도구: 📝 공문/품의 메이커 IPC ====================
  ipcMain.handle('docMaker:init', () => ({
    state: store.getDocMakerState(),
    docTypes: DOC_TYPES,
    presets: BUILTIN_PRESETS,
    commonPhrases: COMMON_PHRASES,
  }));

  ipcMain.handle('docMaker:save', (_e, patch) => {
    const next = store.updateDocMakerState(patch || {});
    return { ok: true, state: next };
  });

  ipcMain.handle('docMaker:copyRich', (_e, payload = {}) => {
    const text = String(payload.text || '');
    const html = String(payload.html || '');
    if (html) {
      clipboard.write({ text, html });
    } else {
      clipboard.writeText(text);
    }
    return { ok: true };
  });

  ipcMain.handle('docMaker:exportDocx', async (_e, payload = {}) => {
    const safeName = String(payload.title || '공문서')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || '공문서';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Word / 한글(.docx) 문서로 저장',
      defaultPath: `${safeName}.docx`,
      filters: [{ name: 'Word / 한글 호환 문서 (*.docx)', extensions: ['docx'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      const buf = buildDocxBuffer(payload);
      fs.writeFileSync(filePath, buf);
      sendToast(`문서를 저장했습니다: ${path.basename(filePath)}`, 'success');
      return { ok: true, filePath };
    } catch (err) {
      sendToast(`문서 저장 실패: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('docMaker:listModels', async (_e, payload = {}) => {
    const curState = store.getDocMakerState();
    const apiKey = payload.apiKey !== undefined ? payload.apiKey : curState.geminiApiKey;
    return listGeminiModels(apiKey, { forceRefresh: Boolean(payload.forceRefresh) });
  });

  ipcMain.handle('docMaker:ai', async (_e, req = {}) => {
    const curState = store.getDocMakerState();
    const apiKey = req.apiKey !== undefined ? req.apiKey : curState.geminiApiKey;
    const model = req.model || curState.geminiModel || 'auto';
    return generateAiDraft({
      apiKey,
      model,
      docType: req.docType,
      prompt: req.prompt,
      profile: req.profile || curState.profile,
      currentData: req.currentData || {},
      mode: req.mode || 'draft',
    });
  });

  ipcMain.handle('docMaker:openInEdufine', async (_e, payload = {}) => {
    const target = payload.target === 'pumui' ? 'pumui' : 'draft';
    const title = String(payload.title || '').trim();
    const bodyText = String(payload.bodyText || '');
    const htmlText = String(payload.htmlText || '');

    // 먼저 클립보드에 복사 (웹한글기안기·넥사크로 어디서든 Ctrl+V 즉시 가능)
    if (htmlText) {
      clipboard.write({ text: bodyText, html: htmlText });
    } else {
      clipboard.writeText(bodyText);
    }

    const btnId = target === 'pumui' ? 'btn-edu-pumui' : 'btn-edu-draft';
    await handleButtonTrigger(btnId, {});

    // K-에듀파인 화면이 열려 있으면 입력칸(제목·개요/본문) 자동 채우기 1회 시도
    setTimeout(async () => {
      try {
        const eduTab = findTabByService('edufine') || tabs.get(activeTabId);
        if (!eduTab || eduTab.view.webContents.isDestroyed()) return;
        const filled = await fillEdufineFieldsInView(eduTab.view.webContents, {
          target,
          title,
          bodyText,
        });
        if (filled.filledTitle && filled.filledBody) {
          sendToast('K-에듀파인 제목·내용을 자동 채웠습니다! (클립보드 복사 완료)', 'success');
        } else if (filled.filledTitle) {
          sendToast('K-에듀파인 제목을 자동 채웠습니다! 본문은 Ctrl+V로 바로 붙여넣으세요.', 'success');
        } else if (filled.filledBody) {
          sendToast('K-에듀파인 내용을 자동 채웠습니다! (클립보드 복사 완료)', 'success');
        } else {
          sendToast('클립보드에 복사했습니다! K-에듀파인 편집창에서 Ctrl+V로 바로 붙여넣으세요.', 'info');
        }
      } catch {
        // ignore
      }
    }, 1100);

    return { ok: true };
  });
}

// 교육청 로컬 보안/인증서 에이전트(127.0.0.1 / localhost) 자체 서명 인증서만 안전하게 허용
app.on('certificate-error', (event, _webContents, url, _error, _certificate, callback) => {
  try {
    const host = new URL(url).hostname;
    if (host === '127.0.0.1' || host === 'localhost') {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch {
    // ignore
  }
  callback(false);
});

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
