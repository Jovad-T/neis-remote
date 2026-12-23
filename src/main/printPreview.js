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
  const sessions = new Map(); // previewWebContentsId -> { targetWc, win, tempPdfPath, lastPdfBuf, title }
  const lastTriggerByWc = new Map(); // targetWcId -> timestamp
  let ipcRegistered = false;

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
    if (!sessionObj || !sessionObj.targetWc || sessionObj.targetWc.isDestroyed()) {
      return { ok: false, error: '원본 화면이 이미 닫혔습니다.' };
    }
    try {
      const pdfBuf = await sessionObj.targetWc.printToPDF(makePdfOptions(opts));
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

  function registerIpcOnce() {
    if (ipcRegistered) return;
    ipcRegistered = true;

    ipcMain.handle('printPreview:init', async (event) => {
      const s = sessions.get(event.sender.id);
      if (!s || !s.targetWc || s.targetWc.isDestroyed()) {
        return { ok: false, error: '원본 화면을 찾을 수 없습니다.' };
      }
      let printers = [];
      try {
        const list = await s.targetWc.getPrintersAsync();
        printers = (Array.isArray(list) ? list : []).map((p) => ({
          name: p.name,
          displayName: p.displayName || p.name,
          isDefault: Boolean(p.isDefault),
        }));
      } catch {
        printers = [];
      }
      return { ok: true, title: s.title || '인쇄 미리보기', printers };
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
      if (!s || !s.targetWc || s.targetWc.isDestroyed()) {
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
      return new Promise((resolve) => {
        try {
          s.targetWc.print(makePrintOptions(opts), (success, failureReason) => {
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
      if (!s || !s.targetWc || s.targetWc.isDestroyed()) {
        return { ok: false, error: '원본 화면이 이미 닫혔습니다.' };
      }
      return new Promise((resolve) => {
        try {
          s.targetWc.print({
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

  function openPrintPreview(targetWc, { title = '' } = {}) {
    if (!targetWc || targetWc.isDestroyed()) return { ok: false, error: '인쇄할 화면이 없습니다.' };
    const now = Date.now();
    const prevAt = lastTriggerByWc.get(targetWc.id) || 0;
    if (now - prevAt < 700) return { ok: true, throttled: true };
    lastTriggerByWc.set(targetWc.id, now);

    registerIpcOnce();

    // 동일 targetWc에 대해 이미 열린 미리보기 창이 있으면 포커스 후 재사용
    for (const s of sessions.values()) {
      if (s.targetWc === targetWc && s.win && !s.win.isDestroyed()) {
        s.win.focus();
        return { ok: true, reused: true };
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
      win: previewWin,
      tempPdfPath: '',
      lastPdfBuf: null,
      title: resolvedTitle,
    };
    const wcId = previewWin.webContents.id;
    sessions.set(wcId, sessionObj);

    previewWin.on('closed', () => {
      cleanupTempFile(sessionObj.tempPdfPath);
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
    wc.on('console-message', (_ev, _level, message) => {
      if (message === PRINT_REQUEST_TOKEN && !isPreviewSelf()) {
        openPrintPreview(wc);
      }
    });
  }

  return { openPrintPreview, attachToWebContents };
}

module.exports = { createPrintPreviewManager };
