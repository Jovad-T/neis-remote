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
 * 로그인 유지 & 2차인증 자동 연장 체크 (초경량 Reflow-free + 4세대 나이스 헤더 지원)
 */
async function runKeepAliveCheck(webContents, options = {}) {
  const {
    thresholdMinutes = 15,
    secondAuthThresholdMinutes = 10,
    autoConfirmDialog = true,
    forceFallback = false,
    allowExtend = true,
    allow2faExtend = true,
    allowDialogConfirm = true,
    manualTrigger = false,
  } = options;

  const frames = getFramesSafely(webContents);
  if (frames.length === 0) {
    return { extended: false, reason: '', remainingSeconds: null, secondAuthSeconds: null, sawTimer: false };
  }

  let extended = false;
  let extended2fa = false;
  let extendReason = '';
  let minRemainingSeconds = null;
  let minSecondAuthSeconds = null;
  let sawTimer = false;

  const script = `(async () => {
    const thresholdSec = ${Math.max(1, Number(thresholdMinutes) || 15)} * 60;
    const secondAuthThresholdSec = ${Math.max(1, Number(secondAuthThresholdMinutes) || 10)} * 60;
    const autoConfirm = ${Boolean(autoConfirmDialog)};
    const forceFallback = ${Boolean(forceFallback)};
    const allowExtend = ${Boolean(allowExtend)};
    const allow2faExtend = ${Boolean(allow2faExtend)};
    const allowDialogConfirm = ${Boolean(allowDialogConfirm)};
    const manualTrigger = ${Boolean(manualTrigger)};
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    const isVisible = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const getFastLabel = (el) => {
      if (!el) return '';
      const clean = (v) => String(v || '').replace(/\\s+/g, ' ').trim();
      const t = clean(el.value) || clean(el.textContent) || clean(el.getAttribute && el.getAttribute('title')) || clean(el.getAttribute && el.getAttribute('aria-label')) || clean(el.getAttribute && el.getAttribute('alt'));
      if (t) return t;
      const img = el.querySelector && el.querySelector('img[alt], [title], [aria-label]');
      if (img) {
        return clean(img.getAttribute('alt')) || clean(img.getAttribute('title')) || clean(img.getAttribute('aria-label'));
      }
      return '';
    };

    const DANGER_TEXT_RE = /(?:로그아웃|logout|log\\s*out|sign\\s*out|종료|닫기|취소|튜토리얼|도움말|메뉴|검색|글꼴|다크|환경설정|설정|마이페이지|알림|비밀번호)/i;
    const DANGER_ATTR_RE = /(?:logout|log[_-]?out|signout|sign[_-]?out|tutorial|help|mypage)/i;

    const isDangerElement = (el) => {
      if (!el) return false;
      let cur = el;
      for (let depth = 0; depth < 6 && cur && cur !== document.body; depth += 1) {
        const ownLbl = getFastLabel(cur);
        const r = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
        const isCompact = !r || (r.width <= 260 && r.height <= 80);
        if (isCompact && ownLbl && DANGER_TEXT_RE.test(ownLbl)) {
          // "59:45후에 로그아웃됩니다."처럼 남은 시간 안내 문구 컨테이너는 로그아웃 버튼이 아님
          if (!/(?:후에\\s*로그아웃|자동\\s*로그아웃\\s*예정|로그아웃\\s*됩니다)/.test(ownLbl)) {
            return true;
          }
        }
        const meta = [
          cur.id || '',
          typeof cur.className === 'string' ? cur.className : '',
          (cur.getAttribute && cur.getAttribute('title')) || '',
          (cur.getAttribute && cur.getAttribute('aria-label')) || '',
          (cur.getAttribute && cur.getAttribute('onclick')) || '',
          (cur.getAttribute && cur.getAttribute('href')) || '',
        ].join(' ');
        if (DANGER_ATTR_RE.test(meta)) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const triggerElClick = (el) => {
      if (!el) return false;
      const target = el.closest('button, a, [role="button"], .cl-button, [onclick]') || el;
      if (isDangerElement(el) || isDangerElement(target)) return false;
      const r = target.getBoundingClientRect();
      const common = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: Math.round(r.left + r.width / 2),
        clientY: Math.round(r.top + r.height / 2),
        button: 0,
        buttons: 1,
      };
      target.dispatchEvent(new MouseEvent('mousedown', common));
      target.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
      if (typeof target.click === 'function') target.click();
      else target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
      return true;
    };

    const tryAutoConfirmDialog = () => {
      if (!autoConfirm) return null;
      const strongKeywords = ['연장하시겠습니까', '로그인 연장', '접속을 연장', '세션을 연장', '시간을 연장', '자동 로그아웃', '로그아웃 예정', '자동으로 로그아웃'];
      const modals = document.querySelectorAll('[role="dialog"], [role="alertdialog"], .modal, .layer_pop, .cl-dialog, [id*="popup" i], [id*="dialog" i]');
      const modalLimit = Math.min(modals.length, 40);
      for (let i = 0; i < modalLimit; i++) {
        const modal = modals[i];
        const txt = (modal.textContent || '').replace(/\\s+/g, ' ');
        if (!txt || txt.length > 1500) continue;
        // 2차인증 최초 입력창(PIN/간편인증) 오클릭 방지: 2차인증 키워드는 반드시 연장/만료/로그아웃 문구와 함께 있을 때만 확인 클릭!
        const hasStrong = strongKeywords.some((kw) => txt.includes(kw));
        const has2faExtendMsg = /(?:2차\\s*인증|추가\\s*인증|인증\\s*시간)/.test(txt) && /(?:연장|만료|로그아웃|남았|유지)/.test(txt);
        if (!hasStrong && !has2faExtendMsg) continue;
        if (modal.querySelector('input[type="password"]')) continue;
        if (!isVisible(modal)) continue;

        const btns = modal.querySelectorAll('button, a, input[type="button"], input[type="submit"], [role="button"], .cl-button');
        for (let j = 0; j < btns.length; j++) {
          const b = btns[j];
          const lbl = getFastLabel(b);
          if (/^(예|연장|시간연장|접속연장|확인|계속|연장하기)$/i.test(lbl) && isVisible(b)) {
            triggerElClick(b);
            return lbl;
          }
        }
      }
      return null;
    };

    // 1) 이미 떠 있는 연장 / 2차인증 만료 확인창은 쿨다운과 무관하게 즉시 자동 클릭
    if (allowDialogConfirm) {
      const confirmedLbl = tryAutoConfirmDialog();
      if (confirmedLbl) {
        return { extended: true, extended2fa: true, reason: '확인창 자동 클릭 (' + confirmedLbl + ')', remainingSeconds: null, secondAuthSeconds: null, sawTimer: true };
      }
    }

    // 2) 로그인 잔여시간 & 2차인증 잔여시간 각각 정확 탐색 (4세대 나이스 .cl-output/.cl-button/.cl-text 포함!)
    let loginSec = null;
    let loginEl = null;
    let secondAuthSec = null;
    let secondAuthEl = null;
    let sawTimer = false;

    const parseTimeSec = (txt) => {
      const mKor = txt.match(/(\\d{1,2})\\s*분\\s*(\\d{1,2})\\s*초/);
      if (mKor) {
        const mins = parseInt(mKor[1], 10);
        const secs = parseInt(mKor[2], 10);
        if (mins >= 0 && mins <= 180 && secs >= 0 && secs < 60) return mins * 60 + secs;
      }
      const mCol = txt.match(/(?:^|[^\\d])(\\d{1,2})\\s*:\\s*(\\d{2})(?:$|[^\\d])/);
      if (mCol) {
        const mins = parseInt(mCol[1], 10);
        const secs = parseInt(mCol[2], 10);
        if (mins >= 0 && mins <= 180 && secs >= 0 && secs < 60) return mins * 60 + secs;
      }
      return null;
    };

    const timerNodes = document.querySelectorAll(
      '[id*="time" i], [class*="time" i], [id*="timer" i], [class*="timer" i], [id*="session" i], [class*="session" i], [id*="remain" i], [class*="remain" i], .cl-output, .cl-button, .cl-text, header span, header a, header button, .header span, .gnb span, .util span, .top span'
    );
    const timerLimit = Math.min(timerNodes.length, 450);
    for (let i = 0; i < timerLimit; i++) {
      const el = timerNodes[i];
      if (el.children && el.children.length > 3) continue;
      const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!txt || txt.length > 48) continue;
      if (!/(?:\\d{1,2}\\s*분\\s*\\d{1,2}\\s*초|\\d{1,2}\\s*:\\s*\\d{2})/.test(txt)) continue;
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      // 상단 헤더 영역(y <= 150)에 있는 실제 세션 타이머만 채택 (본문 시계/날짜 오탐 차단)
      if (r.top > 150) continue;

      const is2fa = /2차\\s*인증|추가\\s*인증|인증\\s*시간/.test(txt);
      if (is2fa) {
        // '(2차인증:29분 42초)'처럼 한 노드에 둘 다 있을 수도 있으므로 2차인증 뒤쪽에서 우선 파싱
        const after2fa = txt.slice(txt.search(/2차\\s*인증|추가\\s*인증|인증\\s*시간/));
        const sec2 = parseTimeSec(after2fa);
        if (sec2 !== null) {
          sawTimer = true;
          if (secondAuthSec === null || sec2 < secondAuthSec) {
            secondAuthSec = sec2;
            secondAuthEl = el;
          }
        }
        // 같은 노드 앞부분에 일반 로그인 시간도 같이 있으면 함께 파싱
        const before2fa = txt.slice(0, txt.search(/2차\\s*인증|추가\\s*인증|인증\\s*시간/));
        const sec1 = parseTimeSec(before2fa);
        if (sec1 !== null && (loginSec === null || sec1 < loginSec)) {
          loginSec = sec1;
          loginEl = el;
        }
      } else {
        const sec1 = parseTimeSec(txt);
        if (sec1 !== null) {
          sawTimer = true;
          if (loginSec === null || sec1 < loginSec) {
            loginSec = sec1;
            loginEl = el;
          }
        }
      }
    }

    const reasons = [];
    let didExtend = false;
    let didExtend2fa = false;

    const findExtendButton = (nearEl = null, prefer2fa = false) => {
      const nearRect = nearEl && nearEl.getBoundingClientRect ? nearEl.getBoundingClientRect() : null;
      const selector = 'button, a, input[type="button"], input[type="submit"], [role="button"], .cl-button, [onclick], [title*="연장"], [aria-label*="연장"], [alt*="연장"], [id*="extend" i], [class*="extend" i], [id*="renew" i], [class*="renew" i]';
      const seen = new Set();
      const candidates = [];
      const addNode = (el) => {
        if (!el || seen.has(el)) return;
        seen.add(el);
        candidates.push(el);
      };

      // 1) 타이머 요소의 부모/형제 영역(최대 3단계 상위) 우선 탐색
      if (nearEl) {
        let p = nearEl.parentElement;
        for (let depth = 0; depth < 3 && p; depth += 1) {
          p.querySelectorAll(selector + ', span, i, img, svg').forEach((n) => {
            if (n !== nearEl && !n.contains(nearEl)) addNode(n);
          });
          p = p.parentElement;
        }
      }
      // 2) 문서 전체의 연장/갱신 후보 탐색
      const allBtns = document.querySelectorAll(selector);
      const limit = Math.min(allBtns.length, 450);
      for (let i = 0; i < limit; i++) addNode(allBtns[i]);

      let best = null;
      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        if (!isVisible(el) || isDangerElement(el)) continue;
        const er = el.getBoundingClientRect();
        if (er.top > 180) continue; // 상단 헤더 영역만 대상 (본문 오클릭 방지)
        const lbl = getFastLabel(el);
        const idCls = ((el.id || '') + ' ' + (typeof el.className === 'string' ? el.className : '')).toLowerCase();
        const hasExtendText = Boolean(lbl && lbl.length <= 16 && !lbl.includes('안내') && !lbl.includes('기간연장') && /(?:연장|갱신|초기화|새로고침)/.test(lbl));
        const hasExtendAttr = /(?:extend|renew|session.*(?:btn|refresh|reset)|time.*(?:btn|refresh|reset))/.test(idCls);

        let dist = 9999;
        if (nearRect) {
          dist = Math.hypot((er.left + er.right) / 2 - (nearRect.left + nearRect.right) / 2, (er.top + er.bottom) / 2 - (nearRect.top + nearRect.bottom) / 2);
        }
        // 텍스트가 '연장/갱신'이거나, 타이머 바로 옆(140px 이내)에 있는 extend/renew/refresh 아이콘 버튼만 허용
        if (!hasExtendText && !(hasExtendAttr && dist < 140)) continue;
        // '초기화/새로고침'은 타이머 바로 옆(140px 이내)일 때만 허용 (글꼴크기 초기화 등 오클릭 방지!)
        if (hasExtendText && !lbl.includes('연장') && dist >= 140) continue;

        const is2faLbl = /2차|인증/.test(lbl);
        if (prefer2fa && is2faLbl) return { el, lbl: lbl || '2차인증 연장' };
        let score = is2faLbl ? (prefer2fa ? 500 : 10) : (lbl.includes('연장') ? 150 : 80);
        if (dist < 220) score += (250 - dist);
        if (!best || score > best.score) best = { el, lbl: lbl || '연장 버튼', score };
      }
      if (best) return best;

      // 3) 타이머 바로 오른쪽에 붙은 독립 원형 새로고침(↺) 아이콘 버튼 폴백 (예: 업무포털 "59:45후에 로그아웃됩니다. [↺]")
      // ※ 나이스의 '[↪ 로그아웃]' 버튼 내부 아이콘 오클릭 방지: 반드시 실제 클릭 호스트 자체 크기가 56x56 이하이고 위험 라벨이 없을 때만 허용!
      if (nearEl && nearRect) {
        const nearCy = nearRect.top + nearRect.height / 2;
        const container = nearEl.closest('header, .header, .gnb, .top, .util, .cl-layout-header') || (nearEl.parentElement && nearEl.parentElement.parentElement) || document.body;
        const adjEls = container.querySelectorAll('button, a, [role="button"], .cl-button, [onclick], input[type="button"], span, div, i, img, svg');
        const seenHosts = new Set();
        let adjBest = null;
        const adjLimit = Math.min(adjEls.length, 400);
        for (let i = 0; i < adjLimit; i++) {
          const rawEl = adjEls[i];
          const host = rawEl.closest('button, a, [role="button"], .cl-button, input[type="button"], [onclick]') || rawEl;
          if (!host || seenHosts.has(host)) continue;
          seenHosts.add(host);
          if (host === nearEl || host.contains(nearEl) || nearEl.contains(host) || !isVisible(host)) continue;
          if (isDangerElement(host)) continue;
          const hr = host.getBoundingClientRect();
          if (hr.width < 16 || hr.width > 56 || hr.height < 16 || hr.height > 56) continue;
          const cy = hr.top + hr.height / 2;
          if (Math.abs(cy - nearCy) > 32) continue;
          if (hr.left < nearRect.left || hr.left - nearRect.right > 200) continue;
          const lbl = getFastLabel(host);
          if (lbl && !/^(?:연장|갱신|새로고침|초기화|시간연장|로그인연장|접속연장|연장하기|↻|↺|⟳)$/.test(lbl)) continue;
          const tag = host.tagName;
          const isClickable = tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || host.getAttribute('role') === 'button' || host.hasAttribute('onclick') || window.getComputedStyle(host).cursor === 'pointer';
          if (!isClickable) continue;
          const dx = Math.max(0, hr.left - nearRect.right);
          const score = (tag === 'BUTTON' || tag === 'A' ? 220 : 160) - dx * 0.5;
          if (!adjBest || score > adjBest.score) {
            adjBest = { el: host, lbl: lbl || '연장 아이콘', score };
          }
        }
        if (adjBest) return adjBest;
      }
      return null;
    };

    // 3) 2차인증 10분 이내 자동 연장 (전용 연장 버튼 + 타이머 요소 모두 안전 클릭 후 확인창 자동 승인)
    const need2faExtend = allow2faExtend && secondAuthEl && (
      (secondAuthSec !== null && secondAuthSec <= secondAuthThresholdSec)
      || manualTrigger
    );
    if (need2faExtend) {
      const btn2fa = findExtendButton(secondAuthEl, true);
      if (btn2fa && btn2fa.el && btn2fa.el !== secondAuthEl) {
        triggerElClick(btn2fa.el);
        await wait(240);
      }
      triggerElClick(secondAuthEl);
      await wait(450);
      if (!tryAutoConfirmDialog()) {
        await wait(320);
        tryAutoConfirmDialog();
      }
      didExtend = true;
      didExtend2fa = true;
      reasons.push(
        secondAuthSec !== null
          ? '2차인증 ' + Math.floor(secondAuthSec / 60) + '분 ' + (secondAuthSec % 60) + '초 → 자동 연장'
          : '2차인증 연장 클릭',
      );
    }

    // 4) 일반 로그인 잔여시간 자동 연장 (타이머가 보이는 화면에서는 실제 임계치 이하일 때만! 타이머 없는 화면에서만 주기적 폴백!)
    const needLoginExtend = allowExtend && (
      (loginSec !== null && loginSec <= thresholdSec)
      || manualTrigger
      || (forceFallback && !sawTimer)
    );
    if (needLoginExtend) {
      const foundBtn = findExtendButton(loginEl, false);
      const extendBtn = foundBtn ? foundBtn.el : null;
      const extendLabel = foundBtn ? foundBtn.lbl : '';

      const targetBtn = extendBtn || loginEl;
      if (targetBtn && triggerElClick(targetBtn)) {
        await wait(450);
        tryAutoConfirmDialog();
        await wait(250);
        const afterSec = loginEl ? parseTimeSec((loginEl.textContent || '').replace(/\\s+/g, ' ').trim()) : null;
        // 연장 버튼을 못 찾고 시간 텍스트만 클릭했는데 시간이 실제로 늘어나지 않았다면, 연장 완료로 오보하지 않음
        const actuallyIncreased = (loginSec !== null && afterSec !== null && afterSec > loginSec);
        if (extendBtn || actuallyIncreased || !loginEl) {
          didExtend = true;
          const afterStr = actuallyIncreased ? ' → ' + Math.floor(afterSec / 60) + '분 ' + (afterSec % 60) + '초' : '';
          reasons.push(
            loginSec !== null
              ? '로그인 ' + Math.floor(loginSec / 60) + '분 ' + (loginSec % 60) + '초' + afterStr + ' (' + (extendLabel || '시간 클릭') + ')'
              : '주기적 자동 연장 (' + (extendLabel || '시간 클릭') + ')',
          );
          if (actuallyIncreased) loginSec = afterSec;
        }
      }
    }

    return {
      extended: didExtend,
      extended2fa: didExtend2fa,
      reason: reasons.join(' / '),
      remainingSeconds: loginSec,
      secondAuthSeconds: secondAuthSec,
      sawTimer,
    };
  })();`;

  const results = await Promise.all(
    frames.map((frame) => execInFrameWithTimeout(frame, script, 1800)),
  );

  for (const res of results) {
    if (!res) continue;
    if (res.sawTimer) sawTimer = true;
    if (res.remainingSeconds !== null && (minRemainingSeconds === null || res.remainingSeconds < minRemainingSeconds)) {
      minRemainingSeconds = res.remainingSeconds;
    }
    if (res.secondAuthSeconds !== null && (minSecondAuthSeconds === null || res.secondAuthSeconds < minSecondAuthSeconds)) {
      minSecondAuthSeconds = res.secondAuthSeconds;
    }
    if (res.extended2fa) extended2fa = true;
    if (res.extended && !extended) {
      extended = true;
      extendReason = res.reason;
    }
  }

  return {
    extended,
    extended2fa,
    reason: extendReason,
    remainingSeconds: minRemainingSeconds,
    secondAuthSeconds: minSecondAuthSeconds,
    sawTimer,
  };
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

async function sendTrustedDoubleClick(webContents, x, y) {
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
    await sleep(25);
    webContents.sendInputEvent({ type: 'mouseDown', x: ix, y: iy, button: 'left', clickCount: 2 });
    await sleep(10);
    webContents.sendInputEvent({ type: 'mouseUp', x: ix, y: iy, button: 'left', clickCount: 2 });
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

    // 나이스 역할 전환 직후(예: 동아리담임 → 학급담임 > 창의적체험활동 > 진로활동관리) 좌측 폴더가 접혀 있거나 메가메뉴에 직접 링크가 있는 경우 자동 복구!
    if (!res.matched && !res.cancelled && isNeisRolePath && stepRegion === 'left-sidebar' && i >= 2) {
      // 1) 좌측 사이드바에서 직전 상위 폴더(창의적체험활동 등)가 닫혀 있으면 펼쳐서 재시도
      if (prevStep && prevClean !== stepClean) {
        const openedParent = await waitForStepAndClick(getWebContents, prevStep, 500, isCancelled, 'left-sidebar', 0, true);
        if (openedParent && openedParent.matched) {
          await sleep(220);
          res = await waitForStepAndClick(getWebContents, step, 1400, isCancelled, 'left-sidebar', occurrenceIndex, true);
        }
      }
      // 2) 여전히 못 찾았으면 상단 역할 탭(학급담임 등) 메가메뉴에서 최종 메뉴(진로활동관리 등) 직접 클릭
      if (!res.matched && !res.cancelled) {
        const rolePt = await scoreStepAcrossFrames(getWebContents, steps[0], 'top-bar', 0, true);
        if (rolePt && rolePt.frame && rolePt.vx > 0 && rolePt.vy > 0) {
          const wcNow = typeof getWebContents === 'function' ? getWebContents() : getWebContents;
          await sendTrustedClick(wcNow, rolePt.vx, rolePt.vy);
          await sleep(320);
          const directMega = await scoreStepAcrossFrames(getWebContents, step, 'mega-menu', 0, true);
          if (directMega && directMega.frame && directMega.vx > 0 && directMega.vy > 0) {
            await sendTrustedClick(wcNow, directMega.vx, directMega.vy);
            res = { matched: true, matchedText: directMega.matchedText || step, vx: directMega.vx, vy: directMega.vy };
          }
        }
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
    if (autoClickSearch) {
      // 메뉴 진입 후 실제 화면과 [조회] 버튼이 렌더링될 때까지 폴링 후 네이티브 클릭
      (async () => {
        await sleep(750);
        for (let attempt = 0; attempt < 12; attempt++) {
          if (isCancelled()) return;
          const wcNow = getWc();
          if (!wcNow || wcNow.isDestroyed()) return;
          const ok = await clickSearchButtonInView(wcNow);
          if (ok) return;
          await sleep(380);
        }
      })().catch(() => {});
    }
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
  if (!webContents || webContents.isDestroyed()) return false;
  const frames = getFramesSafely(webContents);
  const script = `(() => {
    const isVisibleEl = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      if (el.classList && el.classList.contains('cl-disabled')) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 22 || r.height < 16) return false;
      if (r.bottom <= 0 || r.right <= 0 || r.top > window.innerHeight || r.left > window.innerWidth) return false;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || st.pointerEvents === 'none') return false;
      return true;
    };
    const toViewport = (el) => {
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
      } catch {}
      return { vx, vy, top: r.top, left: r.left };
    };

    const btns = document.querySelectorAll('button, input[type="button"], a[role="button"], [role="button"], .cl-button');
    let best = null;
    for (let i = 0; i < Math.min(btns.length, 300); i++) {
      const el = btns[i];
      const txt = String(el.value || el.textContent || '').replace(/\\s+/g, '');
      if (txt !== '조회') continue;
      if (!isVisibleEl(el)) continue;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      // 다른 비활성 MDI 탭 뒤에 가려진 [조회] 버튼 제외
      const topEl = document.elementFromPoint(cx, cy);
      if (topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el)) continue;
      const pt = toViewport(el);
      // 검색 바 영역(상단~중단, 우측 정렬)의 메인 조회 버튼 우선 선택
      const score = (pt.top < 460 ? 500 : 100) + Math.min(400, pt.left / 4);
      if (!best || score > best.score) {
        best = { el, pt, score };
      }
    }
    if (!best) return { found: false };
    return { found: true, vx: best.pt.vx, vy: best.pt.vy };
  })();`;

  for (const frame of frames) {
    const hit = await execInFrameWithTimeout(frame, script, 900);
    if (hit && hit.found && typeof hit.vx === 'number' && typeof hit.vy === 'number') {
      const trusted = await sendTrustedClick(webContents, hit.vx, hit.vy);
      if (trusted) return true;
      // 네이티브 클릭 폴백
      await execInFrameWithTimeout(frame, `(() => {
        const el = document.elementFromPoint(${Math.round(hit.vx)}, ${Math.round(hit.vy)});
        if (el) { el.click(); return true; }
        return false;
      })()`, 500);
      return true;
    }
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
 * K-에듀파인 공용서식 목록에서 선택한 표준/간이 서식(예: 표준서식(결재4인,협조4인))을 찾아
 * 해당 프레임 내부에서 직접 DOM 클릭(+ 필요 시 더블클릭/신뢰 클릭)하여 기안창 열기
 */
async function selectEdufineFormInView(getWebContentsList, formName, options = {}) {
  const { timeoutMs = 22000, isCancelled = () => false, hasNewEditorWindow = () => false } = options;
  const cleanTarget = String(formName || '').trim();
  if (!cleanTarget) return { matched: false, reason: 'empty' };

  const buildScript = (actionMode) => `((cfg) => {
    const norm = (s) => String(s || '').replace(/\\s+/g, '').replace(/[，,]/g, ',').toLowerCase();
    const targetNorm = norm(cfg.targetName);

    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 8) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const toViewport = (el) => {
      const r = el.getBoundingClientRect();
      let vx = r.left + Math.min(r.width / 2, 90);
      let vy = r.top + r.height / 2;
      let sameOriginTop = true;
      let win = window;
      try {
        while (win && win !== win.top) {
          if (!win.frameElement) { sameOriginTop = false; break; }
          const fr = win.frameElement.getBoundingClientRect();
          vx += fr.left;
          vy += fr.top;
          win = win.parent;
        }
      } catch (e) {
        sameOriginTop = false;
      }
      return { vx, vy, top: r.top, left: r.left, sameOriginTop };
    };

    const fireDomClick = (el, isDbl) => {
      try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* ignore */ }
      const target = el.closest('a, button, [onclick], [role="link"], .nexacontentsbox') || el;
      const r = target.getBoundingClientRect();
      const cx = r.left + Math.min(r.width / 2, 60);
      const cy = r.top + r.height / 2;
      const common = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };
      const isNexa = Boolean(target.closest('[class*="nexa"], [id*="mainframe"]'));

      try { target.focus(); } catch (e) { /* ignore */ }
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

      if (isDbl) {
        target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0, detail: 1 }));
        target.dispatchEvent(new MouseEvent('mousedown', { ...common, detail: 2 }));
        target.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0, detail: 2 }));
        target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0, detail: 2 }));
        target.dispatchEvent(new MouseEvent('dblclick', { ...common, buttons: 0, detail: 2 }));
      } else if (isNexa) {
        target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0, detail: 1 }));
      } else if (typeof target.click === 'function') {
        target.click();
      } else {
        target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0, detail: 1 }));
      }
      return target;
    };

    const candidates = [];
    const seen = new Set();

    const addCandidate = (el, rawText) => {
      if (!el || el.nodeType !== 1 || seen.has(el)) return;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'OPTION' || el.tagName === 'SELECT') return;
      if (el.closest('#__neis_remote_curtain__')) return;
      const raw = String(rawText || '').replace(/\\s+/g, ' ').trim();
      if (!raw || raw.length > 80) return;
      const rn = norm(raw);
      if (rn !== targetNorm && !rn.includes(targetNorm)) return;
      if (!isVis(el)) return;
      seen.add(el);

      const pt = toViewport(el);
      const exactBonus = rn === targetNorm ? 300 : 0;
      const linkBonus = el.matches('a, button, [onclick], [role="link"], .nexacontentsbox')
        ? 120
        : (el.closest('a, button, [onclick], [role="link"]') ? 90 : 0);
      const leafBonus = el.children.length === 0 ? 40 : (el.children.length <= 2 ? 20 : 0);
      const cursorBonus = window.getComputedStyle(el).cursor === 'pointer' ? 35 : 0;
      const cellBonus = el.matches('td, [role="gridcell"], .nexacontentsbox') ? 30 : 0;
      candidates.push({
        el,
        raw,
        vx: pt.vx,
        vy: pt.vy,
        sameOriginTop: pt.sameOriginTop,
        score: exactBonus + linkBonus + leafBonus + cursorBonus + cellBonus,
      });
    };

    // 1) 요소 텍스트 직접 탐색 (태그가 쪼개진 <a>/<td>/<span>/.nexacontentsbox 모두 탐지)
    const nodes = document.querySelectorAll('a, td, span, div.nexacontentsbox, [role="gridcell"], [onclick], button, li, div');
    const maxNodes = Math.min(nodes.length, 6000);
    for (let i = 0; i < maxNodes; i++) {
      const el = nodes[i];
      if (el.children.length > 3) continue;
      const txt = el.textContent || el.getAttribute('title') || '';
      if (!txt || txt.length > 90) continue;
      addCandidate(el, txt);
    }

    // 2) TreeWalker 보조 탐색
    if (candidates.length === 0 && document.body && document.createTreeWalker) {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      let walked = 0;
      while ((node = walker.nextNode()) && walked < 25000) {
        walked++;
        const raw = (node.nodeValue || '').trim();
        if (!raw || raw.length > 80) continue;
        if (norm(raw).includes(targetNorm)) {
          addCandidate(node.parentElement, raw);
        }
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.score - a.score || a.vy - b.vy);
    const best = candidates[0];

    if (cfg.actionMode === 'click' || cfg.actionMode === 'dblclick') {
      const clickedEl = fireDomClick(best.el, cfg.actionMode === 'dblclick');
      const pt = toViewport(clickedEl);
      return {
        raw: best.raw,
        score: best.score,
        vx: pt.vx,
        vy: pt.vy,
        sameOriginTop: pt.sameOriginTop,
        clicked: true,
      };
    }

    return {
      raw: best.raw,
      score: best.score,
      vx: best.vx,
      vy: best.vy,
      sameOriginTop: best.sameOriginTop,
    };
  })(${JSON.stringify({ targetName: cleanTarget, actionMode })})`;

  const getWcArray = () => {
    const raw = typeof getWebContentsList === 'function' ? getWebContentsList() : getWebContentsList;
    const arr = Array.isArray(raw) ? raw : [raw];
    return arr.filter((wc) => wc && !wc.isDestroyed());
  };

  const startedAt = Date.now();
  let bestHit = null;

  while (Date.now() - startedAt < timeoutMs) {
    if (isCancelled()) return { matched: false, cancelled: true };
    const wcs = getWcArray();
    const probeScript = buildScript('probe');
    for (const wc of wcs) {
      const frames = getFramesSafely(wc);
      const settled = await Promise.all(
        frames.map(async (frame) => {
          const res = await execInFrameWithTimeout(frame, probeScript, 900);
          return res ? { wc, frame, res } : null;
        }),
      );
      const hits = settled.filter(Boolean).sort((a, b) => b.res.score - a.res.score);
      if (hits.length > 0) {
        bestHit = hits[0];
        break;
      }
    }
    if (bestHit) break;
    await sleep(200);
  }

  if (!bestHit || bestHit.wc.isDestroyed() || bestHit.frame.isDestroyed()) {
    return { matched: false, reason: 'not_found' };
  }

  // 정확히 1회만 클릭! (K-에듀파인 공용서식은 단일 클릭으로 기안창이 열리며, 중복 클릭 시 창이 여러 개 뜨는 문제 방지)
  const clickRes = await execInFrameWithTimeout(bestHit.frame, buildScript('click'), 1000);
  const pt = clickRes || bestHit.res;

  return {
    matched: true,
    matchedText: (clickRes && clickRes.raw) || bestHit.res.raw,
    clickedPoint: { vx: pt.vx, vy: pt.vy, sameOriginTop: pt.sameOriginTop },
  };
}

/**
 * K-에듀파인 기안작성 / 웹한글기안기(WebHWP) 로딩 완료 여부 탐지
 */
async function probeEdufineEditorInView(webContents) {
  if (!webContents || webContents.isDestroyed()) {
    return { ready: false, hasWebHwp: false, hasTitleInput: false, hasFields: false };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) {
    return { ready: false, hasWebHwp: false, hasTitleInput: false, hasFields: false };
  }

  const probeScript = `(() => {
    const findHwpCtrl = () => {
      const names = ['HwpCtrl', 'pHwpCtrl', 'webHwpCtrl', 'hwpCtrl', 'oHwpCtrl', 'vHwpCtrl', 'hwp', 'editor'];
      for (let i = 0; i < names.length; i++) {
        try {
          const obj = window[names[i]];
          if (obj && (typeof obj.PutFieldText === 'function' || typeof obj.MoveToField === 'function')) return obj;
        } catch (e) { /* ignore */ }
      }
      try {
        const keys = Object.keys(window);
        for (let i = 0; i < keys.length; i++) {
          const obj = window[keys[i]];
          if (obj && typeof obj === 'object' && obj !== window && (typeof obj.PutFieldText === 'function' || typeof obj.MoveToField === 'function')) {
            return obj;
          }
        }
      } catch (e) { /* ignore */ }
      return null;
    };

    const ctrl = findHwpCtrl();
    let hasFields = false;
    if (ctrl) {
      try {
        const fl = typeof ctrl.GetFieldList === 'function' ? String(ctrl.GetFieldList(0, 0) || ctrl.GetFieldList() || '') : '';
        if (fl.length > 0) hasFields = true;
      } catch (e) { /* ignore */ }
    }

    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 80 && r.height >= 14;
    };

    let hasTitleInput = false;
    const inputs = document.querySelectorAll('input[type="text"], input:not([type])');
    for (let i = 0; i < Math.min(inputs.length, 180); i++) {
      const el = inputs[i];
      if (el.disabled || el.readOnly || !isVis(el)) continue;
      const hint = (el.id || '') + ' ' + (el.name || '') + ' ' + (el.title || '') + ' ' + (el.placeholder || '');
      if (/문서제목|기안제목|제목|title|sj|sbj|doc_sj|docsj/i.test(hint) && !/검색|search|find/i.test(hint)) {
        hasTitleInput = true;
        break;
      }
    }

    const hasWebHwpCanvas = Boolean(
      document.querySelector('canvas[id*="hwp" i], canvas[class*="hwp" i], [id*="webhwp" i] canvas, #document_view canvas, .hwp_canvas, canvas[width]'),
    );
    const hasWebHwpDom = Boolean(
      ctrl
      || /webhwp|hwpctrl|hancom/i.test(location.href || '')
      || hasWebHwpCanvas
      || document.querySelector('iframe[src*="webhwp" i], iframe[src*="hwp" i], [id*="webhwp" i]'),
    );

    return {
      ready: Boolean(hasFields || (hasWebHwpCanvas && hasTitleInput)),
      hasWebHwp: hasWebHwpDom,
      hasWebHwpCanvas,
      hasTitleInput,
      hasFields,
      url: location.href || '',
    };
  })()`;

  const res = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, probeScript, 800)));
  const hasWebHwp = res.some((r) => r && r.hasWebHwp);
  const hasWebHwpCanvas = res.some((r) => r && r.hasWebHwpCanvas);
  const hasTitleInput = res.some((r) => r && r.hasTitleInput);
  const hasFields = res.some((r) => r && r.hasFields);
  return {
    ready: Boolean(hasFields || (hasWebHwpCanvas && hasTitleInput)),
    hasWebHwp,
    hasWebHwpCanvas,
    hasTitleInput,
    hasFields,
    frameUrls: res.filter(Boolean).map((r) => r.url).filter(Boolean),
  };
}

async function waitForEdufineEditorReady(getEditorWc, timeoutMs = 18000, isCancelled = () => false) {
  const t0 = Date.now();
  let canvasSeenAt = 0;
  let titleSeenAt = 0;

  while (Date.now() - t0 < timeoutMs) {
    if (isCancelled()) return { ready: false, cancelled: true };
    const wc = typeof getEditorWc === 'function' ? getEditorWc() : getEditorWc;
    if (wc && !wc.isDestroyed()) {
      const p = await probeEdufineEditorInView(wc);
      if (p.hasFields) {
        await sleep(500);
        return { ready: true, ...p };
      }
      if (p.hasWebHwpCanvas) {
        if (!canvasSeenAt) canvasSeenAt = Date.now();
        // 웹한글 캔버스가 뜬 뒤 문서 서식 렌더링 완료까지 1.8초 여유
        if (Date.now() - canvasSeenAt >= 1800) {
          return { ready: true, ...p };
        }
      }
      if (p.hasTitleInput) {
        if (!titleSeenAt) titleSeenAt = Date.now();
        if (Date.now() - titleSeenAt >= 4500) {
          return { ready: true, ...p };
        }
      }
    }
    await sleep(260);
  }
  return { ready: false, timeout: true };
}

/**
 * K-에듀파인 기안/품의 화면의 제목·개요·본문 입력칸 및 웹한글기안기(WebHWP) 자동 채우기
 */
async function fillEdufineFieldsInView(webContents, { target = 'draft', title = '', bodyText = '' } = {}) {
  if (!webContents || webContents.isDestroyed()) {
    return { filledTitle: false, filledBody: false, movedToBody: false, diag: {} };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) {
    return { filledTitle: false, filledBody: false, movedToBody: false, diag: {} };
  }

  const script = `((cfg) => {
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 36 || r.height < 12) return false;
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
        el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }));
        el.blur();
        return true;
      } catch (e) {
        return false;
      }
    };

    let filledTitle = false;
    let filledBody = false;
    let movedToBody = false;
    let hwpFound = false;
    let hwpFields = '';
    let titleInputId = '';
    let canvasBodyPoint = null;

    // 1) 웹한글기안기(WebHWP) JS 컨트롤러 전역 탐색 (변수명 제한 없이 PutFieldText/MoveToField 보유 객체 탐색)
    const findHwpCtrl = () => {
      const names = ['HwpCtrl', 'pHwpCtrl', 'webHwpCtrl', 'hwpCtrl', 'oHwpCtrl', 'vHwpCtrl', 'hwp', 'editor'];
      for (let i = 0; i < names.length; i++) {
        try {
          const obj = window[names[i]];
          if (obj && (typeof obj.PutFieldText === 'function' || typeof obj.MoveToField === 'function')) return obj;
        } catch (e) { /* ignore */ }
      }
      try {
        const keys = Object.keys(window);
        for (let i = 0; i < keys.length; i++) {
          const obj = window[keys[i]];
          if (obj && typeof obj === 'object' && obj !== window && (typeof obj.PutFieldText === 'function' || typeof obj.MoveToField === 'function')) {
            return obj;
          }
        }
      } catch (e) { /* ignore */ }
      return null;
    };

    const hwpCtrl = cfg.target === 'draft' ? findHwpCtrl() : null;
    if (hwpCtrl) {
      hwpFound = true;
      let fieldListStr = '';
      try {
        fieldListStr = typeof hwpCtrl.GetFieldList === 'function'
          ? String(hwpCtrl.GetFieldList(0, 0) || hwpCtrl.GetFieldList() || '')
          : '';
      } catch (e) { /* ignore */ }
      hwpFields = fieldListStr.slice(0, 200);
      const fieldNames = fieldListStr.split(/[\\u0002,\\n\\r]+/).map((s) => s.trim()).filter(Boolean);
      const pickField = (candidates, fallback) => {
        for (let i = 0; i < candidates.length; i++) {
          const exact = fieldNames.find((fn) => fn.toLowerCase() === candidates[i].toLowerCase());
          if (exact) return exact;
        }
        return fallback;
      };

      if (cfg.title && typeof hwpCtrl.PutFieldText === 'function') {
        try {
          const tField = pickField(['제목', '문서제목', 'docTitle', 'title'], '제목');
          hwpCtrl.PutFieldText(tField, cfg.title);
          if (typeof hwpCtrl.GetFieldText === 'function') {
            const readBack = String(hwpCtrl.GetFieldText(tField) || '');
            if (readBack.includes(cfg.title.slice(0, 6))) filledTitle = true;
          } else {
            filledTitle = true;
          }
        } catch (e) { /* ignore */ }
      }

      if (cfg.bodyText) {
        const bField = pickField(['본문', '내용', 'body', 'content'], '본문');
        const crlfBody = String(cfg.bodyText).replace(/\\r?\\n/g, '\\r\\n');
        const firstToken = String(cfg.bodyText).trim().slice(0, 8);

        if (typeof hwpCtrl.PutFieldText === 'function') {
          try {
            hwpCtrl.PutFieldText(bField, crlfBody);
            if (typeof hwpCtrl.GetFieldText === 'function') {
              const check = String(hwpCtrl.GetFieldText(bField) || '');
              if (firstToken && check.includes(firstToken)) filledBody = true;
            }
          } catch (e) { /* ignore */ }
        }

        if (!filledBody && typeof hwpCtrl.MoveToField === 'function') {
          try {
            const moved = hwpCtrl.MoveToField(bField, true, true, false);
            if (moved !== false) {
              movedToBody = true;
              if (hwpCtrl.HAction && hwpCtrl.HParameterSet && hwpCtrl.HParameterSet.HInsertText) {
                const act = hwpCtrl.HAction;
                const set = hwpCtrl.HParameterSet.HInsertText;
                act.GetDefault('InsertText', set.HSet);
                set.Text = crlfBody;
                act.Execute('InsertText', set.HSet);
                if (typeof hwpCtrl.GetFieldText === 'function') {
                  const check2 = String(hwpCtrl.GetFieldText(bField) || '');
                  if (firstToken && check2.includes(firstToken)) filledBody = true;
                } else {
                  filledBody = true;
                }
              }
            }
          } catch (e) { /* ignore */ }
        }
      }
    }

    // 품의 화면 채우기 시 배경에 남아 있는 공용서식/문서함 iframe 오입력 원천 차단
    if (cfg.target === 'pumui' && /retrieveCmmnFormatList|doccrdEditor|websocketNexacro/i.test(location.href || '')) {
      return { filledTitle: false, filledBody: false, movedToBody: false, hwpFound: false, hwpFields: '', titleInputId: '', canvasBodyPoint: null, url: location.href || '' };
    }

    // 2) 외곽 K-에듀파인 넥사크로/HTML 입력창 채우기 (팝업 창 상단/좌측 제목칸도 놓치지 않도록 좌표 제한 완화)
    const inputs = document.querySelectorAll('input[type="text"], input:not([type]), textarea');
    const titleHints = cfg.target === 'pumui'
      ? /품의명|품의제목|건명|제목|title|ttl|titl|sj|sbj|cnsul/i
      : /문서제목|기안제목|제목|title|ttl|titl|sj|sbj|doc_sj|docsj|subject/i;
    const bodyHints = cfg.target === 'pumui'
      ? /품의개요|개요|사유|비고|내용|rmk|cn|cont|desc|memo|sumry|outln/i
      : /본문|내용|cn|cont|body|editor/i;
    const skipHints = /검색|search|find|formatnm|cboJobList|combo|date|(?:^|[_.\-])dt(?:$|[_.\-0-9])|cal_|calendar|filter|pagination|pageno|수신|경유|발신|기안자|결재|협조|보존|공개|번호|상태|연도|일자/i;

    const titleLabelRects = [];
    try {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let tn;
      let c = 0;
      while ((tn = walker.nextNode()) && c < 12000) {
        c++;
        const tx = (tn.nodeValue || '').replace(/\\s+/g, '');
        if (tx === '제목' || tx === '문서제목' || tx === '품의제목' || tx === '제목*' || tx === '*제목') {
          const pe = tn.parentElement;
          if (pe && isVis(pe)) titleLabelRects.push(pe.getBoundingClientRect());
        }
      }
    } catch (e) { /* ignore */ }

    const titleCandidates = [];
    const bodyCandidates = [];
    const visibleTextInputs = [];

    for (let i = 0; i < Math.min(inputs.length, 300); i++) {
      const el = inputs[i];
      if (el.disabled || el.readOnly || !isVis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.top < 4 || r.left < 10) continue;
      const hint = String(
        (el.id || '') + ' ' + (el.name || '') + ' ' + (el.placeholder || '') + ' '
        + (el.title || '') + ' ' + (el.getAttribute('aria-label') || '') + ' '
        + (el.parentElement ? (el.parentElement.id || '') : ''),
      );
      if (skipHints.test(hint)) continue;

      const nearTitleLabel = titleLabelRects.some((lr) =>
        Math.abs((lr.top + lr.height / 2) - (r.top + r.height / 2)) <= 28
        && r.left >= lr.right - 12
        && r.left <= lr.right + 220,
      );

      if (el.tagName === 'TEXTAREA') {
        if (/ime|hwp/i.test((el.className || '') + ' ' + (el.id || ''))) continue;
        bodyCandidates.push({ el, rect: r, score: (bodyHints.test(hint) ? 100 : 20) + r.height });
      } else {
        visibleTextInputs.push({ el, rect: r, hint, nearTitleLabel });
        if ((titleHints.test(hint) || nearTitleLabel) && r.width >= 120) {
          titleCandidates.push({ el, rect: r, score: (nearTitleLabel ? 260 : 120) + r.width });
        } else if (bodyHints.test(hint) && r.width >= 200) {
          bodyCandidates.push({ el, rect: r, score: 60 + r.width });
        }
      }
    }

    const toViewport = (el, offsetXRatio = 0.25, offsetYRatio = 0.5) => {
      const r = el.getBoundingClientRect();
      let vx = r.left + Math.min(r.width * offsetXRatio, 120);
      let vy = r.top + r.height * offsetYRatio;
      let win = window;
      try {
        while (win && win !== win.top && win.frameElement) {
          const fr = win.frameElement.getBoundingClientRect();
          vx += fr.left;
          vy += fr.top;
          win = win.parent;
        }
      } catch (e) { /* ignore */ }
      return { vx, vy, w: Math.round(r.width), h: Math.round(r.height) };
    };

    let nexaTitleClickPoint = null;
    let bodyClickPoint = null;

    // 품의등록 등에서는 '* 개요'(textarea) 바로 위 같은 좌측선상에 있는 넓은 입력칸(또는 넥사크로 div.Edit)이 '* 제목' 칸!
    if (bodyCandidates.length > 0) {
      bodyCandidates.sort((a, b) => b.score - a.score);
      const bodyEl = bodyCandidates[0].el;
      const bodyRect = bodyCandidates[0].rect;
      if (bodyRect) {
        bodyClickPoint = toViewport(bodyEl, 0.2, 0.3);
        for (let i = 0; i < visibleTextInputs.length; i++) {
          const cand = visibleTextInputs[i];
          const r = cand.rect;
          const alignedLeft = Math.abs(r.left - bodyRect.left) <= 36;
          const directlyAbove = r.bottom <= bodyRect.top + 10 && (bodyRect.top - r.bottom) <= 50;
          if (alignedLeft && directlyAbove && r.width >= 180) {
            titleCandidates.push({ el: cand.el, rect: r, score: 500 + r.width });
          }
        }
      }
    }

    if (cfg.title && titleCandidates.length > 0) {
      titleCandidates.sort((a, b) => b.score - a.score);
      const chosen = titleCandidates[0].el;
      nexaTitleClickPoint = toViewport(chosen, 0.25, 0.5);
      if (setInputVal(chosen, cfg.title)) {
        filledTitle = true;
        titleInputId = chosen.id || chosen.name || 'input';
      }
    }

    // 넥사크로 17 지연 Edit(<div class="Edit"> 등 클릭 전까지 <input>이 없는 구조) 탐지!
    if (cfg.title && !filledTitle) {
      const bodyRect = bodyCandidates.length > 0 ? bodyCandidates[0].rect : null;
      const nexaDivs = document.querySelectorAll('div.Edit, [class*="Edit"], div[id*="edt" i], div[id*="sj" i], div[id*="ttl" i]');
      const divCands = [];
      for (let i = 0; i < Math.min(nexaDivs.length, 400); i++) {
        const el = nexaDivs[i];
        if (!isVis(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 160 || r.height < 16 || r.height > 48) continue;
        const idStr = String(el.id || '');
        if (/combo|cal|date|cbo|num|no$|stat|year/i.test(idStr)) continue;
        let score = 0;
        if (bodyRect) {
          const alignedLeft = Math.abs(r.left - bodyRect.left) <= 42;
          const directlyAbove = r.bottom <= bodyRect.top + 12 && (bodyRect.top - r.bottom) <= 58;
          if (alignedLeft && directlyAbove) score += 600 + r.width;
        }
        const nearLbl = titleLabelRects.some((lr) =>
          Math.abs((lr.top + lr.height / 2) - (r.top + r.height / 2)) <= 24
          && r.left >= lr.right - 12
          && r.left <= lr.right + 220,
        );
        if (nearLbl) score += 450 + r.width;
        if (score > 0) divCands.push({ el, score });
      }
      if (divCands.length > 0) {
        divCands.sort((a, b) => b.score - a.score);
        nexaTitleClickPoint = toViewport(divCands[0].el, 0.25, 0.5);
        titleInputId = divCands[0].el.id || 'nexa-edit-div';
      } else if (bodyRect && bodyRect.top > 40) {
        // 최후 기하 보강: '* 개요' textarea 바로 위 행(y = bodyRect.top - 18)이 '* 제목' 입력칸
        const bp = toViewport(bodyCandidates[0].el, 0.15, 0);
        nexaTitleClickPoint = { vx: bp.vx, vy: bp.vy - 18, w: Math.round(bodyRect.width), h: 24, geometric: true };
        titleInputId = 'geometric-above-body';
      }
    }

    if (cfg.bodyText && !filledBody) {
      if (bodyCandidates.length > 0) {
        bodyCandidates.sort((a, b) => b.score - a.score);
        filledBody = setInputVal(bodyCandidates[0].el, cfg.bodyText);
      } else if (!hwpCtrl) {
        const editable = document.querySelector('[contenteditable="true"]');
        if (editable && isVis(editable) && !/webhwp|hwp/i.test(location.href || '')) {
          try {
            editable.focus();
            editable.innerText = cfg.bodyText;
            editable.dispatchEvent(new Event('input', { bubbles: true }));
            filledBody = true;
          } catch (e) { /* ignore */ }
        }
      }
    }

    // 3) 웹한글기안기 캔버스 좌표 탐지 (HwpCtrl이 비공개 스코프일 때 본문 영역 클릭+붙여넣기용)
    if (cfg.target === 'draft' && !filledBody && !movedToBody) {
      const canvases = Array.from(document.querySelectorAll('canvas')).filter((cv) => {
        const r = cv.getBoundingClientRect();
        return r.width >= 350 && r.height >= 260;
      });
      if (canvases.length > 0) {
        canvases.sort((a, b) => (b.getBoundingClientRect().width * b.getBoundingClientRect().height) - (a.getBoundingClientRect().width * a.getBoundingClientRect().height));
        const cv = canvases[0];
        const r = cv.getBoundingClientRect();
        let vx = r.left + r.width * 0.42;
        let vy = r.top + r.height * 0.50;
        let ok = true;
        let win = window;
        try {
          while (win && win !== win.top) {
            if (!win.frameElement) { ok = false; break; }
            const fr = win.frameElement.getBoundingClientRect();
            vx += fr.left;
            vy += fr.top;
            win = win.parent;
          }
        } catch (e) { ok = false; }
        if (ok) canvasBodyPoint = { vx, vy, w: r.width, h: r.height };
      }
    }

    return {
      filledTitle,
      filledBody,
      movedToBody,
      hwpFound,
      hwpFields,
      titleInputId,
      nexaTitleClickPoint,
      bodyClickPoint,
      canvasBodyPoint,
      visibleInputSample: visibleTextInputs.slice(0, 12).map((v) => ({
        id: v.el.id || v.el.name || '',
        w: Math.round(v.rect.width),
        top: Math.round(v.rect.top),
        left: Math.round(v.rect.left),
      })),
      url: location.href || '',
    };
  })(${JSON.stringify({ target, title, bodyText })})`;

  const results = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, script, 1600)));
  const validRes = results.filter(Boolean);
  let filledTitle = validRes.some((r) => r.filledTitle);
  let filledBody = validRes.some((r) => r.filledBody);
  const movedToBody = validRes.some((r) => r.movedToBody);
  const canvasPt = (validRes.find((r) => r.canvasBodyPoint) || {}).canvasBodyPoint || null;
  const nexaTitlePt = (validRes.find((r) => r.nexaTitleClickPoint) || {}).nexaTitleClickPoint || null;
  const bodyPt = (validRes.find((r) => r.bodyClickPoint) || {}).bodyClickPoint || null;

  // 넥사크로 지연 Edit('* 제목'): 클릭해서 <input>을 활성화한 뒤 네이티브 insertText로 입력 → 바이트 수·데이터셋 100% 반영!
  if (title && !filledTitle && nexaTitlePt && !webContents.isDestroyed()) {
    try {
      await sendTrustedClick(webContents, nexaTitlePt.vx, nexaTitlePt.vy);
      await sleep(140);
      webContents.selectAll();
      await sleep(30);
      await webContents.insertText(title);
      await sleep(80);
      filledTitle = true;
      // 넥사크로 Edit의 onchanged/Dataset 확정을 위해 개요 영역(또는 살짝 바깥)으로 포커스 이동
      if (bodyPt) {
        await sendTrustedClick(webContents, bodyPt.vx, bodyPt.vy);
        await sleep(60);
      }
    } catch {
      // ignore
    }
  }

  // 방법 1-C: 웹한글 '본문' 누름틀로 커서 이동 성공 시 네이티브 Ctrl+V 붙여넣기
  if (!filledBody && movedToBody && !webContents.isDestroyed()) {
    try {
      webContents.focus();
      await sleep(100);
      webContents.paste();
      filledBody = true;
    } catch {
      // ignore
    }
  }

  // 방법 3: HwpCtrl이 비공개 모듈 스코프라 JS 접근이 불가하지만 웹한글 캔버스가 화면에 뜬 경우 → 본문 영역 클릭 후 네이티브 붙여넣기
  if (!filledBody && canvasPt && target === 'draft' && !webContents.isDestroyed()) {
    try {
      await sendTrustedClick(webContents, canvasPt.vx, canvasPt.vy);
      await sleep(180);
      webContents.paste();
      filledBody = true;
    } catch {
      // ignore
    }
  }

  return {
    filledTitle,
    filledBody,
    movedToBody,
    usedCanvasPaste: Boolean(!movedToBody && canvasPt && filledBody),
    diag: {
      frameCount: frames.length,
      hwpFound: validRes.some((r) => r.hwpFound),
      hwpFields: (validRes.find((r) => r.hwpFields) || {}).hwpFields || '',
      titleInputId: (validRes.find((r) => r.titleInputId) || {}).titleInputId || '',
      hasCanvasPt: Boolean(canvasPt),
      visibleInputSample: validRes.flatMap((r) => r.visibleInputSample || []).slice(0, 12),
      urls: validRes.map((r) => r.url).filter(Boolean).slice(0, 6),
    },
  };
}

