/**
 * 내장 브라우저(업무포털·나이스·K-에듀파인) 경량 자동화 엔진
 *
 * 성능/프리징 방지 설계:
 * 1. DOM 탐색 시 innerText 대신 textContent 를 우선 사용해 강제 레이아웃(Reflow) 제거
 * 2. getBoundingClientRect / getComputedStyle 는 텍스트가 매칭된 극소수 후보에만 호출
 * 3. 모든 프레임 executeJavaScript 에 타임아웃(Promise.race) 적용해 응답 지연/무한 대기 원천 차단
 * 4. 탐색 중 다른 버튼을 누르면 이전 탐색을 즉시 취소(isCancelled)
 */

function getFramesSafely(webContents) {
  try {
    if (!webContents || webContents.isDestroyed() || !webContents.mainFrame) return [];
    const frames = webContents.mainFrame.framesInSubtree || [webContents.mainFrame];
    // about:blank / javascript: 동적 iframe(K-에듀파인/나이스 UI)도 포함해 모든 활성 프레임 반환
    return frames.filter((f) => {
      try {
        return Boolean(f && !f.isDestroyed());
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

function execInFrameWithTimeout(frame, script, timeoutMs = 1200) {
  let timer = null;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const execPromise = frame
    .executeJavaScript(script, true)
    .then((res) => res)
    .catch(() => null);

  return Promise.race([execPromise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 로그인 유지 & 2차인증 자동 연장 체크 (초경량 Reflow-free 버전)
 */
async function runKeepAliveCheck(webContents, options = {}) {
  const {
    thresholdMinutes = 15,
    autoConfirmDialog = true,
    forceFallback = false,
  } = options;

  const frames = getFramesSafely(webContents);
  if (frames.length === 0) {
    return { extended: false, reason: '', remainingSeconds: null, sawTimer: false };
  }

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
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const getFastLabel = (el) => {
      const raw = el.value || el.textContent || el.getAttribute('title') || el.getAttribute('aria-label') || '';
      return String(raw).replace(/\\s+/g, ' ').trim();
    };

    // 1) 이미 떠 있는 연장 / 2차인증 확인창 자동 클릭
    if (autoConfirm) {
      const dialogKeywords = ['연장하시겠습니까', '로그인 연장', '접속을 연장', '세션을 연장', '2차인증', '인증시간', '자동 로그아웃', '로그아웃 예정'];
      const modals = document.querySelectorAll('[role="dialog"], [role="alertdialog"], .modal, .layer_pop, .cl-dialog, [id*="popup" i], [id*="dialog" i]');
      const modalLimit = Math.min(modals.length, 40);
      for (let i = 0; i < modalLimit; i++) {
        const modal = modals[i];
        const txt = (modal.textContent || '').replace(/\\s+/g, ' ');
        if (!txt || txt.length > 1500) continue;
        if (!dialogKeywords.some((kw) => txt.includes(kw))) continue;
        if (!isVisible(modal)) continue;

        const btns = modal.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"], .cl-button');
        for (let j = 0; j < btns.length; j++) {
          const b = btns[j];
          const lbl = getFastLabel(b);
          if (/^(예|연장|시간연장|접속연장|확인|계속|연장하기)$/i.test(lbl) && isVisible(b)) {
            b.click();
            return { extended: true, reason: '확인창 자동 클릭 (' + lbl + ')', remainingSeconds: null, sawTimer: true };
          }
        }
      }
    }

    // 2) 타이머 표시 탐색 (span/div 전체 스캔 금지 → 타이머·상단 영역만 제한 탐색)
    let minSec = null;
    let sawTimer = false;
    const timerRegexes = [
      /(?:남은\\s*시간|인증\\s*시간|2차\\s*인증|접속\\s*시간|자동\\s*로그아웃)?\\s*(\\d{1,2})\\s*:\\s*(\\d{2})/,
      /(\\d{1,2})\\s*분\\s*(\\d{1,2})\\s*초/,
    ];

    const timerNodes = document.querySelectorAll(
      '[id*="time" i], [class*="time" i], [id*="timer" i], [class*="timer" i], [id*="session" i], [class*="session" i], [id*="remain" i], [class*="remain" i], header span, .header span, .gnb span, .util span, .top span'
    );
    const timerLimit = Math.min(timerNodes.length, 180);
    for (let i = 0; i < timerLimit; i++) {
      const el = timerNodes[i];
      const txt = (el.textContent || '').trim();
      if (!txt || txt.length > 48) continue;
      for (const re of timerRegexes) {
        const m = txt.match(re);
        if (m) {
          const mins = parseInt(m[1], 10);
          const secs = parseInt(m[2], 10);
          if (mins >= 0 && mins <= 180 && secs >= 0 && secs < 60 && isVisible(el)) {
            const total = mins * 60 + secs;
            sawTimer = true;
            if (minSec === null || total < minSec) minSec = total;
          }
          break;
        }
      }
    }

    // 3) 연장 버튼 탐색 (textContent 먼저 확인 후에만 isVisible 호출)
    let extendBtn = null;
    let extendLabel = '';
    const needClick = (minSec !== null && minSec <= thresholdSec) || (!sawTimer && forceFallback);
    if (needClick) {
      const btns = document.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"], .cl-button, span[onclick]');
      const btnLimit = Math.min(btns.length, 300);
      for (let i = 0; i < btnLimit; i++) {
        const el = btns[i];
        const lbl = getFastLabel(el);
        if (!lbl || lbl.length > 14 || !lbl.includes('연장')) continue;
        if (lbl.includes('안내') || lbl.includes('기간연장')) continue;
        if (/^(연장|시간연장|접속연장|로그인연장|로그인 연장|인증연장|2차인증 연장|연장하기)$/.test(lbl) || lbl.length <= 12) {
          if (isVisible(el)) {
            extendBtn = el;
            extendLabel = lbl;
            break;
          }
        }
      }
    }

    if (extendBtn && minSec !== null && minSec <= thresholdSec) {
      extendBtn.click();
      return {
        extended: true,
        reason: '남은 시간 ' + Math.floor(minSec / 60) + '분 ' + (minSec % 60) + '초 → [' + extendLabel + '] 클릭',
        remainingSeconds: minSec,
        sawTimer: true,
      };
    }

    if (extendBtn && !sawTimer && forceFallback) {
      extendBtn.click();
      return {
        extended: true,
        reason: '주기적 자동 연장 → [' + extendLabel + '] 클릭',
        remainingSeconds: null,
        sawTimer: false,
      };
    }

    return { extended: false, reason: '', remainingSeconds: minSec, sawTimer };
  })();`;

  const results = await Promise.all(
    frames.map((frame) => execInFrameWithTimeout(frame, script, 1000)),
  );

  for (const res of results) {
    if (!res) continue;
    if (res.sawTimer) sawTimer = true;
    if (res.remainingSeconds !== null && (minRemainingSeconds === null || res.remainingSeconds < minRemainingSeconds)) {
      minRemainingSeconds = res.remainingSeconds;
    }
    if (res.extended && !extended) {
      extended = true;
      extendReason = res.reason;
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
      '.cl-tree-item',
      '.cl-menu-item',
      '.cl-navigationbar-item',
      '.nexacontentsbox',
      'nav a',
      '.menu a',
      '.lnb a',
      '.gnb a',
      '.snb a',
      '[class*="menu"] a',
      '[class*="menu"] button',
      '[id*="menu" i] a',
      '[id*="menu" i] button',
    ];

    const nodes = document.querySelectorAll(selectors.join(','));
    const limit = Math.min(nodes.length, 3000);
    for (let i = 0; i < limit; i++) {
      const el = nodes[i];
      const title = String(el.textContent || el.getAttribute('title') || '')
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
      if (results.length >= 350) break;
    }
    return results;
  })();`;

  const lists = await Promise.all(
    frames.map((frame) => execInFrameWithTimeout(frame, script, 1500)),
  );
  for (const list of lists) {
    if (Array.isArray(list)) {
      for (const item of list) found.push(item);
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
 * 각 프레임 안에서 실행되는 초경량 메뉴 탐색 함수 (textContent 우선 → Reflow 제거)
 */
function inPageMenuFinder(args) {
  const { mode, menuId, keywords, exactOnly = false, region = '', occurrenceIndex = 0 } = args;
  // 4세대 나이스 메가메뉴 링크의 스크린리더 접미사('1단계'~'5단계') 제거 후 정규화
  const norm = (s) => String(s || '')
    .replace(/[1-5]단계/g, '')
    .replace(/[\s·•ㆍ\-_+/()[\]]+/g, '')
    .toLowerCase();
  const normKeywords = (keywords || []).map(norm).filter(Boolean);

  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return false;
    // 조상 opacity/overflow 검사는 메가메뉴(다른 역할 닫힌 메뉴 구분)일 때만 5단계 수행 → 평소 탐색 속도 대폭 향상
    if (region === 'mega-menu') {
      let cur = el.parentElement;
      for (let depth = 0; depth < 5 && cur && cur !== document.body; depth++) {
        const pst = window.getComputedStyle(cur);
        if (pst.display === 'none' || pst.visibility === 'hidden' || pst.opacity === '0') return false;
        if (pst.overflow === 'hidden' || pst.overflowY === 'hidden') {
          const pr = cur.getBoundingClientRect();
          if (pr.height === 0 || pr.width === 0) return false;
        }
        cur = cur.parentElement;
      }
    }
    return true;
  };

  const triggerClick = (el) => {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
    const isNexacro = Boolean(
      (el.className && /nexa/i.test(String(el.className)))
      || el.closest('.nexacontentsbox, .nexacontainer, [id*="mainframe"]'),
    );

    let target = isNexacro
      ? (el.closest('.nexacontentsbox, .Button, .MenuItem, .TabButtonItem, [class*="GridCell"], [class*="cell"], a, button') || el)
      : (el.closest(
        'a, button, input[type="button"], input[type="submit"], [onclick], [role="menuitem"], [role="treeitem"], [role="tab"], [role="button"], .cl-button, .cl-tree-item, .cl-menu-item, .cl-navigationbar-item, .cl-tabfolder-item, li',
      ) || el);

    // cursor: pointer 조상까지만 안전하게 승격 (옆의 ⚙ 메뉴설정 버튼을 잘못 누르지 않도록 형제 탐색 제거)
    if (!isNexacro && target === el) {
      let cur = el;
      for (let d = 0; d < 3 && cur && cur.parentElement; d++) {
        const st = window.getComputedStyle(cur);
        if (st.cursor === 'pointer') {
          target = cur;
          break;
        }
        cur = cur.parentElement;
      }
    }

    const rect = target.getBoundingClientRect();
    const tRect = rect.width > 0 ? rect : el.getBoundingClientRect();
    const cx = Math.round(tRect.left + tRect.width / 2);
    const cy = Math.round(tRect.top + tRect.height / 2);
    const common = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: cx,
      clientY: cy,
      screenX: cx,
      screenY: cy,
      button: 0,
      buttons: 1,
    };

    try { if (typeof target.focus === 'function') target.focus(); } catch (e) { /* ignore */ }
    if (typeof PointerEvent !== 'undefined') {
      target.dispatchEvent(new PointerEvent('pointerover', { ...common, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      target.dispatchEvent(new PointerEvent('pointerdown', { ...common, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    target.dispatchEvent(new MouseEvent('mouseover', common));
    target.dispatchEvent(new MouseEvent('mousedown', common));
    if (typeof PointerEvent !== 'undefined') {
      target.dispatchEvent(new PointerEvent('pointerup', { ...common, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    target.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));

    if (isNexacro) {
      target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
    } else if (typeof target.click === 'function') {
      target.click();
    } else {
      target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
    }
  };

  // textContent 우선 (강제 레이아웃 Reflow 0회!) + 아이콘 이미지 alt 지원
  const textOf = (el) => {
    let raw = el.value || el.textContent || el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('alt') || '';
    raw = String(raw).replace(/\s+/g, ' ').trim();
    if (!raw && el.children.length <= 2) {
      const img = el.querySelector('img[alt], img[title]');
      if (img) raw = String(img.getAttribute('alt') || img.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
    }
    return raw;
  };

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

  // 2) 키워드 점수 매칭 (넥사크로 K-에듀파인 + eXBuilder6 4세대 나이스 + 표준 HTML 모두 지원)
  const findBest = () => {
    const selectors = [
      // 넥사크로(K-에듀파인) 메뉴·버튼·트리 셀
      '.nexacontentsbox',
      '[id*="TopFrame" i] div', '[id*="LeftFrame" i] div',
      '[id*="menu" i] div', '[id*="Menu"] div',
      // 표준 HTML 및 eXBuilder6(4세대 나이스)
      'a', 'button', 'input[type="button"]', 'input[type="submit"]',
      '[role="menuitem"]', '[role="treeitem"]', '[role="tab"]', '[role="button"]',
      '.cl-button', '.cl-tree-item', '.cl-menu-item', '.cl-navigationbar-item', '.cl-tabfolder-item',
      '.cl-tree-item .cl-text', '.cl-menu-item .cl-text', '.cl-navigationbar-item .cl-text', '.cl-button .cl-text',
      '[class*="menu" i] li', '[class*="menu" i] span', '[class*="menu" i] div', '[class*="menu" i] p',
      '[class*="tree" i] span', '[class*="tree" i] div',
      '[class*="gnb" i] a', '[class*="gnb" i] span', '[class*="gnb" i] li', '[class*="gnb" i] div',
      '[class*="lnb" i] a', '[class*="lnb" i] span', '[class*="lnb" i] li', '[class*="lnb" i] div',
      '[class*="snb" i] a', '[class*="snb" i] span', '[class*="snb" i] li',
      '[class*="nav" i] a', '[class*="nav" i] span', '[class*="nav" i] li',
      '[class*="depth" i] a', '[class*="depth" i] span', '[class*="depth" i] li',
      '[class*="tab" i] a', '[class*="tab" i] span',
      'header li', 'header span', 'header a', 'header button', 'header div',
      '[class*="header" i] a', '[class*="header" i] span', '[class*="header" i] li', '[class*="header" i] button',
      '[id*="header" i] a', '[id*="header" i] span', '[id*="header" i] li', '[id*="header" i] button',
      '[class*="top" i] a', '[class*="top" i] span', '[class*="top" i] li', '[class*="top" i] button',
      '[class*="left" i] a', '[class*="left" i] span', '[class*="left" i] li', '[class*="left" i] div',
      '[class*="side" i] a', '[class*="side" i] span', '[class*="side" i] li',
      'dt', 'dd',
      '[class*="sys" i] a', '[class*="sys" i] li', '[class*="sys" i] span',
      '[onclick]', '.quick a',
    ].join(',');

    const nodes = document.querySelectorAll(selectors);
    const limit = Math.min(nodes.length, 4500);
    let best = null;
    let bestScore = 0;
    const matchedList = [];

    const considerElement = (el, rawTextOverride = null) => {
      if (!el || el.nodeType !== 1) return;
      if (el.id === '__neis_remote_curtain__' || el.closest('#__neis_remote_curtain__')) return;
      if (el.children.length > 3) return;
      const raw = rawTextOverride !== null ? rawTextOverride : textOf(el);
      if (!raw || raw.length > 36) return;
      if (raw.length > 14 && (el.tagName === 'TD' || el.tagName === 'TH' || el.closest('tbody td'))) return;
      const nt = norm(raw);
      if (!nt) return;

      let candidateScore = 0;
      for (let i = 0; i < normKeywords.length; i++) {
        const kw = normKeywords[i];
        const bonus = (normKeywords.length - i) * 10;
        let score = 0;
        if (nt === kw) {
          score = 1000 + bonus;
        } else if (!exactOnly && kw.length >= 3) {
          if (nt.startsWith(kw) && nt.length <= kw.length + 6) score = 600 + bonus;
          else if (nt.includes(kw) && nt.length <= kw.length + 10) score = 300 + bonus;
        }
        if (score > candidateScore) candidateScore = score;
      }

      if (candidateScore <= 0) return;

      const idAndCls = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
      const p = el.parentElement;
      const pIdAndCls = p ? `${p.id || ''} ${typeof p.className === 'string' ? p.className : ''}` : '';
      if (/menu|gnb|lnb|snb|topframe|leftframe|tree|nav|tab|grd_menu|sys|service/i.test(`${idAndCls} ${pIdAndCls}`)) {
        candidateScore += 45;
      }
      if (el.matches('a, button, input[type="button"], [role="menuitem"], [role="treeitem"], [role="tab"], [onclick], .cl-button, .cl-tree-item, .cl-menu-item, .cl-navigationbar-item, .nexacontentsbox')) {
        candidateScore += 60;
      } else if (el.closest('a, button, [onclick], [role="menuitem"], [role="treeitem"], [role="tab"]')) {
        candidateScore += 50;
      }
      if (el.children.length === 0) {
        candidateScore += 15;
      }
      if (!isVisible(el)) return;
      const r = el.getBoundingClientRect();
      if (region === 'left-top') {
        if (r.left > 280 || r.top > 380) return;
      } else if (region === 'left-sidebar') {
        // 4세대 나이스 좌측 사이드바 영역(x <= 290, 본문 제목 x >= 300 과 분리) + 메가메뉴 '2단계' 링크 제외
        if (/[1-5]단계/.test(raw)) return;
        if (r.left > 290 || (r.top >= 0 && r.top < 55)) return;
      } else if (region === 'mega-menu') {
        // 반드시 현재 보이는 화면 안(top >= 70, bottom <= innerHeight, 상단 메가메뉴 높이 650 이내)만 허용! (화면 밖 y=919 오클릭 원천 차단)
        const maxBottom = Math.min(window.innerHeight || 900, 680);
        if (r.top < 70 || r.bottom > maxBottom || r.left < 0 || r.right > (window.innerWidth || 1920)) return;
        const hasStageTag = /[1-5]단계/.test(raw);
        const inMegaContainer = Boolean(el.closest('[id*="mega" i], [class*="mega" i], [class*="gnb" i], [class*="allmenu" i], [class*="sitemap" i]'));
        // '2단계'/'3단계' 태그 또는 메가메뉴 컨테이너 내부 항목은 x 위치에 관계없이 허용하고 최우선 가산점 부여!
        if (!hasStageTag && !inMegaContainer && r.left <= 240) return;
        // 본문 대제목(• 출결관리, • 과목별출결관리) 및 메가메뉴 굵은 열 제목(학적, 학생생활, 교육과정) 제외
        if (/^H[1-4]$/.test(el.tagName) || el.closest('h1, h2, h3, h4')) return;
        const stEl = window.getComputedStyle(el);
        const fontSize = parseFloat(stEl.fontSize) || 14;
        const fontWeight = parseInt(stEl.fontWeight, 10) || (stEl.fontWeight === 'bold' ? 700 : 400);
        const isExplicitLink = el.matches('a, button, [role="menuitem"], .cl-menu-item, .cl-navigationbar-item')
          || Boolean(el.closest('a, button, [role="menuitem"], .cl-menu-item, .cl-navigationbar-item'));
        if (fontSize >= 18) return;
        if (fontWeight >= 600 && !isExplicitLink && !hasStageTag) return;
        if (hasStageTag) {
          candidateScore += 260;
        }
        if (el.closest('[class*="mega" i], [class*="gnb" i], [class*="allmenu" i], [class*="sitemap" i], [class*="popup" i], [class*="drop" i], [class*="menu" i]')) {
          candidateScore += 90;
        }
      } else if (region === 'main-content') {
        // 본문 영역 내 버튼(예: 개인근무상황관리 > 신청) — 좌측 사이드바(예: 급여 > 신청)와 충돌 방지
        if (r.left <= 260 || r.top < 70) return;
      } else if (region === 'top-bar') {
        if (r.top > 160) return;
      }
      if (window.getComputedStyle(el).cursor === 'pointer') {
        candidateScore += 20;
      }

      if (occurrenceIndex > 0) {
        // 동일 이름 연속 메뉴(예: 급여 > 급여, 출결관리 > 출결관리):
        // 반드시 완전 일치(score >= 1000) 항목만 수집해 '과목별출결관리' 같은 부분 일치 오클릭 원천 차단!
        if (candidateScore < 1000) return;
        const dup = matchedList.find((m) => m.el.contains(el) || el.contains(m.el) || Math.abs(m.top - r.top) < 12);
        if (dup) {
          if (candidateScore > dup.score) {
            dup.el = el;
            dup.raw = raw;
            dup.score = candidateScore;
            dup.top = r.top;
          }
        } else {
          matchedList.push({ el, raw, score: candidateScore, top: r.top });
        }
        return;
      }

      if (candidateScore <= bestScore) return;
      bestScore = candidateScore;
      best = { el, raw };
    };

    for (let idx = 0; idx < limit; idx++) {
      considerElement(nodes[idx]);
    }

    if ((!best && occurrenceIndex === 0) || (occurrenceIndex > 0 && matchedList.length <= occurrenceIndex)) {
      if (document.body && document.createTreeWalker) {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let walked = 0;
        let tNode;
        while ((tNode = walker.nextNode()) && walked < 2500) {
          walked++;
          const raw = (tNode.nodeValue || '').replace(/\s+/g, ' ').trim();
          if (!raw || raw.length > 36) continue;
          const parent = tNode.parentElement;
          if (!parent || parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE') continue;
          if (parent.closest('tbody')) continue;
          considerElement(parent, raw);
        }
      }
    }

    if (occurrenceIndex > 0) {
      matchedList.sort((a, b) => a.top - b.top);
      // 동일 이름이 2개 이상(예: '출결관리 ∧' 폴더 + 아래 '출결관리' 하위 메뉴)이면 가장 아래쪽(하위 리프) 우선 선택
      const picked = matchedList.length > occurrenceIndex
        ? matchedList[matchedList.length - 1]
        : null;
      return picked ? { el: picked.el, raw: picked.raw, score: picked.score } : null;
    }

    return best ? { el: best.el, raw: best.raw, score: bestScore } : null;
  };

  if (mode === 'score' || mode === 'click') {
    const best = findBest();
    if (!best) {
      // 실제 화면에 보이는 비밀번호 입력창만 로그인 화면으로 판정 (숨은 모달의 input[type=password] 오탐 차단!)
      const pwdInputs = document.querySelectorAll('input[type="password"]');
      let hasVisiblePwd = false;
      for (let pi = 0; pi < pwdInputs.length; pi++) {
        if (isVisible(pwdInputs[pi])) {
          hasVisiblePwd = true;
          break;
        }
      }
      const isMainWorkspaceUrl = /\/main\.(jsp|do)/i.test(location.pathname || '');
      const loginLike = hasVisiblePwd || (!isMainWorkspaceUrl && /login|cert|evpn/i.test(location.href));
      return { score: 0, loginLike };
    }
    // score 단계에서는 스크롤하지 않아 위치가 흔들리는 버그를 원천 방지 (click 단계에서만 스크롤 후 클릭)
    if (mode === 'click') {
      try { best.el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
      triggerClick(best.el);
    }
    const rect = best.el.getBoundingClientRect();
    let vx = rect.left + rect.width / 2;
    let vy = rect.top + rect.height / 2;
    let win = window;
    try {
      while (win && win !== win.top && win.frameElement) {
        const fr = win.frameElement.getBoundingClientRect();
        vx += fr.left;
        vy += fr.top;
        win = win.parent;
      }
    } catch (e) { /* ignore */ }
    const isCl = Boolean(best.el.closest('[class*="cl-"]'));
    return {
      score: best.score,
      matchedText: best.raw,
      vx,
      vy,
      top: rect.top,
      bottom: rect.bottom,
      isCl,
    };
  }

  // 3) 전용 메뉴 검색창에만 입력 (K-에듀파인 문서 통합검색창 오입력 방지)
  if (mode === 'search') {
    const primary = (keywords || [])[0] || '';
    if (!primary) return { searched: false };
    const inputs = document.querySelectorAll('input[type="text"], input[type="search"], input:not([type])');
    let box = null;
    for (let i = 0; i < Math.min(inputs.length, 60); i++) {
      const inp = inputs[i];
      if (inp.disabled || inp.readOnly) continue;
      const hint = `${inp.placeholder || ''} ${inp.title || ''} ${inp.getAttribute('aria-label') || ''} ${inp.name || ''} ${inp.id || ''}`.toLowerCase();
      if (/메뉴\s*검색|메뉴명|메뉴\s*찾기|menu\s*search|화면\s*검색|mnu/.test(hint) && isVisible(inp)) {
        box = inp;
        break;
      }
    }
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
  const settled = await Promise.all(
    frames.map(async (frame) => {
      const res = await execInFrameWithTimeout(frame, script, 1000);
      return res ? { frame, res } : null;
    }),
  );
  return settled.filter(Boolean);
}

async function findAndClickBest(webContents, args) {
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { matched: false, loginLike: false };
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

async function scoreStepAcrossFrames(getWebContents, stepText, region = '', occurrenceIndex = 0, exactOnlyOverride = true) {
  const webContents = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
  const frames = getFramesSafely(webContents);
  const clean = String(stepText || '').trim();
  if (!clean || frames.length === 0) return null;
  const exactOnly = exactOnlyOverride !== null ? Boolean(exactOnlyOverride) : (clean.replace(/\s+/g, '').length <= 2);
  const scored = await runFinderInFrames(frames, {
    mode: 'score',
    menuId: '',
    keywords: [clean],
    exactOnly,
    region,
    occurrenceIndex,
  });
  const best = scored
    .filter((r) => r.res.score > 0)
    .sort((a, b) => b.res.score - a.res.score)[0];
  if (best) {
    return {
      frame: best.frame,
      score: best.res.score,
      matchedText: best.res.matchedText,
      vx: best.res.vx,
      vy: best.res.vy,
      top: best.res.top,
      bottom: best.res.bottom,
      isCl: best.res.isCl,
    };
  }
  const loginLike = scored.some((r) => r.res.loginLike) && scored.every((r) => !r.res.score);
  return { frame: null, score: 0, loginLike };
}

async function waitForStepAndClick(getWebContents, stepText, timeoutMs = 1500, isCancelled = () => false, region = '', occurrenceIndex = 0, exactOnlyOverride = true) {
  const clean = String(stepText || '').trim();
  const exactOnly = exactOnlyOverride !== null ? Boolean(exactOnlyOverride) : (clean.replace(/\s+/g, '').length <= 2);
  const startedAt = Date.now();
  let sawLoginLike = false;

  while (Date.now() - startedAt <= timeoutMs) {
    if (isCancelled()) return { matched: false, cancelled: true };
    const found = await scoreStepAcrossFrames(getWebContents, clean, region, occurrenceIndex, exactOnly);
    if (isCancelled()) return { matched: false, cancelled: true };

    if (found && found.frame) {
      const [clicked] = await runFinderInFrames([found.frame], {
        mode: 'click',
        menuId: '',
        keywords: [clean],
        exactOnly,
        region,
        occurrenceIndex,
      });
      return {
        matched: true,
        matchedText: (clicked && clicked.res.matchedText) || found.matchedText || clean,
        bottom: (clicked && clicked.res.bottom) || found.bottom || 0,
      };
    }
    if (found && found.loginLike) sawLoginLike = true;
    await sleep(60);
  }
  return { matched: false, loginLike: sawLoginLike };
}

async function sendTrustedClick(webContents, x, y) {
  if (!webContents || webContents.isDestroyed()) return false;
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0) return false;
  try {
    webContents.focus();
    webContents.sendInputEvent({ type: 'mouseMove', x: ix, y: iy });
    await sleep(6);
    webContents.sendInputEvent({ type: 'mouseDown', x: ix, y: iy, button: 'left', clickCount: 1 });
    await sleep(10);
    webContents.sendInputEvent({ type: 'mouseUp', x: ix, y: iy, button: 'left', clickCount: 1 });
    return true;
  } catch {
    return false;
  }
}

/**
 * K-에듀파인 넥사크로 시스템 전환 콤보박스(cboJobList) 정보 및 좌표 조회
 */
async function getKlefJobComboInfo(webContents) {
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return null;

  const script = `(() => {
    const combo = document.getElementById('mainframe.MainVFrameSet.TopFrame.form.cboJobList')
      || document.querySelector('[id$="cboJobList"]');
    if (!combo) return null;

    const toPt = (el) => {
      if (!el || !el.getBoundingClientRect) return null;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return null;
      return { vx: r.left + r.width / 2, vy: r.top + r.height / 2, bottom: r.bottom };
    };

    const inputEl = document.getElementById('mainframe.MainVFrameSet.TopFrame.form.cboJobList.comboedit:input')
      || document.querySelector('[id$="cboJobList.comboedit:input"]')
      || combo.querySelector('input');
    const dropBtn = document.getElementById('mainframe.MainVFrameSet.TopFrame.form.cboJobList.dropbutton')
      || document.querySelector('[id$="cboJobList.dropbutton"]');

    const dropPt = toPt(dropBtn) || toPt(combo);
    const inputPt = toPt(inputEl) || toPt(combo);
    if (!dropPt) return null;

    return {
      currentValue: String((inputEl && inputEl.value) || '').trim(),
      dropVx: dropPt.vx,
      dropVy: dropPt.vy,
      inputVx: inputPt ? inputPt.vx : dropPt.vx,
      inputVy: inputPt ? inputPt.vy : dropPt.vy,
      bottom: dropPt.bottom,
    };
  })()`;

  const results = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, script, 1000)));
  return results.find(Boolean) || null;
}

/**
 * 열린 K-에듀파인 cboJobList 드롭다운(combolist) 안에서 targetName 항목 좌표 찾기
 */
async function findKlefComboListItem(webContents, targetName, minY = 90) {
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return null;

  const script = `((targetName, minY) => {
    const norm = (s) => String(s || '').replace(/[\\s·•ㆍ\\-_+/()\\[\\]]+/g, '').toLowerCase();
    const targetNorm = norm(targetName);
    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    // 1순위: cboJobList.combolist 내부 항목 직접 탐색
    const listRoot = document.getElementById('mainframe.MainVFrameSet.TopFrame.form.cboJobList.combolist')
      || document.querySelector('[id*="cboJobList.combolist"], [id*="combolist"]');
    const searchNodes = listRoot
      ? listRoot.querySelectorAll('.nexacontentsbox, [class*="listboxitem"], div')
      : document.querySelectorAll('.nexacontentsbox');

    for (let i = 0; i < Math.min(searchNodes.length, 3000); i++) {
      const el = searchNodes[i];
      if (el.children.length > 2) continue;
      const raw = String(el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!raw || raw.length > 24) continue;
      if (norm(raw) !== targetNorm) continue;
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left > 300 || r.top < minY - 5 || r.top > 450) continue;
      return { raw, vx: r.left + r.width / 2, vy: r.top + r.height / 2 };
    }
    return null;
  })(${JSON.stringify(targetName)}, ${Number(minY) || 90})`;

  const results = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, script, 1000)));
  return results.find(Boolean) || null;
}

/**
 * 프레임 내부 요소의 최상위 뷰포트 좌표(vx, vy)를 구해 sendInputEvent(실제 마우스 클릭)로 전달
 */
async function findViewportPointInFrames(webContents, targetText, options = {}) {
  const { region = 'left-top', preferSiblingPlus = false, skipYBelow = 0 } = options;
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return null;

  const script = `((cfg) => {
    const norm = (s) => String(s || '').replace(/[\\s·•ㆍ\\-_+/()\\[\\]]+/g, '').toLowerCase();
    const targetNorm = norm(cfg.targetText);
    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    const toViewportPoint = (el) => {
      const r = el.getBoundingClientRect();
      let vx = r.left + r.width / 2;
      let vy = r.top + r.height / 2;
      let win = window;
      try {
        while (win && win !== win.top && win.frameElement) {
          const fr = win.frameElement.getBoundingClientRect();
          vx += fr.left;
          vy += fr.top;
          win = win.parent;
        }
      } catch (e) { /* ignore cross-origin */ }
      return { vx, vy, left: vx - r.width / 2, top: vy - r.height / 2, w: r.width, h: r.height };
    };

    if (!document.body || !document.createTreeWalker) return null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let tNode;
    let walked = 0;
    const matches = [];

    while ((tNode = walker.nextNode()) && walked < 25000) {
      walked++;
      const raw = (tNode.nodeValue || '').replace(/\\s+/g, ' ').trim();
      if (!raw || raw.length > 24) continue;
      if (norm(raw) !== targetNorm) continue;
      const parent = tNode.parentElement;
      if (!parent || parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE') continue;
      if (parent.closest('#__neis_remote_curtain__')) continue;
      if (!isVisible(parent)) continue;

      const pt = toViewportPoint(parent);
      if (cfg.region === 'left-top' && (pt.left > 280 || pt.top > 380)) continue;
      if (cfg.skipYBelow > 0 && pt.vy <= cfg.skipYBelow) continue;

      let clickPt = pt;
      let plusPt = null;
      if (cfg.preferSiblingPlus) {
        const scope = (parent.closest('a, button, li, td, div') && parent.closest('a, button, li, td, div').parentElement) || parent.parentElement;
        if (scope) {
          const candidates = scope.querySelectorAll('a, button, span, i, em, img, div');
          for (let i = 0; i < candidates.length; i++) {
            const n = candidates[i];
            if (n === parent || !isVisible(n)) continue;
            const nt = (n.textContent || '').trim();
            const np = toViewportPoint(n);
            if (np.left > 280 || np.top > 240 || np.w > 70) continue;
            if (nt === '+' || nt === '-' || /plus|open|toggle|more|btn/i.test((n.id || '') + ' ' + (n.className || ''))) {
              plusPt = np;
              break;
            }
          }
        }
      }

      matches.push({
        raw,
        tag: parent.tagName,
        vx: clickPt.vx,
        vy: clickPt.vy,
        plusVx: plusPt ? plusPt.vx : null,
        plusVy: plusPt ? plusPt.vy : null,
      });
    }

    // 위쪽(y 작은 순) 또는 드롭다운(skipYBelow 적용 시 가장 가까운 아래쪽) 우선
    matches.sort((a, b) => a.vy - b.vy);
    return matches[0] || null;
  })(${JSON.stringify({ targetText, region, preferSiblingPlus, skipYBelow })})`;

  const results = await Promise.all(
    frames.map((frame) => execInFrameWithTimeout(frame, script, 1200)),
  );
  const found = results.filter(Boolean).sort((a, b) => a.vy - b.vy);
  return found[0] || null;
}

/**
 * K-에듀파인 좌측 상단 시스템 전환 콤보박스(cboJobList: [업무관리 +] ↔ [학교회계 +]) 전용 헬퍼
 * - 넥사크로 Combo(cboJobList.dropbutton)를 실제 마우스 클릭해 펼친 뒤 combolist 안의 대상 항목을 클릭
 */
async function switchKlefSystem(getWebContents, targetName, { waitForComboMs = 0 } = {}) {
  const webContents = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
  if (!webContents || webContents.isDestroyed()) return { switched: false, debug: 'no-wc' };

  const targetClean = String(targetName || '').replace(/\s+/g, '');

  // 1순위: K-에듀파인 넥사크로 cboJobList 콤보박스 직접 제어 (최초 SSO 진입 시 마운트 대기 지원)
  let combo = await getKlefJobComboInfo(webContents);
  if (!combo && waitForComboMs > 0) {
    const t0 = Date.now();
    while (!combo && Date.now() - t0 < waitForComboMs) {
      await sleep(100);
      const wcNow = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
      if (!wcNow || wcNow.isDestroyed()) return { switched: false, debug: 'wc-gone' };
      combo = await getKlefJobComboInfo(wcNow);
    }
  }
  if (combo) {
    if (combo.currentValue.replace(/\s+/g, '') === targetClean) {
      return { switched: true, via: 'already-selected', text: targetClean };
    }

    const waitForComboItem = async (maxMs = 450) => {
      const t0 = Date.now();
      while (Date.now() - t0 <= maxMs) {
        const found = await findKlefComboListItem(webContents, targetClean, combo.bottom - 5);
        if (found) return found;
        await sleep(35);
      }
      return null;
    };

    let item = await findKlefComboListItem(webContents, targetClean, combo.bottom - 5);
    if (!item) {
      await sendTrustedClick(webContents, combo.dropVx, combo.dropVy);
      item = await waitForComboItem(450);
    }
    if (!item) {
      await sendTrustedClick(webContents, combo.inputVx, combo.inputVy);
      item = await waitForComboItem(450);
    }

    if (item) {
      await sendTrustedClick(webContents, item.vx, item.vy);
      return { switched: true, via: 'cboJobList', text: item.raw };
    }
    return { switched: false, debug: `combolist-item-not-found(${targetClean})` };
  }

  // 2순위 폴백: 일반 텍스트 기반 좌측 상단 헤더 탐색
  const currentHeaderName = targetClean === '학교회계' ? '업무관리' : '학교회계';
  const header = await findViewportPointInFrames(webContents, currentHeaderName, {
    region: 'left-top',
    preferSiblingPlus: true,
  });
  if (!header) {
    return { switched: false, debug: `header-not-found(${currentHeaderName})` };
  }

  await sendTrustedClick(webContents, header.plusVx ?? header.vx, header.plusVy ?? header.vy);
  await sleep(360);
  const item = await findViewportPointInFrames(webContents, targetClean, {
    region: 'left-top',
    skipYBelow: header.vy + 12,
  });
  if (item) {
    await sendTrustedClick(webContents, item.vx, item.vy);
    return { switched: true, via: 'trusted-dropdown', text: item.raw };
  }

  return { switched: false, debug: `dropdown-item-not-found(${targetClean})` };
}

async function waitForPageIdle(getWebContents, maxWaitMs = 6000, isCancelled = () => false) {
  await sleep(60);
  const wc0 = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
  if (!wc0 || wc0.isDestroyed() || !wc0.isLoading()) return;

  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    if (isCancelled()) return;
    const wc = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
    if (!wc || wc.isDestroyed()) return;
    if (!wc.isLoading()) {
      await sleep(80);
      return;
    }
    await sleep(100);
  }
}

/**
 * 4세대 나이스 좌측 최외곽 아이콘 레일의 첫 번째 [👤 기본 메뉴] 버튼 자동 클릭
 * - 학급담임/교과담임(☰ 업무메뉴 탭)을 보다가 복무·일일·출장·급여 버튼을 눌렀을 때 기본 메뉴 패널로 전환
 */
async function ensureNeisPersonalRailOpen(getWebContents, targetRoot = '복무', isFreshLaunch = false) {
  const waitBudget = isFreshLaunch ? 3500 : 300;
  const startWait = Date.now();

  const tryFindAndClickRail = async () => {
    const webContents = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
    const frames = getFramesSafely(webContents);
    if (frames.length === 0) return null;

    const script = `(() => {
    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    const toPt = (el) => {
      const r = el.getBoundingClientRect();
      let vx = r.left + r.width / 2;
      let vy = r.top + r.height / 2;
      let win = window;
      try {
        while (win && win !== win.top && win.frameElement) {
          const fr = win.frameElement.getBoundingClientRect();
          vx += fr.left;
          vy += fr.top;
          win = win.parent;
        }
      } catch (e) { /* ignore */ }
      return { vx, vy, left: r.left, top: r.top, w: r.width, h: r.height };
    };

    const candidates = [];
    const nodes = document.querySelectorAll('button, a, li, [role="tab"], [role="button"], [onclick]');
    for (let i = 0; i < Math.min(nodes.length, 2000); i++) {
      const el = nodes[i];
      if (!isVisible(el)) continue;
      const pt = toPt(el);
      // 좌측 아이콘 레일 영역: x < 70, y 75~260, 정사각형 아이콘 크기(22~76px)
      if (pt.left > 70 || pt.top < 75 || pt.top > 260) continue;
      if (pt.w < 22 || pt.w > 76 || pt.h < 22 || pt.h > 76) continue;

      const hint = String(
        (el.getAttribute('title') || '') + ' '
        + (el.getAttribute('aria-label') || '') + ' '
        + (el.id || '') + ' '
        + (typeof el.className === 'string' ? el.className : '') + ' '
        + (el.textContent || ''),
      );
      const isNamedPersonal = /기본\\s*메뉴|나의\\s*메뉴|마이\\s*메뉴|개인|사용자|my|user|home|main/i.test(hint);
      candidates.push({ el, pt, isNamedPersonal });
    }

    if (candidates.length === 0) return null;
    // 명시적 이름 매칭 우선, 아니면 좌측 레일 가장 맨 위(y 최소 = 👤 아이콘) 선택
    candidates.sort((a, b) => {
      if (a.isNamedPersonal !== b.isNamedPersonal) return a.isNamedPersonal ? -1 : 1;
      return a.pt.top - b.pt.top;
    });
    const picked = candidates[0];
    if (typeof picked.el.click === 'function') {
      picked.el.click();
    }
    return { vx: picked.pt.vx, vy: picked.pt.vy, top: picked.pt.top };
  })()`;

    const results = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, script, 800)));
    return results.find(Boolean) || null;
  };

  let hit = await tryFindAndClickRail();
  while (!hit && Date.now() - startWait < waitBudget) {
    const alreadyReady = await scoreStepAcrossFrames(getWebContents, targetRoot, 'left-sidebar');
    if (alreadyReady && alreadyReady.frame && alreadyReady.score >= 1000) return true;
    await sleep(120);
    hit = await tryFindAndClickRail();
  }

  if (hit) {
    // 👤 기본 메뉴 패널이 실제로 DOM에 렌더링될 때까지 대기 (최대 1100ms, 350ms에 안 뜨면 네이티브 클릭 보강)
    let sentTrusted = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 1100) {
      await sleep(60);
      const ready = (await scoreStepAcrossFrames(getWebContents, targetRoot, 'left-sidebar'))
        || (targetRoot !== '복무' ? await scoreStepAcrossFrames(getWebContents, '복무', 'left-sidebar') : null);
      if (ready && ready.frame && ready.score >= 1000) {
        await sleep(90);
        return true;
      }
      if (!sentTrusted && Date.now() - t0 >= 350) {
        sentTrusted = true;
        const wcNow = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
        await sendTrustedClick(wcNow, hit.vx, hit.vy);
      }
    }
    return true;
  }
  return false;
}

/**
 * 단계별 메뉴 경로 순차 클릭 (예: ['학교회계', '사업관리', '사업담당', '품의/정산', '품의등록'])
 * - getWebContents 함수를 받아 대메뉴 클릭 시 새 탭/팝업으로 전환되어도 다음 단계를 이어서 탐색
 */
async function navigateByMenuPath(getWebContents, menuPath, isCancelled = () => false, options = {}) {
  const { isFreshLaunch = false } = options;
  const steps = (menuPath || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (steps.length === 0) return { matched: false, status: 'empty' };

  // 나이스 상단 대메뉴(학급담임/교과담임/기본 메뉴/급여)가 첫 단계일 때는 역할 혼동(예: 교과담임 출결관리 vs 학급담임 출결관리)을 막기 위해 대메뉴부터 순서대로 클릭
  // 나이스 상단 대메뉴(학급담임/교과담임/동아리담임)는 반드시 상단 탭부터 클릭해 메가메뉴를 열도록 보장
  const neisTopTabs = new Set(['학급담임', '교과담임', '동아리담임']);
  const firstClean = steps[0].replace(/\s+/g, '');
  const isNeisRolePath = neisTopTabs.has(firstClean);

  const lastStep = steps[steps.length - 1];
  const isNeisPersonalPath = firstClean === '복무' || firstClean === '급여';
  if (!isNeisRolePath && steps.length > 1 && lastStep.replace(/\s+/g, '').length >= 3) {
    const directRegion = isNeisPersonalPath ? 'left-sidebar' : '';
    const direct = await scoreStepAcrossFrames(getWebContents, lastStep, directRegion, 0, true);
    if (isCancelled()) return { matched: false, status: 'cancelled' };
    if (direct && direct.frame && direct.score >= 1000) {
      await runFinderInFrames([direct.frame], {
        mode: 'click',
        menuId: '',
        keywords: [lastStep],
        exactOnly: true,
        region: directRegion,
      });
      return { matched: true, matchedText: direct.matchedText || lastStep, viaPath: true };
    }
  }

  // 4세대 나이스 좌측 아이콘 레일 [👤 기본 메뉴] 자동 전환 (업무메뉴 탭을 보다가 복무·일일·출장·급여를 눌렀을 때)
  if (isNeisPersonalPath) {
    const hasPersonalRoot = await scoreStepAcrossFrames(getWebContents, steps[0], 'left-sidebar', 0, true);
    if (!(hasPersonalRoot && hasPersonalRoot.frame && hasPersonalRoot.score >= 1000)) {
      await ensureNeisPersonalRailOpen(getWebContents, steps[0], isFreshLaunch);
    }
  }

  // K-에듀파인 좌측 상단 시스템 전환([업무관리 +] ↔ [학교회계 +]) 자동 처리
  let startIndex = 0;
  let didKlefSystemSwitch = false;
  const firstStepNorm = steps[0].replace(/\s+/g, '');
  if (firstStepNorm === '학교회계') {
    // 이미 학교회계 화면('사업관리' 또는 '사업담당'이 화면에 존재)이면 시스템 전환 생략
    const alreadyInAccounting = (steps[2] && (await scoreStepAcrossFrames(getWebContents, steps[2], '', 0, true)))
      || (steps[1] && (await scoreStepAcrossFrames(getWebContents, steps[1], '', 0, true)));
    if (alreadyInAccounting && alreadyInAccounting.frame && alreadyInAccounting.score >= 1000) {
      startIndex = 1;
    } else {
      const sw = await switchKlefSystem(getWebContents, '학교회계', { waitForComboMs: isFreshLaunch ? 3500 : 400 });
      if (sw.switched) {
        startIndex = 1;
        didKlefSystemSwitch = sw.via !== 'already-selected';
        await waitForPageIdle(getWebContents, 8000, isCancelled);
      } else if (sw.openedDropdown) {
        await sleep(350);
      }
    }
  } else if (firstStepNorm === '문서관리') {
    const hasDocMenu = await scoreStepAcrossFrames(getWebContents, '문서관리', '', 0, true);
    if (!(hasDocMenu && hasDocMenu.frame && hasDocMenu.score >= 1000)) {
      const sw = await switchKlefSystem(getWebContents, '업무관리', { waitForComboMs: isFreshLaunch ? 3500 : 400 });
      if (sw.switched) {
        didKlefSystemSwitch = sw.via !== 'already-selected';
        await waitForPageIdle(getWebContents, 8000, isCancelled);
      } else if (sw.openedDropdown) {
        await sleep(350);
        await waitForStepAndClick(getWebContents, '업무관리', 1400, isCancelled, 'left-top', 0, true);
        didKlefSystemSwitch = true;
        await waitForPageIdle(getWebContents, 8000, isCancelled);
      }
    }
  }

  const clickedSteps = startIndex === 1 ? [steps[0]] : [];
  let skippedMegaCategory = false;

  // 나이스 역할 전환(학급담임 ↔ 교과담임) 시 이전 역할의 좌측 사이드바가 새 역할 사이드바로 교체될 때까지 초경량 스냅샷
  // ('2단계' 같은 메가메뉴 항목 제외하고 실제 좌측 사이드바 메뉴만 수집)
  const getNeisLeftSidebarSig = async () => {
    const wc = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
    const frames = getFramesSafely(wc);
    if (frames.length === 0) return '';
    const sigScript = `(() => {
      const items = [];
      const nodes = document.querySelectorAll('a, button, li, .cl-tree-item .cl-text, [role="treeitem"], [class*="sub" i], [class*="folder" i]');
      for (let i = 0; i < Math.min(nodes.length, 400); i++) {
        const el = nodes[i];
        if (el.children.length > 2) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.left > 290 || (r.top >= 0 && r.top < 55)) continue;
        const t = String(el.textContent || '').replace(/\\s+/g, '').trim();
        if (!t || t.length > 24 || /[1-5]단계/.test(t)) continue;
        items.push(t);
        if (items.length >= 16) break;
      }
      return items.join('|');
    })()`;
    const parts = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, sigScript, 300)));
    return parts.filter(Boolean).join('||');
  };

  // 메가메뉴를 열기 전(i===0 이전)의 실제 좌측 사이드바 스냅샷 저장
  const initialRoleSidebarSig = isNeisRolePath ? await getNeisLeftSidebarSig() : '';

  for (let i = startIndex; i < steps.length; i++) {
    if (isCancelled()) return { matched: false, status: 'cancelled' };
    const step = steps[i];
    const prevStep = i > 0 ? steps[i - 1] : null;
    const nextStep = i + 1 < steps.length ? steps[i + 1] : null;
    const stepClean = step.replace(/\s+/g, '');
    const prevClean = prevStep ? prevStep.replace(/\s+/g, '') : '';
    const nextClean = nextStep ? nextStep.replace(/\s+/g, '') : '';

    // 영역 지정:
    // - 학교회계: 좌측 상단 드롭다운(left-top)
    // - 나이스 역할 탭(i===0): 상단 바(top-bar)
    // - 나이스 메가메뉴 선택(i===1 또는 비클릭 카테고리 생략 직후 i===2): 좌측 사이드바(x<=260)를 피해 mega-menu(x>260)에서 클릭
    // - 개인근무상황관리 > 신청: 본문 영역(main-content, x>260) — 좌측 사이드바의 '급여 > 신청' 오클릭 차단!
    // - 나이스 좌측 하위 메뉴 및 동일 이름 연속(급여>급여, 출결관리>출결관리): 좌측 사이드바(left-sidebar)
    let stepRegion = '';
    if (i === 0 && stepClean === '학교회계') {
      stepRegion = 'left-top';
    } else if (i === 0 && isNeisRolePath) {
      stepRegion = 'top-bar';
    } else if ((i === 1 && isNeisRolePath) || (i === 2 && isNeisRolePath && skippedMegaCategory)) {
      stepRegion = 'mega-menu';
    } else if (isNeisPersonalPath && i === steps.length - 1 && prevClean === '개인근무상황관리' && stepClean === '신청') {
      stepRegion = 'main-content';
    } else if ((i > 0 && prevClean === stepClean) || (i >= 2 && isNeisRolePath) || (isNeisPersonalPath && i <= 1)) {
      stepRegion = 'left-sidebar';
    }
    const occurrenceIndex = (i > 0 && prevClean === stepClean) ? 1 : 0;

    // 다음 하위 단계가 이미 화면에 열려 있으면 현재 상위 단계 클릭 생략:
    // 1) 나이스 메가메뉴 비클릭 열 제목(학생생활/학적/교육과정)일 때만: 다음 단계(창의적체험활동 등)가 메가메뉴에 직접 보이면 생략
    //    (주의: '출결관리'는 실제 클릭 메뉴이므로 절대 생략하지 않음! 우상단 탭 '과목별출결관리' 오인 차단)
    // 2) 동일 이름 연속 i===0 (예: 급여 > 급여): 2번째 '급여'가 좌측 사이드바에 이미 펼쳐져 있으면 1번째 '급여'를 접었다 다시 여는 낭비 생략!
    // 3) 그 외 일반 경로: 다음 단계가 이미 화면에 보이면 생략 (단, '신청' 같은 본문 버튼 제외)
    const isNonClickableMegaHeading = stepClean === '학생생활' || stepClean === '학적' || stepClean === '교육과정';
    if (isNeisRolePath && i === 1 && isNonClickableMegaHeading && nextStep && nextClean !== stepClean && nextClean.length >= 3) {
      // 메가메뉴가 막 열리는 중일 수 있으므로 최대 450ms 동안 50ms 간격으로 하위 링크(창의적체험활동 등) 등장 즉시 생략
      const tMegaWait = Date.now();
      let nextInMega = null;
      while (Date.now() - tMegaWait <= 450) {
        if (isCancelled()) return { matched: false, status: 'cancelled' };
        nextInMega = await scoreStepAcrossFrames(getWebContents, nextStep, 'mega-menu', 0, true);
        if (nextInMega && nextInMega.frame && nextInMega.score >= 1000) break;
        await sleep(50);
      }
      if (nextInMega && nextInMega.frame && nextInMega.score >= 1000) {
        skippedMegaCategory = true;
        continue;
      }
    } else if (!isNeisRolePath && i === 0 && nextStep && nextClean === stepClean) {
      const secondAlreadyOpen = await scoreStepAcrossFrames(getWebContents, nextStep, 'left-sidebar', 1, true);
      if (secondAlreadyOpen && secondAlreadyOpen.frame && secondAlreadyOpen.score >= 1000) {
        continue;
      }
    } else {
      const isNextGenericPageBtn = isNeisPersonalPath && nextClean === '신청';
      const allowSkipByNext = !(isNeisRolePath && i <= 1) && !isNextGenericPageBtn && nextStep && nextClean !== stepClean && nextClean.length >= 2;
      if (allowSkipByNext) {
        const nextRegion = isNeisPersonalPath ? 'left-sidebar' : '';
        const nextReady = await scoreStepAcrossFrames(getWebContents, nextStep, nextRegion, 0, true);
        if (nextReady && nextReady.frame && nextReady.score >= 1000) {
          continue;
        }
      }
    }

    // 대기 시간 최적화 (항목이 뜨면 75ms 폴링으로 즉시 통과 → 2번 클릭 버그 제거 + 체감 속도 유지):
    // - 최초 SSO 진입(isFreshLaunch) 또는 K-에듀파인 시스템 전환(학교회계↔업무관리) 직후 첫 단계: 5.0초
    // - 나이스 기본메뉴 폴더(복무/급여) i===1: 650ms (이미 열려 있던 폴더가 접혔을 때 빠르게 재오픈)
    // - 나이스 메가메뉴 선택(i===1): 1.6초
    // - 그 외 하위 메뉴/페이지 내 버튼(신청, 과목별출결관리, 하위 출결관리, 품의등록 등): 2.4초
    const isKlefFirstAfterSwitch = (didKlefSystemSwitch || isFreshLaunch) && i === startIndex;
    const isKlefModuleStep = (firstClean === '학교회계' || firstClean === '문서관리') && i === 1;
    const isCollapsiblePersonalFolder = isNeisPersonalPath && i === 1;
    let waitMs = 2000;
    if (isKlefFirstAfterSwitch) {
      waitMs = 4500;
    } else if (i === 0) {
      waitMs = isFreshLaunch ? 4000 : 1200;
    } else if (isKlefModuleStep) {
      waitMs = 4000;
    } else if (isCollapsiblePersonalFolder) {
      waitMs = 550;
    } else if (occurrenceIndex === 1 && stepRegion === 'left-sidebar') {
      // 동일 이름 하위 메뉴(출결관리 > 출결관리): 폴더가 닫혀 있으면 650ms 만에 즉시 펼치고 재시도!
      waitMs = 650;
    } else if (i === 1 && isNeisRolePath) {
      waitMs = 1400;
    }

    // 나이스 메가메뉴 항목(i===1) 클릭 전 좌측 사이드바 스냅샷 참조 (메가메뉴 열기 전 기준)
    const beforeMegaSidebarSig = (isNeisRolePath && i === 1 && stepRegion === 'mega-menu')
      ? initialRoleSidebarSig
      : '';

    let res = null;
    // 나이스 상단 역할 탭(top-bar) 및 메가메뉴 항목(mega-menu)은 실제 네이티브 마우스 클릭(sendTrustedClick)으로 100% 확실하게 실행
    if (isNeisRolePath && (stepRegion === 'top-bar' || stepRegion === 'mega-menu')) {
      const tStartNative = Date.now();
      let hitPt = null;
      while (Date.now() - tStartNative <= waitMs) {
        if (isCancelled()) return { matched: false, status: 'cancelled' };
        hitPt = await scoreStepAcrossFrames(getWebContents, step, stepRegion, occurrenceIndex, true);
        if (hitPt && hitPt.frame && hitPt.vx > 0 && hitPt.vy > 0) break;
        await sleep(55);
      }
      if (hitPt && hitPt.frame && hitPt.vx > 0 && hitPt.vy > 0) {
        const wcNow = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
        await sendTrustedClick(wcNow, hitPt.vx, hitPt.vy);
        res = { matched: true, matchedText: hitPt.matchedText || step, vx: hitPt.vx, vy: hitPt.vy };
      } else {
        res = { matched: false, loginLike: Boolean(hitPt && hitPt.loginLike) };
      }
    } else {
      res = await waitForStepAndClick(getWebContents, step, waitMs, isCancelled, stepRegion, occurrenceIndex, true);
    }

    // 나이스 메가메뉴(x>260)에서 항목을 못 찾은 경우: 상단 역할 탭(steps[0])이 토글로 닫혔거나 호버가 필요할 수 있으므로
    // 먼저 호버(mouseMove) → 그래도 없으면 클릭(sendTrustedClick)으로 재오픈 후 네이티브 클릭 재시도
    if (!res.matched && !res.cancelled && stepRegion === 'mega-menu' && i >= 1 && isNeisRolePath) {
      const rolePt = await scoreStepAcrossFrames(getWebContents, steps[0], 'top-bar', 0, true);
      if (rolePt && rolePt.frame && rolePt.vx > 0 && rolePt.vy > 0) {
        const wcNow = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
        if (wcNow && !wcNow.isDestroyed()) {
          wcNow.sendInputEvent({ type: 'mouseMove', x: Math.round(rolePt.vx), y: Math.round(rolePt.vy) });
          await sleep(220);
        }
        let retryHit = await scoreStepAcrossFrames(getWebContents, step, 'mega-menu', occurrenceIndex, true);
        if (!(retryHit && retryHit.frame && retryHit.vx > 0)) {
          await sendTrustedClick(wcNow, rolePt.vx, rolePt.vy);
          await sleep(300);
          retryHit = await scoreStepAcrossFrames(getWebContents, step, 'mega-menu', occurrenceIndex, true);
        }
        if (retryHit && retryHit.frame && retryHit.vx > 0 && retryHit.vy > 0) {
          await sendTrustedClick(wcNow, retryHit.vx, retryHit.vy);
          res = { matched: true, matchedText: retryHit.matchedText || step, vx: retryHit.vx, vy: retryHit.vy };
        }
      }
    }

    // 방금 누른 상위 폴더(예: 복무/급여/결재/품의정산)가 이미 열려 있던 걸 닫아 버려 하위 메뉴가 안 나타난 경우: 즉시 다시 열어 1클릭 성공 보장
    if (!res.matched && !res.cancelled && i > 0 && prevStep && !isNeisRolePath) {
      const prevRegion = (i === 1 && prevClean === '학교회계')
        ? 'left-top'
        : (isNeisPersonalPath ? 'left-sidebar' : '');
      const prevOccurrence = (i >= 2 && steps[i - 2] && steps[i - 2].replace(/\s+/g, '') === prevClean) ? 1 : 0;
      const reopened = await waitForStepAndClick(getWebContents, prevStep, 500, isCancelled, prevRegion, prevOccurrence, true);
      if (reopened && reopened.matched) {
        await sleep(140);
        res = await waitForStepAndClick(getWebContents, step, 1600, isCancelled, stepRegion, occurrenceIndex, true);
      }
    }

    // 동일 이름 하위 메뉴(예: 학급담임 > 출결관리 > 출결관리)에서 좌측 '출결관리' 폴더가 닫혀 있어 1개만 잡힌 경우:
    // 폴더(0번째)를 먼저 펼친 뒤 하위 리프(1번째)를 바로 클릭!
    if (!res.matched && !res.cancelled && occurrenceIndex === 1 && stepRegion === 'left-sidebar') {
      const openedFolder = await waitForStepAndClick(getWebContents, step, 600, isCancelled, 'left-sidebar', 0, true);
      if (openedFolder && openedFolder.matched) {
        await sleep(220);
        res = await waitForStepAndClick(getWebContents, step, 1600, isCancelled, 'left-sidebar', 1, true);
      }
    }

    if (res.cancelled) return { matched: false, status: 'cancelled' };
    if (!res.matched) {
      if (res.loginLike && clickedSteps.length === 0) {
        return { matched: false, status: 'login_required' };
      }
      return {
        matched: false,
        status: clickedSteps.length > 0 ? 'partial_stop' : 'first_not_found',
        clickedSteps,
        stoppedAt: step,
      };
    }
    clickedSteps.push(res.matchedText || step);
    if (i < steps.length - 1) {
      if (i === 0) {
        if (isNeisRolePath) {
          // 상단 메가메뉴 탭 클릭은 페이지 리로드가 없으므로 짧은 60ms 후 즉시 메가메뉴 탐색 시작
          await sleep(60);
        } else {
          await waitForPageIdle(getWebContents, 5000, isCancelled);
        }
      } else if (isNeisRolePath && i === 1 && stepRegion === 'mega-menu') {
        // 다른 역할(학급담임 ↔ 교과담임)로 전환할 때만 이전 좌측 사이드바 교체를 초고속(65ms) 폴링으로 대기, 같은 역할이면 90ms
        const isRoleSwitch = (firstClean === '교과담임' && /출석부출력|기본학적관리/.test(beforeMegaSidebarSig))
          || (firstClean === '학급담임' && /교과시간별출석부/.test(beforeMegaSidebarSig));
        if (isRoleSwitch) {
          const waitSwapStart = Date.now();
          while (Date.now() - waitSwapStart < 1500) {
            if (isCancelled()) return { matched: false, status: 'cancelled' };
            await sleep(65);
            const curSig = await getNeisLeftSidebarSig();
            if (curSig && beforeMegaSidebarSig && curSig !== beforeMegaSidebarSig) {
              await sleep(60);
              break;
            }
          }
        } else {
          await sleep(90);
        }
      } else {
        await sleep(isNeisRolePath ? 100 : 50);
      }
    }
  }

  return {
    matched: true,
    matchedText: clickedSteps.join(' > '),
    viaPath: true,
  };
}

/**
 * 메뉴 ID, 단계별 경로(menuPath), 또는 키워드로 나이스 / K-에듀파인 메뉴 열기
 */
async function navigateToMenuInView(
  webContentsOrGetter,
  { menuId = '', menuPath = [], keywords = [], label = '', autoClickSearch = false, isFreshLaunch = false, isCancelled = () => false },
) {
  const getWc = typeof webContentsOrGetter === 'function' ? webContentsOrGetter : () => webContentsOrGetter;
  const kwList = Array.isArray(keywords) && keywords.length > 0 ? keywords : (label ? [label] : []);
  const args = { menuId: (menuId || '').trim(), keywords: kwList };

  const afterMatch = (res, extra = {}) => {
    if (autoClickSearch) setTimeout(() => clickSearchButtonInView(getWc()), 1600);
    return { ...res, status: 'clicked', ...extra };
  };

  if (isCancelled()) return { matched: false, status: 'cancelled' };

  let stopInfo = null;
  const isStrictRolePath = Array.isArray(menuPath) && menuPath.length > 0
    && new Set(['학급담임', '교과담임', '동아리담임']).has(String(menuPath[0] || '').replace(/\s+/g, ''));
  if (!args.menuId && Array.isArray(menuPath) && menuPath.length > 0) {
    const pathRes = await navigateByMenuPath(getWc, menuPath, isCancelled, { isFreshLaunch });
    if (pathRes.status === 'cancelled') return pathRes;
    if (pathRes.matched) return afterMatch(pathRes);
    if (pathRes.status === 'login_required') return { matched: false, status: 'login_required' };
    if (pathRes.status === 'partial_stop' || pathRes.status === 'first_not_found') {
      // 학급담임/교과담임 경로 실패 시 일반 키워드 폴백 금지 (교과담임 실패 → 학급담임의 과목별출결관리 오클릭 원천 차단!)
      if (isStrictRolePath) {
        return { matched: false, ...pathRes };
      }
      stopInfo = pathRes;
    }
  }

  if (isCancelled()) return { matched: false, status: 'cancelled' };
  const curWc = getWc();
  const first = await findAndClickBest(curWc, args);
  if (first.matched) return afterMatch(first);
  if (first.loginLike) return { matched: false, status: 'login_required' };

  if (isCancelled()) return { matched: false, status: 'cancelled' };
  const frames = getFramesSafely(curWc);
  const searchResults = await runFinderInFrames(frames, { ...args, mode: 'search' });
  const searched = searchResults.find((r) => r.res.searched);
  if (searched) {
    await sleep(360);
    if (isCancelled()) return { matched: false, status: 'cancelled' };
    const second = await findAndClickBest(getWc(), args);
    if (second.matched) return afterMatch(second, { viaSearch: true });
    return { matched: false, status: 'searched', keyword: searched.res.keyword };
  }

  if (stopInfo) {
    return { matched: false, ...stopInfo };
  }
  return { matched: false, status: 'not_found' };
}

async function clickSearchButtonInView(webContents) {
  const frames = getFramesSafely(webContents);
  const script = `(() => {
    const btns = document.querySelectorAll('button, input[type="button"], a[role="button"], .cl-button');
    for (let i = 0; i < Math.min(btns.length, 200); i++) {
      const el = btns[i];
      const txt = String(el.value || el.textContent || '').replace(/\\s+/g, '');
      if (txt !== '조회') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      el.click();
      return true;
    }
    return false;
  })();`;

  for (const frame of frames) {
    const clicked = await execInFrameWithTimeout(frame, script, 800);
    if (clicked) return true;
  }
  return false;
}

/**
 * 로그인된 업무포털 화면 안에서 [나이스] 또는 [K-에듀파인] SSO 실행 버튼 클릭
 * - 상단 메뉴의 정확한 '나이스' / 'K-에듀파인' 항목만 우선 클릭 (위젯 제목 '나이스 승인사항' 오클릭 방지)
 */
async function launchServiceInPortalView(webContents, serviceKey) {
  const exactKeywords = serviceKey === 'neis'
    ? ['나이스', '4세대 나이스', '지능형 나이스', 'NEIS']
    : ['K-에듀파인', 'K에듀파인', '에듀파인'];
  const exactRes = await findAndClickBest(webContents, { menuId: '', keywords: exactKeywords, exactOnly: true });
  if (exactRes && exactRes.matched) return exactRes;

  const fallbackKeywords = serviceKey === 'neis'
    ? ['나이스', '4세대 나이스', '지능형 나이스', 'NEIS', '교무업무']
    : ['K-에듀파인', 'K에듀파인', '에듀파인', '업무관리'];
  return findAndClickBest(webContents, { menuId: '', keywords: fallbackKeywords, exactOnly: false });
}

/**
 * 메뉴 자동 이동 중 어색한 클릭 과정을 가려주는 반투명 이동 안내 오버레이 (Shadow DOM 완전 격리 + pointer-events: none)
 * - Shadow DOM + <aside> 호스트 사용으로 넥사크로/나이스의 전역 div CSS(font-size:0, overflow:hidden 등) 간섭 100% 차단
 * - pointer-events: none 이므로 뒤쪽 네이티브 클릭(sendInputEvent)과 DOM 탐색에 전혀 간섭하지 않음
 * - 9초 자동 안전 해제 타이머 내장으로 화면에 영구 고정되는 사고 원천 차단
 */
async function showNavCurtain(webContents, { title = '이동 중입니다…', subtitle = '' } = {}) {
  try {
    if (!webContents || webContents.isDestroyed() || !webContents.mainFrame) return;
    const payload = JSON.stringify({ title, subtitle });
    const script = `((info) => {
      const ID = '__neis_remote_curtain__';
      let host = document.getElementById(ID);
      if (host) host.remove();

      host = document.createElement('aside');
      host.id = ID;
      host.style.cssText = [
        'all:initial !important',
        'position:fixed !important',
        'top:0 !important',
        'left:0 !important',
        'width:100vw !important',
        'height:100vh !important',
        'z-index:2147483647 !important',
        'pointer-events:none !important',
        'user-select:none !important',
        'display:block !important',
        'opacity:1 !important',
        'transition:opacity 110ms ease !important',
      ].join(';');

      const root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
      const st = document.createElement('style');
      st.textContent = \`
        @keyframes spin { to { transform: rotate(360deg); } }
        .backdrop {
          position: fixed;
          inset: 0;
          width: 100vw;
          height: 100vh;
          display: flex;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.28);
          backdrop-filter: blur(6px);
          -webkit-backdrop-filter: blur(6px);
          font-family: "Malgun Gothic", "Pretendard", "Segoe UI", sans-serif;
          box-sizing: border-box;
        }
        .card {
          min-width: 340px;
          max-width: 520px;
          padding: 28px 40px;
          border-radius: 20px;
          background: #ffffff;
          border: 2.5px solid #1e293b;
          box-shadow: 0 20px 50px rgba(15, 23, 42, 0.24), 0 4px 0 #1e293b;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 12px;
          text-align: center;
          box-sizing: border-box;
        }
        .spinner {
          width: 40px;
          height: 40px;
          border: 4px solid #dbeafe;
          border-top-color: #2563eb;
          border-radius: 50%;
          animation: spin 0.75s linear infinite;
          box-sizing: border-box;
        }
        .title {
          font-size: 18px;
          font-weight: 800;
          line-height: 1.4;
          color: #0f172a;
          letter-spacing: -0.02em;
          margin: 0;
        }
        .sub {
          font-size: 13px;
          font-weight: 600;
          line-height: 1.45;
          color: #475569;
          background: #f1f5f9;
          padding: 5px 12px;
          border-radius: 999px;
          margin: 0;
        }
      \`;

      const backdrop = document.createElement('div');
      backdrop.className = 'backdrop';
      const card = document.createElement('div');
      card.className = 'card';
      const spinner = document.createElement('div');
      spinner.className = 'spinner';
      const titleEl = document.createElement('div');
      titleEl.className = 'title';
      titleEl.textContent = info.title || '이동 중입니다…';

      card.append(spinner, titleEl);
      if (info.subtitle) {
        const subEl = document.createElement('div');
        subEl.className = 'sub';
        subEl.textContent = info.subtitle;
        card.appendChild(subEl);
      }
      backdrop.appendChild(card);
      root.append(st, backdrop);

      (document.body || document.documentElement).appendChild(host);

      if (window.__neisCurtainFailsafe) clearTimeout(window.__neisCurtainFailsafe);
      window.__neisCurtainFailsafe = setTimeout(() => {
        const cur = document.getElementById(ID);
        if (cur) cur.remove();
      }, 9000);
    })(${payload})`;
    await execInFrameWithTimeout(webContents.mainFrame, script, 400);
  } catch {
    // ignore
  }
}

async function hideNavCurtain(webContents) {
  try {
    if (!webContents || webContents.isDestroyed() || !webContents.mainFrame) return;
    const script = `(() => {
      if (window.__neisCurtainFailsafe) {
        clearTimeout(window.__neisCurtainFailsafe);
        window.__neisCurtainFailsafe = null;
      }
      const el = document.getElementById('__neis_remote_curtain__');
      if (!el) return;
      el.style.setProperty('opacity', '0', 'important');
      setTimeout(() => {
        const cur = document.getElementById('__neis_remote_curtain__');
        if (cur && cur.style.opacity === '0') cur.remove();
      }, 120);
    })()`;
    await execInFrameWithTimeout(webContents.mainFrame, script, 400);
  } catch {
    // ignore
  }
}

/**
 * SSO 진입 직후 나이스 / K-에듀파인의 실제 메뉴 프레임이 마운트되었는지 확인
 * - 실제 클릭에 사용하는 inPageMenuFinder를 그대로 사용해 오탐·타임아웃(16초 지연) 원천 차단!
 */
async function isServiceUiReady(webContents, serviceKey) {
  if (!webContents || webContents.isDestroyed()) return { ready: false, loginPage: false };
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ready: false, loginPage: false };

  if (serviceKey === 'edufine') {
    const combo = await getKlefJobComboInfo(webContents);
    if (combo) {
      const scored = await runFinderInFrames(frames, {
        mode: 'score',
        menuId: '',
        keywords: ['문서관리', '사업관리', '결재', '기안', '공람'],
        exactOnly: true,
      });
      if (scored.some((r) => r.res && r.res.score >= 1000)) {
        return { ready: true, via: 'klef-menu' };
      }
      return { ready: false, comboMounted: true };
    }
    const loginScored = await runFinderInFrames(frames, {
      mode: 'score',
      menuId: '',
      keywords: ['문서관리', '사업관리'],
      exactOnly: true,
    });
    if (loginScored.some((r) => r.res && r.res.score >= 1000)) {
      return { ready: true, via: 'klef-menu-direct' };
    }
    return {
      ready: false,
      loginPage: loginScored.some((r) => r.res && r.res.loginLike),
    };
  }

  if (serviceKey === 'neis') {
    const scored = await runFinderInFrames(frames, {
      mode: 'score',
      menuId: '',
      keywords: ['학급담임', '교과담임', '동아리담임', '복무', '급여'],
      exactOnly: true,
    });
    if (scored.some((r) => r.res && r.res.score >= 1000)) {
      return { ready: true, via: 'neis-menu' };
    }
    return {
      ready: false,
      loginPage: scored.some((r) => r.res && r.res.loginLike),
    };
  }

  return { ready: true };
}

/**
 * K-에듀파인 기안/품의 화면의 제목·개요·본문 입력칸 자동 채우기 시도 (넥사크로 input/textarea 및 HTML 편집기 지원)
 */
async function fillEdufineFieldsInView(webContents, { target = 'draft', title = '', bodyText = '' } = {}) {
  if (!webContents || webContents.isDestroyed()) return { filledTitle: false, filledBody: false };
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { filledTitle: false, filledBody: false };

  const script = `((cfg) => {
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 14) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    const setInputVal = (el, val) => {
      if (!el || !val) return false;
      try {
        el.focus();
        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
        if (setter) setter.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      } catch (e) {
        return false;
      }
    };

    let filledTitle = false;
    let filledBody = false;

    const inputs = document.querySelectorAll('input[type="text"], input:not([type]), textarea');
    const titleHints = cfg.target === 'pumui'
      ? /품의명|품의제목|건명|제목|title|sj|sbj|nm/i
      : /문서제목|기안제목|제목|title|sj|sbj/i;
    const bodyHints = cfg.target === 'pumui'
      ? /품의개요|개요|사유|비고|내용|rmk|cn|cont|desc|memo/i
      : /본문|내용|cn|cont|body|editor/i;
    const skipHints = /검색|search|find|cboJobList|combo|date|dt|cal|filter|page/i;

    const titleCandidates = [];
    const bodyCandidates = [];

    for (let i = 0; i < Math.min(inputs.length, 250); i++) {
      const el = inputs[i];
      if (el.disabled || el.readOnly || !isVis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top < 70 || r.left < 180) continue;
      const hint = String(
        (el.id || '') + ' ' + (el.name || '') + ' ' + (el.placeholder || '') + ' '
        + (el.title || '') + ' ' + (el.getAttribute('aria-label') || '') + ' '
        + (el.parentElement ? (el.parentElement.id || '') : ''),
      );
      if (skipHints.test(hint)) continue;

      if (el.tagName === 'TEXTAREA') {
        bodyCandidates.push({ el, score: (bodyHints.test(hint) ? 100 : 20) + r.height });
      } else if (titleHints.test(hint) && r.width >= 160) {
        titleCandidates.push({ el, score: 100 + r.width });
      } else if (bodyHints.test(hint) && r.width >= 200) {
        bodyCandidates.push({ el, score: 60 + r.width });
      }
    }

    if (cfg.title && titleCandidates.length > 0) {
      titleCandidates.sort((a, b) => b.score - a.score);
      filledTitle = setInputVal(titleCandidates[0].el, cfg.title);
    }

    if (cfg.bodyText) {
      if (bodyCandidates.length > 0) {
        bodyCandidates.sort((a, b) => b.score - a.score);
        filledBody = setInputVal(bodyCandidates[0].el, cfg.bodyText);
      } else {
        const editable = document.querySelector('[contenteditable="true"]');
        if (editable && isVis(editable)) {
          try {
            editable.focus();
            editable.innerText = cfg.bodyText;
            editable.dispatchEvent(new Event('input', { bubbles: true }));
            filledBody = true;
          } catch (e) { /* ignore */ }
        }
      }
    }

    return { filledTitle, filledBody };
  })(${JSON.stringify({ target, title, bodyText })})`;

  const results = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, script, 1000)));
  return {
    filledTitle: results.some((r) => r && r.filledTitle),
    filledBody: results.some((r) => r && r.filledBody),
  };
}

module.exports = {
  runKeepAliveCheck,
  scanMenusInView,
  navigateToMenuInView,
  launchServiceInPortalView,
  isServiceUiReady,
  fillEdufineFieldsInView,
  showNavCurtain,
  hideNavCurtain,
};
