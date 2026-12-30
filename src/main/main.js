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
let DOC_TYPES; let BUILTIN_PRESETS; let COMMON_PHRASES; let EDUFINE_STANDARD_FORMS;
let NOTICE_TYPES; let PAPER_STYLES; let SLIP_MODES; let SEASONAL_GREETINGS; let NOTICE_PRESETS;
let NEIS_MODES; let QUICK_COMMON_PHRASES; let SAMPLE_STUDENTS; let autoFixNeisTypos; let runCrossAuditDatasets;
const { ConfigStore } = require('./store');
let buildDocxBuffer; let listProviderModels; let listGeminiModels; let generateAiDraft;
let buildNoticeDocxBuffer; let buildEdufineNoticeDraftText; let generateNoticeAiDraft;
let fileToDataUrl; let importSchoolTemplateFile; let importSchoolImageFile; let fillAttachedTemplateBuffer;
let importStudentsFromFile; let buildCsvBuffer; let buildAuditReportCsvBuffer; let generateNeisEntryAi;
let readNeisRosterFromView; let fillSingleNeisStudentInView; let readNeisActivityDatesFromView;
let selectNeisActivityDateInView; let clickNeisSubTabInView; let probeNeisCurrentScreenInView;
let clickNeisSearchButtonInView; let checkAndDismissNeisAlertInView;
let readNeisFilterGroupsInView; let selectNeisFilterGroupInView;
let listWxsWindowHwnds; let autoFillWxsDraft;
let runKeepAliveCheck; let scanMenusInView; let navigateToMenuInView; let launchServiceInPortalView;
let isServiceUiReady; let selectEdufineFormInView; let waitForEdufineEditorReady; let fillEdufineFieldsInView;
let probePumuiGridStateInView; let fillPumuiItemsInView; let fillPumuiDatesInView; let autoSelectPumuiBudgetInView;
let showNavCurtain; let hideNavCurtain;
let checkLatestGithubRelease; let downloadFileWithProgress;

const HOT_RELOADABLE_MODULES = [
  '../data/docMakerDefaults',
  '../data/noticeMakerDefaults',
  '../data/neisAutoDefaults',
  './aiClient',
  './docMakerService',
  './noticeMakerService',
  './noticeTemplateService',
  './neisAutoService',
  './neisAutoWebEngine',
  './wxsBridge',
  './webAutomation',
  './updateChecker',
];

function loadBackendModules({ clearCache = false } = {}) {
  if (clearCache) {
    for (const rel of HOT_RELOADABLE_MODULES) {
      try {
        const resolved = require.resolve(rel);
        delete require.cache[resolved];
      } catch {
        // ignore
      }
    }
  }
  ({ DOC_TYPES, BUILTIN_PRESETS, COMMON_PHRASES, EDUFINE_STANDARD_FORMS } = require('../data/docMakerDefaults'));
  ({ NOTICE_TYPES, PAPER_STYLES, SLIP_MODES, SEASONAL_GREETINGS, NOTICE_PRESETS } = require('../data/noticeMakerDefaults'));
  ({ NEIS_MODES, QUICK_COMMON_PHRASES, SAMPLE_STUDENTS, autoFixNeisTypos, runCrossAuditDatasets } = require('../data/neisAutoDefaults'));
  ({ buildDocxBuffer, listProviderModels, listGeminiModels, generateAiDraft } = require('./docMakerService'));
  ({ buildNoticeDocxBuffer, buildEdufineNoticeDraftText, generateNoticeAiDraft } = require('./noticeMakerService'));
  ({ fileToDataUrl, importSchoolTemplateFile, importSchoolImageFile, fillAttachedTemplateBuffer } = require('./noticeTemplateService'));
  ({ importStudentsFromFile, buildCsvBuffer, buildAuditReportCsvBuffer, generateNeisEntryAi } = require('./neisAutoService'));
  ({
    readNeisRosterFromView,
    fillSingleNeisStudentInView,
    readNeisActivityDatesFromView,
    selectNeisActivityDateInView,
    clickNeisSubTabInView,
    probeNeisCurrentScreenInView,
    clickNeisSearchButtonInView,
    checkAndDismissNeisAlertInView,
    readNeisFilterGroupsInView,
    selectNeisFilterGroupInView,
  } = require('./neisAutoWebEngine'));
  ({ listWxsWindowHwnds, autoFillWxsDraft } = require('./wxsBridge'));
  ({
    runKeepAliveCheck,
    scanMenusInView,
    navigateToMenuInView,
    launchServiceInPortalView,
    isServiceUiReady,
    selectEdufineFormInView,
    waitForEdufineEditorReady,
    fillEdufineFieldsInView,
    probePumuiGridStateInView,
    fillPumuiItemsInView,
    fillPumuiDatesInView,
    autoSelectPumuiBudgetInView,
    showNavCurtain,
    hideNavCurtain,
  } = require('./webAutomation'));
  ({ checkLatestGithubRelease, downloadFileWithProgress } = require('./updateChecker'));
}

loadBackendModules({ clearCache: false });

const PARTITION = 'persist:my-neis-remote';

let mainWindow = null;
let tray = null;
let store = null;
let isQuitting = false;

let windowMode = 'expanded'; // 'expanded' | 'mini' | 'fold'
let lastNonFoldMode = 'mini';
let isModalOpen = false;
let powerBarOpen = false;
let downloadBarOpen = false;
let measuredToolbarHeight = null;
let activeTabId = null; // null = 온보딩/홈 화면
const tabs = new Map(); // tabId -> { id, key, title, url, isService, view, canGoBack, canGoForward, isLoading }
const recentDownloads = []; // 최근 다운로드 목록 (최대 20건, 최신순)
const hookedDownloadSessions = new WeakSet();

// 외부 웹 AI(Gemini·ChatGPT·Claude) 임베디드 패널 (도구 화면 오른쪽에 네이티브 뷰를 겹쳐 표시)
const { createExternalAiPanel } = require('./externalAiPanel');
const externalAiPanel = createExternalAiPanel({
  getMainWindow: () => mainWindow,
  getTab: (id) => tabs.get(id),
  canShow: (ownerId) => windowMode === 'expanded' && !isModalOpen && activeTabId === ownerId,
});

// 내장 실시간 PDF 인쇄 미리보기 (Windows 11 기본 인쇄창 미리보기 미지원 대체)
const { createPrintPreviewManager } = require('./printPreview');
const printPreview = createPrintPreviewManager({
  getMainWindow: () => mainWindow,
  getAppIcon: () => createAppIcon(false),
  onPdfSaved: (filePath) => recordCompletedDownload(filePath),
  sendToast: (msg, type) => sendToast(msg, type),
});

const keepAliveStatus = {
  enabled: true,
  lastCheckAt: null,
  lastExtendedAt: null,
  lastReason: '',
  remainingSeconds: null,
  secondAuthSeconds: null,
  syncedAt: 0,
  extendCount: 0,
  lastFallbackAt: Date.now(),
  lastAutoExtendAttemptAt: 0,
  last2faExtendAttemptAt: 0,
};

const updateInfo = {
  hasUpdate: false,
  currentVersion: '',
  latestVersion: '',
  releaseName: '',
  releaseNotes: '',
  releaseUrl: '',
  downloadUrl: '',
  assetName: '',
  assetSize: 0,
  downloading: false,
  downloadPercent: 0,
  downloadedPath: '',
  lastCheckedAt: null,
};

let keepAliveTimer = null;
let updateCheckTimer = null;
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
function resolveUnpackedAssetPath(relFile) {
  const normalPath = path.join(__dirname, '..', 'assets', relFile);
  const unpackedPath = normalPath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
  if (unpackedPath !== normalPath && fs.existsSync(unpackedPath)) return unpackedPath;
  if (fs.existsSync(normalPath)) return normalPath;
  return '';
}

function createAppIcon(forTray = false) {
  // Windows에서는 ASAR 내부 .ico를 BrowserWindow/Tray에 직접 넘기면 기본 Electron 아이콘으로 떨어질 수 있어
  // unpacked 파일 경로와 PNG 버퍼 로드를 우선 사용
  const names = forTray
    ? ['icon-tray.png', 'icon.png', 'icon.ico']
    : ['icon.png', 'icon.ico'];

  for (const name of names) {
    const filePath = resolveUnpackedAssetPath(name);
    if (!filePath) continue;
    try {
      const img = name.endsWith('.png')
        ? nativeImage.createFromBuffer(fs.readFileSync(filePath))
        : nativeImage.createFromPath(filePath);
      if (img && !img.isEmpty()) return img;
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

function getDownloadBarHeight() {
  return (downloadBarOpen && !isModalOpen && windowMode === 'expanded' && recentDownloads.length > 0) ? 44 : 0;
}

function getUniqueDownloadPath(downloadsDir, rawFilename) {
  const cleaned = String(rawFilename || 'downloaded_file')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .trim() || 'downloaded_file';
  const ext = path.extname(cleaned);
  const base = ext ? cleaned.slice(0, -ext.length) : cleaned;
  let candidate = path.join(downloadsDir, cleaned);
  let idx = 1;
  while (fs.existsSync(candidate) && idx < 200) {
    candidate = path.join(downloadsDir, `${base} (${idx})${ext}`);
    idx++;
  }
  return candidate;
}

function recordCompletedDownload(filePath) {
  if (!filePath) return;
  let size = 0;
  try {
    size = fs.statSync(filePath).size || 0;
  } catch {
    // ignore
  }
  const entry = {
    id: `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    fileName: path.basename(filePath),
    filePath,
    receivedBytes: size,
    totalBytes: size,
    percent: 100,
    state: 'completed',
    startedAt: Date.now(),
    completedAt: Date.now(),
  };
  recentDownloads.unshift(entry);
  if (recentDownloads.length > 20) recentDownloads.length = 20;
  downloadBarOpen = true;
  layoutActiveView();
  broadcastState(true);
}

function attachDownloadListenerToSession(ses) {
  if (!ses || hookedDownloadSessions.has(ses)) return;
  hookedDownloadSessions.add(ses);

  ses.on('will-download', (_event, item) => {
    const downloadsDir = app.getPath('downloads');
    const rawName = item.getFilename() || 'downloaded_file';
    const savePath = getUniqueDownloadPath(downloadsDir, rawName);
    item.setSavePath(savePath);

    const entry = {
      id: `dl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fileName: path.basename(savePath),
      filePath: savePath,
      receivedBytes: 0,
      totalBytes: Number(item.getTotalBytes()) || 0,
      percent: 0,
      state: 'progressing',
      startedAt: Date.now(),
      completedAt: null,
    };
    recentDownloads.unshift(entry);
    if (recentDownloads.length > 20) recentDownloads.length = 20;
    downloadBarOpen = true;
    layoutActiveView();
    broadcastState(true);

    let lastBroadcast = 0;
    item.on('updated', (_e, state) => {
      entry.receivedBytes = Number(item.getReceivedBytes()) || 0;
      entry.totalBytes = Number(item.getTotalBytes()) || entry.totalBytes;
      entry.percent = entry.totalBytes > 0
        ? Math.min(100, Math.round((entry.receivedBytes / entry.totalBytes) * 100))
        : 0;
      entry.state = state === 'interrupted' ? 'failed' : 'progressing';
      const now = Date.now();
      if (now - lastBroadcast >= 150) {
        lastBroadcast = now;
        broadcastState(true);
      }
    });

    item.once('done', (_e, state) => {
      entry.receivedBytes = Number(item.getReceivedBytes()) || entry.receivedBytes;
      entry.totalBytes = Number(item.getTotalBytes()) || entry.receivedBytes;
      entry.completedAt = Date.now();
      if (state === 'completed') {
        entry.state = 'completed';
        entry.percent = 100;
        downloadBarOpen = true;
        layoutActiveView();
        broadcastState(true);
        sendToast(`📥 다운로드 완료: ${entry.fileName} (상단 바에서 파일/폴더 열기)`, 'success');
      } else {
        entry.state = state === 'cancelled' ? 'cancelled' : 'failed';
        broadcastState(true);
        if (state !== 'cancelled') {
          sendToast(`다운로드 실패: ${entry.fileName}`, 'warn');
        }
      }
    });
  });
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
    downloadBarOpen,
    downloads: recentDownloads,
    activeTabId,
    tabs: getSerializedTabs(),
    keepAliveStatus,
    updateInfo,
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
  const topOffset = getToolbarHeight() + getPowerBarHeight() + getSubBarHeight() + getDownloadBarHeight();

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
  externalAiPanel.reposition();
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
  if (url && /^(?:file|tool):/i.test(String(url))) return null;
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
  if (!tab || tab.isTool || tab.key === 'tool') return null;
  const liveUrl = getLiveTabUrl(tab);
  if (liveUrl && /^(?:file|tool):/i.test(liveUrl)) return null;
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
  // 1순위: 실제 현재 URL 호스트가 정확히 해당 서비스인 탭 (내장 도구 탭 및 eduptl.kr 오인 원천 차단)
  for (const tab of tabs.values()) {
    if (tab.isTool || tab.key === 'tool') continue;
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
          backgroundThrottling: false,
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
  try { wc.setBackgroundThrottling(false); } catch {}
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
      backgroundThrottling: false,
    },
  });

  const wc = view.webContents;
  try { wc.setBackgroundThrottling(false); } catch {}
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
  externalAiPanel.onTabClosed(tabId);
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
    if (b.width < 600 || b.height < 400) return;
    wb.expanded = { x: b.x, y: b.y, width: b.width, height: b.height };
  } else if (windowMode === 'mini') {
    if (b.width < 420) return;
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
    // 접기 모드(220×34 잠금)에서 펼칠 때 Win32 제약 충돌 방지를 위해 resizable·maxSize를 먼저 해제!
    mainWindow.setResizable(true);
    mainWindow.setMaximumSize(10000, 10000);
    mainWindow.setMinimumSize(820, 520);
    mainWindow.setAlwaysOnTop(false);

    const saved = (cfg.windowBounds && cfg.windowBounds.expanded) || {};
    const width = Math.max(820, Math.min(saved.width || 1320, primary.width));
    const height = Math.max(520, Math.min(saved.height || 860, primary.height));
    const x = typeof saved.x === 'number'
      ? Math.max(primary.x, Math.min(saved.x, primary.x + primary.width - width))
      : Math.round(primary.x + (primary.width - width) / 2);
    const y = typeof saved.y === 'number'
      ? Math.max(primary.y, Math.min(saved.y, primary.y + primary.height - height))
      : Math.round(primary.y + (primary.height - height) / 2);
    mainWindow.setBounds({ x, y, width, height }, false);
  } else if (nextMode === 'mini') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    const h = getToolbarHeight() + getPowerBarHeight();
    const saved = (cfg.windowBounds && cfg.windowBounds.mini) || {};
    const width = Math.max(600, Math.min(saved.width || 1200, primary.width - 24));
    const x = typeof saved.x === 'number'
      ? Math.max(primary.x, Math.min(saved.x, primary.x + primary.width - width))
      : Math.round(primary.x + (primary.width - width) / 2);
    const y = typeof saved.y === 'number'
      ? Math.max(primary.y, Math.min(saved.y, primary.y + primary.height - h))
      : primary.y + 8;

    mainWindow.setResizable(true);
    mainWindow.setMaximumSize(10000, 10000);
    mainWindow.setMinimumSize(460, h);
    mainWindow.setMaximumSize(primary.width, h);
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

    mainWindow.setResizable(true);
    mainWindow.setMinimumSize(w, h);
    mainWindow.setMaximumSize(w, h);
    mainWindow.setBounds({ x, y, width: w, height: h }, false);
    mainWindow.setResizable(false);
    mainWindow.setAlwaysOnTop(Boolean(cfg.alwaysOnTop), 'screen-saver');
  }

  layoutActiveView();
  broadcastState();
}