/**
 * K-에듀파인 학교회계 품의등록: 넥사크로 예산내역 선택 여부 확인 및 품목내역 자동 입력
 * - 넥사크로 Grid의 head 텍스트(* 내용/규격/수량/단위/예상단가/* 예상금액)와 body bind 컬럼명을 런타임에 자동 매핑
 * - K-에듀파인 내부 로직(예산 FK 연결, 순번, 행상태)을 100% 유지하기 위해 실제 [행추가 +] 버튼을 클릭한 뒤 Dataset 컬럼에 값 주입
 */
async function probePumuiGridStateInView(webContents) {
  if (!webContents || webContents.isDestroyed()) {
    return { ready: false, hasBudgetRow: false, itemRowCount: 0, hasAddBtn: false };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) {
    return { ready: false, hasBudgetRow: false, itemRowCount: 0, hasAddBtn: false };
  }

  const script = `(() => {
    const collectGrids = () => {
      const grids = [];
      const visited = new Set();
      const walk = (obj, depth) => {
        if (!obj || depth > 24 || visited.has(obj)) return;
        if (typeof obj !== 'object') return;
        visited.add(obj);
        try {
          if (typeof obj.getCellCount === 'function' && typeof obj.getCellProperty === 'function' && typeof obj.getBindDataset === 'function') {
            grids.push(obj);
            return;
          }
          if (obj.components && typeof obj.components.length === 'number') {
            for (let i = 0; i < obj.components.length; i++) walk(obj.components[i], depth + 1);
          }
          if (obj.all && typeof obj.all.length === 'number') {
            for (let i = 0; i < Math.min(obj.all.length, 200); i++) walk(obj.all[i], depth + 1);
          }
          if (obj.form) walk(obj.form, depth + 1);
          if (obj.frames && typeof obj.frames.length === 'number') {
            for (let i = 0; i < obj.frames.length; i++) walk(obj.frames[i], depth + 1);
          }
          if (obj.tabpages && typeof obj.tabpages.length === 'number') {
            for (let i = 0; i < obj.tabpages.length; i++) walk(obj.tabpages[i], depth + 1);
          }
        } catch (e) { /* ignore */ }
      };
      try {
        const app = window.nexacro && typeof window.nexacro.getApplication === 'function'
          ? window.nexacro.getApplication()
          : (window.application || null);
        if (app) {
          walk(app.mainframe || app, 0);
          // DOM ID 경로로 보이는 Grid도 직접 보강 수집
          const domGrids = document.querySelectorAll('div.Grid[id^="mainframe."]');
          for (let i = 0; i < domGrids.length; i++) {
            const parts = domGrids[i].id.split(':')[0].split('.');
            let cur = app;
            for (let p = 0; p < parts.length && cur; p++) cur = cur[parts[p]];
            if (cur && typeof cur.getCellCount === 'function' && !visited.has(cur)) {
              visited.add(cur);
              grids.push(cur);
            }
          }
        }
      } catch (e) { /* ignore */ }
      return grids;
    };

    const getGridHeaders = (g) => {
      const heads = [];
      try {
        const cnt = g.getCellCount('head') || 0;
        for (let i = 0; i < cnt; i++) {
          heads.push(String(g.getCellProperty('head', i, 'text') || '').replace(/\\s+/g, ' ').trim());
        }
      } catch (e) { /* ignore */ }
      return heads;
    };

    const isVisibleGrid = (g) => {
      try {
        if (g.visible === false) return false;
        const elem = g._control_element && g._control_element.handle;
        if (elem && elem.getBoundingClientRect) {
          const r = elem.getBoundingClientRect();
          return r.width > 100 && r.height > 40;
        }
        return true;
      } catch (e) { return true; }
    };

    const popupGridSet = new Set();
    try {
      const app = window.nexacro && typeof window.nexacro.getApplication === 'function'
        ? window.nexacro.getApplication()
        : (window.application || null);
      const pfs = (window.nexacro && typeof window.nexacro.getPopupFrames === 'function')
        ? (window.nexacro.getPopupFrames(app && app.mainframe) || window.nexacro.getPopupFrames() || [])
        : [];
      const markPop = (o, d) => {
        if (!o || d > 16 || typeof o !== 'object' || popupGridSet.has(o)) return;
        popupGridSet.add(o);
        try {
          if (o.form) markPop(o.form, d + 1);
          if (o.components && typeof o.components.length === 'number') {
            for (let i = 0; i < o.components.length; i++) markPop(o.components[i], d + 1);
          }
          if (o.all && typeof o.all.length === 'number') {
            for (let i = 0; i < Math.min(o.all.length, 150); i++) markPop(o.all[i], d + 1);
          }
        } catch (e) { /* ignore */ }
      };
      for (let i = 0; i < pfs.length; i++) markPop(pfs[i], 0);
    } catch (e) { /* ignore */ }

    const grids = collectGrids().filter((g) => isVisibleGrid(g) && !popupGridSet.has(g));
    let budgetRowCount = 0;
    let itemRowCount = 0;
    let foundBudgetGrid = false;
    let foundItemGrid = false;

    for (let i = 0; i < grids.length; i++) {
      const g = grids[i];
      const hStr = getGridHeaders(g).join('|');
      const ds = (() => { try { return g.getBindDataset(); } catch (e) { return null; } })();
      const rc = ds && typeof ds.getRowCount === 'function' ? ds.getRowCount() : 0;
      if (/세부사업/.test(hStr) && /원가통계비목|예산잔액/.test(hStr) && !/부서/.test(hStr)) {
        foundBudgetGrid = true;
        if (rc > budgetRowCount) budgetRowCount = rc;
      } else if (/규격/.test(hStr) && /예상단가/.test(hStr) && /예상금액/.test(hStr)) {
        foundItemGrid = true;
        itemRowCount = rc;
      }
    }

    // 모달 팝업(예산선택 등)이 열려 있는지 체크 (넥사크로 17 getPopupFrames 우선)
    let modalOpen = false;
    try {
      const app = window.nexacro && typeof window.nexacro.getApplication === 'function'
        ? window.nexacro.getApplication()
        : (window.application || null);
      if (window.nexacro && typeof window.nexacro.getPopupFrames === 'function') {
        const pf = window.nexacro.getPopupFrames(app && app.mainframe) || window.nexacro.getPopupFrames();
        if (pf && pf.length > 0) modalOpen = true;
      }
    } catch (e) { /* ignore */ }

    return {
      foundBudgetGrid,
      foundItemGrid,
      budgetRowCount,
      itemRowCount,
      modalOpen,
    };
  })()`;

  const res = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, script, 1200)));
  const hit = res.find((r) => r && (r.foundBudgetGrid || r.foundItemGrid));
  if (!hit) return { ready: false, hasBudgetRow: false, itemRowCount: 0, modalOpen: false };
  return {
    ready: Boolean(hit.foundItemGrid),
    hasBudgetRow: hit.budgetRowCount > 0,
    budgetRowCount: hit.budgetRowCount,
    itemRowCount: hit.itemRowCount,
    modalOpen: Boolean(hit.modalOpen),
  };
}

