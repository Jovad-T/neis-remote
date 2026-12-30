/**
 * 교무ON 웹 세션 전역 인쇄 가로채기 프리로드 (document-start 실행)
 * - 나이스·K-에듀파인·리포트 뷰어(UbiForm/ClipReport/OzReport)의
 *   window.print(), 동적 iframe.contentWindow.print(), window.open().print()를 모두 선제 가로채기
 * - 숨겨진 리포트 iframe의 HTML(캔버스 이미지 변환 포함) 또는 blob: PDF를 추출해 메인 인쇄 미리보기 창으로 전달
 */
const { ipcRenderer, webFrame } = require('electron');

const MSG_TYPE = '__GYOMU_PRINT_INTERCEPT_V2__';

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
  if (window.__gyomuPrintHookV2) return;
  window.__gyomuPrintHookV2 = true;
  if (/print-preview\\.html/i.test(String(location.href || ''))) return;

  const MSG_TYPE = '${MSG_TYPE}';

  const postToPreload = (payload) => {
    try {
      window.postMessage({ type: MSG_TYPE, ...payload }, '*');
    } catch (e) {
      // ignore
    }
  };

  const blobUrlToBase64 = async (url) => {
    const resp = await fetch(url);
    const ct = String(resp.headers.get('content-type') || '');
    const buf = await resp.arrayBuffer();
    const bytes = new Uint8Array(buf);
    // %PDF- 시그니처 또는 application/pdf 확인
    const isPdf = /pdf/i.test(ct) || (bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
    if (!isPdf) return '';
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  };

  const serializeDocumentHtml = (doc) => {
    try {
      if (!doc || !doc.documentElement) return '';
      const clone = doc.documentElement.cloneNode(true);
      // 캔버스 기반 리포트 페이지(UbiForm/ClipReport/PDF.js)는 PNG 이미지로 치환해 미리보기 보존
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
        } catch (e) { /* tainted canvas ignore */ }
      }
      // 동적 스크립트 재실행 방지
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
      // 1) PDF blob/embed iframe인 경우 원본 PDF 바이트를 그대로 추출!
      if (srcUrl && /^(?:blob:|https?:)/i.test(srcUrl)) {
        try {
          const b64 = await blobUrlToBase64(srcUrl);
          if (b64) {
            postToPreload({ kind: 'pdf-base64', pdfBase64: b64, title: document.title || '문서 인쇄' });
            return;
          }
        } catch (e) { /* not a fetchable pdf */ }
      }

      let tDoc = null;
      try { tDoc = targetWin && targetWin.document; } catch (e) { tDoc = null; }

      if (tDoc) {
        // 내부에 PDF <embed>/<object>가 있으면 해당 PDF 추출 시도
        const pdfEmbed = tDoc.querySelector('embed[type*="pdf" i], object[type*="pdf" i]');
        const embedSrc = pdfEmbed && (pdfEmbed.getAttribute('src') || pdfEmbed.getAttribute('data') || '');
        if (embedSrc && /^(?:blob:|https?:)/i.test(embedSrc)) {
          try {
            const b64 = await blobUrlToBase64(embedSrc);
            if (b64) {
              postToPreload({ kind: 'pdf-base64', pdfBase64: b64, title: tDoc.title || document.title || '문서 인쇄' });
              return;
            }
          } catch (e) {}
        }

        // 자식 iframe 또는 팝업 문서인 경우 해당 문서 HTML만 깔끔하게 캡처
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
    } catch (e) {
      // ignore and fall back to current webContents
    }
    postToPreload({ kind: 'current-wc', title: document.title || '문서 인쇄' });
  };

  const patchTargetWindow = (w, iframeEl = null) => {
    try {
      if (!w || w.__gyomuPatchedPrint) return;
      w.__gyomuPatchedPrint = true;
      w.print = function gyomuInterceptedPrint() {
        captureWindowForPrint(w, iframeEl);
      };
    } catch (e) {
      // cross-origin iframe: its own document-start preload will hook it
    }
  };

  // 1) 현재 창(메인 프레임 및 모든 iframe)의 window.print 즉시 후킹
  patchTargetWindow(window, null);

  // 2) 동적 생성 iframe(document.createElement('iframe') -> iframe.contentWindow.print()) 즉시 후킹
  try {
    const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
    if (desc && typeof desc.get === 'function') {
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
        configurable: true,
        enumerable: desc.enumerable,
        get() {
          const cw = desc.get.call(this);
          if (cw) patchTargetWindow(cw, this);
          return cw;
        },
      });
    }
  } catch (e) { /* ignore */ }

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
  } catch (e) { /* ignore */ }
})();`;

try {
  webFrame.executeJavaScript(MAIN_WORLD_HOOK).catch(() => {});
} catch {
  // ignore
}