async function runKeepAliveAcrossServices(manualTrigger = false, { readOnlySync = false } = {}) {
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
    // 일반 로그인과 2차인증 쿨다운을 분리해 한쪽 연장이 다른 쪽 연장을 지연시키지 않도록 처리
    const allowAutoExtend = !readOnlySync && (manualTrigger || (now - (keepAliveStatus.lastAutoExtendAttemptAt || 0) >= 60 * 1000));
    const allow2faExtend = !readOnlySync && (manualTrigger || (now - (keepAliveStatus.last2faExtendAttemptAt || 0) >= 60 * 1000));
    const allowDialogConfirm = !readOnlySync;
    const forceFallback = !readOnlySync && (manualTrigger || (now - (keepAliveStatus.lastFallbackAt || now) >= fallbackMs));

    let anyExtended = false;
    let anyExtended2fa = false;
    let displayRemaining = null;
    let displayPriority = -1;
    let displaySecondAuth = null;
    let sawAnyTimer = false;
    let reason = '';

    for (const tab of serviceTabs) {
      if (!tab || tab.view.webContents.isDestroyed()) continue;
      try {
        const res = await runKeepAliveCheck(tab.view.webContents, {
          thresholdMinutes: cfg.keepAlive.thresholdMinutes,
          secondAuthThresholdMinutes: 10,
          autoConfirmDialog: cfg.keepAlive.autoConfirmDialog,
          forceFallback,
          allowExtend: allowAutoExtend,
          allow2faExtend,
          allowDialogConfirm,
          manualTrigger,
        });
        if (res.sawTimer) sawAnyTimer = true;
        // 상단 바 표시 시간은 현재 활성 서비스 탭 > 나이스 > K-에듀파인 > 업무포털 순으로 우선 동기화!
        const prio = tab.id === activeTabId ? 40 : (tab.key === 'neis' ? 30 : (tab.key === 'edufine' ? 20 : 10));
        if (res.remainingSeconds !== null && prio >= displayPriority) {
          displayRemaining = res.remainingSeconds;
          displayPriority = prio;
        }
        if (res.secondAuthSeconds !== null && (displaySecondAuth === null || res.secondAuthSeconds < displaySecondAuth)) {
          displaySecondAuth = res.secondAuthSeconds;
        }
        if (res.extended2fa) anyExtended2fa = true;
        if (res.extended) {
          anyExtended = true;
          reason = `[${tab.title}] ${res.reason}`;
        }
      } catch {
        // ignore
      }
    }

    keepAliveStatus.lastCheckAt = now;
    keepAliveStatus.syncedAt = Date.now();
    keepAliveStatus.remainingSeconds = displayRemaining;
    keepAliveStatus.secondAuthSeconds = displaySecondAuth;
    if (forceFallback) {
      keepAliveStatus.lastFallbackAt = now;
    }
    if (anyExtended2fa) {
      keepAliveStatus.last2faExtendAttemptAt = now;
    }
    if (anyExtended) {
      keepAliveStatus.lastExtendedAt = now;
      if (!anyExtended2fa || reason.includes('로그인') || reason.includes('주기적')) {
        keepAliveStatus.lastAutoExtendAttemptAt = now;
      }
      keepAliveStatus.lastReason = reason;
      keepAliveStatus.extendCount += 1;
      sendToast(`자동 연장 완료: ${reason}`, 'success');
      // 연장 직후 1초 뒤 읽기 전용으로만 새 타이머 값 동기화 (절대 재클릭/재알림 없음!)
      setTimeout(() => runKeepAliveAcrossServices(false, { readOnlySync: true }), 1000);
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
  // 15초마다 초경량 동기화 (나이스 로그인·2차인증 잔여시간 일치 + 2차인증 10분 이내 자동 연장 보장)
  keepAliveTimer = setInterval(() => {
    runKeepAliveAcrossServices(false);
  }, 15 * 1000);
}

async function checkAppUpdate(manualTrigger = false) {
  if (updateInfo.downloading) return { ok: true, ...updateInfo };
  const currentVersion = app.getVersion() || '1.1.0';
  updateInfo.currentVersion = currentVersion;
  try {
    const res = await checkLatestGithubRelease({
      currentVersion,
      execPath: process.execPath || '',
    });
    updateInfo.hasUpdate = Boolean(res.hasUpdate);
    updateInfo.latestVersion = res.latestVersion || currentVersion;
    updateInfo.releaseName = res.releaseName || '';
    updateInfo.releaseNotes = res.releaseNotes || '';
    updateInfo.releaseUrl = res.releaseUrl || '';
    updateInfo.downloadUrl = res.downloadUrl || '';
    updateInfo.assetName = res.assetName || '';
    updateInfo.assetSize = res.assetSize || 0;
    updateInfo.lastCheckedAt = Date.now();
    if (updateInfo.downloadedPath && !updateInfo.downloadedPath.includes(updateInfo.latestVersion)) {
      updateInfo.downloadedPath = '';
    }
    broadcastState(true);
    if (manualTrigger) {
      if (updateInfo.hasUpdate) {
        sendToast(`🆕 새 버전(v${updateInfo.latestVersion})이 있습니다! 상단 [새버전] 버튼을 눌러 바로 다운로드하세요.`, 'success');
      } else {
        sendToast(`현재 최신 버전(v${currentVersion})을 사용 중입니다.`, 'info');
      }
    }
    return { ok: true, ...updateInfo };
  } catch (err) {
    if (manualTrigger) {
      sendToast(`업데이트 확인 실패: ${err.message}`, 'warn');
    }
    return { ok: false, error: err.message };
  }
}

async function downloadAppUpdate() {
  if (updateInfo.downloading) {
    sendToast(`새 버전(v${updateInfo.latestVersion})을 다운로드하는 중입니다 (${updateInfo.downloadPercent}%)…`, 'info');
    return { ok: true, downloading: true };
  }
  if (!updateInfo.hasUpdate) {
    const checked = await checkAppUpdate(true);
    if (!checked.ok || !updateInfo.hasUpdate) return checked;
  }
  if (updateInfo.downloadedPath && fs.existsSync(updateInfo.downloadedPath)) {
    const openErr = await shell.openPath(updateInfo.downloadedPath);
    if (openErr) {
      shell.showItemInFolder(updateInfo.downloadedPath);
      sendToast('다운로드 폴더에서 새 버전 파일을 열었습니다.', 'info');
    } else {
      sendToast(`새 버전(v${updateInfo.latestVersion}) 설치/실행 파일을 열었습니다!`, 'success');
    }
    return { ok: true, filePath: updateInfo.downloadedPath };
  }
  if (!updateInfo.downloadUrl) {
    if (updateInfo.releaseUrl) {
      await shell.openExternal(updateInfo.releaseUrl);
      sendToast(`GitHub 릴리즈 페이지(v${updateInfo.latestVersion})를 열었습니다.`, 'info');
      return { ok: true, openedReleasePage: true };
    }
    return { ok: false, error: '다운로드 링크를 찾지 못했습니다.' };
  }

  const safeName = (updateInfo.assetName || `교무ON Setup ${updateInfo.latestVersion}.exe`)
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .trim();
  const destPath = path.join(app.getPath('downloads'), safeName);

  updateInfo.downloading = true;
  updateInfo.downloadPercent = 0;
  broadcastState(true);
  sendToast(`📥 새 버전(v${updateInfo.latestVersion}) 다운로드를 시작합니다…`, 'info');

  try {
    await downloadFileWithProgress(updateInfo.downloadUrl, destPath, {
      userAgent: `my-neis-remote/${updateInfo.currentVersion || '1.1.0'}`,
      onProgress: ({ percent }) => {
        if (percent !== updateInfo.downloadPercent) {
          updateInfo.downloadPercent = percent;
          broadcastState(true);
        }
      },
    });
    updateInfo.downloading = false;
    updateInfo.downloadPercent = 100;
    updateInfo.downloadedPath = destPath;
    recordCompletedDownload(destPath);
    broadcastState(true);

    let launched = false;
    if (/\.exe$/i.test(destPath)) {
      try {
        const child = spawn(destPath, [], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.unref();
        launched = true;
      } catch {
        launched = false;
      }
    }
    if (!launched) {
      const openErr = await shell.openPath(destPath);
      if (openErr) {
        shell.showItemInFolder(destPath);
        sendToast(`✅ 다운로드 완료! 다운로드 폴더의 '${safeName}'을 실행해 주세요.`, 'success');
        return { ok: true, filePath: destPath };
      }
    }
    sendToast(`✅ 새 버전(v${updateInfo.latestVersion}) 다운로드 완료! 기존 앱을 종료하고 설치를 시작합니다.`, 'success');
    if (/\.exe$/i.test(destPath)) {
      isQuitting = true;
      setTimeout(() => {
        try { app.quit(); } catch {}
      }, 450);
    }
    return { ok: true, filePath: destPath };
  } catch (err) {
    updateInfo.downloading = false;
    updateInfo.downloadPercent = 0;
    broadcastState(true);
    sendToast(`다운로드 실패: ${err.message} (릴리즈 페이지를 엽니다)`, 'warn');
    if (updateInfo.releaseUrl) {
      await shell.openExternal(updateInfo.releaseUrl);
    }
    return { ok: false, error: err.message };
  }
}

function startUpdateCheckScheduler() {
  if (process.argv.includes('--smoke-test')) return;
  if (updateCheckTimer) clearInterval(updateCheckTimer);
  setTimeout(() => {
    checkAppUpdate(false);
  }, 4000);
  updateCheckTimer = setInterval(() => {
    checkAppUpdate(false);
  }, 2 * 60 * 60 * 1000);
}

function applyAutoLaunchSetting(enabled) {
  if (process.argv.includes('--smoke-test')) return { ok: true, skipped: true };
  if (process.platform !== 'win32' && process.platform !== 'darwin') return { ok: false };
  try {
    const launchArgs = app.isPackaged ? ['--autostart'] : [app.getAppPath(), '--autostart'];
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args: launchArgs,
    });
    return { ok: true, openAtLogin: Boolean(enabled) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : '자동 실행 등록 실패' };
  }
}

let refreshTrayMenu = () => {};