async function fillPumuiItemsInView(webContents, items = []) {
  const cleanItems = (Array.isArray(items) ? items : [])
    .filter((it) => it && String(it.name || '').trim())
    .map((it) => {
      const qty = Math.max(1, Number(it.qty) || 1);
      const unitPrice = Math.max(0, Math.round(Number(it.unitPrice) || 0));
      return {
        name: String(it.name || '').trim(),
        spec: String(it.spec || '').trim(),
        qty,
        unit: String(it.unit || '개').trim(),
        unitPrice,
        amount: Math.round(qty * unitPrice),
        note: String(it.note || '').trim(),
      };
    });

  if (cleanItems.length === 0 || !webContents || webContents.isDestroyed()) {
    return { ok: false, filledCount: 0, reason: 'no_items' };
  }

  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, filledCount: 0, reason: 'no_frames' };

  const script = `((items) => {
    const collectAll = () => {
      const grids = [];
      const buttons = [];
      const visited = new Set();
      const walk = (obj, depth) => {
        if (!obj || depth > 24 || visited.has(obj)) return;
        if (typeof obj !== 'object') return;
        visited.add(obj);
        try {
          if (typeof obj.getCellCount === 'function' && typeof obj.getCellProperty === 'function' && typeof obj.getBindDataset === 'function') {
            grids.push(obj);
            return;
          }
          if (obj._type_name === 'Button' || (typeof obj.click === 'function' && typeof obj.text === 'string' && obj.id)) {
            buttons.push(obj);
          }
          if (obj.components && typeof obj.components.length === 'number') {
            for (let i = 0; i < obj.components.length; i++) walk(obj.components[i], depth + 1);
          }
          if (obj.all && typeof obj.all.length === 'number') {
            for (let i = 0; i < Math.min(obj.all.length, 200); i++) walk(obj.all[i], depth + 1);
          }
          if (obj.form) walk(obj.form, depth + 1);
          if (obj.frames && typeof obj.frames.length === 'number') {
            for (let i = 0; i < obj.frames.length; i++) walk(obj.frames[i], depth + 1);
          }
          if (obj.tabpages && typeof obj.tabpages.length === 'number') {
            for (let i = 0; i < obj.tabpages.length; i++) walk(obj.tabpages[i], depth + 1);
          }
        } catch (e) { /* ignore */ }
      };
      try {
        const app = window.nexacro && typeof window.nexacro.getApplication === 'function'
          ? window.nexacro.getApplication()
          : (window.application || null);
        if (app) {
          walk(app.mainframe || app, 0);
          const domGrids = document.querySelectorAll('div.Grid[id^="mainframe."]');
          for (let i = 0; i < domGrids.length; i++) {
            const parts = domGrids[i].id.split(':')[0].split('.');
            let cur = app;
            for (let p = 0; p < parts.length && cur; p++) cur = cur[parts[p]];
            if (cur && typeof cur.getCellCount === 'function' && !visited.has(cur)) {
              visited.add(cur);
              grids.push(cur);
            }
          }
        }
      } catch (e) { /* ignore */ }
      return { grids, buttons };
    };

    const getElemRect = (comp) => {
      try {
        const h = comp && comp._control_element && comp._control_element.handle;
        return h && h.getBoundingClientRect ? h.getBoundingClientRect() : null;
      } catch (e) { return null; }
    };

    const { grids, buttons } = collectAll();
    let itemGrid = null;
    let colMap = {};

    for (let i = 0; i < grids.length; i++) {
      const g = grids[i];
      if (g.visible === false) continue;
      const r = getElemRect(g);
      if (r && (r.width < 120 || r.height < 40)) continue;
      let cnt = 0;
      try { cnt = g.getCellCount('head') || 0; } catch (e) { continue; }
      const heads = [];
      for (let c = 0; c < cnt; c++) {
        heads.push(String(g.getCellProperty('head', c, 'text') || '').replace(/\\s+/g, '').trim());
      }
      const joined = heads.join('|');
      if (!(/규격/.test(joined) && /예상단가/.test(joined) && /예상금액/.test(joined))) continue;

      itemGrid = g;
      const bodyCnt = g.getCellCount('body') || 0;
      for (let c = 0; c < Math.min(cnt, bodyCnt); c++) {
        const hTxt = heads[c];
        const bTxt = String(g.getCellProperty('body', c, 'text') || '');
        const m = bTxt.match(/^bind:(.+)$/i);
        if (!m) continue;
        const colId = m[1].trim();
        if (/내용|품명|품목/.test(hTxt)) colMap.name = colId;
        else if (/규격/.test(hTxt)) colMap.spec = colId;
        else if (/수량/.test(hTxt)) colMap.qty = colId;
        else if (/단위/.test(hTxt)) {
          colMap.unit = colId;
          try {
            const cdsName = String(g.getCellProperty('body', c, 'combodataset') || '').trim();
            const cCodeCol = String(g.getCellProperty('body', c, 'combocodecol') || '').trim();
            const cDataCol = String(g.getCellProperty('body', c, 'combodatacol') || '').trim();
            if (cdsName && cCodeCol && cDataCol) {
              colMap.unitCombo = { dsName: cdsName, codeCol: cCodeCol, dataCol: cDataCol };
            }
          } catch (e) { /* ignore */ }
        }
        else if (/예상단가|단가/.test(hTxt)) colMap.unitPrice = colId;
        else if (/예상금액|금액/.test(hTxt)) colMap.amount = colId;
      }
      break;
    }

    if (!itemGrid) return { ok: false, reason: 'item_grid_not_found' };
    const ds = itemGrid.getBindDataset();
    if (!ds) return { ok: false, reason: 'dataset_not_found' };

    // 단위 콤보(thngUnitSeCd 등) 라벨("권", "개", "박스") → 실제 넥사크로 코드값 자동 조회
    const resolveUnitCode = (label) => {
      const want = String(label || '').trim();
      if (!want || !colMap.unitCombo) return want;
      try {
        const { dsName, codeCol, dataCol } = colMap.unitCombo;
        let form = itemGrid.parent;
        let unitDs = null;
        for (let up = 0; up < 6 && form && !unitDs; up++) {
          if (form[dsName]) unitDs = form[dsName];
          else if (form.objects && form.objects[dsName]) unitDs = form.objects[dsName];
          form = form.parent;
        }
        if (unitDs && typeof unitDs.getRowCount === 'function') {
          const rc = unitDs.getRowCount();
          for (let r = 0; r < rc; r++) {
            const dVal = String(unitDs.getColumn(r, dataCol) || '').trim();
            if (dVal === want) return String(unitDs.getColumn(r, codeCol) || want);
          }
          for (let r = 0; r < rc; r++) {
            const dVal = String(unitDs.getColumn(r, dataCol) || '').trim();
            if (dVal && (dVal.includes(want) || want.includes(dVal))) return String(unitDs.getColumn(r, codeCol) || want);
          }
        }
      } catch (e) { /* ignore */ }
      return want;
    };

    // 품목내역 바로 위의 [행추가 +] 버튼 찾기 (DOM + Nexacro Button 모두 탐색)
    const gridRect = getElemRect(itemGrid);
    let addBtnEl = null;
    const domBtns = document.querySelectorAll('div.Button, button, .nexacontentsbox');
    const btnCands = [];
    for (let i = 0; i < Math.min(domBtns.length, 3000); i++) {
      const el = domBtns[i];
      const txt = (el.textContent || '').replace(/\\s+/g, '');
      if (txt !== '행추가' && txt !== '행추가+') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 12) continue;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      let dist = 9999;
      if (gridRect) {
        dist = Math.abs(r.bottom - gridRect.top);
      }
      btnCands.push({ el: el.closest('div.Button, button') || el, dist, top: r.top });
    }
    if (btnCands.length > 0) {
      btnCands.sort((a, b) => a.dist - b.dist || b.top - a.top);
      addBtnEl = btnCands[0].el;
    }

    // Nexacro Button 컴포넌트 객체에서 직접 onclick 호출 또는 DOM 클릭으로 안전하게 행 추가
    let addBtnComp = null;
    for (let i = 0; i < buttons.length; i++) {
      const b = buttons[i];
      const t = String(b.text || '').replace(/\\s+/g, '');
      if (t !== '행추가' && t !== '행추가+') continue;
      const br = getElemRect(b);
      if (gridRect && br && Math.abs(br.bottom - gridRect.top) < 120) {
        addBtnComp = b;
        break;
      }
      if (!addBtnComp) addBtnComp = b;
    }

    const triggerAddRow = () => {
      const before = ds.getRowCount();
      if (addBtnComp && typeof addBtnComp.click === 'function') {
        try { addBtnComp.click(); } catch (e) { /* ignore */ }
      }
      if (ds.getRowCount() === before && addBtnEl) {
        const r = addBtnEl.getBoundingClientRect();
        const common = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
        addBtnEl.dispatchEvent(new MouseEvent('mousedown', common));
        addBtnEl.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
        addBtnEl.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
      }
      return ds.getRowCount() > before;
    };

    const startRowCount = ds.getRowCount();
    let filledCount = 0;
    const errors = [];

    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      let rowIdx = -1;
      if (idx === 0 && startRowCount === 1 && colMap.name && !String(ds.getColumn(0, colMap.name) || '').trim()) {
        rowIdx = 0;
      } else {
        const added = triggerAddRow();
        if (!added) {
          errors.push('add_row_failed_' + idx);
          break;
        }
        rowIdx = ds.getRowCount() - 1;
      }

      try {
        ds.set_rowposition(rowIdx);
        if (colMap.name) ds.setColumn(rowIdx, colMap.name, it.name);
        if (colMap.spec && it.spec) ds.setColumn(rowIdx, colMap.spec, it.spec);
        if (colMap.qty) ds.setColumn(rowIdx, colMap.qty, it.qty);
        if (colMap.unit && it.unit) ds.setColumn(rowIdx, colMap.unit, resolveUnitCode(it.unit));
        if (colMap.unitPrice) ds.setColumn(rowIdx, colMap.unitPrice, it.unitPrice);
        if (colMap.amount) ds.setColumn(rowIdx, colMap.amount, it.amount);
        filledCount++;
      } catch (e) {
        errors.push(e.message || 'set_col_error');
      }
    }

    return {
      ok: filledCount > 0,
      filledCount,
      totalItems: items.length,
      colMap,
      rowCountAfter: ds.getRowCount(),
      errors,
    };
  })(${JSON.stringify(cleanItems)})`;

  // 반드시 순차 실행 후 첫 성공 프레임에서 즉시 반환 (main.do 복수 프레임 중복 입력 원천 차단!)
  let fallbackRes = null;
  for (const f of frames) {
    const r = await execInFrameWithTimeout(f, script, 3000);
    if (r && r.ok) return r;
    if (r && r.colMap) fallbackRes = r;
  }
  return fallbackRes || { ok: false, filledCount: 0, reason: 'no_result' };
}

