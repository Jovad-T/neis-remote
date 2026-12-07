/**
 * 내장 브라우저(업무포털·나이스·K-에듀파인) 자동화 엔진
 * Electron WebFrameMain(framesInSubtree)을 사용해 크로스오리진 iframe 내부까지 안전하게 동작합니다.
 */

function getFramesSafely(webContents) {
  try {
    if (!webContents || webContents.isDestroyed() || !webContents.mainFrame) return [];
    return webContents.mainFrame.framesInSubtree || [webContents.mainFrame];
  } catch {
    return [];
  }
}

/**
 * 로그인 유지 & 2차인증 자동 연장 체크
 */
async function runKeepAliveCheck(webContents, options = {}) {
  const {
    thresholdMinutes = 15,
    autoConfirmDialog = true,
    forceFallback = false,
  } = options;

  const frames = getFramesSafely(webContents);
  let extended = false;
  let extendReason = '';
  let minRemainingSeconds = null;
  let sawTimer = false;

  const script = `(() => {
    const thresholdSec = ${Math.max(1, Number(thresholdMinutes) || 15)} * 60;
    const autoConfirm = ${Boolean(autoConfirmDialog)};
    const forceFallback = ${Boolean(forceFallback)};

    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };

    const getLabel = (el) => {
      return ((el.innerText || el.textContent || el.value || el.getAttribute('title') || el.getAttribute('aria-label') || '') + '')
        .replace(/\\s+/g, ' ')
        .trim();
    };

    const clickables = Array.from(document.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"], span[onclick], div[onclick]'))
      .filter(isVisible);

    // 1) 이미 떠 있는 연장 / 2차인증 확인창 자동 클릭
    if (autoConfirm) {
      const dialogKeywords = ['연장하시겠습니까', '로그인 연장', '접속을 연장', '세션을 연장', '2차인증', '인증시간', '자동 로그아웃', '로그아웃 예정'];
      const modals = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], .modal, .popup, .layer_pop, .cl-dialog, [id*="popup"], [id*="dialog"], [class*="popup"], [class*="modal"]'))
        .filter(isVisible);

      for (const modal of modals) {
        const txt = (modal.innerText || modal.textContent || '').replace(/\\s+/g, ' ');
        if (dialogKeywords.some((kw) => txt.includes(kw))) {
          const btns = Array.from(modal.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"]')).filter(isVisible);
          const confirmBtn = btns.find((b) => /^(예|연장|시간연장|접속연장|확인|계속|연장하기)$/i.test(getLabel(b)));
          if (confirmBtn) {
            confirmBtn.click();
            return { extended: true, reason: '확인창 자동 클릭 (' + getLabel(confirmBtn) + ')', remainingSeconds: null, sawTimer: true };
          }
        }
      }
    }

    // 2) 화면 상단/헤더 남은 시간 탐색 (예: 14:32, 09분 20초)
    let minSec = null;
    let sawTimer = false;
    const timerRegexes = [
      /(?:남은\\s*시간|인증\\s*시간|2차\\s*인증|접속\\s*시간|자동\\s*로그아웃)?\\s*(\\d{1,2})\\s*:\\s*(\\d{2})/,
      /(\\d{1,2})\\s*분\\s*(\\d{1,2})\\s*초/,
    ];

    const headerCandidates = Array.from(document.querySelectorAll('header, nav, .header, .top, .gnb, .util, .timer, .time, [id*="time"], [id*="timer"], [class*="time"], [class*="timer"], [id*="session"], [class*="session"], span, div'))
      .filter((el) => {
        if (!isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.top < 180 && (el.innerText || '').length > 0 && (el.innerText || '').length < 60;
      });

    for (const el of headerCandidates) {
      const txt = (el.innerText || '').trim();
      for (const re of timerRegexes) {
        const m = txt.match(re);
        if (m) {
          const mins = parseInt(m[1], 10);
          const secs = parseInt(m[2], 10);
          if (mins >= 0 && mins <= 180 && secs >= 0 && secs < 60) {
            const total = mins * 60 + secs;
            sawTimer = true;
            if (minSec === null || total < minSec) minSec = total;
          }
        }
      }
    }

    // 3) 연장 버튼 탐색
    const extendBtn = clickables.find((el) => {
      const lbl = getLabel(el);
      return /^(연장|시간연장|접속연장|로그인연장|로그인 연장|인증연장|2차인증 연장|연장하기)$/.test(lbl)
        || (lbl.length <= 12 && lbl.includes('연장') && !lbl.includes('안내') && !lbl.includes('기간연장'));
    });

    if (extendBtn && minSec !== null && minSec <= thresholdSec) {
      extendBtn.click();
      return {
        extended: true,
        reason: '남은 시간 ' + Math.floor(minSec / 60) + '분 ' + (minSec % 60) + '초 → [' + getLabel(extendBtn) + '] 클릭',
        remainingSeconds: minSec,
        sawTimer: true,
      };
    }

    if (extendBtn && !sawTimer && forceFallback) {
      extendBtn.click();
      return {
        extended: true,
        reason: '주기적 자동 연장 → [' + getLabel(extendBtn) + '] 클릭',
        remainingSeconds: null,
        sawTimer: false,
      };
    }

    return { extended: false, reason: '', remainingSeconds: minSec, sawTimer };
  })();`;

  for (const frame of frames) {
    try {
      const res = await frame.executeJavaScript(script, true);
      if (res) {
        if (res.sawTimer) sawTimer = true;
        if (res.remainingSeconds !== null && (minRemainingSeconds === null || res.remainingSeconds < minRemainingSeconds)) {
          minRemainingSeconds = res.remainingSeconds;
        }
        if (res.extended && !extended) {
          extended = true;
          extendReason = res.reason;
        }
      }
    } catch {
      // 일부 빈 프레임/접근 불가 프레임 무시
    }
  }

  return { extended, reason: extendReason, remainingSeconds: minRemainingSeconds, sawTimer };
}

