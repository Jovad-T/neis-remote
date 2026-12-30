/**
 * 교무ON 웹 세션 전역 인쇄 가로채기 프리로드 (document-start 실행)
 * - 나이스·K-에듀파인·리포트 뷰어(UbiForm/ClipReport/OzReport)의:
 *   1) window.print()
 *   2) document.execCommand('print')
 *   3) 동적 HTML iframe.contentWindow.print()
 *   4) 교차 출처 / Chromium 내장 PDF 뷰어(<iframe src="blob:...pdf">)의 iframe.contentWindow.print() (안전 Proxy + PDF Blob 캐시)
 *   5) window.open() -> document.write() -> print()
 *   를 모두 선제 가로채어 교무ON 실시간 PDF 인쇄 미리보기 창으로 전달
 */
const { ipcRenderer, webFrame } = require('electron');

const MSG_TYPE = '__GYOMU_PRINT_INTERCEPT_V3__';

window.addEventListener('message', (event) => {
  try {
    const data = event && event.data;
    if (!data || data.type !== MSG_TYPE) return;
    ipcRenderer.send('printPreview:intercepted', {
      kind: data.kind || 'current-wc',
      html: data.html || '',
      baseUrl: data.baseUrl || '',
      pdfBase64: data.pdfBase64 || '',
      title: data.title || document.title || '',
    });
  } catch {
    // ignore
  }
});