function computePumuiDatePair(rawDateStr) {
  const digits = String(rawDateStr || '').replace(/[^\d]/g, '');
  if (digits.length < 8) return null;
  const y = parseInt(digits.slice(0, 4), 10);
  const m = parseInt(digits.slice(4, 6), 10);
  const d = parseInt(digits.slice(6, 8), 10);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;

  const pad2 = (n) => String(n).padStart(2, '0');
  const reqYmd = `${y}${pad2(m)}${pad2(d)}`;

  // +1개월 계산 (예: 1월 31일 + 1달 → 2월 28일/29일 안전 보정)
  const targetYear = m === 12 ? y + 1 : y;
  const targetMonth = m === 12 ? 1 : m + 1;
  const lastDayOfTargetMonth = new Date(targetYear, targetMonth, 0).getDate();
  const targetDay = Math.min(d, lastDayOfTargetMonth);
  const endYmd = `${targetYear}${pad2(targetMonth)}${pad2(targetDay)}`;

  return {
    reqYmd,
    endYmd,
    reqDash: `${y}-${pad2(m)}-${pad2(d)}`,
    endDash: `${targetYear}-${pad2(targetMonth)}-${pad2(targetDay)}`,
  };
}

/**
 * K-에듀파인 품의등록: '* 요구일자'(집행기한) 및 '* 완료요구일자'(+1개월) 넥사크로 Calendar 자동 입력
 */