/**
 * 현재 열린 나이스 / K-에듀파인 화면에서 메뉴 항목 자동 스캔
 */
async function scanMenusInView(webContents) {
  const frames = getFramesSafely(webContents);
  const found = [];

  const script = `(() => {
    const results = [];
    const seen = new Set();
    const selectors = [
      '[data-menu-id]',
      '[menuid]',
      '[data-menuid]',
      '[role="menuitem"]',
      '[role="treeitem"]',
      'nav a',
      '.menu a',
      '.lnb a',
      '.gnb a',
      '.snb a',
      '[class*="menu"] a',
      '[class*="menu"] button',
      '[id*="menu"] a',
      '[id*="menu"] button',
      '[class*="tree"] a',
      '[class*="tree"] span',
    ];

    const nodes = document.querySelectorAll(selectors.join(','));
    for (const el of nodes) {
      const title = ((el.innerText || el.textContent || el.getAttribute('title') || '') + '')
        .replace(/\\s+/g, ' ')
        .trim();
      if (!title || title.length < 2 || title.length > 42) continue;
      if (/^(닫기|확인|취소|저장|삭제|인쇄|조회|도움말|로그아웃|홈|메뉴)$/.test(title)) continue;

      const menuId = el.getAttribute('data-menu-id')
        || el.getAttribute('menuid')
        || el.getAttribute('data-menuid')
        || el.getAttribute('data-id')
        || (el.id && /menu|mnu|scr/i.test(el.id) ? el.id : '');

      const key = (menuId || '') + '::' + title;
      if (seen.has(key)) continue;
      seen.add(key);

      results.push({
        title,
        menuId: menuId || '',
        tag: el.tagName.toLowerCase(),
      });
    }
    return results.slice(0, 350);
  })();`;

  for (const frame of frames) {
    try {
      const list = await frame.executeJavaScript(script, true);
      if (Array.isArray(list)) {
        for (const item of list) {
          found.push(item);
        }
      }
    } catch {
      // ignore frame errors
    }
  }

  const dedup = new Map();
  for (const item of found) {
    const key = `${item.menuId || ''}::${item.title}`;
    if (!dedup.has(key)) dedup.set(key, item);
  }
  return Array.from(dedup.values());
}

