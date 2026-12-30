/**
 * 교무ON 내장 실시간 인쇄 미리보기 모듈
 * - Windows 11 기본 인쇄창의 "이 앱은 인쇄 미리 보기를 지원하지 않습니다" 문제를 해결
 * - 대상 webContents를 printToPDF로 즉시 렌더링해 Chromium PDF 뷰어로 실시간 미리보기 제공
 * - 용지/방향/여백/배율/배경색/프린터/매수/컬러 조절 + 바로 인쇄 + PDF 저장 + 시스템 인쇄창 지원
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BrowserWindow, dialog, ipcMain } = require('electron');

const PRINT_REQUEST_TOKEN = '__GYOMU_PRINT_PREVIEW_REQUEST__';

const PAGE_SIZE_INCHES = {
  A4: 'A4',
  Letter: 'Letter',
  Legal: 'Legal',
  B4: { width: 10.12, height: 14.33 },
};

const PAGE_SIZE_MICRONS = {
  A4: 'A4',
  Letter: 'Letter',
  Legal: 'Legal',
  B4: { width: 257000, height: 364000 },
};

const MARGIN_PRESETS = {
  default: { inches: 0.4, type: 'default' },
  narrow: { inches: 0.2, type: 'custom', microns: 5000 },
  none: { inches: 0, type: 'none' },
};

function createPrintPreviewManager({ getMainWindow, getAppIcon, onPdfSaved, sendToast }) {
  const sessions = new Map(); // previewWebContentsId -> { targetWc, offscreenWin, fixedPdfBuf, win, tempPdfPath, lastPdfBuf, title }
  const lastTriggerByWc = new Map(); // targetWcId -> timestamp
  let ipcRegistered = false;

  function cleanupSessionResources(sessionObj) {
    if (!sessionObj) return;
    cleanupTempFile(sessionObj.tempPdfPath);
    sessionObj.tempPdfPath = '';
    if (sessionObj.offscreenWin && !sessionObj.offscreenWin.isDestroyed()) {
      try { sessionObj.offscreenWin.close(); } catch {}
    }
    sessionObj.offscreenWin = null;
  }

  function cleanupTempFile(filePath) {
    if (!filePath) return;
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }
  }

  function makePdfOptions(opts = {}) {
    const pageKey = PAGE_SIZE_INCHES[opts.pageSize] ? opts.pageSize : 'A4';
    const marginKey = MARGIN_PRESETS[opts.margins] ? opts.margins : 'default';
    const m = MARGIN_PRESETS[marginKey];
    const scaleNum = Math.min(1.5, Math.max(0.4, (Number(opts.scale) || 100) / 100));
    return {
      pageSize: PAGE_SIZE_INCHES[pageKey],
      landscape: Boolean(opts.landscape),
      printBackground: opts.printBackground !== false,
      scale: scaleNum,
      margins: { top: m.inches, bottom: m.inches, left: m.inches, right: m.inches },
    };
  }

  function makePrintOptions(opts = {}) {
    const pageKey = PAGE_SIZE_MICRONS[opts.pageSize] ? opts.pageSize : 'A4';
    const marginKey = MARGIN_PRESETS[opts.margins] ? opts.margins : 'default';
    const m = MARGIN_PRESETS[marginKey];
    const scalePct = Math.min(150, Math.max(40, Math.round(Number(opts.scale) || 100)));
    const copies = Math.min(99, Math.max(1, parseInt(opts.copies, 10) || 1));
    const margins = m.type === 'custom'
      ? { marginType: 'custom', top: m.microns, bottom: m.microns, left: m.microns, right: m.microns }
      : { marginType: m.type };
    const out = {
      silent: true,
      printBackground: opts.printBackground !== false,
      color: opts.color !== false,
      landscape: Boolean(opts.landscape),
      scaleFactor: scalePct,
      copies,
      pageSize: PAGE_SIZE_MICRONS[pageKey],
      margins,
    };
    if (opts.deviceName) out.deviceName = String(opts.deviceName);
    return out;
  }

  async function renderSessionPdf(sessionObj, opts = {}) {
    if (!sessionObj) return { ok: false, error: '미리보기 세션이 만료되었습니다.' };
    try {
      // 1) 리포트 뷰어가 생성한 원본 PDF 바이트(blob: PDF 등)인 경우 그대로 실시간 미리보기 제공
      if (sessionObj.fixedPdfBuf && Buffer.isBuffer(sessionObj.fixedPdfBuf)) {
        if (!sessionObj.tempPdfPath || !fs.existsSync(sessionObj.tempPdfPath)) {
          const nextPath = path.join(os.tmpdir(), `gyomuon-print-${sessionObj.win.id}-${Date.now()}.pdf`);
          fs.writeFileSync(nextPath, sessionObj.fixedPdfBuf);
          sessionObj.tempPdfPath = nextPath;
        }
        sessionObj.lastPdfBuf = sessionObj.fixedPdfBuf;
        const fileUrl = `file:///${sessionObj.tempPdfPath.replace(/\\/g, '/')}#toolbar=1&navpanes=0&view=FitH`;
        return { ok: true, pdfUrl: fileUrl, bytes: sessionObj.fixedPdfBuf.length, isOriginalPdf: true };
      }
      // 2) HTML 캡처 오프스크린 창 또는 원본 webContents를 printToPDF로 렌더링
      const renderWc = (sessionObj.offscreenWin && !sessionObj.offscreenWin.isDestroyed())
        ? sessionObj.offscreenWin.webContents
        : sessionObj.targetWc;
      if (!renderWc || renderWc.isDestroyed()) {
        return { ok: false, error: '원본 화면이 이미 닫혔습니다.' };
      }
      const pdfBuf = await renderWc.printToPDF(makePdfOptions(opts));
      cleanupTempFile(sessionObj.tempPdfPath);
      const nextPath = path.join(os.tmpdir(), `gyomuon-print-${sessionObj.win.id}-${Date.now()}.pdf`);
      fs.writeFileSync(nextPath, pdfBuf);
      sessionObj.tempPdfPath = nextPath;
      sessionObj.lastPdfBuf = pdfBuf;
      const fileUrl = `file:///${nextPath.replace(/\\/g, '/')}#toolbar=1&navpanes=0&view=FitH`;
      return { ok: true, pdfUrl: fileUrl, bytes: pdfBuf.length };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  function getPrintableWc(sessionObj) {
    if (!sessionObj) return null;
    if (sessionObj.offscreenWin && !sessionObj.offscreenWin.isDestroyed()) {
      return sessionObj.offscreenWin.webContents;
    }
    if (sessionObj.fixedPdfBuf && sessionObj.win && !sessionObj.win.isDestroyed()) {
      return sessionObj.win.webContents;
    }
    if (sessionObj.targetWc && !sessionObj.targetWc.isDestroyed()) {
      return sessionObj.targetWc;
    }
    return null;
  }

  function registerIpcOnce() {
    if (ipcRegistered) return;
    ipcRegistered = true;

    ipcMain.on('printPreview:intercepted', async (event, payload = {}) => {
      try {
        const senderWc = event.sender;
        if (!senderWc || senderWc.isDestroyed()) return;
        const u = senderWc.getURL() || '';
        if (/print-preview\.html/i.test(u) || sessions.has(senderWc.id)) return;
        await openPrintPreview(senderWc, {
          title: payload.title || senderWc.getTitle() || '인쇄 미리보기',
          capturedHtml: payload.kind === 'html' ? String(payload.html || '') : '',
          pdfBase64: payload.kind === 'pdf-base64' ? String(payload.pdfBase64 || '') : '',
        });
      } catch {
        // ignore
      }
    });

    ipcMain.handle('printPreview:init', async (event) => {
      const s = sessions.get(event.sender.id);
      const wcForPrinters = getPrintableWc(s) || event.sender;
      if (!s || !wcForPrinters || wcForPrinters.isDestroyed()) {
        return { ok: false, error: '원본 화면을 찾을 수 없습니다.' };
      }
      let printers = [];
      try {
        const list = await wcForPrinters.getPrintersAsync();
        printers = (Array.isArray(list) ? list : []).map((p) => ({
          name: p.name,
          displayName: p.displayName || p.name,
          isDefault: Boolean(p.isDefault),
        }));
      } catch {
        printers = [];
      }
      return { ok: true, title: s.title || '인쇄 미리보기', printers, isOriginalPdf: Boolean(s.fixedPdfBuf) };
    });

    ipcMain.handle('printPreview:render', async (event, opts = {}) => {
      const s = sessions.get(event.sender.id);
      if (!s) return { ok: false, error: '미리보기 세션이 만료되었습니다.' };
      return renderSessionPdf(s, opts);
    });

    ipcMain.handle('printPreview:savePdf', async (event, opts = {}) => {
      const s = sessions.get(event.sender.id);
      if (!s) return { ok: false, error: '미리보기 세션이 만료되었습니다.' };
      if (!s.lastPdfBuf) {
        const r = await renderSessionPdf(s, opts);
        if (!r.ok) return r;
      }
      const safeTitle = String(s.title || '교무ON_인쇄문서')
        .replace(/[\\/:*?"<>|]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60) || '교무ON_인쇄문서';
      const { canceled, filePath } = await dialog.showSaveDialog(s.win, {
        title: 'PDF 파일로 저장',
        defaultPath: `${safeTitle}.pdf`,
        filters: [{ name: 'PDF 문서 (*.pdf)', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      try {
        fs.writeFileSync(filePath, s.lastPdfBuf);
        if (typeof onPdfSaved === 'function') onPdfSaved(filePath);
        if (typeof sendToast === 'function') sendToast(`📄 PDF로 저장했습니다: ${path.basename(filePath)}`, 'success');
        return { ok: true, filePath };
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    });

    ipcMain.handle('printPreview:printNow', async (event, opts = {}) => {
      const s = sessions.get(event.sender.id);
      const printWc = getPrintableWc(s);
      if (!s || !printWc || printWc.isDestroyed()) {
        return { ok: false, error: '원본 화면이 이미 닫혔습니다.' };
      }
      // 'Microsoft Print to PDF'를 선택한 경우 바로 깔끔한 PDF 저장 대화상자로 연결
      if (/microsoft\s*print\s*to\s*pdf/i.test(String(opts.deviceName || ''))) {
        const saved = await (async () => {
          const r = await renderSessionPdf(s, opts);
          if (!r.ok) return r;
          const safeTitle = String(s.title || '교무ON_인쇄문서')
            .replace(/[\\/:*?"<>|]/g, '_')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 60) || '교무ON_인쇄문서';
          const { canceled, filePath } = await dialog.showSaveDialog(s.win, {
            title: 'PDF 파일로 저장',
            defaultPath: `${safeTitle}.pdf`,
            filters: [{ name: 'PDF 문서 (*.pdf)', extensions: ['pdf'] }],
          });
          if (canceled || !filePath) return { ok: false, canceled: true };
          fs.writeFileSync(filePath, s.lastPdfBuf);
          if (typeof onPdfSaved === 'function') onPdfSaved(filePath);
          if (typeof sendToast === 'function') sendToast(`📄 PDF로 저장했습니다: ${path.basename(filePath)}`, 'success');
          return { ok: true, savedPdf: true, filePath };
        })();
        return saved;
      }
      // 원본 PDF인 경우 숨겨진 PDF 뷰어 창에 로드 후 인쇄
      if (s.fixedPdfBuf && s.tempPdfPath) {
        return new Promise((resolve) => {
          const pdfWin = new BrowserWindow({ show: false, width: 900, height: 1100, webPreferences: { plugins: true } });
          pdfWin.webContents.once('did-finish-load', () => {
            setTimeout(() => {
              if (pdfWin.isDestroyed()) return resolve({ ok: false, error: '인쇄 창이 닫혔습니다.' });
              pdfWin.webContents.print(makePrintOptions(opts), (success, failureReason) => {
                try { if (!pdfWin.isDestroyed()) pdfWin.close(); } catch {}
                if (success) {
                  if (typeof sendToast === 'function') sendToast('🖨 인쇄를 시작했습니다.', 'success');
                  resolve({ ok: true });
                } else {
                  resolve({ ok: false, error: failureReason || '인쇄가 취소되었거나 실패했습니다.' });
                }
              });
            }, 600);
          });
          pdfWin.loadFile(s.tempPdfPath).catch((err) => {
            try { if (!pdfWin.isDestroyed()) pdfWin.close(); } catch {}
            resolve({ ok: false, error: err && err.message ? err.message : String(err) });
          });
        });
      }
      return new Promise((resolve) => {
        try {
          printWc.print(makePrintOptions(opts), (success, failureReason) => {
            if (success) {
              if (typeof sendToast === 'function') sendToast('🖨 인쇄를 시작했습니다.', 'success');
              resolve({ ok: true });
            } else {
              resolve({ ok: false, error: failureReason || '인쇄가 취소되었거나 실패했습니다.' });
            }
          });
        } catch (err) {
          resolve({ ok: false, error: err && err.message ? err.message : String(err) });
        }
      });
    });

    ipcMain.handle('printPreview:systemDialog', async (event, opts = {}) => {
      const s = sessions.get(event.sender.id);
      const printWc = getPrintableWc(s);
      if (!s || !printWc || printWc.isDestroyed()) {
        return { ok: false, error: '원본 화면이 이미 닫혔습니다.' };
      }
      return new Promise((resolve) => {
        try {
          printWc.print({
            silent: false,
            printBackground: opts.printBackground !== false,
          }, (success, failureReason) => {
            resolve({ ok: Boolean(success), error: success ? '' : (failureReason || '') });
          });
        } catch (err) {
          resolve({ ok: false, error: err && err.message ? err.message : String(err) });
        }
      });
    });
  }

  async function openPrintPreview(targetWc, { title = '', capturedHtml = '', pdfBase64 = '' } = {}) {
    if (!targetWc || targetWc.isDestroyed()) return { ok: false, error: '인쇄할 화면이 없습니다.' };
    const now = Date.now();
    const prevAt = lastTriggerByWc.get(targetWc.id) || 0;
    if (now - prevAt < 700) return { ok: true, throttled: true };
    lastTriggerByWc.set(targetWc.id, now);

    registerIpcOnce();

    // 캡처된 리포트 HTML / PDF가 없고 동일 targetWc의 미리보기가 이미 열려 있으면 포커스
    if (!capturedHtml && !pdfBase64) {
      for (const s of sessions.values()) {
        if (s.targetWc === targetWc && !s.offscreenWin && !s.fixedPdfBuf && s.win && !s.win.isDestroyed()) {
          s.win.focus();
          return { ok: true, reused: true };
        }
      }
    }

    let offscreenWin = null;
    let fixedPdfBuf = null;

    if (pdfBase64) {
      try {
        fixedPdfBuf = Buffer.from(pdfBase64, 'base64');
      } catch {
        fixedPdfBuf = null;
      }
    } else if (capturedHtml) {
      try {
        offscreenWin = new BrowserWindow({
          show: false,
          width: 1024,
          height: 1448,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        const tmpHtmlPath = path.join(os.tmpdir(), `gyomuon-print-src-${Date.now()}.html`);
        fs.writeFileSync(tmpHtmlPath, capturedHtml, 'utf8');
        await offscreenWin.loadFile(tmpHtmlPath);
        offscreenWin.on('closed', () => cleanupTempFile(tmpHtmlPath));
      } catch {
        try { if (offscreenWin && !offscreenWin.isDestroyed()) offscreenWin.close(); } catch {}
        offscreenWin = null;
      }
    }

    const parentWin = typeof getMainWindow === 'function' ? getMainWindow() : null;
    const appIcon = typeof getAppIcon === 'function' ? getAppIcon() : undefined;
    const resolvedTitle = String(title || targetWc.getTitle() || '인쇄 미리보기').trim();

    const previewWin = new BrowserWindow({
      width: 1120,
      height: 820,
      minWidth: 780,
      minHeight: 560,
      title: `인쇄 미리보기 — ${resolvedTitle}`,
      icon: appIcon,
      parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
      autoHideMenuBar: true,
      backgroundColor: '#e2e8f0',
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'printPreviewPreload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        plugins: true,
      },
    });
    previewWin.setMenuBarVisibility(false);
    try {
      if (appIcon && !appIcon.isEmpty()) previewWin.setIcon(appIcon);
    } catch {
      // ignore
    }

    const sessionObj = {
      targetWc,
      offscreenWin,
      fixedPdfBuf,
      win: previewWin,
      tempPdfPath: '',
      lastPdfBuf: null,
      title: resolvedTitle,
    };
    const wcId = previewWin.webContents.id;
    sessions.set(wcId, sessionObj);

    previewWin.on('closed', () => {
      cleanupSessionResources(sessionObj);
      sessions.delete(wcId);
    });

    previewWin.loadFile(path.join(__dirname, '..', 'renderer', 'print-preview.html')).catch(() => {});
    return { ok: true };
  }

  function attachToWebContents(wc) {
    if (!wc || wc.isDestroyed()) return;
    const isPreviewSelf = () => {
      try {
        const u = wc.getURL() || '';
        return /print-preview\.html/i.test(u) || sessions.has(wc.id);
      } catch {
        return false;
      }
    };

    // 1) 모든 탭·팝업·도구에서 Ctrl+P 가로채기 → 실시간 인쇄 미리보기 창 실행
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      if ((input.control || input.meta) && !input.alt && String(input.key || '').toLowerCase() === 'p') {
        if (isPreviewSelf()) return;
        // 메인 툴바 셸(index.html)에서 Ctrl+P를 눌렀으면 활성 웹 탭이 별도 처리하거나 무시
        try {
          if (/renderer[\\/]index\.html/i.test(wc.getURL() || '')) return;
        } catch {}
        event.preventDefault();
        openPrintPreview(wc);
      }
    });

    // 2) 웹 페이지(나이스·K-에듀파인·리포트 팝업 등)의 window.print() 호출을 실시간 미리보기로 연결
    const injectPrintHook = (frame) => {
      if (!frame || isPreviewSelf()) return;
      try {
        const url = String(frame.url || '');
        if (!/^(https?|about:blank|blob|data)/i.test(url)) return;
        frame.executeJavaScript(`(() => {
          if (window.__gyomuPrintHooked) return;
          window.__gyomuPrintHooked = true;
          window.print = function gyomuPrintPreviewHook() {
            try { console.log('${PRINT_REQUEST_TOKEN}'); } catch (e) {}
          };
        })()`).catch(() => {});
      } catch {
        // ignore
      }
    };

    wc.on('dom-ready', () => {
      if (isPreviewSelf()) return;
      injectPrintHook(wc.mainFrame);
    });
    wc.on('did-frame-finish-load', (_ev, _isMainFrame, _frameProcessId, _frameRoutingId) => {
      if (isPreviewSelf()) return;
      try {
        const frames = (wc.mainFrame && wc.mainFrame.framesInSubtree) || [];
        frames.forEach((f) => injectPrintHook(f));
      } catch {
        // ignore
      }
    });
    wc.on('console-message', (ev, _level, message) => {
      const msg = (ev && typeof ev.message === 'string') ? ev.message : message;
      if (msg === PRINT_REQUEST_TOKEN && !isPreviewSelf()) {
        openPrintPreview(wc);
      }
    });
  }

  function registerSessionPreload(ses) {
    registerIpcOnce();
    if (!ses) return;
    try {
      const normalPath = path.join(__dirname, '..', 'preload', 'webPrintHookPreload.js');
      const unpackedPath = normalPath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
      const filePath = (unpackedPath !== normalPath && fs.existsSync(unpackedPath)) ? unpackedPath : normalPath;
      if (typeof ses.registerPreloadScript === 'function') {
        ses.registerPreloadScript({ type: 'frame', id: 'gyomu-print-hook', filePath });
      } else if (typeof ses.setPreloads === 'function') {
        const cur = typeof ses.getPreloads === 'function' ? ses.getPreloads() : [];
        if (!cur.includes(filePath)) ses.setPreloads([...cur, filePath]);
      }
    } catch {
      // ignore
    }
  }

  return { openPrintPreview, attachToWebContents, registerSessionPreload };
}

module.exports = { createPrintPreviewManager };