async function fillPumuiDatesInView(webContents, dueDateStr) {
  const pair = computePumuiDatePair(dueDateStr);
  if (!pair || !webContents || webContents.isDestroyed()) {
    return { ok: false, filledReqDate: false, filledEndDate: false };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, filledReqDate: false, filledEndDate: false };

  const script = `((pair) => {
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 12) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const getLabelRects = (exactNames) => {
      const rects = [];
      try {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let tn;
        let c = 0;
        while ((tn = walker.nextNode()) && c < 12000) {
          c++;
          const tx = (tn.nodeValue || '').replace(/\\s+/g, '');
          if (exactNames.includes(tx)) {
            const pe = tn.parentElement;
            if (pe && isVis(pe)) rects.push(pe.getBoundingClientRect());
          }
        }
      } catch (e) { /* ignore */ }
      return rects;
    };

    const reqLbls = getLabelRects(['*요구일자', '요구일자', '요구일자*']);
    const endLbls = getLabelRects(['*완료요구일자', '완료요구일자', '완료요구일자*']);

    // 넥사크로 Calendar 컴포넌트 탐색 (깊이 24 + DOM ID 직접 해석 보강)
    const calendars = [];
    const visited = new Set();
    const walk = (obj, depth) => {
      if (!obj || depth > 24 || visited.has(obj) || typeof obj !== 'object') return;
      visited.add(obj);
      try {
        if (obj._type_name === 'Calendar' && typeof obj.set_value === 'function') {
          calendars.push(obj);
          return;
        }
        if (obj.components && typeof obj.components.length === 'number') {
          for (let i = 0; i < obj.components.length; i++) walk(obj.components[i], depth + 1);
        }
        if (obj.all && typeof obj.all.length === 'number') {
          for (let i = 0; i < Math.min(obj.all.length, 200); i++) walk(obj.all[i], depth + 1);
        }
        if (obj.form) walk(obj.form, depth + 1);
        if (obj.frames && typeof obj.frames.length === 'number') {
          for (let i = 0; i < obj.frames.length; i++) walk(obj.frames[i], depth + 1);
        }
        if (obj.tabpages && typeof obj.tabpages.length === 'number') {
          for (let i = 0; i < obj.tabpages.length; i++) walk(obj.tabpages[i], depth + 1);
        }
      } catch (e) { /* ignore */ }
    };
    try {
      const app = window.nexacro && typeof window.nexacro.getApplication === 'function'
        ? window.nexacro.getApplication()
        : (window.application || null);
      if (app) {
        walk(app.mainframe || app, 0);
        const domCals = document.querySelectorAll('div.Calendar[id^="mainframe."]');
        for (let i = 0; i < domCals.length; i++) {
          const parts = domCals[i].id.split(':')[0].split('.');
          let cur = app;
          for (let p = 0; p < parts.length && cur; p++) cur = cur[parts[p]];
          if (cur && typeof cur.set_value === 'function' && !visited.has(cur)) {
            visited.add(cur);
            calendars.push(cur);
          }
        }
      }
    } catch (e) { /* ignore */ }

    const pickCalNear = (lblRects) => {
      let best = null;
      let bestDist = 9999;
      for (let i = 0; i < calendars.length; i++) {
        const cal = calendars[i];
        if (cal.visible === false || cal.enable === false || cal.readonly === true) continue;
        const h = cal._control_element && cal._control_element.handle;
        if (!h || !isVis(h)) continue;
        const r = h.getBoundingClientRect();
        for (let j = 0; j < lblRects.length; j++) {
          const lr = lblRects[j];
          const dy = Math.abs((lr.top + lr.height / 2) - (r.top + r.height / 2));
          const dx = r.left - lr.right;
          if (dy <= 26 && dx >= -12 && dx <= 150 && dx < bestDist) {
            bestDist = dx;
            best = cal;
          }
        }
      }
      return best;
    };

    const setCalVal = (cal, ymd) => {
      if (!cal) return false;
      try {
        const prev = cal.value;
        cal.set_value(ymd);
        if (typeof cal.updateToDataset === 'function') cal.updateToDataset();
        if (cal.onchanged && typeof cal.onchanged._fireEvent === 'function') {
          try { cal.onchanged._fireEvent(cal, { pretext: prev, posttext: ymd, prevalue: prev, postvalue: ymd }); } catch (e) { /* ignore */ }
        }
        return true;
      } catch (e) {
        return false;
      }
    };

    const reqCal = pickCalNear(reqLbls);
    const endCal = pickCalNear(endLbls);
    const filledReqDate = setCalVal(reqCal, pair.reqYmd);
    const filledEndDate = setCalVal(endCal, pair.endYmd);

    return {
      ok: filledReqDate || filledEndDate,
      filledReqDate,
      filledEndDate,
      reqCalId: reqCal ? (reqCal.id || '') : '',
      endCalId: endCal ? (endCal.id || '') : '',
      pair,
    };
  })(${JSON.stringify(pair)})`;

  const results = await Promise.all(frames.map((f) => execInFrameWithTimeout(f, script, 1500)));
  const hit = results.find((r) => r && r.ok) || results.find(Boolean);
  return hit || { ok: false, filledReqDate: false, filledEndDate: false, pair };
}