function createTray() {
  const icon = createAppIcon(true);
  tray = new Tray(icon);
  tray.setToolTip('교무ON');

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
    {
      label: 'Windows 시작 시 자동 실행',
      type: 'checkbox',
      checked: Boolean(store && store.getAll().autoLaunchAtLogin),
      click: (menuItem) => {
        const next = Boolean(menuItem.checked);
        store.update({ autoLaunchAtLogin: next });
        const r = applyAutoLaunchSetting(next);
        refreshTrayMenu();
        broadcastState(true);
        sendToast(
          r.ok
            ? (next ? 'Windows 시작 시 교무ON이 자동 실행되도록 설정했습니다.' : 'Windows 시작 시 자동 실행을 해제했습니다.')
            : `자동 실행 설정 실패: ${r.error || ''}`,
          r.ok ? 'info' : 'warn',
        );
      },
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

  refreshTrayMenu = () => {
    try {
      if (tray && !tray.isDestroyed()) tray.setContextMenu(buildMenu());
    } catch {}
  };

  refreshTrayMenu();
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

  const appIcon = createAppIcon(false);
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    frame: false,
    backgroundColor: '#f8fafc',
    icon: appIcon,
    show: !process.argv.includes('--smoke-test'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  try {
    if (appIcon && !appIcon.isEmpty()) mainWindow.setIcon(appIcon);
  } catch {
    // ignore
  }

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
      if (initialMode === 'expanded') {
        mainWindow.maximize();
      } else {
        mainWindow.restore();
      }
      mainWindow.focus();
      // 교육청이 이미 설정되어 있으면 실행 즉시 해당 교육청 업무포털 로그인 화면 자동 오픈
      if (cfg.officeCode && initialMode === 'expanded') {
        const portalUrl = getServiceUrl('portal');
        if (portalUrl) {
          createOrFocusTab({
            id: 'portal',
            key: 'portal',
            title: '업무포털',
            url: portalUrl,
            isService: true,
          });
        }
      }
      layoutActiveView();
      broadcastState(true);
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          if (initialMode === 'expanded' && !mainWindow.isMaximized()) {
            mainWindow.maximize();
          }
          mainWindow.focus();
          layoutActiveView();
        }
      }, 350);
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
    if (btn.toolId === 'neis-auto') {
      createOrFocusToolTab({
        id: 'tool-neis-auto',
        title: '🖥️ 나이스자동입력기',
        htmlPath: path.join(__dirname, '..', 'renderer', 'tools', 'neis-auto.html'),
        preloadPath: path.join(__dirname, '..', 'preload', 'neisAutoPreload.js'),
      });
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
    if (btn.toolId === 'notice-maker') {
      createOrFocusToolTab({
        id: 'tool-notice-maker',
        title: '📮 가정통신문 메이커',
        htmlPath: path.join(__dirname, '..', 'renderer', 'tools', 'notice-maker.html'),
        preloadPath: path.join(__dirname, '..', 'preload', 'noticeMakerPreload.js'),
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
    downloadBarOpen,
    downloads: recentDownloads,
    activeTabId,
    tabs: getSerializedTabs(),
    keepAliveStatus,
    updateInfo,
    isMaximized: mainWindow ? mainWindow.isMaximized() : false,
    headerHeight: getToolbarHeight(),
  }));

  ipcMain.handle('app:checkUpdate', async () => checkAppUpdate(true));
  ipcMain.handle('app:downloadUpdate', async () => downloadAppUpdate());

  ipcMain.handle('downloads:setBarOpen', (_e, isOpen) => {
    downloadBarOpen = Boolean(isOpen) && recentDownloads.length > 0;
    layoutActiveView();
    broadcastState(true);
    return { ok: true, downloadBarOpen };
  });

  ipcMain.handle('downloads:openFile', async (_e, filePath) => {
    const p = String(filePath || '').trim();
    if (!p || !fs.existsSync(p)) {
      sendToast('파일을 찾을 수 없습니다. 이동되었거나 삭제되었을 수 있습니다.', 'warn');
      return { ok: false };
    }
    const errMsg = await shell.openPath(p);
    if (errMsg) {
      sendToast(`파일 열기 실패: ${errMsg}`, 'error');
      return { ok: false, error: errMsg };
    }
    return { ok: true };
  });

  ipcMain.handle('downloads:showInFolder', (_e, filePath) => {
    const p = String(filePath || '').trim();
    if (p && fs.existsSync(p)) {
      shell.showItemInFolder(p);
      return { ok: true };
    }
    shell.openPath(app.getPath('downloads'));
    return { ok: true };
  });

  ipcMain.handle('downloads:clear', () => {
    for (let i = recentDownloads.length - 1; i >= 0; i--) {
      if (recentDownloads[i].state !== 'progressing') {
        recentDownloads.splice(i, 1);
      }
    }
    if (recentDownloads.length === 0) downloadBarOpen = false;
    layoutActiveView();
    broadcastState(true);
    return { ok: true };
  });

  ipcMain.handle('config:update', (_e, patch) => {
    const prevTheme = store.getAll().theme;
    const prevSize = store.getAll().buttonSize;
    const prevLayout = store.getAll().toolbarLayout;
    const updated = store.update(patch);

    if (prevLayout !== updated.toolbarLayout) {
      measuredToolbarHeight = null;
    }
    keepAliveStatus.enabled = Boolean(updated.keepAlive && updated.keepAlive.enabled);

    if (patch && Object.prototype.hasOwnProperty.call(patch, 'autoLaunchAtLogin')) {
      const r = applyAutoLaunchSetting(updated.autoLaunchAtLogin);
      refreshTrayMenu();
      sendToast(
        r.ok
          ? (updated.autoLaunchAtLogin ? 'Windows 시작 시 교무ON이 자동 실행되도록 설정했습니다.' : 'Windows 시작 시 자동 실행을 해제했습니다.')
          : `자동 실행 설정 실패: ${r.error || ''}`,
        r.ok ? 'success' : 'warn',
      );
    }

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
    applyAutoLaunchSetting(Boolean(reset.autoLaunchAtLogin));
    refreshTrayMenu();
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
    if (action === 'reload') {
      if (tab.isTool) {
        try {
          loadBackendModules({ clearCache: true });
        } catch (err) {
          sendToast(`엔진 새로고침 실패: ${err.message}`, 'error');
          return;
        }
        wc.reloadIgnoringCache();
        sendToast('🔄 도구 화면과 내부 엔진을 새로고침했습니다!', 'success');
      } else {
        wc.reloadIgnoringCache();
      }
    }
    if (action === 'print') {
      printPreview.openPrintPreview(wc, { title: tab.title });
      return;
    }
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

  ipcMain.handle('app:refresh', (_e, opts = {}) => {
    if (opts && opts.relaunch) {
      saveCurrentModeBounds();
      isQuitting = true;
      app.relaunch();
      app.exit(0);
      return { ok: true, relaunched: true };
    }
    try {
      loadBackendModules({ clearCache: true });
    } catch (err) {
      sendToast(`엔진 새로고침 중 오류: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
    let reloadedTools = 0;
    for (const tab of tabs.values()) {
      if (tab.isTool && tab.view && !tab.view.webContents.isDestroyed()) {
        tab.view.webContents.reloadIgnoringCache();
        reloadedTools++;
      }
    }
    if (reloadedTools > 0) {
      sendToast(`🔄 도구 화면(${reloadedTools}개)과 내부 엔진을 즉시 새로고침했습니다! (전체 재시작: Shift+클릭)`, 'success');
    } else {
      const curTab = tabs.get(activeTabId);
      if (curTab && curTab.view && !curTab.view.webContents.isDestroyed()) {
        curTab.view.webContents.reloadIgnoringCache();
        sendToast('🔄 현재 화면과 내부 엔진을 새로고침했습니다! (전체 재시작: Shift+클릭)', 'success');
      } else if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.reloadIgnoringCache();
      }
    }
    return { ok: true, reloadedTools };
  });

  // ==================== 내장 도구: 📝 공문/품의 메이커 IPC ====================
  ipcMain.handle('docMaker:init', () => ({
    state: store.getDocMakerState(),
    docTypes: DOC_TYPES,
    presets: BUILTIN_PRESETS,
    commonPhrases: COMMON_PHRASES,
    edufineForms: EDUFINE_STANDARD_FORMS,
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
      recordCompletedDownload(filePath);
      sendToast(`문서를 저장했습니다: ${path.basename(filePath)}`, 'success');
      return { ok: true, filePath };
    } catch (err) {
      sendToast(`문서 저장 실패: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('docMaker:listModels', async (_e, payload = {}) => {
    const curState = store.getDocMakerState();
    const provider = String((payload && payload.provider) || 'gemini');
    const savedKey = (curState.aiConfig && curState.aiConfig.keys && curState.aiConfig.keys[provider]) || (provider === 'gemini' ? curState.geminiApiKey : '');
    const apiKey = payload.apiKey !== undefined ? payload.apiKey : savedKey;
    return listProviderModels(provider, apiKey, { forceRefresh: Boolean(payload.forceRefresh) });
  });

  ipcMain.handle('docMaker:ai', async (_e, req = {}) => {
    const curState = store.getDocMakerState();
    const apiKey = req.apiKey !== undefined ? req.apiKey : curState.geminiApiKey;
    const model = req.model || curState.geminiModel || 'auto';
    return generateAiDraft({
      aiConfig: req.aiConfig || curState.aiConfig,
      apiKey,
      model,
      docType: req.docType,
      prompt: req.prompt,
      profile: req.profile || curState.profile,
      currentData: req.currentData || {},
      mode: req.mode || 'draft',
    });
  });

  let edufineAutoSeq = 0;

  async function launchAndAutoFillEdufine({ target = 'draft', title = '', bodyText = '', htmlText = '', bodyBlocks = null, formName = '', items = [], dueDate = '', budgetCode = '' } = {}) {
    if (htmlText) {
      clipboard.write({ text: bodyText, html: htmlText });
    } else {
      clipboard.writeText(bodyText);
    }

    const myAutoSeq = ++edufineAutoSeq;
    const btnId = target === 'pumui' ? 'btn-edu-pumui' : 'btn-edu-draft';
    await handleButtonTrigger(btnId, {});

    const mySeq = navRequestSeq;
    const isCancelled = () => mySeq !== navRequestSeq || myAutoSeq !== edufineAutoSeq;

    const writeDiag = (info) => {
      try {
        const logPath = path.join(app.getPath('userData'), 'edufine-auto-debug.log');
        fs.writeFileSync(logPath, JSON.stringify({ ts: new Date().toISOString(), ...info }, null, 2), 'utf8');
      } catch {
        // ignore
      }
    };

    // 현재 보고 있는 K-에듀파인 탭을 최우선으로, 열려 있는 모든 K-에듀파인 탭 목록 반환
    const getEdufineWcList = () => {
      const list = [];
      const seen = new Set();
      const pushWc = (wc) => {
        if (wc && !wc.isDestroyed() && !seen.has(wc.id)) {
          seen.add(wc.id);
          list.push(wc);
        }
      };
      const active = activeTabId ? tabs.get(activeTabId) : null;
      if (active && !active.isTool) pushWc(active.view.webContents);
      for (const t of tabs.values()) {
        if (!t.isTool && getLiveTabService(t) === 'edufine') pushWc(t.view.webContents);
      }
      for (const win of BrowserWindow.getAllWindows()) {
        if (win !== mainWindow && !win.isDestroyed()) pushWc(win.webContents);
      }
      return list;
    };

    // 비동기 후속 파이프라인: 선택한 표준서식 1회 클릭 → 기안창(동일 탭/새 탭/별도 팝업창) 로딩 대기 → 제목·본문 자동 입력
    (async () => {
      const diagLog = { target, formName, steps: [] };
      try {
        const cleanForm = target === 'draft' ? String(formName || '').trim() : '';
        const prevTabIds = new Set(tabs.keys());
        const prevWinIds = new Set(BrowserWindow.getAllWindows().map((w) => w.id));
        let openedForm = false;

        const hasNewEditorWindow = () => {
          const hasNewTab = Array.from(tabs.keys()).some((id) => !prevTabIds.has(id));
          const hasNewWin = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && !prevWinIds.has(w.id));
          return hasNewTab || hasNewWin;
        };

        if (cleanForm) {
          // 서식 클릭 전 열려 있던 기존 WXSClient 기안창 HWND 스냅샷 (새로 뜨는 창만 정확히 대상 지정!)
          const existingWxsHwnds = process.platform === 'win32' ? await listWxsWindowHwnds() : [];
          diagLog.existingWxsHwnds = existingWxsHwnds;

          const formRes = await selectEdufineFormInView(getEdufineWcList, cleanForm, {
            timeoutMs: 22000,
            isCancelled,
            hasNewEditorWindow,
          });
          diagLog.formRes = formRes;
          if (isCancelled()) return;

          if (formRes && formRes.matched) {
            openedForm = true;
            sendToast(`[K-에듀파인] '${formRes.matchedText || cleanForm}' 서식을 여는 중입니다…`, 'info');

            // 외부 설치형 한글 기안기(WXSClient) 자동 입력을 즉시 병렬 대기 (창이 뜨면 1~2초 내 제목·본문·표 자동 입력!)
            const wxsPromise = process.platform === 'win32'
              ? autoFillWxsDraft({
                title,
                bodyText,
                bodyBlocks,
                formName: cleanForm,
                excludeHwnds: existingWxsHwnds,
                timeoutMs: 14000,
              })
              : Promise.resolve({ ok: false, reason: 'not_win32' });

            // 동시에 내장 웹 팝업(웹한글기안기)이 뜨는지도 최대 2.5초 확인
            const popWaitStart = Date.now();
            while (Date.now() - popWaitStart < 2500 && !hasNewEditorWindow() && !isCancelled()) {
              await new Promise((r) => setTimeout(r, 150));
            }
            diagLog.newWindowAppeared = hasNewEditorWindow();
            diagLog.waitedPopupMs = Date.now() - popWaitStart;

            if (!diagLog.newWindowAppeared) {
              const wxsRes = await wxsPromise;
              diagLog.wxsRes = wxsRes;
              if (isCancelled()) return;
              if (wxsRes && (wxsRes.filledTitle || wxsRes.filledBody)) {
                writeDiag(diagLog);
                if (wxsRes.filledTitle && wxsRes.filledBody) {
                  sendToast(`'${cleanForm}'을 열고 제목·본문을 자동으로 입력했습니다!`, 'success');
                } else if (wxsRes.filledTitle) {
                  sendToast(`'${cleanForm}' 제목을 자동 입력했습니다! 본문은 Ctrl+V로 붙여넣으세요.`, 'success');
                } else {
                  sendToast(`'${cleanForm}' 본문을 자동 입력했습니다!`, 'success');
                }
                return;
              }
            }
          } else {
            writeDiag(diagLog);
            sendToast(`공용서식에서 '${cleanForm}'을(를) 찾지 못했습니다. 서식을 직접 클릭한 뒤 Ctrl+V로 붙여넣으세요.`, 'warn');
            return;
          }
        } else {
          await new Promise((r) => setTimeout(r, 900));
        }

        if (isCancelled()) return;

        // 외부 설치형 기안기(websocketNexacro.do)로 열려 내장 웹 팝업이 안 뜬 경우 18초 대기 없이 즉시 종료!
        if (openedForm && !diagLog.newWindowAppeared) {
          const curWc = getEdufineWcList()[0];
          const quickCheck = curWc ? await waitForEdufineEditorReady(curWc, 1200, isCancelled) : { ready: false };
          diagLog.quickInlineCheck = quickCheck;
          if (!quickCheck.ready) {
            writeDiag(diagLog);
            return;
          }
        }

        const getEditorWc = () => {
          // 1순위: 서식 클릭 후 새로 열린 별도 팝업 BrowserWindow
          for (const win of BrowserWindow.getAllWindows()) {
            if (win !== mainWindow && !win.isDestroyed() && !prevWinIds.has(win.id)) {
              return win.webContents;
            }
          }
          // 2순위: 서식 클릭 후 새로 채택된 내장 탭
          for (const [id, t] of tabs.entries()) {
            if (!prevTabIds.has(id) && !t.isTool && !t.view.webContents.isDestroyed()) {
              return t.view.webContents;
            }
          }
          // 3순위: 현재 활성 탭 (동일 탭 내 기안작성 전환)
          const active = activeTabId ? tabs.get(activeTabId) : null;
          if (active && !active.isTool && !active.view.webContents.isDestroyed()) return active.view.webContents;
          const all = getEdufineWcList();
          return all[0] || null;
        };

        if (openedForm && diagLog.newWindowAppeared) {
          const readyRes = await waitForEdufineEditorReady(getEditorWc, 10000, isCancelled);
          diagLog.readyRes = readyRes;
          if (isCancelled()) return;
        }

        const editorWc = getEditorWc();
        if (!editorWc || editorWc.isDestroyed()) {
          writeDiag(diagLog);
          return;
        }
        diagLog.editorUrl = editorWc.getURL();

        let filled = { filledTitle: false, filledBody: false };

        if (target === 'pumui') {
          // 품의등록 화면은 업무관리→학교회계 전환 및 넥사크로 로딩에 시간이 걸릴 수 있으므로 최대 15초간 320ms 간격 감시 후 뜨는 즉시 입력!
          const pumuiStart = Date.now();
          let attempt = 0;
          while (Date.now() - pumuiStart < 15000 && (!filled.filledTitle || !filled.filledBody) && !isCancelled()) {
            attempt++;
            const curWc = getEditorWc();
            if (curWc && !curWc.isDestroyed()) {
              const tryRes = await fillEdufineFieldsInView(curWc, {
                target: 'pumui',
                title: filled.filledTitle ? '' : title,
                bodyText: filled.filledBody ? '' : bodyText,
              });
              diagLog.lastFill = tryRes;
              diagLog.pumuiAttempts = attempt;
              filled = {
                filledTitle: filled.filledTitle || tryRes.filledTitle,
                filledBody: filled.filledBody || tryRes.filledBody,
              };
              if (filled.filledTitle && filled.filledBody) break;
            }
            await new Promise((r) => setTimeout(r, 320));
          }
          // 집행기한(dueDate) → 요구일자, +1개월 → 완료요구일자 자동 입력
          if (dueDate && !isCancelled()) {
            const dWc = getEditorWc();
            if (dWc && !dWc.isDestroyed()) {
              const dateRes = await fillPumuiDatesInView(dWc, dueDate);
              diagLog.pumuiDatesFill = dateRes;
            }
          }
        } else {
          filled = await fillEdufineFieldsInView(editorWc, { target, title, bodyText });
          diagLog.firstFill = filled;

          if (openedForm && diagLog.newWindowAppeared && (!filled.filledBody || !filled.filledTitle) && !isCancelled()) {
            await new Promise((r) => setTimeout(r, 1500));
            const retryWc = getEditorWc();
            if (retryWc && !retryWc.isDestroyed() && !isCancelled()) {
              const retryRes = await fillEdufineFieldsInView(retryWc, {
                target,
                title: filled.filledTitle ? '' : title,
                bodyText: filled.filledBody ? '' : bodyText,
              });
              diagLog.retryFill_1 = retryRes;
              filled = {
                filledTitle: filled.filledTitle || retryRes.filledTitle,
                filledBody: filled.filledBody || retryRes.filledBody,
              };
            }
          }
        }

        writeDiag(diagLog);

        const validItems = target === 'pumui'
          ? (Array.isArray(items) ? items.filter((it) => it && String(it.name || '').trim()) : [])
          : [];

        if (target === 'pumui' && !isCancelled()) {
          const curWc = getEditorWc();
          let gridState = curWc ? await probePumuiGridStateInView(curWc) : { ready: false, hasBudgetRow: false };
          diagLog.pumuiGridStateBefore = gridState;

          // 1) 예산내역이 비어 있고 4번 예산 과목이 있으면 [예산선택] 팝업을 자동으로 열어 권한 예산 매칭·적용 시도!
          let budgetAutoMatched = false;
          let budgetAutoRes = null;
          if (curWc && !gridState.hasBudgetRow && budgetCode) {
            budgetAutoRes = await autoSelectPumuiBudgetInView(curWc, budgetCode, { isCancelled });
            diagLog.pumuiBudgetAuto = budgetAutoRes;
            if (isCancelled()) return;
            gridState = await probePumuiGridStateInView(curWc);
            diagLog.pumuiGridStateAfterBudget = gridState;
            budgetAutoMatched = Boolean(budgetAutoRes && budgetAutoRes.matched && gridState.hasBudgetRow);
          }

          // 2) 예산내역이 준비되었고 품목이 있으면 품목내역 즉시 자동 입력!
          if (curWc && gridState.hasBudgetRow && !gridState.modalOpen && validItems.length > 0 && gridState.itemRowCount === 0) {
            const itemRes = await fillPumuiItemsInView(curWc, validItems);
            diagLog.pumuiItemsFill = itemRes;
            writeDiag(diagLog);
            if (itemRes && itemRes.ok) {
              sendToast(
                budgetAutoMatched
                  ? `제목·개요·일자·예산 선택 및 품목내역 ${itemRes.filledCount}건을 모두 자동 입력했습니다!`
                  : `품의 제목·개요·일자 및 품목내역 ${itemRes.filledCount}건을 자동으로 입력했습니다!`,
                'success',
              );
              return;
            }
          } else if (curWc && validItems.length > 0 && !gridState.hasBudgetRow) {
            writeDiag(diagLog);
            const openedPopup = Boolean(budgetAutoRes && budgetAutoRes.openedPopup);
            sendToast(
              openedPopup
                ? `제목·개요·일자 입력 완료! '${budgetCode}' 일치 권한 예산이 없어 [예산선택]을 열어두었습니다. 예산을 고르시면 품목내역 ${validItems.length}건이 자동 입력됩니다.`
                : `제목·개요·일자 입력 완료! [예산선택]에서 예산을 고르시면 품목내역 ${validItems.length}건이 자동으로 채워집니다.`,
              'success',
            );
            // 백그라운드에서 최대 3분간 예산 선택 완료 감시 → 선택 즉시 품목내역 자동 입력!
            const watchStart = Date.now();
            while (Date.now() - watchStart < 180000 && !isCancelled()) {
              await new Promise((r) => setTimeout(r, 700));
              const wWc = getEditorWc();
              if (!wWc || wWc.isDestroyed()) break;
              const st = await probePumuiGridStateInView(wWc);
              if (st.hasBudgetRow && !st.modalOpen) {
                await new Promise((r) => setTimeout(r, 450));
                if (isCancelled() || wWc.isDestroyed()) break;
                const itemRes = await fillPumuiItemsInView(wWc, validItems);
                diagLog.pumuiItemsFill = itemRes;
                writeDiag(diagLog);
                if (itemRes && itemRes.ok) {
                  sendToast(`예산 선택을 감지해 품목내역 ${itemRes.filledCount}건을 자동으로 입력했습니다!`, 'success');
                }
                break;
              }
            }
            return;
          }
          writeDiag(diagLog);
        }

        if (filled.filledTitle && filled.filledBody) {
          sendToast(
            openedForm
              ? `'${cleanForm}'을 열고 제목·본문을 자동으로 작성했습니다!`
              : 'K-에듀파인 제목·내용을 자동 채웠습니다! (클립보드 복사 완료)',
            'success',
          );
        } else if (filled.filledTitle) {
          sendToast(
            openedForm
              ? `'${cleanForm}' 제목을 채웠습니다! 본문 칸 클릭 후 Ctrl+V로 붙여넣으세요.`
              : 'K-에듀파인 제목을 자동 채웠습니다! 본문은 Ctrl+V로 바로 붙여넣으세요.',
            'success',
          );
        } else if (filled.filledBody) {
          sendToast('K-에듀파인 내용을 자동 채웠습니다! (클립보드 복사 완료)', 'success');
        } else {
          sendToast(
            openedForm
              ? `'${cleanForm}'을 열었습니다! 본문에 Ctrl+V로 바로 붙여넣으세요.`
              : '클립보드에 복사했습니다! K-에듀파인 편집창에서 Ctrl+V로 바로 붙여넣으세요.',
            'info',
          );
        }
      } catch (err) {
        diagLog.error = err ? err.message : String(err);
        writeDiag(diagLog);
      }
    })();
  }

  ipcMain.handle('docMaker:openInEdufine', async (_e, payload = {}) => {
    const curState = store.getDocMakerState();
    const target = payload.target === 'pumui' ? 'pumui' : 'draft';
    const title = String(payload.title || '').trim();
    const bodyText = String(payload.bodyText || '');
    const htmlText = String(payload.htmlText || '');
    const bodyBlocks = Array.isArray(payload.bodyBlocks) && payload.bodyBlocks.length > 0 ? payload.bodyBlocks : null;
    const formName = payload.formName !== undefined ? String(payload.formName || '') : String(curState.edufineFormName || '');
    const items = Array.isArray(payload.items) ? payload.items : [];
    const dueDate = String(payload.dueDate || '').trim();
    const budgetCode = String(payload.budgetCode || '').trim();

    await launchAndAutoFillEdufine({ target, title, bodyText, htmlText, bodyBlocks, formName, items, dueDate, budgetCode });
    return { ok: true };
  });

  // ==================== 내장 도구: 📮 가정통신문 메이커 IPC ====================
  const enrichNoticeState = (st) => {
    const tpl = (st && st.schoolTemplate) || {};
    return {
      ...st,
      schoolTemplate: {
        ...tpl,
        bannerDataUrl: tpl.bannerImagePath ? fileToDataUrl(tpl.bannerImagePath) : '',
        logoDataUrl: tpl.logoImagePath ? fileToDataUrl(tpl.logoImagePath) : '',
        attachedFileExists: Boolean(tpl.attachedFilePath && fs.existsSync(tpl.attachedFilePath)),
      },
    };
  };

  ipcMain.handle('noticeMaker:init', () => ({
    state: enrichNoticeState(store.getNoticeMakerState()),
    noticeTypes: NOTICE_TYPES,
    paperStyles: PAPER_STYLES,
    slipModes: SLIP_MODES,
    seasonalGreetings: SEASONAL_GREETINGS,
    presets: NOTICE_PRESETS,
  }));

  ipcMain.handle('noticeMaker:save', (_e, patch) => {
    const next = store.updateNoticeMakerState(patch || {});
    return { ok: true, state: enrichNoticeState(next) };
  });

  ipcMain.handle('noticeMaker:copyRich', (_e, payload = {}) => {
    const text = String(payload.text || '');
    const html = String(payload.html || '');
    if (html) {
      clipboard.write({ text, html });
    } else {
      clipboard.writeText(text);
    }
    return { ok: true };
  });

  ipcMain.handle('noticeMaker:exportDocx', async (_e, payload = {}) => {
    const safeName = String(payload.title || '가정통신문')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || '가정통신문';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '가정통신문 Word / 한글(.docx) 저장',
      defaultPath: `${safeName}.docx`,
      filters: [{ name: 'Word / 한글 호환 문서 (*.docx)', extensions: ['docx'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      const curState = store.getNoticeMakerState();
      const buf = buildNoticeDocxBuffer({
        ...payload,
        schoolTemplate: curState.schoolTemplate || null,
      });
      fs.writeFileSync(filePath, buf);
      recordCompletedDownload(filePath);
      sendToast(`가정통신문을 저장했습니다: ${path.basename(filePath)}`, 'success');
      return { ok: true, filePath };
    } catch (err) {
      sendToast(`가정통신문 저장 실패: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('noticeMaker:pickTemplateFile', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '학교 고유 가정통신문 양식 파일 첨부 (.hwpx / .docx / .hwp)',
      properties: ['openFile'],
      filters: [
        { name: '한글·워드 양식 파일 (*.hwpx, *.docx, *.hwp)', extensions: ['hwpx', 'docx', 'hwp'] },
        { name: '모든 파일 (*.*)', extensions: ['*'] },
      ],
    });
    if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };
    try {
      const imported = importSchoolTemplateFile(filePaths[0], app.getPath('userData'));
      const cur = store.getNoticeMakerState();
      const curTpl = cur.schoolTemplate || {};
      const tplPatch = {
        attachedFilePath: imported.attachedFilePath,
        attachedFileName: imported.attachedFileName,
        attachedFileExt: imported.attachedFileExt,
        hasPlaceholders: imported.hasPlaceholders,
        foundPlaceholders: imported.foundPlaceholders,
      };
      if (imported.extractedBannerPath && !curTpl.bannerImagePath) {
        tplPatch.bannerImagePath = imported.extractedBannerPath;
        tplPatch.bannerFileName = `${imported.attachedFileName}에서 자동 추출`;
      }
      if (imported.extractedLogoPath && !curTpl.logoImagePath) {
        tplPatch.logoImagePath = imported.extractedLogoPath;
        tplPatch.logoFileName = `${imported.attachedFileName}에서 자동 추출`;
      }
      if (imported.extractedHints.motto && !curTpl.motto) {
        tplPatch.motto = imported.extractedHints.motto;
      }
      if (!curTpl.footerInfo && (imported.extractedHints.address || imported.extractedHints.phone)) {
        tplPatch.footerInfo = [imported.extractedHints.address, imported.extractedHints.phone ? `전화 ${imported.extractedHints.phone}` : ''].filter(Boolean).join('  |  ');
      }

      const profilePatch = {};
      if (imported.extractedHints.schoolName && (!cur.profile.schoolName || cur.profile.schoolName === '○○고등학교')) {
        profilePatch.schoolName = imported.extractedHints.schoolName;
      }
      if (imported.extractedHints.phone && !cur.profile.phone) {
        profilePatch.phone = imported.extractedHints.phone;
      }
      if (imported.extractedHints.address && !cur.profile.address) {
        profilePatch.address = imported.extractedHints.address;
      }

      const next = store.updateNoticeMakerState({
        ...(Object.keys(profilePatch).length > 0 ? { profile: profilePatch } : {}),
        schoolTemplate: tplPatch,
        paperStyle: (tplPatch.bannerImagePath || tplPatch.logoImagePath || tplPatch.motto) ? 'school' : cur.paperStyle,
      });
      return { ok: true, state: enrichNoticeState(next), imported };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('noticeMaker:pickTemplateImage', async (_e, kind = 'banner') => {
    const label = kind === 'banner' ? '학교 상단 헤더 배너 이미지 선택' : '학교 교표(로고) 이미지 선택';
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: label,
      properties: ['openFile'],
      filters: [{ name: '이미지 파일 (*.png, *.jpg, *.jpeg, *.webp)', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };
    try {
      const saved = importSchoolImageFile(filePaths[0], kind, app.getPath('userData'));
      const tplPatch = kind === 'banner'
        ? { bannerImagePath: saved.filePath, bannerFileName: saved.fileName }
        : { logoImagePath: saved.filePath, logoFileName: saved.fileName };
      const next = store.updateNoticeMakerState({
        schoolTemplate: tplPatch,
        paperStyle: 'school',
      });
      return { ok: true, state: enrichNoticeState(next) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('noticeMaker:clearTemplateAsset', (_e, kind = 'all') => {
    const cur = store.getNoticeMakerState();
    const tpl = cur.schoolTemplate || {};
    const patch = {};
    const tryUnlink = (p) => { try { if (p && fs.existsSync(p)) fs.unlinkSync(p); } catch {} };

    if (kind === 'file' || kind === 'all') {
      tryUnlink(tpl.attachedFilePath);
      Object.assign(patch, { attachedFilePath: '', attachedFileName: '', attachedFileExt: '', hasPlaceholders: false, foundPlaceholders: [] });
    }
    if (kind === 'banner' || kind === 'all') {
      tryUnlink(tpl.bannerImagePath);
      Object.assign(patch, { bannerImagePath: '', bannerFileName: '' });
    }
    if (kind === 'logo' || kind === 'all') {
      tryUnlink(tpl.logoImagePath);
      Object.assign(patch, { logoImagePath: '', logoFileName: '' });
    }
    if (kind === 'all') {
      Object.assign(patch, { motto: '', footerInfo: '', alwaysApplyHeader: false });
    }
    const next = store.updateNoticeMakerState({ schoolTemplate: patch });
    return { ok: true, state: enrichNoticeState(next) };
  });

  ipcMain.handle('noticeMaker:openAttachedTemplate', async (_e, payload = {}) => {
    const cur = store.getNoticeMakerState();
    const tpl = cur.schoolTemplate || {};
    if (!tpl.attachedFilePath || !fs.existsSync(tpl.attachedFilePath)) {
      return { ok: false, error: '첨부된 학교 원본 양식 파일이 없습니다. 먼저 [📎 학교양식]에서 파일을 첨부해 주세요.' };
    }
    const text = String(payload.text || '');
    const html = String(payload.html || '');
    if (html) clipboard.write({ text, html });
    else if (text) clipboard.writeText(text);

    const errStr = await shell.openPath(tpl.attachedFilePath);
    if (errStr) return { ok: false, error: `양식 열기 실패: ${errStr}` };
    sendToast('학교 원본 양식을 열었습니다! 본문이 복사되어 있으니 Ctrl+V로 바로 붙여넣으세요.', 'success');
    return { ok: true };
  });

  ipcMain.handle('noticeMaker:exportFilledTemplate', async (_e, payload = {}) => {
    const cur = store.getNoticeMakerState();
    const tpl = cur.schoolTemplate || {};
    if (!tpl.attachedFilePath || !fs.existsSync(tpl.attachedFilePath)) {
      return { ok: false, error: '첨부된 학교 원본 양식 파일이 없습니다.' };
    }
    const ext = (tpl.attachedFileExt || path.extname(tpl.attachedFilePath)).toLowerCase();
    if (ext !== '.hwpx' && ext !== '.docx') {
      return { ok: false, error: '.hwp 파일은 [📂 원본열기] 후 Ctrl+V 붙여넣기를 이용해 주세요. 직접 채우기 저장은 .hwpx / .docx 양식에서 지원합니다.' };
    }
    const safeName = String(payload.title || '가정통신문')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || '가정통신문';
    const cleanExt = ext.replace('.', '');
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: `학교 고유 양식(.${cleanExt})에 내용 채워 저장`,
      defaultPath: `${safeName}.${cleanExt}`,
      filters: [{ name: `학교 양식 문서 (*.${cleanExt})`, extensions: [cleanExt] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      const { buffer, replacedCount } = fillAttachedTemplateBuffer(tpl.attachedFilePath, payload);
      fs.writeFileSync(filePath, buffer);
      recordCompletedDownload(filePath);
      sendToast(
        replacedCount > 0
          ? `학교 양식에 ${replacedCount}개 항목을 채워 저장했습니다: ${path.basename(filePath)}`
          : `학교 양식 사본을 저장했습니다 (양식 안에 {{제목}}·{{본문}} 태그가 없어 원본 그대로 저장됨)`,
        replacedCount > 0 ? 'success' : 'warn',
      );
      return { ok: true, filePath, replacedCount };
    } catch (err) {
      sendToast(`양식 채우기 저장 실패: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('noticeMaker:exportPdf', async (event, payload = {}) => {
    const safeName = String(payload.title || '가정통신문')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || '가정통신문';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '가정통신문 PDF 저장 (A4)',
      defaultPath: `${safeName}.pdf`,
      filters: [{ name: 'PDF 문서 (*.pdf)', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      const pdfBuf = await event.sender.printToPDF({
        pageSize: 'A4',
        printBackground: true,
        margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
      });
      fs.writeFileSync(filePath, pdfBuf);
      recordCompletedDownload(filePath);
      sendToast(`PDF로 저장했습니다: ${path.basename(filePath)}`, 'success');
      return { ok: true, filePath };
    } catch (err) {
      sendToast(`PDF 저장 실패: ${err.message}`, 'error');
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('noticeMaker:print', (event) => {
    try {
      return printPreview.openPrintPreview(event.sender, { title: '가정통신문 인쇄 미리보기' });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('noticeMaker:listModels', async (_e, payload = {}) => {
    const curState = store.getNoticeMakerState();
    const provider = String((payload && payload.provider) || 'gemini');
    const savedKey = (curState.aiConfig && curState.aiConfig.keys && curState.aiConfig.keys[provider]) || (provider === 'gemini' ? curState.geminiApiKey : '');
    const apiKey = payload.apiKey !== undefined ? payload.apiKey : savedKey;
    return listProviderModels(provider, apiKey, { forceRefresh: Boolean(payload.forceRefresh) });
  });

  ipcMain.handle('noticeMaker:ai', async (_e, req = {}) => {
    const curState = store.getNoticeMakerState();
    const apiKey = req.apiKey !== undefined ? req.apiKey : curState.geminiApiKey;
    const model = req.model || curState.geminiModel || 'auto';
    return generateNoticeAiDraft({
      aiConfig: req.aiConfig || curState.aiConfig,
      apiKey,
      model,
      noticeType: req.noticeType || 'general',
      prompt: req.prompt || '',
      profile: req.profile || curState.profile,
      currentData: req.currentData || {},
      mode: req.mode || 'draft',
    });
  });

  ipcMain.handle('noticeMaker:openEdufineDraft', async (_e, payload = {}) => {
    const curState = store.getNoticeMakerState();
    const docState = store.getDocMakerState();
    const schoolName = (payload.schoolName || (curState.profile && curState.profile.schoolName) || '본교').trim();
    const { draftTitle, draftBody } = buildEdufineNoticeDraftText({
      title: payload.title,
      target: payload.target,
      noticeNo: payload.noticeNo,
      bodySummary: payload.bodySummary,
      schoolName,
    });

    const formName = payload.formName !== undefined ? String(payload.formName || '') : String(docState.edufineFormName || '');
    await launchAndAutoFillEdufine({
      target: 'draft',
      title: draftTitle,
      bodyText: draftBody,
      htmlText: '',
      formName,
    });

    return { ok: true, draftTitle, draftBody };
  });

  // ==================== 내장 도구: 🖥️ 나이스자동입력기 IPC ====================
  let neisBatchCancelled = false;

  ipcMain.handle('neisAuto:init', () => ({
    state: store.getNeisAutoState(),
    modes: NEIS_MODES,
    commonPhrases: QUICK_COMMON_PHRASES,
    sampleStudents: SAMPLE_STUDENTS,
  }));

  ipcMain.handle('neisAuto:save', (_e, patch) => {
    const next = store.updateNeisAutoState(patch || {});
    return { ok: true, state: next };
  });

  // 공용 외부 AI 사이트(Gemini · ChatGPT · Claude) 원클릭 복사 + 브라우저 열기 & 클립보드 도우미
  const EXTERNAL_AI_URLS = {
    gemini: { label: 'Gemini', url: 'https://gemini.google.com/app' },
    chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com/' },
    claude: { label: 'Claude', url: 'https://claude.ai/new' },
    perplexity: { label: 'Perplexity', url: 'https://www.perplexity.ai/' },
  };

  ipcMain.handle('tools:copyText', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  ipcMain.handle('tools:readClipboard', () => ({
    ok: true,
    text: clipboard.readText() || '',
  }));

  // 임베디드 웹 AI 패널: 도구 화면 오른쪽에 Gemini/ChatGPT/Claude를 바로 띄움
  const findOwnerTabId = (sender) => {
    for (const [id, tab] of tabs.entries()) {
      try {
        if (tab.view && tab.view.webContents && tab.view.webContents.id === sender.id) return id;
      } catch {
        // ignore
      }
    }
    return null;
  };
  ipcMain.handle('extAi:show', (e, payload = {}) => {
    const tabId = findOwnerTabId(e.sender);
    if (!tabId) return { ok: false, error: '도구 탭을 찾지 못했습니다.' };
    return externalAiPanel.show({ tabId, provider: payload.provider, rect: payload.rect });
  });
  ipcMain.handle('extAi:setRect', (_e, payload = {}) => {
    externalAiPanel.setRect(payload.rect);
    return { ok: true };
  });
  ipcMain.handle('extAi:hide', () => {
    externalAiPanel.hide();
    return { ok: true };
  });
  ipcMain.handle('extAi:insertPrompt', (_e, payload = {}) => externalAiPanel.insertPrompt(payload));
  ipcMain.handle('extAi:grabAnswer', (_e, payload = {}) => externalAiPanel.grabAnswer(payload));
  ipcMain.handle('extAi:reload', (_e, payload = {}) => externalAiPanel.reload(payload));
  ipcMain.handle('extAi:openBrowser', (_e, payload = {}) => externalAiPanel.openInBrowser(payload));

  ipcMain.handle('tools:openExternalAi', async (_e, payload = {}) => {
    const providerKey = String((payload && payload.provider) || 'gemini').toLowerCase();
    const entry = EXTERNAL_AI_URLS[providerKey] || EXTERNAL_AI_URLS.gemini;
    const promptText = String((payload && payload.promptText) || '');
    if (promptText) {
      clipboard.writeText(promptText);
    }
    try {
      await shell.openExternal(entry.url);
      return { ok: true, provider: providerKey, label: entry.label, url: entry.url, copied: Boolean(promptText) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : '브라우저를 열지 못했습니다.' };
    }
  });

  ipcMain.handle('neisAuto:getSessionStatus', async () => {
    const cfg = store.getAll();
    const portalTab = findTabByService('portal');
    const neisTab = findTabByService('neis');
    let neisReady = false;
    let portalReady = false;
    if (neisTab && !neisTab.view.webContents.isDestroyed()) {
      try {
        const ui = await isServiceUiReady(neisTab.view.webContents, 'neis');
        neisReady = Boolean(ui && ui.ready);
      } catch {
        neisReady = !neisTab.isLoading;
      }
    }
    if (portalTab && !portalTab.view.webContents.isDestroyed()) {
      try {
        const ui = await isServiceUiReady(portalTab.view.webContents, 'portal');
        portalReady = Boolean(ui && ui.ready);
      } catch {
        portalReady = !portalTab.isLoading;
      }
    }
    return {
      ok: true,
      hasOffice: Boolean(cfg.officeCode),
      portalOpen: Boolean(portalTab),
      portalReady,
      neisOpen: Boolean(neisTab),
      neisReady,
      keepAliveEnabled: Boolean(cfg.keepAlive && cfg.keepAlive.enabled),
      remainingSeconds: keepAliveStatus.remainingSeconds,
      secondAuthSeconds: keepAliveStatus.secondAuthSeconds,
      extendCount: keepAliveStatus.extendCount || 0,
    };
  });

  ipcMain.handle('neisAuto:openPortalLogin', () => {
    const cfg = store.getAll();
    if (!cfg.officeCode) {
      setPowerBarState(true);
      sendToast('먼저 상단에서 소속 교육청을 선택한 뒤 업무포털 로그인을 진행해 주세요.', 'warn');
      return { ok: false, error: '소속 교육청을 먼저 선택해 주세요.' };
    }
    const url = getServiceUrl('portal');
    createOrFocusTab({ id: 'portal', key: 'portal', title: '업무포털', url, isService: true });
    sendToast('🔑 업무포털 로그인 화면을 열었습니다. 로그인 완료 후 [나이스자동입력기] 탭으로 돌아와 주세요.', 'info');
    return { ok: true };
  });

  ipcMain.handle('neisAuto:extendSessionNow', async () => {
    await runKeepAliveAcrossServices(true);
    return {
      ok: true,
      remainingSeconds: keepAliveStatus.remainingSeconds,
      secondAuthSeconds: keepAliveStatus.secondAuthSeconds,
      extendCount: keepAliveStatus.extendCount || 0,
    };
  });

  ipcMain.handle('neisAuto:copyText', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });

  ipcMain.handle('neisAuto:readClipboard', () => ({
    ok: true,
    text: clipboard.readText() || '',
  }));

  ipcMain.handle('neisAuto:importFile', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '학생 명렬·내용 엑셀(.xlsx) 또는 CSV 파일 불러오기',
      properties: ['openFile'],
      filters: [
        { name: '엑셀 · CSV 파일 (*.xlsx, *.csv, *.tsv, *.txt)', extensions: ['xlsx', 'csv', 'tsv', 'txt'] },
      ],
    });
    if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };
    try {
      const res = importStudentsFromFile(filePaths[0]);
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('neisAuto:exportCsv', async (_e, payload = {}) => {
    const safeName = String(payload.fileName || '나이스자동입력_백업')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .trim()
      .slice(0, 50) || '나이스자동입력_백업';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '엑셀 호환 CSV 파일로 저장',
      defaultPath: `${safeName}.csv`,
      filters: [{ name: 'Excel CSV 파일 (*.csv)', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      const buf = buildCsvBuffer(payload.students || []);
      fs.writeFileSync(filePath, buf);
      recordCompletedDownload(filePath);
      sendToast(`CSV 파일로 저장했습니다: ${path.basename(filePath)}`, 'success');
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('neisAuto:listModels', async (_e, payload = {}) => {
    const cur = store.getNeisAutoState();
    const provider = String((payload && payload.provider) || 'gemini');
    const savedKey = (cur.aiConfig && cur.aiConfig.keys && cur.aiConfig.keys[provider]) || (provider === 'gemini' ? cur.geminiApiKey : '');
    const apiKey = payload.apiKey !== undefined ? payload.apiKey : savedKey;
    return listProviderModels(provider, apiKey, { forceRefresh: Boolean(payload.forceRefresh) });
  });

  ipcMain.handle('neisAuto:ai', async (_e, req = {}) => {
    const cur = store.getNeisAutoState();
    const apiKey = req.apiKey !== undefined ? req.apiKey : cur.geminiApiKey;
    const model = req.model || cur.geminiModel || 'auto';
    return generateNeisEntryAi({
      aiConfig: req.aiConfig || cur.aiConfig,
      apiKey,
      model,
      action: req.action || 'generate',
      mode: req.mode || 'setuk',
      subArea: req.subArea || 'auto',
      subject: req.subject || '',
      maxBytes: Number(req.maxBytes) || 1500,
      student: req.student || {},
      extraInstruction: req.extraInstruction || '',
      nugaLogs: Array.isArray(req.nugaLogs) ? req.nugaLogs : [],
    });
  });

  // 영역 + 창체 세부영역별 4세대 나이스 자동 이동 명세 (실제 4세대 나이스 학급담임 메뉴명 기준)
  function getNeisRouteSpec(modeId = 'setuk', subArea = 'auto') {
    const sub = subArea || 'auto';
    if (modeId === 'creative' || modeId === 'creativeNuga') {
      if (sub === 'club') {
        return {
          titleRe: /동아리활동/,
          menuPath: ['동아리담임', '창의적체험활동', '동아리활동관리'],
          keywords: ['동아리활동관리', '동아리활동'],
          label: '동아리활동관리',
          preStepTab: '동아리활동관리',
          subTabForRoster: '학생부자료기록',
        };
      }
      if (sub === 'career') {
        return {
          titleRe: /진로활동/,
          menuPath: ['학급담임', '창의적체험활동', '진로활동관리'],
          keywords: ['진로활동관리', '진로활동'],
          label: '진로활동관리',
          subTabForRoster: '학생부자료기록',
        };
      }
      return {
        titleRe: /자율.?자치|자율활동/,
        menuPath: ['학급담임', '창의적체험활동', '자율·자치활동(자율활동)관리'],
        keywords: ['자율·자치활동(자율활동)관리', '자율자치활동(자율활동)관리', '자율·자치활동관리', '자율활동관리'],
        label: '자율·자치활동(자율활동)관리',
        subTabForRoster: '학생부자료기록',
      };
    }
    if (modeId === 'behavior' || modeId === 'behaviorNuga') {
      return {
        titleRe: /행동특성/,
        menuPath: ['학급담임', '행동특성및종합의견'],
        keywords: ['행동특성및종합의견', '행동특성 및 종합의견', '행동특성'],
        label: '행동특성및종합의견',
        subTabForRoster: '',
      };
    }
    if (modeId === 'attendance') {
      return {
        titleRe: /출결관리|출결특기/,
        menuPath: ['학급담임', '출결관리', '출결관리'],
        keywords: ['출결관리', '학급별출결관리', '출결특기사항'],
        label: '출결관리',
        subTabForRoster: ['출결특기사항등록', '출결특기사항'],
      };
    }
    return {
      titleRe: /과목별.?세부능력|세부능력.?및.?특기사항/,
      menuPath: ['교과담임', '성적처리', '과목별세부능력및특기사항'],
      keywords: ['과목별세부능력및특기사항', '세부능력및특기사항', '과목별세특'],
      label: '과목별세부능력및특기사항',
      subTabForRoster: '',
    };
  }

  /**
   * 사용자가 나이스 탭을 직접 켜지 않아도 해당 메뉴로 자동 이동 → 서브탭 전환 → [조회] 클릭까지 자동 준비!
   */
  async function ensureNeisModeScreenReady({ mode = 'setuk', subArea = 'auto', subject = '', groupSelection = null, wantNuga = false, autoSearch = true, keepOnNeis = false } = {}) {
    const prevTabId = activeTabId;
    const restoreView = () => {
      if (!keepOnNeis && prevTabId && tabs.has(prevTabId) && activeTabId !== prevTabId) {
        activeTabId = prevTabId;
        layoutActiveView();
        broadcastState(true);
      }
    };

    let neisTab = findTabByService('neis');
    if (!neisTab || neisTab.view.webContents.isDestroyed()) {
      // 업무포털이 열려 있으면 SSO로 나이스 자동 실행 시도
      const portalTab = findTabByService('portal');
      if (portalTab && !portalTab.view.webContents.isDestroyed()) {
        const prevIds = new Set(tabs.keys());
        activeTabId = portalTab.id;
        layoutActiveView();
        broadcastState(true);
        const launched = await launchServiceInPortalView(portalTab.view.webContents, 'neis');
        if (launched && launched.matched) {
          sendToast('[나이스] 업무포털에서 나이스를 자동으로 여는 중…', 'info');
          const t0 = Date.now();
          let loginPageSeenAt = 0;
          while (Date.now() - t0 < 16000) {
            neisTab = findTabByService('neis') || Array.from(tabs.values()).find((t) => !prevIds.has(t.id) && !t.isTool);
            if (neisTab && !neisTab.view.webContents.isDestroyed()) {
              const curUrl = getLiveTabUrl(neisTab);
              const isSsoRedirect = !curUrl || curUrl === 'about:blank' || (/sso|redirect|authcheck/i.test(curUrl) && !/main\.(do|jsp)/i.test(curUrl));
              const ui = await isServiceUiReady(neisTab.view.webContents, 'neis');
              if (ui && ui.ready) break;
              if (!isSsoRedirect && !neisTab.isLoading && ui && ui.loginPage) {
                if (!loginPageSeenAt) loginPageSeenAt = Date.now();
                // SSO 자동 리다이렉트가 아닌 실제 로그인 화면에 3.5초 이상 머무를 때만 로그인 요청
                if (Date.now() - loginPageSeenAt >= 3500) {
                  activeTabId = neisTab.id;
                  layoutActiveView();
                  broadcastState(true);
                  return { ok: false, error: '나이스 로그인이 필요합니다. 로그인 후 다시 버튼을 눌러 주세요.' };
                }
              } else {
                loginPageSeenAt = 0;
              }
            }
            await new Promise((r) => setTimeout(r, 250));
          }
        }
      }
    }

    if (!neisTab || neisTab.view.webContents.isDestroyed()) {
      const cfg = store.getAll();
      const portalTab = findTabByService('portal');
      if ((!portalTab || portalTab.view.webContents.isDestroyed()) && cfg.officeCode) {
        const portalUrl = getServiceUrl('portal');
        createOrFocusTab({ id: 'portal', key: 'portal', title: '업무포털', url: portalUrl, isService: true });
        sendToast('🔑 업무포털 로그인이 필요합니다. 로그인을 마친 뒤 나이스자동입력기로 돌아와 다시 눌러 주세요.', 'warn');
        return { ok: false, openedPortal: true, error: '업무포털 로그인 화면을 열었습니다. 로그인 완료 후 다시 버튼을 눌러 주세요.' };
      }
      restoreView();
      return { ok: false, error: '업무포털 로그인 후 나이스가 연결되어야 합니다. 먼저 업무포털에 로그인해 주세요.' };
    }

    const wc = neisTab.view.webContents;
    const spec = getNeisRouteSpec(mode, subArea);
    let probe = await probeNeisCurrentScreenInView(wc);
    const alreadyOnScreen = Boolean(probe && probe.title && spec.titleRe.test(probe.title));

    const initialTabIds = new Set(tabs.keys());
    const findNewAuthPopupTab = () => {
      for (const [tid, tObj] of tabs.entries()) {
        if (!initialTabIds.has(tid) && !tObj.isTool && tObj.view && !tObj.view.webContents.isDestroyed()) {
          return tid;
        }
      }
      return null;
    };
    const hasExternalAuthPopup = () => Boolean(findNewAuthPopupTab())
      || BrowserWindow.getAllWindows().some((w) => w !== mainWindow && !w.isDestroyed());

    const waitIfSecondAuth = async (curProbe) => {
      if (!(curProbe && curProbe.needsSecondAuth) && !hasExternalAuthPopup()) return { waited: false, ok: true, probe: curProbe };
      // 2차 인증(인앱 모달 또는 팝업 탭/창)이 뜨면 인증 창을 가리지 않고 유지하며, 선생님이 인증을 마치실 때까지 최대 120초 대기 후 자동 재개!
      const popupTabId = findNewAuthPopupTab();
      const targetFocusId = popupTabId || neisTab.id;
      if (activeTabId !== targetFocusId) {
        activeTabId = targetFocusId;
        layoutActiveView();
        broadcastState(true);
      }
      sendToast('🔐 나이스 2차 인증이 필요합니다. 인증을 완료하시면 자동으로 이어서 조회·불러옵니다! (최대 2분 대기)', 'warn');
      const authStart = Date.now();
      let latest = curProbe;
      while (Date.now() - authStart < 120000) {
        await new Promise((r) => setTimeout(r, 600));
        if (wc.isDestroyed()) return { waited: true, ok: false, error: '나이스 탭이 닫혔습니다.' };
        latest = await probeNeisCurrentScreenInView(wc);
        if (!latest.needsSecondAuth && !hasExternalAuthPopup()) {
          // 인증 완료 직후 나이스 탭으로 포커스 복귀
          if (activeTabId !== neisTab.id) {
            activeTabId = neisTab.id;
            layoutActiveView();
            broadcastState(true);
          }
          await new Promise((r) => setTimeout(r, 600));
          latest = await probeNeisCurrentScreenInView(wc);
          return { waited: true, ok: true, probe: latest };
        }
      }
      return { waited: true, ok: false, keepOnAuth: true, error: '2차 인증 대기 시간(2분)이 초과되었습니다. 인증 완료 후 다시 버튼을 눌러 주세요.' };
    };

    if (!alreadyOnScreen) {
      // 나이스 메뉴 클릭은 뷰가 활성화된 상태에서 가장 정확하므로 잠시 전환 후 이동
      activeTabId = neisTab.id;
      layoutActiveView();
      broadcastState(true);
      await new Promise((r) => setTimeout(r, 150));

      sendToast(`[나이스] '${spec.label}' 화면으로 자동 이동하는 중…`, 'info');
      await navigateToMenuInView(() => wc, {
        service: 'neis',
        menuPath: spec.menuPath,
        keywords: spec.keywords,
        label: spec.label,
      });

      const waitStart = Date.now();
      while (Date.now() - waitStart < 4500) {
        await new Promise((r) => setTimeout(r, 320));
        if (wc.isDestroyed()) break;
        probe = await probeNeisCurrentScreenInView(wc);
        if (probe.needsSecondAuth || hasExternalAuthPopup()) {
          const authRes = await waitIfSecondAuth(probe);
          if (!authRes.ok) {
            return { ok: false, error: authRes.error, keepCurrentTab: true };
          }
          probe = authRes.probe;
          // 2차 인증 직후 목표 화면이 자동 열리지 않았으면 2.5초 대기 후 메뉴를 한 번 더 자동 클릭!
          const afterAuthStart = Date.now();
          while (Date.now() - afterAuthStart < 2500 && !(probe && probe.title && spec.titleRe.test(probe.title))) {
            await new Promise((r) => setTimeout(r, 300));
            probe = await probeNeisCurrentScreenInView(wc);
          }
          if (!(probe && probe.title && spec.titleRe.test(probe.title))) {
            await navigateToMenuInView(() => wc, {
              service: 'neis',
              menuPath: spec.menuPath,
              keywords: spec.keywords,
              label: spec.label,
            });
            const retryWait = Date.now();
            while (Date.now() - retryWait < 3500 && !(probe && probe.title && spec.titleRe.test(probe.title))) {
              await new Promise((r) => setTimeout(r, 300));
              probe = await probeNeisCurrentScreenInView(wc);
            }
          }
          break;
        }
        if (probe && probe.title && spec.titleRe.test(probe.title)) break;
      }
    } else if (probe.needsSecondAuth || hasExternalAuthPopup()) {
      const authRes = await waitIfSecondAuth(probe);
      if (!authRes.ok) {
        return { ok: false, error: authRes.error, keepCurrentTab: true };
      }
      probe = authRes.probe;
    }

    // 목표 화면에 도달하지 못하고 홈 화면(월간일정/학교일지)에 머물러 있으면 학교일지 오클릭 방지 위해 즉시 중단!
    probe = await probeNeisCurrentScreenInView(wc);
    const isHomeDashboard = Boolean(probe && /월간일정|학교일지|전달사항/.test(probe.title || ''))
      && !(probe && spec.titleRe.test(probe.title || ''));
    if (isHomeDashboard || !(probe && spec.titleRe.test(probe.title || ''))) {
      return {
        ok: false,
        error: `나이스에서 '${spec.label}' 화면이 아직 열리지 않았습니다. 좌측 메뉴에서 '${spec.label}'을 한 번 클릭한 뒤 다시 시도해 주세요.`,
        keepCurrentTab: true,
      };
    }

    const focusNeisView = async (waitMs = 220) => {
      if (activeTabId !== neisTab.id) {
        activeTabId = neisTab.id;
        layoutActiveView();
        broadcastState(true);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    };

    // 프로세스 스텝 바(예: 동아리활동관리 상단 5단계 중 마지막 [동아리활동관리] 버튼)가 있으면 먼저 전환!
    if (spec.preStepTab) {
      await focusNeisView(200);
      const stepRes = await clickNeisSubTabInView(wc, spec.preStepTab, { isStepperButton: true });
      if (stepRes && stepRes.ok && !stepRes.alreadyActive) {
        await new Promise((r) => setTimeout(r, 900));
      }
    }

    // [누가기록] / [학생부자료기록] / [출결특기사항등록] 서브탭 자동 전환 + 초기 콤보(*학년도) 바인딩 대기
    if (wantNuga) {
      await focusNeisView(200);
      const subRes = await clickNeisSubTabInView(wc, '누가기록');
      if (subRes && subRes.ok && !subRes.alreadyActive) {
        // 누가기록 탭 전환 직후 *학년도(2026) 및 활동일자 표가 자동 로드될 때까지 최대 2.4초 대기!
        const initWait = Date.now();
        while (Date.now() - initWait < 2400) {
          await new Promise((r) => setTimeout(r, 260));
          if (wc.isDestroyed()) break;
          const p0 = await probeNeisCurrentScreenInView(wc);
          if (p0 && (p0.hasDateRows || p0.hasStudentRows)) break;
        }
      }
    } else if (spec.subTabForRoster) {
      await focusNeisView(200);
      const subRes = await clickNeisSubTabInView(wc, spec.subTabForRoster);
      if (subRes && subRes.ok && !subRes.alreadyActive) {
        // [학생부자료기록] / [출결특기사항등록] 전환 직후 담임 반 자동 조회가 끝날 때까지 최대 2.2초 대기!
        const subWait = Date.now();
        while (Date.now() - subWait < 2200) {
          await new Promise((r) => setTimeout(r, 260));
          if (wc.isDestroyed()) break;
          const p0 = await probeNeisCurrentScreenInView(wc);
          if (p0 && p0.hasStudentRows) break;
        }
      }
    }

    // 특정 부서명(동아리)·반/과목이 지정돼 있으면 나이스 상단 콤보를 해당 항목으로 자동 전환 + [조회] 실행!
    let groupSwitched = false;
    if (groupSelection && (groupSelection.value || groupSelection.label)) {
      await focusNeisView(200);
      const swRes = await selectNeisFilterGroupInView(wc, groupSelection);
      if (swRes && swRes.permissionError) {
        restoreView();
        return {
          ok: false,
          permissionError: true,
          error: `나이스 [${spec.label}] 자료권한이 존재하지 않습니다 (CM000).`,
        };
      }
      if (swRes && swRes.ok) {
        groupSwitched = true;
        const gs0 = Date.now();
        while (Date.now() - gs0 < 2800) {
          await new Promise((r) => setTimeout(r, 240));
          if (wc.isDestroyed()) break;
          probe = await probeNeisCurrentScreenInView(wc);
          if ((wantNuga && (probe.hasDateRows || probe.hasStudentRows)) || (!wantNuga && probe.hasStudentRows)) break;
        }
      }
    }

    // 데이터가 아직 조회되지 않았으면 필수 콤보박스 자동 선택 + [조회] 버튼 자동 클릭
    const allowAutoPickCombo = mode === 'setuk' || (mode === 'creative' && subArea === 'club');
    if (autoSearch && !groupSwitched) {
      probe = await probeNeisCurrentScreenInView(wc);
      if (probe.needsSecondAuth || hasExternalAuthPopup()) {
        const authRes = await waitIfSecondAuth(probe);
        if (!authRes.ok) {
          return { ok: false, error: authRes.error, keepCurrentTab: true };
        }
        probe = authRes.probe;
      }
      const needsSearch = wantNuga
        ? (!probe.hasDateRows && !probe.hasStudentRows)
        : !probe.hasStudentRows;
      if (needsSearch) {
        await focusNeisView(220);
        let searchRes = await clickNeisSearchButtonInView(wc, { preferredSubject: subject, forcePickAll: false, allowAutoPickCombo });
        if (searchRes && searchRes.requiredFieldError) {
          // 필수 콤보가 늦게 바인딩된 경우: 알림 닫고 750ms 대기 후 [조회] 재시도
          await new Promise((r) => setTimeout(r, 750));
          searchRes = await clickNeisSearchButtonInView(wc, { preferredSubject: subject, forcePickAll: allowAutoPickCombo, allowAutoPickCombo });
        }
        if (searchRes && searchRes.permissionError) {
          // 담임 화면에서 알림창 뒤로 이미 학생 명렬(Total 23 등)이 정상 로드된 경우에는 그대로 진행!
          const afterPermProbe = await probeNeisCurrentScreenInView(wc);
          if (!(afterPermProbe && afterPermProbe.hasStudentRows)) {
            restoreView();
            return {
              ok: false,
              permissionError: true,
              error: `나이스 [${spec.label}] 자료권한이 존재하지 않습니다 (CM000). 나이스에서 담당 학급·동아리·과목 권한을 확인해 주세요.`,
            };
          }
        }
        const s0 = Date.now();
        while (Date.now() - s0 < 3000) {
          await new Promise((r) => setTimeout(r, 260));
          if (wc.isDestroyed()) break;
          const permCheck = await checkAndDismissNeisAlertInView(wc, { dismissOnPermission: true });
          if (permCheck && permCheck.permissionError) {
            restoreView();
            return {
              ok: false,
              permissionError: true,
              error: `나이스 [${spec.label}] 자료권한이 존재하지 않습니다 (CM000). 나이스에서 담당 학급·동아리·과목 권한을 확인해 주세요.`,
            };
          }
          probe = await probeNeisCurrentScreenInView(wc);
          if (probe.needsSecondAuth || hasExternalAuthPopup()) {
            const authRes = await waitIfSecondAuth(probe);
            if (!authRes.ok) {
              return { ok: false, error: authRes.error, keepCurrentTab: true };
            }
            probe = authRes.probe;
          }
          if ((wantNuga && (probe.hasDateRows || probe.hasStudentRows)) || (!wantNuga && probe.hasStudentRows)) break;
        }
      }
    }

    return { ok: true, neisTab, spec, alreadyOnScreen, restoreView };
  }

  ipcMain.handle('neisAuto:navigateMenu', async (_e, payload = {}) => {
    const modeId = String(payload.mode || 'setuk');
    const subArea = String(payload.subArea || 'auto');
    const wantNuga = modeId === 'creativeNuga' || modeId === 'behaviorNuga';
    const ready = await ensureNeisModeScreenReady({
      mode: modeId,
      subArea,
      wantNuga,
      autoSearch: true,
      keepOnNeis: true,
    });
    if (!ready.ok) {
      sendToast(ready.error || '나이스 화면을 열지 못했습니다.', 'warn');
      return { ok: false, error: ready.error };
    }
    activeTabId = ready.neisTab.id;
    layoutActiveView();
    broadcastState(true);
    return { ok: true };
  });

  ipcMain.handle('neisAuto:prepareScreen', async (_e, payload = {}) => {
    const ready = await ensureNeisModeScreenReady({
      mode: String(payload.mode || 'setuk'),
      subArea: String(payload.subArea || 'auto'),
      subject: String(payload.subject || ''),
      groupSelection: payload.groupSelection || null,
      wantNuga: Boolean(payload.wantNuga),
      autoSearch: payload.autoSearch !== false,
      keepOnNeis: Boolean(payload.keepOnNeis),
    });
    if (!ready.ok) return { ok: false, error: ready.error };
    return { ok: true, label: ready.spec.label };
  });

  ipcMain.handle('neisAuto:switchGroup', async (_e, payload = {}) => {
    const modeId = String((payload && payload.mode) || 'setuk');
    const subArea = String((payload && payload.subArea) || 'auto');
    const subject = String((payload && payload.subject) || '');
    const groupSelection = (payload && payload.groupSelection) || null;
    const keepOnNeis = Boolean(payload && payload.keepOnNeis);
    const ready = await ensureNeisModeScreenReady({
      mode: modeId,
      subArea,
      subject,
      groupSelection,
      wantNuga: false,
      autoSearch: true,
      keepOnNeis,
    });
    if (!ready.ok) return { ok: false, error: ready.error, students: [], filterGroups: [] };
    const neisTab = ready.neisTab;
    try {
      const modeMeta = NEIS_MODES.find((m) => m.id === modeId) || null;
      const res = await readNeisRosterFromView(neisTab.view.webContents, {
        mode: modeId,
        subArea,
        columnHints: modeMeta ? modeMeta.columnHints : [],
        fastCprOnly: false,
      });
      const fgRes = keepOnNeis ? null : await readNeisFilterGroupsInView(neisTab.view.webContents);
      return {
        ...res,
        filterGroups: (fgRes && fgRes.groups) || [],
      };
    } finally {
      if (!keepOnNeis) ready.restoreView();
    }
  });

  ipcMain.handle('neisAuto:restoreToolTab', () => {
    const toolTab = tabs.get('tool-neis-auto');
    if (toolTab && !toolTab.view.webContents.isDestroyed()) {
      activeTabId = toolTab.id;
      layoutActiveView();
      broadcastState(true);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('neisAuto:readRoster', async (_e, payload = {}) => {
    const modeId = String((payload && payload.mode) || '');
    const subArea = String((payload && payload.subArea) || 'auto');
    const subject = String((payload && payload.subject) || '');
    const autoNavigate = payload && payload.autoNavigate !== false;
    const isNugaMode = modeId === 'creativeNuga' || modeId === 'behaviorNuga';

    let neisTab = findTabByService('neis');
    let restoreView = () => {};

    if (autoNavigate && modeId) {
      const ready = await ensureNeisModeScreenReady({
        mode: modeId,
        subArea,
        subject,
        groupSelection: (payload && payload.groupSelection) || null,
        wantNuga: isNugaMode,
        autoSearch: true,
        keepOnNeis: false,
      });
      if (!ready.ok) return { ok: false, error: ready.error, students: [] };
      neisTab = ready.neisTab;
      restoreView = ready.restoreView;
    } else if (!neisTab || neisTab.view.webContents.isDestroyed()) {
      return { ok: false, error: '열려 있는 나이스 탭이 없습니다. 먼저 나이스에 로그인해 주세요.', students: [] };
    }

    try {
      const modeMeta = NEIS_MODES.find((m) => m.id === modeId) || null;
      let res = await readNeisRosterFromView(neisTab.view.webContents, {
        mode: modeId,
        subArea,
        columnHints: modeMeta ? modeMeta.columnHints : [],
        fastCprOnly: Boolean(payload && payload.fastCprOnly),
      });
      // 안전망: 자동 이동 모드인데 아직 학생 명렬이 안 읽혔으면 필수 콤보 선택 + [조회]를 한 번 더 누르고 최대 2.6초 대기 후 재시도!
      if (autoNavigate && !payload.fastCprOnly && (!res || !res.ok || !Array.isArray(res.students) || res.students.length === 0)) {
        if (activeTabId !== neisTab.id) {
          activeTabId = neisTab.id;
          layoutActiveView();
          broadcastState(true);
          await new Promise((r) => setTimeout(r, 220));
        }
        const retrySearch = await clickNeisSearchButtonInView(neisTab.view.webContents, { preferredSubject: subject, forcePickAll: true });
        if (retrySearch && retrySearch.ok) {
          const waitRetry = Date.now();
          while (Date.now() - waitRetry < 2600) {
            await new Promise((r) => setTimeout(r, 300));
            const p = await probeNeisCurrentScreenInView(neisTab.view.webContents);
            if (p && p.hasStudentRows) break;
          }
          res = await readNeisRosterFromView(neisTab.view.webContents, {
            mode: modeId,
            subArea,
            columnHints: modeMeta ? modeMeta.columnHints : [],
            fastCprOnly: false,
          });
        }
      }
      try {
        const logPath = path.join(app.getPath('userData'), 'neis-roster-debug.log');
        const hasUsefulDebug = Boolean(!payload.fastCprOnly || res.ok || (res.debug && res.debug.allGridDebug && res.debug.allGridDebug.length > 0));
        if (hasUsefulDebug || !fs.existsSync(logPath)) {
          fs.writeFileSync(
            logPath,
            JSON.stringify({
              ts: new Date().toISOString(),
              mode: modeId,
              subArea,
              ok: res.ok,
              source: res.source || '',
              count: Array.isArray(res.students) ? res.students.length : 0,
              nonEmptyTextCount: Array.isArray(res.students) ? res.students.filter((s) => s && s.text).length : 0,
              notice: res.notice || '',
              debug: res.debug || null,
            }, null, 2),
            'utf8',
          );
        }
      } catch {
        // ignore
      }
      if (!payload.fastCprOnly) {
        try {
          const fgRes = await readNeisFilterGroupsInView(neisTab.view.webContents);
          if (fgRes && Array.isArray(fgRes.groups) && fgRes.groups.length > 0) {
            res.filterGroups = fgRes.groups;
          }
        } catch {
          // ignore
        }
      }
      return res;
    } finally {
      if (autoNavigate) restoreView();
    }
  });

  ipcMain.handle('neisAuto:readActivityDates', async (_e, payload = {}) => {
    const modeId = String((payload && payload.mode) || '');
    const subArea = String((payload && payload.subArea) || 'auto');
    const autoNavigate = Boolean(payload && payload.autoNavigate);

    let neisTab = findTabByService('neis');
    let restoreView = () => {};

    if (autoNavigate && modeId) {
      const ready = await ensureNeisModeScreenReady({
        mode: modeId,
        subArea,
        wantNuga: true,
        autoSearch: true,
        keepOnNeis: false,
      });
      if (!ready.ok) return { ok: false, error: ready.error, dates: [] };
      neisTab = ready.neisTab;
      restoreView = ready.restoreView;
    } else if (!neisTab || neisTab.view.webContents.isDestroyed()) {
      return { ok: false, error: '열려 있는 나이스 탭이 없습니다. 먼저 나이스에 로그인해 주세요.', dates: [] };
    }

    try {
      const res = await readNeisActivityDatesFromView(neisTab.view.webContents);
      try {
        const logPath = path.join(app.getPath('userData'), 'neis-dates-debug.log');
        fs.writeFileSync(
          logPath,
          JSON.stringify({
            ts: new Date().toISOString(),
            mode: modeId,
            subArea,
            ok: res.ok,
            source: res.source || '',
            count: Array.isArray(res.dates) ? res.dates.length : 0,
            sample: Array.isArray(res.dates) ? res.dates.slice(0, 5) : [],
            debug: res.debug || null,
          }, null, 2),
          'utf8',
        );
      } catch {
        // ignore
      }
      if (!payload.fastCprOnly) {
        try {
          const fgRes = await readNeisFilterGroupsInView(neisTab.view.webContents);
          if (fgRes && Array.isArray(fgRes.groups) && fgRes.groups.length > 0) {
            res.filterGroups = fgRes.groups;
          }
        } catch {
          // ignore
        }
      }
      return res;
    } finally {
      if (autoNavigate) restoreView();
    }
  });

  ipcMain.handle('neisAuto:selectActivityDate', async (_e, payload = {}) => {
    const neisTab = findTabByService('neis');
    if (!neisTab || neisTab.view.webContents.isDestroyed()) {
      return { ok: false, reason: '열려 있는 나이스 탭이 없습니다.' };
    }
    const res = await selectNeisActivityDateInView(neisTab.view.webContents, payload);
    return res;
  });

  ipcMain.handle('neisAuto:clickSubTab', async (_e, payload = {}) => {
    const neisTab = findTabByService('neis');
    if (!neisTab || neisTab.view.webContents.isDestroyed()) {
      return { ok: false, reason: '열려 있는 나이스 탭이 없습니다.' };
    }
    return clickNeisSubTabInView(neisTab.view.webContents, payload.tabLabel || '누가기록');
  });

  ipcMain.handle('neisAuto:fillOne', async (_e, payload = {}) => {
    const modeId = String(payload.mode || 'setuk');
    const subArea = String(payload.subArea || 'auto');
    const isNugaMode = modeId === 'creativeNuga' || modeId === 'behaviorNuga';
    const ready = await ensureNeisModeScreenReady({
      mode: modeId,
      subArea,
      subject: String(payload.subject || ''),
      groupSelection: payload.groupSelection || null,
      wantNuga: isNugaMode,
      autoSearch: true,
      keepOnNeis: true,
    });
    if (!ready.ok) {
      sendToast(ready.error || '나이스 화면을 열지 못했습니다.', 'warn');
      return { ok: false, reason: ready.error };
    }
    const neisTab = ready.neisTab;
    activeTabId = neisTab.id;
    layoutActiveView();
    broadcastState(true);
    await new Promise((r) => setTimeout(r, 200));
    if (payload.activityDate && (payload.activityDate.ymd || payload.activityDate.dateLabel)) {
      await selectNeisActivityDateInView(neisTab.view.webContents, payload.activityDate);
    }
    const modeMeta = NEIS_MODES.find((m) => m.id === modeId) || NEIS_MODES[0];
    const res = await fillSingleNeisStudentInView(neisTab.view.webContents, payload.student, {
      mode: modeMeta.id,
      fillStrategy: payload.fillStrategy || 'overwrite',
      columnHints: modeMeta.columnHints,
      delayMs: Number(payload.delayMs) || 320,
    });
    if (res.ok && res.status === 'filled') {
      sendToast(`[나이스] '${payload.student.name}' 학생 내용을 입력했습니다. 확인 후 [저장]을 눌러 주세요.`, 'success');
    } else if (res.status === 'skipped_non_empty') {
      sendToast(`[나이스] '${payload.student.name}' 학생은 기존 내용이 있어 건너뛰었습니다.`, 'info');
    } else {
      sendToast(`[나이스] '${payload.student.name}' 입력 실패: ${res.reason || '화면 확인 필요'}`, 'warn');
    }
    return res;
  });

  ipcMain.handle('neisAuto:stopBatch', () => {
    neisBatchCancelled = true;
    return { ok: true };
  });

  ipcMain.handle('neisAuto:runAudit', (_e, payload = {}) => {
    const datasets = payload.datasets || (store.getNeisAutoState().datasets || {});
    const creativeSubArea = payload.creativeSubArea || store.getNeisAutoState().creativeSubArea || 'auto';
    const behaviorMaxBytes = Number(payload.behaviorMaxBytes || store.getNeisAutoState().behaviorMaxBytes) === 1500 ? 1500 : 900;
    const scopeMode = payload.scopeMode || 'all';
    const report = runCrossAuditDatasets(datasets, { creativeSubArea, scopeMode, behaviorMaxBytes });
    return { ok: true, ...report };
  });

  ipcMain.handle('neisAuto:autoFixTypos', (_e, payload = {}) => {
    const res = autoFixNeisTypos(payload.text || '', { mode: payload.mode || 'setuk' });
    return { ok: true, ...res };
  });

  ipcMain.handle('neisAuto:exportAuditCsv', async (_e, payload = {}) => {
    const safeName = String(payload.fileName || '생기부_종합점검_리포트')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .trim()
      .slice(0, 50) || '생기부_종합점검_리포트';
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: '생기부 점검 리포트 CSV 저장',
      defaultPath: `${safeName}.csv`,
      filters: [{ name: 'Excel CSV 파일 (*.csv)', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      const buf = buildAuditReportCsvBuffer(payload.items || []);
      fs.writeFileSync(filePath, buf);
      recordCompletedDownload(filePath);
      sendToast(`생기부 점검 리포트를 저장했습니다: ${path.basename(filePath)}`, 'success');
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('neisAuto:runBatch', async (event, payload = {}) => {
    const students = Array.isArray(payload.students) ? payload.students : [];
    const targets = students.filter((s) => s && String(s.name || '').trim() && String(s.text || '').trim());
    if (targets.length === 0) {
      return { ok: false, error: '입력할 학생 이름과 내용이 채워진 행이 없습니다.' };
    }

    const modeId = String(payload.mode || 'setuk');
    const subArea = String(payload.subArea || 'auto');
    const isNugaMode = modeId === 'creativeNuga' || modeId === 'behaviorNuga';
    const ready = await ensureNeisModeScreenReady({
      mode: modeId,
      subArea,
      subject: String(payload.subject || ''),
      groupSelection: payload.groupSelection || null,
      wantNuga: isNugaMode,
      autoSearch: true,
      keepOnNeis: true,
    });
    if (!ready.ok) {
      return { ok: false, error: ready.error };
    }
    const neisTab = ready.neisTab;

    neisBatchCancelled = false;
    activeTabId = neisTab.id;
    layoutActiveView();
    broadcastState(true);
    await new Promise((r) => setTimeout(r, 250));
    if (payload.activityDate && (payload.activityDate.ymd || payload.activityDate.dateLabel)) {
      await selectNeisActivityDateInView(neisTab.view.webContents, payload.activityDate);
    }

    const modeMeta = NEIS_MODES.find((m) => m.id === modeId) || NEIS_MODES[0];
    const summary = { ok: true, total: targets.length, filled: 0, skipped: 0, failed: 0, cancelled: false, details: [] };

    for (let i = 0; i < targets.length; i++) {
      if (neisBatchCancelled || neisTab.view.webContents.isDestroyed()) {
        summary.cancelled = true;
        break;
      }
      const st = targets[i];
      const res = await fillSingleNeisStudentInView(neisTab.view.webContents, st, {
        mode: modeMeta.id,
        fillStrategy: payload.fillStrategy || 'overwrite',
        columnHints: modeMeta.columnHints,
        delayMs: Number(payload.delayMs) || 320,
      });

      if (res.ok && res.status === 'filled') summary.filled++;
      else if (res.status === 'skipped_non_empty') summary.skipped++;
      else summary.failed++;

      summary.details.push({ grade: st.grade || '', classNo: st.classNo || '', no: st.no, name: st.name, ...res });
      try {
        if (!event.sender.isDestroyed()) {
          event.sender.send('neisAuto:progress', {
            current: i + 1,
            total: targets.length,
            student: { grade: st.grade || '', classNo: st.classNo || '', no: st.no, name: st.name },
            status: res.status,
            filled: summary.filled,
            skipped: summary.skipped,
            failed: summary.failed,
          });
        }
      } catch {
        // ignore
      }
    }

    sendToast(
      summary.cancelled
        ? `나이스 자동 입력 중지됨 (완료 ${summary.filled}명 / 건너뜀 ${summary.skipped}명)`
        : `나이스 자동 입력 완료! 입력 ${summary.filled}명 · 건너뜀 ${summary.skipped}명 · 미매칭 ${summary.failed}명 (내용 확인 후 [저장]을 눌러 주세요)`,
      summary.filled > 0 ? 'success' : 'warn',
    );
    return summary;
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

// 모든 웹 탭·팝업·도구에서 Ctrl+P 및 window.print()를 내장 실시간 인쇄 미리보기로 연결
app.on('web-contents-created', (_event, wc) => {
  printPreview.attachToWebContents(wc);
});

app.whenReady().then(() => {
  store = new ConfigStore(app.getPath('userData'));
  // Windows 시작 시 자동 실행 설정이 켜져 있으면 최신 실행 파일 경로로 동기화
  if (store.getAll().autoLaunchAtLogin) {
    applyAutoLaunchSetting(true);
  }
  attachDownloadListenerToSession(session.fromPartition(PARTITION));
  attachDownloadListenerToSession(session.defaultSession);
  printPreview.registerSessionPreload(session.fromPartition(PARTITION));
  registerIpcHandlers();
  createTray();
  createMainWindow();
  // 툴바에 포커스가 있는 상태에서 Ctrl+P를 눌러도 현재 활성 탭의 인쇄 미리보기를 실행
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.on('before-input-event', (ev, input) => {
      if (input.type !== 'keyDown') return;
      if ((input.control || input.meta) && !input.alt && String(input.key || '').toLowerCase() === 'p') {
        const curTab = activeTabId ? tabs.get(activeTabId) : null;
        if (curTab && curTab.view && !curTab.view.webContents.isDestroyed()) {
          ev.preventDefault();
          printPreview.openPrintPreview(curTab.view.webContents, { title: curTab.title });
        }
      }
    });
  }
  startKeepAliveScheduler();
  startUpdateCheckScheduler();
});

app.on('before-quit', () => {
  isQuitting = true;
  try { externalAiPanel.destroy(); } catch {}
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  if (updateCheckTimer) clearInterval(updateCheckTimer);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