/**
 * 각 프레임 안에서 실행되는 메뉴 탐색 함수 (toString() 으로 주입)
 * Jovad-T/neis-remote 의 remote.js 점수 방식 참고:
 *   정확히 일치 1000 · 앞부분 일치 600 · 포함 300 + 키워드 순서 가산점(앞쪽일수록 높음)
 * mode: 'score' = 최고 점수만 보고 · 'click' = 최고 후보 클릭 · 'search' = 메뉴 검색창에 입력
 */
function inPageMenuFinder(args) {
  const { mode, menuId, keywords } = args;
  const norm = (s) => String(s || '').replace(/[\s·•ㆍ\-_/()[\]]+/g, '').toLowerCase();
  const normKeywords = (keywords || []).map(norm).filter(Boolean);

  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const triggerClick = (el) => {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    const target = el.closest('a, button, [role="menuitem"], [role="treeitem"], .cl-tree-item, li') || el;
    ['mousedown', 'mouseup', 'click'].forEach((type) => {
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    });
  };

  const textOf = (el) => (el.innerText || el.textContent || el.getAttribute('title') || el.getAttribute('aria-label') || '').trim();

  // 1) 메뉴 ID 정확 매칭
  if (menuId) {
    const esc = (window.CSS && CSS.escape) ? CSS.escape(menuId) : menuId;
    const sels = [`[data-menu-id="${esc}"]`, `[menuid="${esc}"]`, `[data-menuid="${esc}"]`, `#${esc}`];
    for (const sel of sels) {
      let el = null;
      try { el = document.querySelector(sel); } catch (e) { el = null; }
      if (el) {
        if (mode === 'click') triggerClick(el);
        return { score: 5000, matchedText: textOf(el) || menuId };
      }
    }
  }

  // 2) 키워드 점수 매칭
  const findBest = () => {
    const selectors = [
      'a', 'button', '[role="menuitem"]', '[role="treeitem"]', '[role="tab"]',
      '.cl-tree-item', '.cl-text', '.cl-menu-item', '.cl-tabfolder-item',
      '[class*="menu"] li', '[class*="menu"] span', '[class*="tree"] span',
      '.lnb a', '.gnb a', '.snb a', '.quick a', 'li',
    ].join(',');
    let best = null;
    let bestScore = 0;
    for (const el of document.querySelectorAll(selectors)) {
      if (!isVisible(el)) continue;
      const raw = textOf(el);
      if (!raw || raw.length > 36) continue;
      const nt = norm(raw);
      if (!nt) continue;
      for (let i = 0; i < normKeywords.length; i++) {
        const kw = normKeywords[i];
        const bonus = (normKeywords.length - i) * 10;
        let score = 0;
        if (nt === kw) score = 1000 + bonus;
        else if (nt.startsWith(kw) && nt.length <= kw.length + 6) score = 600 + bonus;
        else if (nt.includes(kw) && nt.length <= kw.length + 10) score = 300 + bonus;
        if (score > bestScore) {
          bestScore = score;
          best = { el, raw };
        }
      }
    }
    return best ? { el: best.el, raw: best.raw, score: bestScore } : null;
  };

  if (mode === 'score' || mode === 'click') {
    const best = findBest();
    if (!best) {
      const bodyText = ((document.body && document.body.innerText) || '').slice(0, 1200);
      const loginLike = /login|auth|cert|evpn/i.test(location.href)
        || (/로그인|간편인증|인증서/.test(bodyText) && !/로그아웃|연장/.test(bodyText));
      return { score: 0, loginLike };
    }
    if (mode === 'click') triggerClick(best.el);
    return { score: best.score, matchedText: best.raw };
  }

  // 3) 메뉴 검색창에 첫 번째 키워드 입력
  if (mode === 'search') {
    const primary = (keywords || [])[0] || '';
    if (!primary) return { searched: false };
    const inputs = Array.from(document.querySelectorAll('input[type="text"], input[type="search"], input:not([type])'));
    const box = inputs.find((inp) => {
      if (!isVisible(inp) || inp.disabled || inp.readOnly) return false;
      const hint = `${inp.placeholder || ''} ${inp.title || ''} ${inp.getAttribute('aria-label') || ''} ${inp.name || ''} ${inp.id || ''}`.toLowerCase();
      return /메뉴|menu|search|검색|화면/.test(hint);
    });
    if (!box) return { searched: false };
    box.focus();
    box.value = primary;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    ['keydown', 'keypress', 'keyup'].forEach((type) => {
      box.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    });
    return { searched: true, keyword: primary };
  }

  return { score: 0 };
}