/**
 * K-에듀파인 품의등록: [예산선택] 팝업을 자동으로 열고, 권한이 부여된 예산 목록 중
 * budgetCode(예: "교수학습활동지원 > 일반교과운영 > 교과수업재료비")와 일치하는 행을 자동 선택·적용
 */
async function autoSelectPumuiBudgetInView(webContents, budgetCode, options = {}) {
  const { isCancelled = () => false } = options;
  const rawCode = String(budgetCode || '').trim();
  if (!rawCode || !webContents || webContents.isDestroyed()) {
    return { ok: false, openedPopup: false, matched: false, reason: 'empty_budget_code' };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, openedPopup: false, matched: false, reason: 'no_frames' };

  // 1단계: 품의등록 화면의 [예산선택] 버튼 클릭
  const openBtnScript = `(() => {
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 12) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    // Nexacro Button 우선 탐색
    try {
      const app = window.nexacro && typeof window.nexacro.getApplication === 'function'
        ? window.nexacro.getApplication()
        : (window.application || null);
      if (app) {
        const visited = new Set();
        let foundBtn = null;
        const walk = (obj, depth) => {
          if (!obj || depth > 24 || visited.has(obj) || typeof obj !== 'object' || foundBtn) return;
          visited.add(obj);
          try {
            if (obj._type_name === 'Button' && obj.visible !== false && obj.enable !== false) {
              const t = String(obj.text || '').replace(/\\s+/g, '');
              if (t === '예산선택') {
                const h = obj._control_element && obj._control_element.handle;
                if (!h || isVis(h)) { foundBtn = obj; return; }
              }
            }
            if (obj.components && typeof obj.components.length === 'number') {
              for (let i = 0; i < obj.components.length; i++) walk(obj.components[i], depth + 1);
            }
            if (obj.all && typeof obj.all.length === 'number') {
              for (let i = 0; i < Math.min(obj.all.length, 200); i++) walk(obj.all[i], depth + 1);
            }
            if (obj.form) walk(obj.form, depth + 1);
            if (obj.frames && typeof obj.frames.length === 'number') {
              for (let i = 0; i < obj.frames.length; i++) walk(obj.frames[i], depth + 1);
            }
            if (obj.tabpages && typeof obj.tabpages.length === 'number') {
              for (let i = 0; i < obj.tabpages.length; i++) walk(obj.tabpages[i], depth + 1);
            }
          } catch (e) { /* ignore */ }
        };
        walk(app.mainframe || app, 0);
        if (foundBtn && typeof foundBtn.click === 'function') {
          foundBtn.click();
          return { clicked: true, via: 'nexa-btn', id: foundBtn.id || '' };
        }
      }
    } catch (e) { /* ignore */ }

    // DOM 버튼 보조 탐색
    const els = document.querySelectorAll('div.Button, button, .nexacontentsbox');
    for (let i = 0; i < Math.min(els.length, 3000); i++) {
      const el = els[i];
      if ((el.textContent || '').replace(/\\s+/g, '') !== '예산선택') continue;
      if (!isVis(el)) continue;
      const tgt = el.closest('div.Button, button') || el;
      const r = tgt.getBoundingClientRect();
      const common = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
      tgt.dispatchEvent(new MouseEvent('mousedown', common));
      tgt.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
      tgt.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
      return { clicked: true, via: 'dom-btn' };
    }
    return { clicked: false };
  })()`;

  // 순차 실행으로 첫 성공 프레임에서 1회만 [예산선택] 클릭 (중복 팝업 방지)
  let clicked = false;
  for (const f of frames) {
    const r = await execInFrameWithTimeout(f, openBtnScript, 1500);
    if (r && r.clicked) {
      clicked = true;
      break;
    }
  }
  if (!clicked) {
    return { ok: false, openedPopup: false, matched: false, reason: 'budget_btn_not_found' };
  }

  // 2단계: [예산선택] 팝업 로딩 대기 + 권한 예산 목록에서 budgetCode 매칭 행 선택·적용
  const selectPopupScript = `((rawBudgetCode) => {
    const norm = (s) => String(s || '').replace(/[\\s·•ㆍ\\-_()/\\[\\]]+/g, '').toLowerCase();
    const parts = String(rawBudgetCode || '')
      .split(/[>|\\/]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);
    const normParts = parts.map(norm).filter(Boolean);
    if (normParts.length === 0) return { popupFound: false, reason: 'no_keywords' };
    const leafKw = normParts[normParts.length - 1];

    const app = window.nexacro && typeof window.nexacro.getApplication === 'function'
      ? window.nexacro.getApplication()
      : (window.application || null);
    if (!app) return { popupFound: false, reason: 'no_nexacro' };

    // 넥사크로 17 공식 API: nexacro.getPopupFrames()만 우선 사용 (WorkFrame MDI ChildFrame 오인 차단!)
    const popups = [];
    const popSeen = new Set();
    const pushPop = (p) => {
      if (p && p.form && !popSeen.has(p)) {
        popSeen.add(p);
        popups.push(p);
      }
    };
    try {
      if (window.nexacro && typeof window.nexacro.getPopupFrames === 'function') {
        const pf1 = window.nexacro.getPopupFrames(app.mainframe);
        if (pf1 && typeof pf1.length === 'number') {
          for (let i = 0; i < pf1.length; i++) pushPop(pf1[i]);
        }
        const pf2 = window.nexacro.getPopupFrames();
        if (pf2 && typeof pf2.length === 'number') {
          for (let i = 0; i < pf2.length; i++) pushPop(pf2[i]);
        }
      }
    } catch (e) { /* ignore */ }
    if (popups.length === 0) {
      try {
        const pf = app.popupframes;
        if (pf && typeof pf.length === 'number') {
          for (let i = 0; i < pf.length; i++) pushPop(pf[i]);
        }
      } catch (e) { /* ignore */ }
    }
    if (popups.length === 0) {
      try {
        const domPops = document.querySelectorAll('div.ChildFrame[id^="mainframe."]');
        for (let i = 0; i < domPops.length; i++) {
          const el = domPops[i];
          if (/WorkFrame|SubHFrameSet|MainVFrameSet/.test(el.id || '')) continue;
          const st = window.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (st.display === 'none' || st.visibility === 'hidden' || r.width < 250 || r.height < 180) continue;
          const pParts = el.id.split(':')[0].split('.');
          let cur = app;
          for (let k = 0; k < pParts.length && cur; k++) cur = cur[pParts[k]];
          if (cur && cur.form && cur !== app.mainframe) pushPop(cur);
        }
      } catch (e) { /* ignore */ }
    }

    if (popups.length === 0) return { popupFound: false, loading: true };

    const activePop = popups[popups.length - 1];
    const grids = [];
    const buttons = [];
    const visited = new Set();
    const walk = (obj, depth) => {
      if (!obj || depth > 18 || visited.has(obj) || typeof obj !== 'object') return;
      visited.add(obj);
      try {
        if (typeof obj.getCellCount === 'function' && typeof obj.getCellProperty === 'function' && typeof obj.getBindDataset === 'function') {
          grids.push(obj);
          return;
        }
        if (obj._type_name === 'Button' && obj.visible !== false && obj.enable !== false) {
          buttons.push(obj);
        }
        if (obj.components && typeof obj.components.length === 'number') {
          for (let i = 0; i < obj.components.length; i++) walk(obj.components[i], depth + 1);
        }
        if (obj.all && typeof obj.all.length === 'number') {
          for (let i = 0; i < Math.min(obj.all.length, 200); i++) walk(obj.all[i], depth + 1);
        }
        if (obj.form) walk(obj.form, depth + 1);
        if (obj.tabpages && typeof obj.tabpages.length === 'number') {
          for (let i = 0; i < obj.tabpages.length; i++) walk(obj.tabpages[i], depth + 1);
        }
      } catch (e) { /* ignore */ }
    };
    walk(activePop.form, 0);

    // 팝업 내 예산 목록 Grid 찾기 (산출내역/세부사업/예산잔액 헤더가 있고 데이터가 로드된 그리드 우선)
    let budgetGrid = null;
    let budgetDs = null;
    let chkColId = '';
    for (let i = 0; i < grids.length; i++) {
      const g = grids[i];
      if (g.visible === false) continue;
      let ds = null;
      try { ds = g.getBindDataset(); } catch (e) { continue; }
      if (!ds || typeof ds.getRowCount !== 'function' || ds.getRowCount() <= 0) continue;

      let hJoin = '';
      try {
        const hCnt = g.getCellCount('head') || 0;
        const hs = [];
        for (let c = 0; c < hCnt; c++) hs.push(String(g.getCellProperty('head', c, 'text') || '').replace(/\\s+/g, ''));
        hJoin = hs.join('|');
      } catch (e) { /* ignore */ }
      if (hJoin && !/산출내역|세부사업|원가통계비목|예산잔액/.test(hJoin)) continue;

      budgetGrid = g;
      budgetDs = ds;
      // 체크박스 컬럼 탐색 (헤더 '선택' 또는 checkboxcontrol / bind 컬럼명)
      try {
        const bCnt = g.getCellCount('body') || 0;
        const hCnt = g.getCellCount('head') || 0;
        for (let c = 0; c < bCnt; c++) {
          const hTxt = c < hCnt ? String(g.getCellProperty('head', c, 'text') || '').replace(/\\s+/g, '') : '';
          const dt = String(g.getCellProperty('body', c, 'displaytype') || '').toLowerCase();
          const ed = String(g.getCellProperty('body', c, 'edittype') || '').toLowerCase();
          const tx = String(g.getCellProperty('body', c, 'text') || '');
          const m = tx.match(/^bind:(.+)$/i);
          if (m && (hTxt === '선택' || dt.includes('checkbox') || ed.includes('checkbox') || /chk|check|sel/i.test(m[1]))) {
            chkColId = m[1].trim();
            break;
          }
        }
      } catch (e) { /* ignore */ }
      break;
    }

    if (!budgetDs) {
      return { popupFound: true, rowCount: 0, loading: true, gridCount: grids.length };
    }

    const rowCount = budgetDs.getRowCount();
    const colCount = typeof budgetDs.getColCount === 'function' ? budgetDs.getColCount() : 0;
    const colIds = [];
    for (let c = 0; c < colCount; c++) {
      try { colIds.push(budgetDs.getColID(c)); } catch (e) { /* ignore */ }
    }

    let bestRow = -1;
    let bestScore = 0;
    let bestRowSummary = '';

    for (let r = 0; r < rowCount; r++) {
      // 소계/총계 요약행(RowLevel > 0) 제외
      try {
        if (typeof budgetDs.getRowLevel === 'function' && budgetDs.getRowLevel(r) > 0) continue;
      } catch (e) { /* ignore */ }

      const vals = [];
      let balance = 0;
      for (let c = 0; c < colIds.length; c++) {
        const cid = colIds[c];
        const v = budgetDs.getColumn(r, cid);
        if (v !== null && v !== undefined && String(v).trim()) {
          const sv = String(v).trim();
          vals.push(sv);
          if (/blce|jan|rmnd|amt|잔액/i.test(cid)) {
            const num = Number(sv.replace(/[^0-9.-]/g, ''));
            if (!Number.isNaN(num) && num > balance) balance = num;
          }
        }
      }
      if (vals.some((v) => v === '소계' || v === '총계' || v === '합계')) continue;
      const rowJoined = norm(vals.join(' '));
      let score = 0;
      if (rowJoined.includes(leafKw)) score += 120;
      for (let k = 0; k < normParts.length - 1; k++) {
        if (rowJoined.includes(normParts[k])) score += 45;
      }
      if (score > 0 && balance > 0) score += 15;
      if (score > bestScore) {
        bestScore = score;
        bestRow = r;
        bestRowSummary = vals.slice(0, 6).join(' / ').slice(0, 100);
      }
    }

    // 말단 예산과목(예: 교과수업재료비) 또는 상위 2개 이상 일치하지 않으면 오선택 방지를 위해 사용자에게 맡김
    if (bestRow < 0 || bestScore < 90) {
      return { popupFound: true, rowCount, matched: false, bestScore, keywords: parts };
    }

    // 일치 행 선택 + 체크박스 체크
    try { budgetDs.set_rowposition(bestRow); } catch (e) { /* ignore */ }
    if (chkColId) {
      try { budgetDs.setColumn(bestRow, chkColId, '1'); } catch (e) {
        try { budgetDs.setColumn(bestRow, chkColId, 1); } catch (e2) { /* ignore */ }
      }
    }

    // 팝업의 [적용] / [선택] / [확인] 버튼 클릭
    let confirmBtn = null;
    const priority = ['적용', '선택', '확인', '추가'];
    for (let p = 0; p < priority.length && !confirmBtn; p++) {
      for (let i = 0; i < buttons.length; i++) {
        const t = String(buttons[i].text || '').replace(/\\s+/g, '');
        if (t === priority[p]) { confirmBtn = buttons[i]; break; }
      }
    }

    let applied = false;
    if (confirmBtn && typeof confirmBtn.click === 'function') {
      try {
        confirmBtn.click();
        applied = true;
      } catch (e) { /* ignore */ }
    }

    return {
      popupFound: true,
      rowCount,
      matched: true,
      applied,
      bestRow,
      bestScore,
      bestRowSummary,
      confirmBtnText: confirmBtn ? confirmBtn.text : '',
    };
  })(${JSON.stringify(rawCode)})`;

  const startMs = Date.now();
  let lastPopupState = null;

  // 예산선택 팝업 서버 조회에 3~6초가 걸릴 수 있으므로 최대 9.5초 대기 (데이터가 뜨는 즉시 매칭·확인 클릭!)
  while (Date.now() - startMs < 9500) {
    if (isCancelled()) return { ok: false, openedPopup: true, matched: false, cancelled: true };
    await sleep(320);
    const liveFrames = getFramesSafely(webContents);
    let popHit = null;
    for (const f of liveFrames) {
      const r = await execInFrameWithTimeout(f, selectPopupScript, 1500);
      if (r && r.popupFound) {
        popHit = r;
        break;
      }
    }
    if (!popHit) continue;
    lastPopupState = popHit;

    if (popHit.matched) {
      await sleep(550);
      return { ok: Boolean(popHit.applied), openedPopup: true, ...popHit };
    }
    // 팝업에 데이터 행이 로드되었으나 일치하는 예산 과목이 없으면 즉시 종료 (팝업은 열어둠!)
    if (popHit.rowCount > 0 && !popHit.loading) {
      return { ok: false, openedPopup: true, ...popHit };
    }
  }

  return { ok: false, openedPopup: true, matched: false, lastPopupState };
}

module.exports = {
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
  computePumuiDatePair,
  showNavCurtain,
  hideNavCurtain,
};