const MAIN_WORLD_HOOK = `(() => {
  if (window.__gyomuPrintHookV3) return;
  window.__gyomuPrintHookV3 = true;
  if (/print-preview\\.html/i.test(String(location.href || ''))) return;

  const MSG_TYPE = '${MSG_TYPE}';
  const blobCache = new Map(); // blobUrl -> Blob (최대 20개 유지)

  const postToPreload = (payload) => {
    try {
      window.postMessage({ type: MSG_TYPE, ...payload }, '*');
    } catch (e) {
      // ignore
    }
  };

  const uint8ToBase64 = (bytes) => {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  };

  const isPdfBytes = (bytes, ct = '') => (
    /pdf/i.test(String(ct || ''))
    || (bytes && bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)
  );

  // URL.createObjectURL 후킹: 리포트 뷰어가 생성한 PDF Blob을 revoke 전이라도 안전하게 캐시
  try {
    const origCreate = URL.createObjectURL;
    if (typeof origCreate === 'function') {
      URL.createObjectURL = function gyomuCreateObjectURL(obj) {
        const u = origCreate.apply(this, arguments);
        try {
          if (obj && typeof obj.arrayBuffer === 'function') {
            if (blobCache.size >= 20) {
              const firstKey = blobCache.keys().next().value;
              blobCache.delete(firstKey);
            }
            blobCache.set(u, obj);
          }
        } catch (e) {}
        return u;
      };
    }
  } catch (e) {}

  const blobOrUrlToPdfBase64 = async (url) => {
    const cleanUrl = String(url || '').split('#')[0];
    if (!cleanUrl) return '';
    // 1) 메모리 캐시된 Blob 우선 사용 (revoke되었거나 fetch 불가 시에도 성공!)
    const cached = blobCache.get(cleanUrl) || blobCache.get(url);
    if (cached && typeof cached.arrayBuffer === 'function') {
      try {
        const buf = await cached.arrayBuffer();
        const bytes = new Uint8Array(buf);
        if (isPdfBytes(bytes, cached.type)) return uint8ToBase64(bytes);
      } catch (e) {}
    }
    // 2) fetch로 PDF 바이트 직접 취득
    try {
      const resp = await fetch(cleanUrl, { credentials: 'include' });
      const ct = String(resp.headers.get('content-type') || '');
      const buf = await resp.arrayBuffer();
      const bytes = new Uint8Array(buf);
      if (isPdfBytes(bytes, ct)) return uint8ToBase64(bytes);
    } catch (e) {}
    return '';
  };

  const serializeDocumentHtml = (doc) => {
    try {
      if (!doc || !doc.documentElement) return '';
      const clone = doc.documentElement.cloneNode(true);
      const origCanvases = doc.querySelectorAll('canvas');
      const cloneCanvases = clone.querySelectorAll('canvas');
      for (let i = 0; i < origCanvases.length && i < cloneCanvases.length; i++) {
        try {
          const dataUrl = origCanvases[i].toDataURL('image/png');
          const img = doc.createElement('img');
          img.src = dataUrl;
          img.style.cssText = cloneCanvases[i].style.cssText || '';
          if (!img.style.width && origCanvases[i].offsetWidth) img.style.width = origCanvases[i].offsetWidth + 'px';
          if (!img.style.height && origCanvases[i].offsetHeight) img.style.height = origCanvases[i].offsetHeight + 'px';
          cloneCanvases[i].replaceWith(img);
        } catch (e) {}
      }
      clone.querySelectorAll('script').forEach((s) => s.remove());
      const baseHref = (doc.baseURI && /^https?:/i.test(doc.baseURI)) ? doc.baseURI : location.href;
      let head = clone.querySelector('head');
      if (!head) {
        head = doc.createElement('head');
        clone.insertBefore(head, clone.firstChild);
      }
      if (!head.querySelector('base') && /^https?:/i.test(baseHref)) {
        const base = doc.createElement('base');
        base.setAttribute('href', baseHref);
        head.insertBefore(base, head.firstChild);
      }
      return '<!DOCTYPE html>' + clone.outerHTML;
    } catch (e) {
      return '';
    }
  };

  const captureWindowForPrint = async (targetWin, iframeEl = null) => {
    try {
      const srcUrl = (iframeEl && (iframeEl.getAttribute('src') || iframeEl.src)) || '';
      if (srcUrl && /^(?:blob:|https?:)/i.test(srcUrl)) {
        const b64 = await blobOrUrlToPdfBase64(srcUrl);
        if (b64) {
          postToPreload({ kind: 'pdf-base64', pdfBase64: b64, title: document.title || '문서 인쇄' });
          return;
        }
      }

      let tDoc = null;
      try { tDoc = targetWin && targetWin.document; } catch (e) { tDoc = null; }

      if (tDoc) {
        const pdfEmbed = tDoc.querySelector('embed[type*="pdf" i], object[type*="pdf" i], iframe[src^="blob:"]');
        const embedSrc = pdfEmbed && (pdfEmbed.getAttribute('src') || pdfEmbed.getAttribute('data') || '');
        if (embedSrc && /^(?:blob:|https?:)/i.test(embedSrc)) {
          const b64 = await blobOrUrlToPdfBase64(embedSrc);
          if (b64) {
            postToPreload({ kind: 'pdf-base64', pdfBase64: b64, title: tDoc.title || document.title || '문서 인쇄' });
            return;
          }
        }

        const isSubDoc = Boolean(iframeEl) || targetWin !== window.top;
        if (isSubDoc) {
          const html = serializeDocumentHtml(tDoc);
          const textLen = ((tDoc.body && tDoc.body.innerText) || '').trim().length;
          const hasVisual = Boolean(tDoc.querySelector('img, canvas, svg, table'));
          if (html && (textLen > 0 || hasVisual)) {
            postToPreload({
              kind: 'html',
              html,
              baseUrl: (tDoc.baseURI && /^https?:/i.test(tDoc.baseURI)) ? tDoc.baseURI : location.href,
              title: tDoc.title || document.title || '문서 인쇄',
            });
            return;
          }
        }
      }

      // 교차 출처 PDF iframe에서 src 속성이 동적으로 비워진 경우 최근 생성된 PDF Blob 폴백 확인
      if (iframeEl && blobCache.size > 0) {
        const entries = Array.from(blobCache.entries()).reverse();
        for (const [bUrl, bObj] of entries) {
          if (bObj && /pdf/i.test(String(bObj.type || ''))) {
            const b64 = await blobOrUrlToPdfBase64(bUrl);
            if (b64) {
              postToPreload({ kind: 'pdf-base64', pdfBase64: b64, title: document.title || '문서 인쇄' });
              return;
            }
          }
        }
      }
    } catch (e) {
      // fall back to current-wc
    }
    postToPreload({ kind: 'current-wc', title: document.title || '문서 인쇄' });
  };

  const patchDocExecCommand = (doc, win, iframeEl = null) => {
    try {
      if (!doc || doc.__gyomuPatchedExecCmd) return;
      doc.__gyomuPatchedExecCmd = true;
      const origExec = doc.execCommand;
      if (typeof origExec === 'function') {
        doc.execCommand = function gyomuExecCommand(cmd) {
          if (String(cmd || '').toLowerCase() === 'print') {
            captureWindowForPrint(win, iframeEl);
            return true;
          }
          return origExec.apply(this, arguments);
        };
      }
    } catch (e) {}
  };

  const patchTargetWindow = (w, iframeEl = null) => {
    try {
      if (!w) return w;
      if (w.__gyomuPatchedPrint) return w;
      w.__gyomuPatchedPrint = true;
      w.print = function gyomuInterceptedPrint() {
        captureWindowForPrint(w, iframeEl);
      };
      if (w.document) patchDocExecCommand(w.document, w, iframeEl);
      return w;
    } catch (e) {
      // 교차 출처(cross-origin) 또는 Chromium 내장 PDF 뷰어 iframe(chrome-extension://...)인 경우:
      // 직접 속성을 덮어쓰면 SecurityError가 발생하므로, .print()만 가로채는 안전 Proxy 반환!
      try {
        return new Proxy({}, {
          get(_t, prop) {
            if (prop === 'print') {
              return function gyomuProxiedPrint() {
                captureWindowForPrint(w, iframeEl);
              };
            }
            if (prop === 'focus') {
              return function gyomuProxiedFocus() {
                try { w.focus(); } catch (err) {}
              };
            }
            const val = w[prop];
            return typeof val === 'function' ? val.bind(w) : val;
          },
        });
      } catch (err) {
        return w;
      }
    }
  };

  // 1) 현재 창(메인 프레임 + 모든 동일 출처 iframe)의 window.print & document.execCommand('print') 즉시 후킹
  patchTargetWindow(window, null);

  // 2) 동적 생성 iframe (HTML iframe + blob: PDF viewer iframe 모두!) 즉시 후킹
  try {
    const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
    if (desc && typeof desc.get === 'function') {
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
        configurable: true,
        enumerable: desc.enumerable,
        get() {
          const cw = desc.get.call(this);
          if (!cw) return cw;
          return patchTargetWindow(cw, this);
        },
      });
    }
  } catch (e) {}

  // 3) 동적 window.open() -> win.document.write(...) -> win.print() 즉시 후킹
  try {
    const origOpen = window.open;
    if (typeof origOpen === 'function') {
      window.open = function gyomuWrappedOpen(...args) {
        const opened = origOpen.apply(this, args);
        if (opened) patchTargetWindow(opened, null);
        return opened;
      };
    }
  } catch (e) {}
})();`;

try {
  webFrame.executeJavaScript(MAIN_WORLD_HOOK).catch(() => {});
} catch {
  // ignore
}