async function runFinderInFrames(frames, args) {
  const script = `(${inPageMenuFinder.toString()})(${JSON.stringify(args)})`;
  const results = [];
  for (const frame of frames) {
    try {
      const res = await frame.executeJavaScript(script, true);
      if (res) results.push({ frame, res });
    } catch {
      // 접근 불가/빈 프레임 무시
    }
  }
  return results;
}

async function findAndClickBest(webContents, args) {
  const frames = getFramesSafely(webContents);
  const scored = await runFinderInFrames(frames, { ...args, mode: 'score' });
  const best = scored
    .filter((r) => r.res.score > 0)
    .sort((a, b) => b.res.score - a.res.score)[0];

  if (best) {
    const [clicked] = await runFinderInFrames([best.frame], { ...args, mode: 'click' });
    return { matched: true, matchedText: (clicked && clicked.res.matchedText) || best.res.matchedText };
  }
  const loginLike = scored.some((r) => r.res.loginLike) && scored.every((r) => !r.res.score);
  return { matched: false, loginLike };
}

/**
 * 메뉴 ID 또는 키워드로 나이스 / K-에듀파인 메뉴 열기
 * 1차: 화면의 메뉴 트리·바로가기에서 점수 매칭 → 클릭
 * 2차: 로그인 화면이면 안내
 * 3차: 메뉴 검색창에 첫 키워드 입력 → 결과에서 다시 매칭 → 클릭
 */
async function navigateToMenuInView(webContents, { menuId = '', keywords = [], label = '', autoClickSearch = false }) {
  const kwList = Array.isArray(keywords) && keywords.length > 0 ? keywords : (label ? [label] : []);
  const args = { menuId: (menuId || '').trim(), keywords: kwList };

  const afterMatch = (res, extra = {}) => {
    if (autoClickSearch) setTimeout(() => clickSearchButtonInView(webContents), 1600);
    return { ...res, status: 'clicked', ...extra };
  };

  const first = await findAndClickBest(webContents, args);
  if (first.matched) return afterMatch(first);
  if (first.loginLike) return { matched: false, status: 'login_required' };

  const frames = getFramesSafely(webContents);
  const searchResults = await runFinderInFrames(frames, { ...args, mode: 'search' });
  const searched = searchResults.find((r) => r.res.searched);
  if (searched) {
    await new Promise((r) => setTimeout(r, 650));
    const second = await findAndClickBest(webContents, args);
    if (second.matched) return afterMatch(second, { viaSearch: true });
    return { matched: false, status: 'searched', keyword: searched.res.keyword };
  }

  return { matched: false, status: 'not_found' };
}

async function clickSearchButtonInView(webContents) {
  const frames = getFramesSafely(webContents);
  const script = `(() => {
    const btns = Array.from(document.querySelectorAll('button, input[type="button"], a[role="button"]'));
    const target = btns.find((el) => {
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const txt = ((el.innerText || el.textContent || el.value || '') + '').replace(/\\s+/g, '');
      return txt === '조회';
    });
    if (target) {
      target.click();
      return true;
    }
    return false;
  })();`;

  for (const frame of frames) {
    try {
      const clicked = await frame.executeJavaScript(script, true);
      if (clicked) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

module.exports = {
  runKeepAliveCheck,
  scanMenusInView,
  navigateToMenuInView,
};
