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

  const results = await Promise.all(
    frames.map(async (frame) => {
      try {
        return await frame.executeJavaScript(script, true);
      } catch {
        return null;
      }
    }),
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

  const lists = await Promise.all(
    frames.map(async (frame) => {
      try {
        return await frame.executeJavaScript(script, true);
      } catch {
        return null;
      }
    }),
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
 * 각 프레임 안에서 실행되는 메뉴 탐색 함수 (toString() 으로 주입)
 * Jovad-T/neis-remote 의 remote.js 점수 방식 참고:
 *   정확히 일치 1000 · 앞부분 일치 600 · 포함 300 + 키워드 순서 가산점(앞쪽일수록 높음)
 * mode: 'score' = 최고 점수만 보고 · 'click' = 최고 후보 클릭 · 'search' = 메뉴 검색창에 입력
 */
function inPageMenuFinder(args) {
  const { mode, menuId, keywords, exactOnly = false } = args;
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
    const target = el.closest(
      'a, button, input[type="button"], input[type="submit"], [role="menuitem"], [role="treeitem"], [role="tab"], [role="button"], .cl-button, .cl-tree-item, .cl-menu-item, .cl-navigationbar-item, .cl-tabfolder-item',
    ) || el;
    const rect = target.getBoundingClientRect();
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);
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
      ['pointerover', 'pointerenter', 'pointerdown'].forEach((type) => {
        target.dispatchEvent(new PointerEvent(type, { ...common, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      });
    }
    target.dispatchEvent(new MouseEvent('mousedown', common));
    if (typeof PointerEvent !== 'undefined') {
      target.dispatchEvent(new PointerEvent('pointerup', { ...common, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    }
    target.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));

    const tag = (target.tagName || '').toUpperCase();
    if (tag === 'A' || tag === 'BUTTON' || tag === 'INPUT') {
      target.click();
    } else {
      target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
    }
  };

  const textOf = (el) => (el.innerText || el.textContent || el.value || el.getAttribute('title') || el.getAttribute('aria-label') || '').trim();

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

  // 2) 키워드 점수 매칭 (텍스트 먼저 필터링해 레이아웃 재계산 최소화)
  const findBest = () => {
    const selectors = [
      'a', 'button', 'input[type="button"]', 'input[type="submit"]',
      '[role="menuitem"]', '[role="treeitem"]', '[role="tab"]', '[role="button"]',
      '.cl-button', '.cl-tree-item', '.cl-text', '.cl-menu-item', '.cl-navigationbar-item', '.cl-tabfolder-item',
      '[class*="menu"] li', '[class*="menu"] span', '[class*="menu"] div',
      '[class*="tree"] span', '[class*="tree"] div',
      '[class*="gnb"] a', '[class*="gnb"] span', '[class*="lnb"] a', '[class*="lnb"] span',
      '[class*="nav"] a', '[class*="nav"] span', '[class*="tab"] a', '[class*="tab"] span',
      '[class*="btn"]', '[onclick]', 'div[tabindex]', '.quick a', 'li',
    ].join(',');
    let best = null;
    let bestScore = 0;
    for (const el of document.querySelectorAll(selectors)) {
      const raw = textOf(el);
      if (!raw || raw.length > 36) continue;
      const nt = norm(raw);
      if (!nt) continue;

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

      if (candidateScore <= 0) continue;
      if (el.matches('a, button, input[type="button"], [role="menuitem"], [role="treeitem"], [role="tab"], .cl-button, .cl-tree-item, .cl-menu-item, .cl-navigationbar-item')) {
        candidateScore += 25;
      }
      // 텍스트를 직접 감싼 말단 요소 우선 (거대 컨테이너 대신 정확한 텍스트 영역 클릭)
      if (el.children.length === 0) {
        candidateScore += 15;
      }
      if (candidateScore <= bestScore) continue;
      if (!isVisible(el)) continue;

      bestScore = candidateScore;
      best = { el, raw };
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
  const settled = await Promise.all(
    frames.map(async (frame) => {
      try {
        const res = await frame.executeJavaScript(script, true);
        return res ? { frame, res } : null;
      } catch {
        return null;
      }
    }),
  );
  return settled.filter(Boolean);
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function scoreStepAcrossFrames(webContents, stepText) {
  const frames = getFramesSafely(webContents);
  const clean = String(stepText || '').trim();
  if (!clean) return null;
  const exactOnly = clean.replace(/\s+/g, '').length <= 2;
  const scored = await runFinderInFrames(frames, {
    mode: 'score',
    menuId: '',
    keywords: [clean],
    exactOnly,
  });
  const best = scored
    .filter((r) => r.res.score > 0)
    .sort((a, b) => b.res.score - a.res.score)[0];
  if (best) return { frame: best.frame, score: best.res.score, matchedText: best.res.matchedText };
  const loginLike = scored.some((r) => r.res.loginLike) && scored.every((r) => !r.res.score);
  return { frame: null, score: 0, loginLike };
}

async function waitForStepAndClick(webContents, stepText, timeoutMs = 2400) {
  const clean = String(stepText || '').trim();
  const exactOnly = clean.replace(/\s+/g, '').length <= 2;
  const startedAt = Date.now();
  let sawLoginLike = false;

  while (Date.now() - startedAt <= timeoutMs) {
    const found = await scoreStepAcrossFrames(webContents, clean);
    if (found && found.frame) {
      const [clicked] = await runFinderInFrames([found.frame], {
        mode: 'click',
        menuId: '',
        keywords: [clean],
        exactOnly,
      });
      return {
        matched: true,
        matchedText: (clicked && clicked.res.matchedText) || found.matchedText || clean,
      };
    }
    if (found && found.loginLike) sawLoginLike = true;
    await sleep(75);
  }
  return { matched: false, loginLike: sawLoginLike };
}

/**
 * 단계별 메뉴 경로 순차 클릭 (예: ['학급담임', '학생생활', '행동특성및종합의견'])
 * 이미 하위 메뉴(다음 단계 또는 최종 메뉴)가 화면에 열려 있으면 상위 메뉴를 다시 눌러 접히지 않도록 건너뜁니다.
 */
async function navigateByMenuPath(webContents, menuPath) {
  const steps = (menuPath || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (steps.length === 0) return { matched: false, status: 'empty' };

  // 최종 단계가 고유한 이름(3글자 이상)이고 이미 화면에 정확히 보이면 바로 클릭
  const lastStep = steps[steps.length - 1];
  if (steps.length > 1 && lastStep.replace(/\s+/g, '').length >= 3) {
    const direct = await scoreStepAcrossFrames(webContents, lastStep);
    if (direct && direct.frame && direct.score >= 1000) {
      await runFinderInFrames([direct.frame], {
        mode: 'click',
        menuId: '',
        keywords: [lastStep],
        exactOnly: false,
      });
      return { matched: true, matchedText: direct.matchedText || lastStep, viaPath: true };
    }
  }

  const clickedSteps = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const nextStep = i + 1 < steps.length ? steps[i + 1] : null;

    // 다음 단계(3글자 이상)가 이미 화면에 정확히 열려 있으면 상위 폴더가 접히지 않게 건너뜀
    if (nextStep && nextStep.replace(/\s+/g, '').length >= 3) {
      const nextReady = await scoreStepAcrossFrames(webContents, nextStep);
      if (nextReady && nextReady.frame && nextReady.score >= 1000) {
        continue;
      }
    }

    const waitMs = i === 0 ? 900 : 2400;
    const res = await waitForStepAndClick(webContents, step, waitMs);
    if (!res.matched) {
      if (res.loginLike && clickedSteps.length === 0) {
        return { matched: false, status: 'login_required' };
      }
      if (clickedSteps.length > 0) {
        return {
          matched: true,
          matchedText: clickedSteps.join(' > '),
          partial: true,
          stoppedAt: step,
        };
      }
      return { matched: false, status: 'not_found' };
    }
    clickedSteps.push(res.matchedText || step);
    if (i < steps.length - 1) {
      await sleep(75);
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
 * 1차: menuPath가 지정되어 있으면 상위→하위 순서대로 클릭
 * 2차: 화면의 메뉴 트리·바로가기에서 점수 매칭 → 클릭
 * 3차: 로그인 화면이면 안내
 * 4차: 메뉴 검색창에 첫 키워드 입력 → 결과에서 다시 매칭 → 클릭
 */
async function navigateToMenuInView(webContents, { menuId = '', menuPath = [], keywords = [], label = '', autoClickSearch = false }) {
  const kwList = Array.isArray(keywords) && keywords.length > 0 ? keywords : (label ? [label] : []);
  const args = { menuId: (menuId || '').trim(), keywords: kwList };

  const afterMatch = (res, extra = {}) => {
    if (autoClickSearch) setTimeout(() => clickSearchButtonInView(webContents), 1600);
    return { ...res, status: 'clicked', ...extra };
  };

  if (!args.menuId && Array.isArray(menuPath) && menuPath.length > 0) {
    const pathRes = await navigateByMenuPath(webContents, menuPath);
    if (pathRes.matched) return afterMatch(pathRes);
    if (pathRes.status === 'login_required') return { matched: false, status: 'login_required' };
  }

  const first = await findAndClickBest(webContents, args);
  if (first.matched) return afterMatch(first);
  if (first.loginLike) return { matched: false, status: 'login_required' };

  const frames = getFramesSafely(webContents);
  const searchResults = await runFinderInFrames(frames, { ...args, mode: 'search' });
  const searched = searchResults.find((r) => r.res.searched);
  if (searched) {
    await sleep(320);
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

/**
 * 로그인된 업무포털 화면 안에서 [나이스] 또는 [K-에듀파인] SSO 실행 버튼 클릭
 */
async function launchServiceInPortalView(webContents, serviceKey) {
  const keywords = serviceKey === 'neis'
    ? ['나이스', '4세대 나이스', '지능형 나이스', 'NEIS', '교무업무']
    : ['K-에듀파인', 'K에듀파인', '에듀파인', '업무관리'];
  const res = await findAndClickBest(webContents, { menuId: '', keywords, exactOnly: false });
  return res;
}

module.exports = {
  runKeepAliveCheck,
  scanMenusInView,
  navigateToMenuInView,
  launchServiceInPortalView,
};
