/**
 * 4세대 나이스(eXBuilder6: cpr.core.Platform / .cl-grid 가상 스크롤 / .cl-textarea / 표준 table)
 * 전체 학급 명렬 자동 추출 & 번호·성명 검증 기반 안전 자동 입력 엔진
 */

const { parseStudentIdParts, formatStudentNo } = require('../data/neisAutoDefaults');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getFramesSafely(webContents) {
  try {
    if (!webContents || webContents.isDestroyed() || !webContents.mainFrame) return [];
    const frames = webContents.mainFrame.framesInSubtree || [webContents.mainFrame];
    return frames.filter((f) => {
      try { return Boolean(f && !f.isDestroyed()); } catch { return false; }
    });
  } catch {
    return [];
  }
}

function execInFrame(frame, script, timeoutMs = 4000) {
  let timer = null;
  const tp = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const ep = frame.executeJavaScript(script, true).then((r) => r).catch(() => null);
  return Promise.race([ep, tp]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function sendTrustedClick(webContents, x, y) {
  if (!webContents || webContents.isDestroyed()) return false;
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0) return false;
  try {
    webContents.focus();
    webContents.sendInputEvent({ type: 'mouseMove', x: ix, y: iy });
    await sleep(8);
    webContents.sendInputEvent({ type: 'mouseDown', x: ix, y: iy, button: 'left', clickCount: 1 });
    await sleep(12);
    webContents.sendInputEvent({ type: 'mouseUp', x: ix, y: iy, button: 'left', clickCount: 1 });
    return true;
  } catch {
    return false;
  }
}

/**
 * 현재 열려 있는 4세대 나이스 화면에서 전체 학생 명렬(번호, 성명, 기존 입력 내용) 자동 추출
 * - 1순위: eXBuilder6(cpr) 내부 Grid/DataSet 직접 조회 (가상 스크롤과 무관하게 전체 학생 즉시 추출)
 * - 2순위: .cl-grid 가상 스크롤 자동 순회 수집 (화면에 4~5명만 렌더링돼도 끝까지 스크롤하며 전원 수집)
 * - 3순위: 표준 HTML <table> / [role="grid"]
 */
async function readNeisRosterFromView(webContents, options = {}) {
  const {
    mode = '',
    subArea = '',
    columnHints = [],
    fastCprOnly = false,
  } = options || {};
  const isNugaMode = mode === 'creativeNuga' || mode === 'behaviorNuga';
  const isClubMode = (mode === 'creative' || mode === 'creativeNuga') && subArea === 'club';

  if (!webContents || webContents.isDestroyed()) {
    return { ok: false, error: '열려 있는 나이스 탭이 없습니다. 먼저 나이스 해당 메뉴로 이동해 주세요.', students: [] };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, error: '나이스 화면 프레임을 찾지 못했습니다.', students: [] };

  const script = `(async (cfg) => {
    const isNugaMode = Boolean(cfg && cfg.isNugaMode);
    const isClubMode = Boolean(cfg && cfg.isClubMode);
    const isAttendanceMode = (cfg && cfg.mode) === 'attendance';
    const hintRe = cfg && Array.isArray(cfg.columnHints) && cfg.columnHints.length > 0
      ? new RegExp(cfg.columnHints.join('|'), 'i')
      : /세부능력|특기사항|행동특성|종합의견|활동내용|누가기록|내용|비고/;
    const isSummaryOnlyHeader = (h) => /종합의견|특기사항|세부능력/.test(h) && !/누가/.test(h);
    const isSummaryOnlyColName = (c) => /spabl|spcl|setuk|genrl.*opnn|cmpr.*opnn|opnnCn|speclActSpabl/i.test(c) && !/nuga|acmlt|rcrd|obsrv/i.test(c);
    const isNugaTextColName = (c) => /nuga(?!sum|cnt|count)|acmlt.*cn|obsrv.*cn|rcrd.*cn|rcord.*cn|bhvr.*nuga|act.*rcrd|nuga.*cn/i.test(c);
    const isNugaOnlyHeader = (h) => /누가|관찰내용|기록내용/.test(h) && !/합계|건수|횟수/.test(h);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 12) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const clean = (s) => String(s ?? '').replace(/\\s+/g, ' ').trim();
    const cleanKeepLines = (s) => String(s ?? '').replace(/\\r\\n/g, '\\n').trim();
    const isKoreanName = (s) => {
      const t = clean(s);
      return /^[가-힣]{2,5}$/.test(t)
        && !/^(?:번호|성명|이름|합계|소계|전체|선택|남|여|재학|전출|유예|면제|개근|결석|지각|조퇴|결과|학년|반|과목|학기|입력|저장|조회|삭제|수정|추가|확인|취소|상태|구분|비고|담임|교사)$/.test(t);
    };

    const normGrade = (raw) => {
      const s = clean(raw).replace(/학년$/g, '').trim();
      const m = s.match(/^0*([1-9])$/);
      return m ? m[1] : '';
    };
    const normClass = (raw) => {
      const s = clean(raw).replace(/(?:반|학급)$/g, '').trim();
      if (!s) return '';
      if (/^\\d+$/.test(s)) {
        const n = parseInt(s, 10);
        return n >= 1 && n <= 99 ? String(n) : '';
      }
      return s.length <= 4 ? s : '';
    };
    const normNo = (raw) => {
      const s = clean(raw).replace(/번$/g, '').trim();
      const m = s.match(/^0*(\\d{1,3})$/);
      return m ? String(parseInt(m[1], 10)) : s.replace(/[^0-9]/g, '');
    };
    const parseIdParts = (rawNo, rawGrade, rawClassNo) => {
      let grade = normGrade(rawGrade);
      let classNo = normClass(rawClassNo);
      let parsedFromCombined = false;
      if (!grade && rawClassNo) {
        const gc = clean(rawClassNo);
        const mGcKo = gc.match(/^(\\d{1,2})\\s*학년\\s*([0-9가-힣A-Za-z]{1,4})\\s*반?$/);
        const mGcDash = gc.match(/^([1-9])\\s*[-/.·]\\s*(\\d{1,2})$/);
        if (mGcKo) { grade = normGrade(mGcKo[1]); classNo = normClass(mGcKo[2]); parsedFromCombined = true; }
        else if (mGcDash) { grade = normGrade(mGcDash[1]); classNo = normClass(mGcDash[2]); parsedFromCombined = true; }
      }
      let no = '';
      const ns = clean(rawNo);
      if (ns) {
        const mKo = ns.match(/^(\\d{1,2})\\s*학년\\s*([0-9가-힣A-Za-z]{1,4})\\s*반\\s*(\\d{1,3})\\s*번?$/);
        const mDash = ns.match(/^([1-9])\\s*[-/.·]\\s*([0-9가-힣A-Za-z]{1,4})\\s*[-/.·\\s]\\s*(\\d{1,3})\\s*번?$/);
        const mClsNo = ns.match(/^([0-9가-힣A-Za-z]{1,4})\\s*반\\s*(\\d{1,3})\\s*번?$/);
        const m5 = (!grade && !classNo) ? ns.match(/^([1-6])(\\d{2})(\\d{2})$/) : null;
        const m4 = (!grade && !classNo) ? ns.match(/^([1-6])([1-9])(\\d{2})$/) : null;
        if (mKo) {
          if (!grade) grade = normGrade(mKo[1]);
          if (!classNo) classNo = normClass(mKo[2]);
          no = normNo(mKo[3]);
          parsedFromCombined = true;
        } else if (mDash) {
          if (!grade) grade = normGrade(mDash[1]);
          if (!classNo) classNo = normClass(mDash[2]);
          no = normNo(mDash[3]);
          parsedFromCombined = true;
        } else if (mClsNo) {
          if (!classNo) classNo = normClass(mClsNo[1]);
          no = normNo(mClsNo[2]);
          parsedFromCombined = true;
        } else if (m5 && parseInt(m5[2], 10) >= 1 && parseInt(m5[2], 10) <= 30 && parseInt(m5[3], 10) >= 1 && parseInt(m5[3], 10) <= 60) {
          grade = m5[1];
          classNo = String(parseInt(m5[2], 10));
          no = String(parseInt(m5[3], 10));
          parsedFromCombined = true;
        } else if (m4 && parseInt(m4[3], 10) >= 1 && parseInt(m4[3], 10) <= 60) {
          grade = m4[1];
          classNo = m4[2];
          no = String(parseInt(m4[3], 10));
          parsedFromCombined = true;
        } else {
          no = normNo(ns);
        }
      }
      return { grade, classNo, no, parsedFromCombined };
    };

    const sortStudents = (arr) => arr.slice().sort((a, b) => {
      const cmpPart = (va, vb) => {
        const sa = String(va || '').trim();
        const sb = String(vb || '').trim();
        if (!sa && !sb) return 0;
        if (!sa) return 1;
        if (!sb) return -1;
        const na = parseInt(sa.replace(/[^0-9]/g, ''), 10);
        const nb = parseInt(sb.replace(/[^0-9]/g, ''), 10);
        if (!Number.isNaN(na) && !Number.isNaN(nb) && na !== nb) return na - nb;
        return sa.localeCompare(sb, 'ko');
      };
      const gd = cmpPart(a.grade, b.grade);
      if (gd !== 0) return gd;
      const cd = cmpPart(a.classNo, b.classNo);
      if (cd !== 0) return cd;
      return cmpPart(a.no, b.no);
    });

    // ==================== 1순위: eXBuilder6 (cpr) 내부 Grid / DataSet 직접 추출 ====================
    const tryReadCpr = () => {
      try {
        const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
        if (!plat || typeof plat.getAllRunningAppInstances !== 'function') return null;
        const apps = plat.getAllRunningAppInstances() || [];
        let best = null;

        const isCtrlActuallyVisible = (ctrl, appInst) => {
          try {
            let cur = ctrl;
            let curApp = appInst || (typeof ctrl.getAppInstance === 'function' ? ctrl.getAppInstance() : null);
            let guard = 0;
            while (cur && guard++ < 40) {
              if (cur.visible === false) return false;
              const parent = typeof cur.getParent === 'function' ? cur.getParent() : null;
              if (parent && (parent.type === 'tabfolder' || parent.type === 'mdifolder') && typeof parent.getSelectedTabItem === 'function') {
                const selItem = parent.getSelectedTabItem();
                if (selItem && selItem.content && selItem.content !== cur) return false;
              }
              if (!parent && curApp && typeof curApp.getHost === 'function') {
                const host = curApp.getHost();
                if (host && host !== cur) {
                  cur = host;
                  curApp = typeof host.getAppInstance === 'function' ? host.getAppInstance() : null;
                  continue;
                }
              }
              cur = parent;
            }
            if (typeof ctrl.getActualRect === 'function') {
              const r = ctrl.getActualRect();
              if (r && (r.width <= 0 || r.height <= 0)) return false;
            }
            const domEl = (typeof ctrl.getElement === 'function' ? ctrl.getElement() : null)
              || (ctrl.id ? document.getElementById(ctrl.id) : null);
            if (domEl && domEl.getBoundingClientRect) {
              const dr = domEl.getBoundingClientRect();
              if (dr.width <= 10 || dr.height <= 10) return false;
            }
          } catch {}
          return true;
        };

        const isMetaOrNonTextCol = (c) => isAttendanceMode
          ? /brdt|birth|otptFlnm|sameFlnm|dddepNm|ordGrd|clsNm|schorFlctn|extrlInst|shlNm|ymd|dte|date|atteScCd|atteComptHr|atteAbeHr|cnt$|ddCnt|dayCnt|hr$/i.test(c)
          : /brdt|birth|otptFlnm|sameFlnm|dddepNm|ordGrd|clsNm|schorFlctn|extrlInst|atte|atnd|abe|absent|shlNm|ymd|dte|date/i.test(c);
        const isHtmlOrStatusText = (v) => /<\\/?font\\b|<br\\s*\\/?>|^결시\\s*:|^(?:질병|인정|미인정|기타)(?:결석|지각|조퇴|결과)$/.test(clean(v));

        const allGridDebug = [];

        const scoreGridExtract = (ctrl, appInst) => {
          try {
            if (!ctrl || !isCtrlActuallyVisible(ctrl, appInst)) return null;
            const ds = ctrl.dataSet || (typeof ctrl.getDataSet === 'function' ? ctrl.getDataSet() : null);
            if (!ds || typeof ds.getRowCount !== 'function') return null;
            const rowCount = ds.getRowCount();
            if (rowCount <= 0 || rowCount > 500) return null;

            // 그리드가 화면에 실제 보이는지 확인
            let visBoost = 0;
            try {
              const rect = typeof ctrl.getActualRect === 'function' ? ctrl.getActualRect() : null;
              if (rect && rect.width > 120 && rect.height > 60) visBoost = 1000;
            } catch {}

            // 헤더 텍스트 ↔ 바인딩 컬럼명 + 셀 컨트롤 타입(textarea/inputbox 편집 가능 여부!) 매핑 수집
            const colMeta = [];
            try {
              const hdrCount = ctrl.header
                ? (typeof ctrl.header.getCellCount === 'function' ? ctrl.header.getCellCount() : (Number(ctrl.header.cellCount) || 0))
                : 0;
              const detCount = ctrl.detail
                ? (typeof ctrl.detail.getCellCount === 'function' ? ctrl.detail.getCellCount() : (Number(ctrl.detail.cellCount) || 0))
                : 0;
              const hdrByColIdx = new Map();
              for (let hi = 0; hi < hdrCount; hi++) {
                const hc = ctrl.header.getColumn(hi);
                if (!hc) continue;
                const cSpan = typeof hc.colSpan === 'number' ? hc.colSpan : 1;
                if (cSpan > 1) continue;
                const cIdx = typeof hc.colIndex === 'number' ? hc.colIndex : hi;
                const rIdx = typeof hc.rowIndex === 'number' ? hc.rowIndex : 0;
                const txt = clean(hc.text || '');
                if (!txt) continue;
                const prev = hdrByColIdx.get(cIdx);
                if (!prev || rIdx >= prev.rowIndex) {
                  hdrByColIdx.set(cIdx, { rowIndex: rIdx, text: txt });
                }
              }
              for (let di = 0; di < detCount; di++) {
                const dc = ctrl.detail.getColumn(di);
                if (!dc || !dc.columnName) continue;
                const cIdx = typeof dc.colIndex === 'number' ? dc.colIndex : di;
                const hObj = hdrByColIdx.get(cIdx);
                const cellCtrl = dc.control || null;
                const ctrlType = cellCtrl ? String(cellCtrl.type || '').toLowerCase() : '';
                const isEditable = Boolean(cellCtrl && !cellCtrl.readOnly && cellCtrl.enabled !== false && (ctrlType === 'textarea' || ctrlType === 'inputbox'));
                colMeta.push({
                  colName: String(dc.columnName),
                  header: hObj ? hObj.text : '',
                  ctrlType,
                  isEditable,
                  cellIndex: di,
                });
              }
            } catch {}

            // 데이터셋 컬럼 목록 보강
            let dsCols = [];
            try {
              if (typeof ds.getColumnNames === 'function') dsCols = ds.getColumnNames() || [];
            } catch {}

            const firstRow = typeof ds.getRowData === 'function' ? (ds.getRowData(0) || {}) : {};
            if (dsCols.length === 0) dsCols = Object.keys(firstRow);
            allGridDebug.push({ rowCount, cols: dsCols.slice(0, 28) });

            // 누가기록 모드에서는 [출결관리] 탭 그리드(atteScCd/atteComptHr만 있고 누가기록 컬럼이 없는 그리드)를 건너뜀
            const isAttendanceGrid = dsCols.some((c) => /atteScCd|atteComptHr|atteAbeHr/i.test(c))
              && !dsCols.some((c) => /nuga|acmlt|rcrd|obsrv|actCn|actNm|atrtCn/i.test(c));
            if (isNugaMode && isAttendanceGrid) return null;

            const sampleN = Math.min(rowCount, 20);
            const isNumericOrCodeCol = (colName) => {
              let nonEmpty = 0;
              let numOrCode = 0;
              for (let r = 0; r < sampleN; r++) {
                const v = clean((ds.getRowData(r) || {})[colName]);
                if (!v) continue;
                nonEmpty++;
                if (/^\\d{1,6}$/.test(v) || /^[A-Za-z0-9_-]{1,10}$/.test(v)) numOrCode++;
              }
              return nonEmpty > 0 && (numOrCode / nonEmpty) >= 0.6;
            };

            const colTextStats = (colName) => {
              let maxL = 0;
              let sumL = 0;
              let hangulRows = 0;
              let htmlRows = 0;
              const uniq = new Set();
              for (let r = 0; r < sampleN; r++) {
                const v = cleanKeepLines((ds.getRowData(r) || {})[colName]);
                if (!v) continue;
                if (isHtmlOrStatusText(v)) {
                  htmlRows++;
                  continue;
                }
                uniq.add(v);
                if (/[가-힣]/.test(v)) {
                  hangulRows++;
                  sumL += v.length;
                  if (v.length > maxL) maxL = v.length;
                }
              }
              return { maxL, avgL: hangulRows ? (sumL / hangulRows) : 0, hangulRows, htmlRows, uniqCount: uniq.size };
            };

            // 성명·학년·반·번호·본문 컬럼 찾기
            let nameCol = '';
            let gradeCol = '';
            let gradeCellIdx = -1;
            let classCol = '';
            let classCellIdx = -1;
            let gradeClassCol = '';
            let gradeClassCellIdx = -1;
            let noCol = '';
            let noCellIdx = -1;
            let textCol = '';
            let gradeClassFromHeader = false;

            for (const m of colMeta) {
              const h = clean(m.header);
              if (!nameCol && /성명|이름|학생명/.test(h)) nameCol = m.colName;
              if (!gradeCol && /^(?:학생)?학년$/.test(h)) {
                gradeCol = m.colName;
                gradeCellIdx = typeof m.cellIndex === 'number' ? m.cellIndex : -1;
                gradeClassFromHeader = true;
              }
              if (!classCol && /^(?:반|학급|반명|학급명|소속반)$/.test(h)) {
                classCol = m.colName;
                classCellIdx = typeof m.cellIndex === 'number' ? m.cellIndex : -1;
                gradeClassFromHeader = true;
              }
              if (!gradeClassCol && /^학년[/·\\s-]*반$/.test(h)) {
                gradeClassCol = m.colName;
                gradeClassCellIdx = typeof m.cellIndex === 'number' ? m.cellIndex : -1;
                gradeClassFromHeader = true;
              }
              if (!noCol && /^(?:번호|번|출석번호|학번|학생번호)$|학년[/·\\s-]*반[/·\\s-]*번호/.test(h)) {
                noCol = m.colName;
                noCellIdx = typeof m.cellIndex === 'number' ? m.cellIndex : -1;
              }
            }

            if (!nameCol) {
              nameCol = dsCols.find((c) => /stuFlnm|flnm|stuNm|stdntNm|korNm|kname/i.test(c)) || '';
            }
            if (!nameCol) {
              for (const c of dsCols) {
                let hits = 0;
                for (let r = 0; r < sampleN; r++) {
                  const row = ds.getRowData(r) || {};
                  if (isKoreanName(row[c])) hits++;
                }
                if (hits >= Math.max(2, Math.ceil(sampleN * 0.6))) {
                  nameCol = c;
                  break;
                }
              }
            }
            if (!nameCol) return null;

            // 학년·반 DataSet 컬럼명 폴백 (헤더에 없더라도 동아리/혼합반에서 정확히 추출)
            if (!gradeCol && !gradeClassCol) {
              const candGrades = dsCols.filter((c) => c !== nameCol && c !== noCol && /(?:ordGrd|stuGrd|schlGrd|curGrd|grdNm|grdCd|shyr|^grd$|grade)/i.test(c) && !/ayr|schyr|year|acYr/i.test(c));
              for (const c of candGrades) {
                let valid = 0;
                let nonEmpty = 0;
                for (let r = 0; r < sampleN; r++) {
                  const v = clean((ds.getRowData(r) || {})[c]);
                  if (!v) continue;
                  nonEmpty++;
                  if (normGrade(v)) valid++;
                }
                if (nonEmpty > 0 && valid >= Math.ceil(nonEmpty * 0.7)) {
                  gradeCol = c;
                  break;
                }
              }
            }
            if (!classCol && !gradeClassCol) {
              const candClasses = dsCols.filter((c) => c !== nameCol && c !== noCol && c !== gradeCol && !/dddepNm/i.test(c) && /(?:clsNm|clsCd|classNm|classNo|banNm|clrmNm|clrmCd|^ban$|^cls$)/i.test(c));
              for (const c of candClasses) {
                let valid = 0;
                let nonEmpty = 0;
                for (let r = 0; r < sampleN; r++) {
                  const v = clean((ds.getRowData(r) || {})[c]);
                  if (!v) continue;
                  nonEmpty++;
                  if (normClass(v)) valid++;
                }
                if (nonEmpty > 0 && valid >= Math.ceil(nonEmpty * 0.7)) {
                  classCol = c;
                  break;
                }
              }
            }

            const isIdCol = (c) => c === nameCol || c === noCol || c === gradeCol || c === classCol || c === gradeClassCol;

            if (!noCol) {
              noCol = dsCols.find((c) => !isIdCol(c) && /atndNo|atndncNo|stuNo|stdntNo|stdntNum|schlNo/i.test(c))
                || dsCols.find((c) => !isIdCol(c) && /clsNo|sn$|ordr/i.test(c))
                || '';
            }
            if (!noCol) {
              for (const c of dsCols) {
                if (isIdCol(c)) continue;
                let hits = 0;
                for (let r = 0; r < Math.min(rowCount, 10); r++) {
                  const v = clean((ds.getRowData(r) || {})[c]);
                  if (/^\\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 60) hits++;
                }
                if (hits >= Math.max(2, Math.ceil(Math.min(rowCount, 10) * 0.7))) {
                  noCol = c;
                  break;
                }
              }
            }

            // 본문 열(textCol) 및 일자 열(dateCol) 탐색: 숫자/코드 열은 절대 제외!
            let dateCol = '';
            for (const m of colMeta) {
              if (!dateCol && /일자|날짜|활동일|관찰일/.test(m.header)) dateCol = m.colName;
            }
            if (!dateCol) {
              dateCol = dsCols.find((c) => /actYmd|obsrvYmd|rcrdYmd|nugaYmd|allTiYmd|ymd$/i.test(c) && !/brdt|birth/i.test(c)) || '';
            }

            let skippedSummaryInNuga = false;
            let actTitleCol = '';
            if (isNugaMode) {
              // 누가기록 활동명(제목) 열 별도 탐색
              actTitleCol = dsCols.find((c) => !isIdCol(c) && !isMetaOrNonTextCol(c) && /actNm|actTtl|actTitle|actPrgmNm|prgmNm|clbNm|ttl|title/i.test(c)) || '';

              // 0순위: 그리드 셀 컨트롤이 편집 가능한 textarea/inputbox인 컬럼 최우선 선택!
              const editableTa = colMeta.find((m) => m.ctrlType === 'textarea' && !isIdCol(m.colName) && !isMetaOrNonTextCol(m.colName) && !isSummaryOnlyColName(m.colName));
              if (editableTa) textCol = editableTa.colName;

              // 누가기록 모드: 종합의견/특기사항(speclActSpablMteCn 등) 및 생년월일/결시 HTML은 절대 본문으로 읽지 않음!
              if (!textCol) {
                for (const m of colMeta) {
                  if (isIdCol(m.colName) || isNumericOrCodeCol(m.colName) || isMetaOrNonTextCol(m.colName)) continue;
                  if (isSummaryOnlyHeader(m.header) || isSummaryOnlyColName(m.colName)) {
                    skippedSummaryInNuga = true;
                    continue;
                  }
                  if (isNugaOnlyHeader(m.header) || /활동내용/.test(m.header)) {
                    textCol = m.colName;
                    break;
                  }
                }
              }
              if (!textCol) {
                textCol = dsCols.find((c) => !isIdCol(c) && !isNumericOrCodeCol(c) && !isMetaOrNonTextCol(c) && isNugaTextColName(c)) || '';
              }
              if (!textCol) {
                textCol = dsCols.find((c) => !isIdCol(c) && c !== actTitleCol && !isNumericOrCodeCol(c) && !isMetaOrNonTextCol(c) && !isSummaryOnlyColName(c) && /act.*cn|rcrd.*cn|atrt.*cn|bhvr.*cn|spcl.*rcrd|cn$|cntn/i.test(c) && colTextStats(c).htmlRows === 0) || '';
              }
              if (!textCol) {
                // 요약/특기사항/생년월일/결시HTML 열이 아닌 별도의 한글 서술 열만 허용
                let bestNugaCol = '';
                let bestNugaScore = 0;
                for (const c of dsCols) {
                  if (isIdCol(c) || c === dateCol || c === actTitleCol || isNumericOrCodeCol(c) || isMetaOrNonTextCol(c)) continue;
                  if (isSummaryOnlyColName(c)) {
                    skippedSummaryInNuga = true;
                    continue;
                  }
                  if (/nugaSum|cnt$|count$/i.test(c)) continue;
                  const st = colTextStats(c);
                  if (st.htmlRows > 0) continue;
                  if (st.maxL >= 8 && (st.uniqCount >= 2 || st.maxL >= 16)) {
                    const sc = st.maxL * 2 + st.avgL + st.hangulRows * 5;
                    if (sc > bestNugaScore) {
                      bestNugaScore = sc;
                      bestNugaCol = c;
                    }
                  }
                }
                if (bestNugaCol) textCol = bestNugaCol;
              }
            } else {
              // 0순위: 화면에서 교사가 실제로 편집 가능한 textarea 셀 컬럼 최우선 선택! (행특 gnrlzOpiCn, 창체 speclActSpablMteCn 등)
              const editableTa = colMeta.find((m) => m.ctrlType === 'textarea' && m.isEditable && !isIdCol(m.colName) && !isMetaOrNonTextCol(m.colName) && !isNugaTextColName(m.colName));
              if (editableTa) textCol = editableTa.colName;

              // 1) 리프 헤더가 현재 모드 hintRe에 맞는 비숫자 열 (누가기록 전용 열 및 생년월일 제외)
              if (!textCol) {
                for (const m of colMeta) {
                  if (isIdCol(m.colName) || isMetaOrNonTextCol(m.colName)) continue;
                  if (isNugaOnlyHeader(m.header)) continue;
                  if (hintRe.test(m.header) && !isNumericOrCodeCol(m.colName)) {
                    textCol = m.colName;
                    break;
                  }
                }
              }
              // 2) 실제 한글 서술문(길이 18자 이상)이 들어 있는 열 우선 채택 (누가기록/생년월일 열 제외)
              if (!editableTa) {
                let bestContentCol = '';
                let bestContentScore = 0;
                for (const c of dsCols) {
                  if (isIdCol(c) || c === dateCol || isNumericOrCodeCol(c) || isMetaOrNonTextCol(c)) continue;
                  if (isNugaTextColName(c)) continue;
                  const st = colTextStats(c);
                  if (st.maxL >= 18 && (st.uniqCount >= 2 || st.maxL >= 35)) {
                    const sc = st.maxL * 2 + st.avgL + st.hangulRows * 5;
                    if (sc > bestContentScore) {
                      bestContentScore = sc;
                      bestContentCol = c;
                    }
                  }
                }
                if (bestContentCol) {
                  const curSt = textCol ? colTextStats(textCol) : { maxL: 0 };
                  if (!textCol || curSt.maxL < 12) {
                    textCol = bestContentCol;
                  }
                }
              }
              // 3) 본문이 모두 아직 비어있는 경우: 컬럼명 패턴으로 비숫자 서술 열 선택
              if (!textCol) {
                textCol = dsCols.find((c) => !isIdCol(c) && !isNumericOrCodeCol(c) && !isMetaOrNonTextCol(c) && !isNugaTextColName(c) && /gnrlzOpi|speclActSpabl|spabl|spcl|setuk|sbjt.*cn|bhvr.*cn|act.*cn|atnd.*cn|dtl.*cn|cmpr.*cn|opnn.*cn|cn$|cntn|remk/i.test(c)) || '';
              }
            }

            // 학적변동 구분 열 탐색 (예: 세특 '학적변동 구분' → codeNm, 행특/창체 schorFlctnScNm / enrScNm)
            let statusCol = '';
            let statusCellIdx = -1;
            for (const m of colMeta) {
              if (!statusCol && /학적변동|학적구분|학적상태|재학구분/.test(m.header)) {
                statusCol = m.colName;
                statusCellIdx = typeof m.cellIndex === 'number' ? m.cellIndex : -1;
              }
            }
            if (!statusCol) {
              statusCol = dsCols.find((c) => /schorFlctn.*Nm|enrScNm|schorStsNm|statusNm/i.test(c)) || '';
            }

            const readCellOrDs = (r, row, colName, cellIdx) => {
              let v = colName ? clean(row[colName]) : '';
              if ((!v || v.length > 6) && cellIdx >= 0 && typeof ctrl.getCellText === 'function') {
                try {
                  const ct = clean(ctrl.getCellText(r, cellIdx));
                  if (ct) v = ct;
                } catch {}
              }
              return v;
            };

            const out = [];
            const seen = new Set();
            const distinctGradeClass = new Set();
            let anyCombinedParsed = false;
            for (let r = 0; r < rowCount; r++) {
              const row = ds.getRowData(r) || {};
              const nm = clean(row[nameCol]);
              if (!isKoreanName(nm)) continue;
              const rawGrade = readCellOrDs(r, row, gradeCol, gradeCellIdx);
              const rawClass = gradeClassCol
                ? readCellOrDs(r, row, gradeClassCol, gradeClassCellIdx)
                : readCellOrDs(r, row, classCol, classCellIdx);
              const rawNo = readCellOrDs(r, row, noCol, noCellIdx);
              const idParts = parseIdParts(rawNo, rawGrade, rawClass);
              if (idParts.parsedFromCombined) anyCombinedParsed = true;
              const gradeVal = idParts.grade;
              const classVal = idParts.classNo;
              const noVal = idParts.no || String(out.length + 1);
              if (gradeVal || classVal) distinctGradeClass.add(gradeVal + '-' + classVal);

              let txtVal = textCol ? cleanKeepLines(row[textCol]) : '';
              const actTitleVal = (isNugaMode && actTitleCol) ? clean(row[actTitleCol]) : '';
              if (actTitleVal && txtVal && !txtVal.includes(actTitleVal)) {
                txtVal = '[' + actTitleVal + '] ' + txtVal;
              } else if (actTitleVal && !txtVal) {
                txtVal = actTitleVal;
              }
              // 생년월일 형태(YYYY년 MM월 DD일)나 출결/결시 HTML(<font ...>)이 본문으로 잡혔으면 무시
              if (/^\\d{4}년\\s*\\d{1,2}월\\s*\\d{1,2}일$/.test(txtVal) || isHtmlOrStatusText(txtVal)) txtVal = '';
              const rawDt = (isNugaMode && dateCol) ? clean(row[dateCol]) : '';
              const dateVal = /^\\d{8}$/.test(rawDt) ? (rawDt.slice(0, 4) + '-' + rawDt.slice(4, 6) + '-' + rawDt.slice(6, 8)) : rawDt;
              let statusVal = statusCol ? clean(row[statusCol]) : '';
              if (!statusVal && statusCellIdx >= 0 && typeof ctrl.getCellText === 'function') {
                try { statusVal = clean(ctrl.getCellText(r, statusCellIdx)); } catch {}
              }
              const key = [gradeVal, classVal, noVal, nm].join(':');
              if (seen.has(key)) continue;
              seen.add(key);
              out.push({ grade: gradeVal, classNo: classVal, no: noVal, name: nm, status: statusVal, keywords: '', text: txtVal, date: dateVal, schedule: actTitleVal });
            }
            if (out.length === 0) return null;

            // 단일 학급 담임 화면에서 DataSet에만 숨어 있던 동일 학년/반은 불필요하게 붙이지 않음
            // (동아리 모드, 화면에 학년/반 헤더가 실제 표시된 경우, 또는 혼합 학급인 경우 모두 유지!)
            const keepGradeClass = isClubMode || gradeClassFromHeader || anyCombinedParsed || distinctGradeClass.size > 1;
            if (!keepGradeClass) {
              for (const s of out) {
                s.grade = '';
                s.classNo = '';
              }
            }

            const score = visBoost + out.length * 10 + (textCol ? 80 : 0) + (actTitleCol ? 40 : 0) + (noCol ? 20 : 0) + (gradeCol ? 10 : 0) + (classCol ? 10 : 0);
            const notice = (isNugaMode && !textCol && !actTitleCol && skippedSummaryInNuga)
              ? '현재 나이스 화면은 [특기사항/종합의견] 화면이라 학생 명렬만 불러왔습니다. 나이스에서 [누가기록] 화면을 연 뒤 이용해 주세요.'
              : '';
            return { score, students: sortStudents(out), source: 'cpr-grid', rowCount, nameCol, gradeCol, classCol, noCol, textCol, actTitleCol, dateCol, notice, dsCols: dsCols.slice(0, 30), colMeta: colMeta.slice(0, 20), allGridDebug };
          } catch {
            return null;
          }
        };

        for (const app of apps) {
          try {
            const container = typeof app.getContainer === 'function' ? app.getContainer() : null;
            if (!container) continue;
            const children = typeof container.getAllRecursiveChildren === 'function'
              ? (container.getAllRecursiveChildren() || [])
              : [];
            for (const ctrl of children) {
              if (!ctrl || ctrl.type !== 'grid') continue;
              const cand = scoreGridExtract(ctrl, app);
              if (cand && (!best || cand.score > best.score)) {
                best = cand;
              }
            }
          } catch {}
        }

        if (best && best.students.length > 0) {
          return {
            ok: true,
            source: best.source,
            students: best.students,
            notice: best.notice || '',
            debug: { mode: cfg.mode, subArea: cfg.subArea, nameCol: best.nameCol, gradeCol: best.gradeCol, classCol: best.classCol, noCol: best.noCol, textCol: best.textCol, actTitleCol: best.actTitleCol, dateCol: best.dateCol, dsCols: best.dsCols, colMeta: best.colMeta, allGridDebug: best.allGridDebug },
          };
        }
        // cpr 앱이 존재하지만 학생 행이 아직 없을 때도 디버그 정보 보존
        return { ok: false, source: 'cpr-empty', students: [], debug: { mode: cfg.mode, allGridDebug } };
      } catch {}
      return null;
    };

    const cprRes = tryReadCpr();
    if (cprRes) {
      if (cprRes.ok && cprRes.students.length > 0) return cprRes;
      if (cfg.fastCprOnly) return cprRes;
    }

    // ==================== 2순위: eXBuilder6 (.cl-grid) 가상 스크롤 자동 순회 수집 ====================
    const clGrids = Array.from(document.querySelectorAll('.cl-grid')).filter(isVis);
    for (let gi = 0; gi < clGrids.length; gi++) {
      const grid = clGrids[gi];
      // 다중 행 헤더인 경우 각 열의 X좌표 기준으로 리프 헤더와 데이터 셀을 정확히 매칭!
      const allHdrCells = Array.from(grid.querySelectorAll('.cl-grid-header .cl-grid-cell')).filter(isVis);
      const leafHdrs = allHdrCells.filter((c) => {
        const r = c.getBoundingClientRect();
        // 아래에 다른 헤더 셀이 겹쳐 있으면 병합 상위 헤더이므로 제외
        return !allHdrCells.some((o) => {
          if (o === c) return false;
          const or = o.getBoundingClientRect();
          return or.top >= r.bottom - 2 && or.left < r.right - 2 && or.right > r.left + 2;
        });
      });
      leafHdrs.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
      const headers = leafHdrs.map((c) => clean(c.textContent));
      const hdrRects = leafHdrs.map((c) => c.getBoundingClientRect());
      const nameHdrIdx = headers.findIndex((h) => /성명|이름|학생명/.test(h));
      if (nameHdrIdx === -1) continue;
      const gradeHdrIdx = headers.findIndex((h) => /^(?:학생)?학년$/.test(h));
      const classHdrIdx = headers.findIndex((h) => /^(?:반|학급|반명|학급명|소속반)$/.test(h));
      const gradeClassHdrIdx = headers.findIndex((h) => /^학년[/·\\s-]*반$/.test(h));
      const noHdrIdx = headers.findIndex((h) => /^(?:번호|번|출석번호|학번|학생번호)$|학년[/·\\s-]*반[/·\\s-]*번호/.test(h));
      const textHdrIdx = isNugaMode
        ? headers.findIndex((h) => isNugaOnlyHeader(h))
        : headers.findIndex((h) => !isNugaOnlyHeader(h) && hintRe.test(h));

      const findCellByHdr = (cells, hdrIdx) => {
        if (hdrIdx < 0 || hdrIdx >= hdrRects.length) return null;
        const hr = hdrRects[hdrIdx];
        const hMid = (hr.left + hr.right) / 2;
        let bestCell = null;
        let bestDist = Infinity;
        for (let ci = 0; ci < cells.length; ci++) {
          const cr = cells[ci].getBoundingClientRect();
          if (cr.width < 2) continue;
          const cMid = (cr.left + cr.right) / 2;
          const d = Math.abs(cMid - hMid);
          if (hMid >= cr.left - 4 && hMid <= cr.right + 4 && d < bestDist) {
            bestDist = d;
            bestCell = cells[ci];
          }
        }
        return bestCell || cells[hdrIdx] || null;
      };

      const map = new Map();
      const collectVisible = () => {
        let added = 0;
        const visibleKeys = [];
        const bodyRows = grid.querySelectorAll('.cl-grid-detail .cl-grid-row, .cl-grid-body .cl-grid-row');
        for (let ri = 0; ri < bodyRows.length; ri++) {
          const row = bodyRows[ri];
          const cells = Array.from(row.querySelectorAll('.cl-grid-cell'));
          if (cells.length === 0) continue;
          const nameCell = findCellByHdr(cells, nameHdrIdx);
          const nameVal = nameCell ? clean(nameCell.textContent) : '';
          if (!nameVal || !isKoreanName(nameVal)) continue;
          const gradeCell = findCellByHdr(cells, gradeHdrIdx);
          const classCell = findCellByHdr(cells, gradeClassHdrIdx >= 0 ? gradeClassHdrIdx : classHdrIdx);
          const noCell = findCellByHdr(cells, noHdrIdx);
          const idParts = parseIdParts(
            noCell ? clean(noCell.textContent) : '',
            gradeCell ? clean(gradeCell.textContent) : '',
            classCell ? clean(classCell.textContent) : '',
          );
          const gradeVal = idParts.grade;
          const classVal = idParts.classNo;
          const noVal = idParts.no;
          let textVal = '';
          const textCell = findCellByHdr(cells, textHdrIdx);
          if (textCell && textCell !== noCell && textCell !== nameCell && textCell !== gradeCell && textCell !== classCell) {
            const ta = textCell.querySelector('textarea, input');
            const cand = ta ? cleanKeepLines(ta.value) : cleanKeepLines(textCell.textContent);
            if (!/^\\d{1,4}$/.test(cand)) textVal = cand;
          }
          // 만약 textHdrIdx 셀이 비었으면 행 내 textarea 중 가장 큰 편집칸에서 읽기 (누가기록 모드에서는 요약 화면 오인 방지를 위해 생략)
          if (!textVal && !isNugaMode) {
            const tas = Array.from(row.querySelectorAll('textarea'));
            if (tas.length > 0) {
              const cand = cleanKeepLines(tas[0].value);
              if (cand && !/^\\d{1,4}$/.test(cand)) textVal = cand;
            }
          }
          const key = [gradeVal, classVal, noVal || '0', nameVal].join(':');
          visibleKeys.push(key);
          if (!map.has(key)) {
            map.set(key, { grade: gradeVal, classNo: classVal, no: noVal || String(map.size + 1), name: nameVal, keywords: '', text: textVal, date: '' });
            added++;
          } else if (textVal && !map.get(key).text) {
            map.get(key).text = textVal;
          }
        }
        return { added, sig: visibleKeys.join('|') };
      };

      // 가상 스크롤 대상 찾기 (네이티브 스크롤 컨테이너 + eXBuilder6 .cl-grid-detail wheel 대상)
      const detailEl = grid.querySelector('.cl-grid-detail') || grid;
      const scrollCandidates = [
        grid.querySelector('.cl-scrollbar.cl-vertical'),
        grid.querySelector('.cl-scrollbar'),
        detailEl,
        ...Array.from(grid.querySelectorAll('div')).filter((el) => el.scrollHeight > el.clientHeight + 20),
      ].filter(Boolean);
      const scrollHost = scrollCandidates.find((el) => el.scrollHeight > el.clientHeight + 10) || null;

      // 먼저 맨 위로 리셋 후 수집 시작
      if (scrollHost) {
        try { scrollHost.scrollTop = 0; scrollHost.dispatchEvent(new Event('scroll', { bubbles: true })); } catch {}
      }
      for (let up = 0; up < 15; up++) {
        const before = collectVisible().sig;
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(25);
        if (collectVisible().sig === before) break;
      }
      map.clear();

      let lastSig = collectVisible().sig;
      let staleSteps = 0;
      for (let step = 0; step < 55; step++) {
        if (scrollHost && scrollHost.scrollHeight > scrollHost.clientHeight + 5) {
          const stepPx = Math.max(120, Math.floor(scrollHost.clientHeight * 0.72));
          scrollHost.scrollTop = Math.min(scrollHost.scrollHeight, scrollHost.scrollTop + stepPx);
          scrollHost.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: 320, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(50);

        const cur = collectVisible();
        if (cur.added === 0 && cur.sig === lastSig) {
          staleSteps++;
          if (staleSteps >= 3) break;
        } else {
          staleSteps = 0;
          lastSig = cur.sig;
        }
      }

      // 수집 완료 후 스크롤 원위치 (맨 위로)
      if (scrollHost) {
        try { scrollHost.scrollTop = 0; scrollHost.dispatchEvent(new Event('scroll', { bubbles: true })); } catch {}
      }
      for (let up = 0; up < 25; up++) {
        const before = collectVisible().sig;
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -800, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(18);
        if (collectVisible().sig === before) break;
      }

      const list = sortStudents(Array.from(map.values()));
      if (list.length > 0) return { ok: true, source: 'cl-grid-vscroll', students: list };
    }

    // ==================== 3순위: 표준 HTML <table> / [role="grid"] ====================
    const tables = Array.from(document.querySelectorAll('table, [role="grid"]')).filter(isVis);
    for (let ti = 0; ti < tables.length; ti++) {
      const tbl = tables[ti];
      const ths = Array.from(tbl.querySelectorAll('thead th, [role="columnheader"]')).map((el) => clean(el.textContent));
      const nameColIdx = ths.findIndex((h) => /성명|이름|학생명/.test(h));
      if (nameColIdx === -1) continue;
      const gradeColIdx = ths.findIndex((h) => /^(?:학생)?학년$/.test(h));
      const classColIdx = ths.findIndex((h) => /^(?:반|학급|반명|학급명|소속반)$/.test(h));
      const gradeClassColIdx = ths.findIndex((h) => /^학년[/·\\s-]*반$/.test(h));
      const noColIdx = ths.findIndex((h) => /^(?:번호|번|출석번호|학번|학생번호)$|학년[/·\\s-]*반[/·\\s-]*번호/.test(h));
      const textColIdx = ths.findIndex((h) => /세부능력|특기사항|행동특성|종합의견|활동내용|누가기록|내용/.test(h));

      const students = [];
      const seen = new Set();
      const rows = tbl.querySelectorAll('tbody tr, [role="row"]');
      for (let ri = 0; ri < rows.length; ri++) {
        const cells = Array.from(rows[ri].querySelectorAll('td, [role="gridcell"]'));
        if (cells.length <= nameColIdx) continue;
        const nameVal = clean(cells[nameColIdx].textContent);
        if (!isKoreanName(nameVal)) continue;
        const idParts = parseIdParts(
          noColIdx >= 0 && cells[noColIdx] ? clean(cells[noColIdx].textContent) : '',
          gradeColIdx >= 0 && cells[gradeColIdx] ? clean(cells[gradeColIdx].textContent) : '',
          (gradeClassColIdx >= 0 && cells[gradeClassColIdx]
            ? clean(cells[gradeClassColIdx].textContent)
            : (classColIdx >= 0 && cells[classColIdx] ? clean(cells[classColIdx].textContent) : '')),
        );
        const gradeVal = idParts.grade;
        const classVal = idParts.classNo;
        const noVal = idParts.no || String(students.length + 1);
        let textVal = '';
        if (textColIdx >= 0 && cells[textColIdx]) {
          const ta = cells[textColIdx].querySelector('textarea, input');
          textVal = ta ? cleanKeepLines(ta.value) : cleanKeepLines(cells[textColIdx].textContent);
        }
        const key = [gradeVal, classVal, noVal, nameVal].join(':');
        if (seen.has(key)) continue;
        seen.add(key);
        students.push({ grade: gradeVal, classNo: classVal, no: noVal, name: nameVal, keywords: '', text: textVal, date: '' });
      }
      if (students.length > 0) return { ok: true, source: 'table', students: sortStudents(students) };
    }

    return { ok: false, students: [], debug: (cprRes && cprRes.debug) || null };
  })(${JSON.stringify({ mode, subArea, isNugaMode, isClubMode, columnHints, fastCprOnly })})`;

  let bestRes = null;
  let lastDebugRes = null;
  for (const frame of frames) {
    const res = await execInFrame(frame, script, fastCprOnly ? 1800 : 9000);
    if (res && res.debug) lastDebugRes = res;
    if (res && res.ok && Array.isArray(res.students) && res.students.length > 0) {
      if (!bestRes || res.students.length > bestRes.students.length) {
        bestRes = res;
      }
    }
  }

  if (bestRes) return bestRes;

  return {
    ok: false,
    error: '현재 나이스 화면에서 학생 명렬표를 찾지 못했습니다. 나이스에서 학급/과목 [조회]를 먼저 누른 뒤 다시 시도해 주세요.',
    students: [],
    debug: lastDebugRes ? lastDebugRes.debug : null,
  };
}

/**
 * 4세대 나이스 화면에서 특정 학생(번호 + 성명 정확 일치)을 찾아 안전하게 텍스트 입력
 * - 1순위: eXBuilder6(cpr) Grid/DataSet 직접 행 매칭·스크롤·입력 (가상 스크롤 아래 5~35번 학생도 즉시 입력)
 * - 2순위: DOM .cl-grid 가상 스크롤 탐색 + 행 클릭 + 인라인/하단 textarea 안전 입력
 */
async function fillSingleNeisStudentInView(webContents, student, options = {}) {
  const {
    mode = '',
    fillStrategy = 'overwrite', // 'overwrite' | 'empty-only' | 'append'
    columnHints = ['세부능력', '특기사항', '행동특성', '종합의견', '활동내용', '누가기록', '내용'],
    delayMs = 320,
  } = options;
  const isNugaMode = mode === 'creativeNuga' || mode === 'behaviorNuga';

  const targetName = String((student && student.name) || '').trim();
  const targetIdParts = parseStudentIdParts(
    (student && student.no) || '',
    (student && student.grade) || '',
    (student && student.classNo) || '',
  );
  const targetGrade = targetIdParts.grade;
  const targetClassNo = targetIdParts.classNo;
  const targetNo = targetIdParts.no;
  const targetIdLabel = formatStudentNo(targetIdParts);
  const inputText = String((student && student.text) || '').trim();
  const inputDate = String((student && student.date) || '').trim();

  if (!targetName) return { ok: false, status: 'invalid', reason: '학생 성명 누락' };
  if (!inputText) return { ok: false, status: 'skipped_empty', reason: '입력할 내용 없음' };
  if (!webContents || webContents.isDestroyed()) return { ok: false, status: 'no_view', reason: '나이스 탭 없음' };

  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, status: 'no_frame', reason: '프레임 없음' };

  // ==================== 1순위: eXBuilder6 (cpr) Grid / DataSet 직접 매칭 & 안전 입력 ====================
  const cprFillScript = `((cfg) => {
    try {
      const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
      if (!plat || typeof plat.getAllRunningAppInstances !== 'function') return { found: false };
      const clean = (s) => String(s ?? '').replace(/\\s+/g, ' ').trim();
      const hintRe = new RegExp(cfg.columnHints.join('|'), 'i');
      const apps = plat.getAllRunningAppInstances() || [];

      for (const app of apps) {
        const container = typeof app.getContainer === 'function' ? app.getContainer() : null;
        if (!container) continue;
        const children = typeof container.getAllRecursiveChildren === 'function'
          ? (container.getAllRecursiveChildren() || [])
          : [];

        for (const ctrl of children) {
          if (!ctrl || ctrl.type !== 'grid' || ctrl.visible === false) continue;
          const ds = ctrl.dataSet || (typeof ctrl.getDataSet === 'function' ? ctrl.getDataSet() : null);
          if (!ds || typeof ds.getRowCount !== 'function') continue;
          const rowCount = ds.getRowCount();
          if (rowCount <= 0 || rowCount > 500) continue;

          const colMeta = [];
          try {
            const hdrCount = ctrl.header && typeof ctrl.header.getCellCount === 'function' ? ctrl.header.getCellCount() : 0;
            const detCount = ctrl.detail && typeof ctrl.detail.getCellCount === 'function' ? ctrl.detail.getCellCount() : 0;
            const hdrByColIdx = new Map();
            for (let hi = 0; hi < hdrCount; hi++) {
              const hc = ctrl.header.getColumn(hi);
              if (!hc) continue;
              const cSpan = typeof hc.colSpan === 'number' ? hc.colSpan : 1;
              if (cSpan > 1) continue;
              const cIdx = typeof hc.colIndex === 'number' ? hc.colIndex : hi;
              const rIdx = typeof hc.rowIndex === 'number' ? hc.rowIndex : 0;
              const txt = clean(hc.text || '');
              if (!txt) continue;
              const prev = hdrByColIdx.get(cIdx);
              if (!prev || rIdx >= prev.rowIndex) hdrByColIdx.set(cIdx, { rowIndex: rIdx, text: txt });
            }
            for (let di = 0; di < detCount; di++) {
              const dc = ctrl.detail.getColumn(di);
              if (!dc || !dc.columnName) continue;
              const cIdx = typeof dc.colIndex === 'number' ? dc.colIndex : di;
              const hObj = hdrByColIdx.get(cIdx);
              colMeta.push({ cellIdx: di, colIdx: cIdx, colName: String(dc.columnName), header: hObj ? hObj.text : '' });
            }
          } catch {}

          let dsCols = [];
          try { if (typeof ds.getColumnNames === 'function') dsCols = ds.getColumnNames() || []; } catch {}
          if (dsCols.length === 0) dsCols = Object.keys(ds.getRowData(0) || {});

          const sampleN = Math.min(rowCount, 15);
          const isNumericOrCodeCol = (colName) => {
            let nonEmpty = 0;
            let numOrCode = 0;
            for (let r = 0; r < sampleN; r++) {
              const v = clean((ds.getRowData(r) || {})[colName]);
              if (!v) continue;
              nonEmpty++;
              if (/^\\d{1,6}$/.test(v) || /^[A-Za-z0-9_-]{1,10}$/.test(v)) numOrCode++;
            }
            return nonEmpty > 0 && (numOrCode / nonEmpty) >= 0.6;
          };

          let nameCol = '';
          let gradeCol = '';
          let gradeCellIdx = -1;
          let classCol = '';
          let classCellIdx = -1;
          let gradeClassCol = '';
          let gradeClassCellIdx = -1;
          let noCol = '';
          let noCellIdx = -1;
          let textCol = '';
          let dateCol = '';
          let textCellIdx = -1;
          const isSummaryOnlyHeader = (h) => /종합의견|특기사항|세부능력/.test(h) && !/누가/.test(h);
          const isSummaryOnlyColName = (c) => /spabl|spcl|setuk|genrl.*opnn|cmpr.*opnn|opnnCn|speclActSpabl/i.test(c) && !/nuga|acmlt|rcrd|obsrv/i.test(c);
          const isNugaTextColName = (c) => /nuga(?!sum|cnt|count)|acmlt.*cn|obsrv.*cn|rcrd.*cn|rcord.*cn|bhvr.*nuga|act.*rcrd|nuga.*cn/i.test(c);
          const normGrade = (raw) => { const s = clean(raw).replace(/학년$/g, '').trim(); const m = s.match(/^0*([1-9])$/); return m ? m[1] : ''; };
          const normClass = (raw) => { const s = clean(raw).replace(/(?:반|학급)$/g, '').trim(); if (!s) return ''; if (/^\\d+$/.test(s)) { const n = parseInt(s, 10); return n >= 1 && n <= 99 ? String(n) : ''; } return s.length <= 4 ? s : ''; };
          const normNo = (raw) => { const s = clean(raw).replace(/번$/g, '').trim(); const m = s.match(/^0*(\\d{1,3})$/); return m ? String(parseInt(m[1], 10)) : s.replace(/[^0-9]/g, ''); };
          const parseIdParts = (rawNo, rawGrade, rawClassNo) => {
            let grade = normGrade(rawGrade);
            let classNo = normClass(rawClassNo);
            if (!grade && rawClassNo) {
              const gc = clean(rawClassNo);
              const mGcKo = gc.match(/^(\\d{1,2})\\s*학년\\s*([0-9가-힣A-Za-z]{1,4})\\s*반?$/);
              const mGcDash = gc.match(/^([1-9])\\s*[-/.·]\\s*(\\d{1,2})$/);
              if (mGcKo) { grade = normGrade(mGcKo[1]); classNo = normClass(mGcKo[2]); }
              else if (mGcDash) { grade = normGrade(mGcDash[1]); classNo = normClass(mGcDash[2]); }
            }
            let no = '';
            const ns = clean(rawNo);
            if (ns) {
              const mKo = ns.match(/^(\\d{1,2})\\s*학년\\s*([0-9가-힣A-Za-z]{1,4})\\s*반\\s*(\\d{1,3})\\s*번?$/);
              const mDash = ns.match(/^([1-9])\\s*[-/.·]\\s*([0-9가-힣A-Za-z]{1,4})\\s*[-/.·\\s]\\s*(\\d{1,3})\\s*번?$/);
              const mClsNo = ns.match(/^([0-9가-힣A-Za-z]{1,4})\\s*반\\s*(\\d{1,3})\\s*번?$/);
              const m5 = (!grade && !classNo) ? ns.match(/^([1-6])(\\d{2})(\\d{2})$/) : null;
              const m4 = (!grade && !classNo) ? ns.match(/^([1-6])([1-9])(\\d{2})$/) : null;
              if (mKo) { if (!grade) grade = normGrade(mKo[1]); if (!classNo) classNo = normClass(mKo[2]); no = normNo(mKo[3]); }
              else if (mDash) { if (!grade) grade = normGrade(mDash[1]); if (!classNo) classNo = normClass(mDash[2]); no = normNo(mDash[3]); }
              else if (mClsNo) { if (!classNo) classNo = normClass(mClsNo[1]); no = normNo(mClsNo[2]); }
              else if (m5 && parseInt(m5[2], 10) >= 1 && parseInt(m5[2], 10) <= 30 && parseInt(m5[3], 10) >= 1 && parseInt(m5[3], 10) <= 60) {
                grade = m5[1]; classNo = String(parseInt(m5[2], 10)); no = String(parseInt(m5[3], 10));
              } else if (m4 && parseInt(m4[3], 10) >= 1 && parseInt(m4[3], 10) <= 60) {
                grade = m4[1]; classNo = m4[2]; no = String(parseInt(m4[3], 10));
              } else no = normNo(ns);
            }
            return { grade, classNo, no };
          };

          for (const m of colMeta) {
            const h = clean(m.header);
            if (!nameCol && /성명|이름|학생명/.test(h)) nameCol = m.colName;
            if (!gradeCol && /^(?:학생)?학년$/.test(h)) { gradeCol = m.colName; gradeCellIdx = m.cellIdx; }
            if (!classCol && /^(?:반|학급|반명|학급명|소속반)$/.test(h)) { classCol = m.colName; classCellIdx = m.cellIdx; }
            if (!gradeClassCol && /^학년[/·\\s-]*반$/.test(h)) { gradeClassCol = m.colName; gradeClassCellIdx = m.cellIdx; }
            if (!noCol && /^(?:번호|번|출석번호|학번|학생번호)$|학년[/·\\s-]*반[/·\\s-]*번호/.test(h)) { noCol = m.colName; noCellIdx = m.cellIdx; }
            if (!dateCol && /일자|날짜|활동일|관찰일/.test(h)) dateCol = m.colName;
          }
          if (!nameCol) nameCol = dsCols.find((c) => /stuFlnm|flnm|stuNm|stdntNm|korNm/i.test(c)) || '';
          if (!gradeCol && !gradeClassCol) {
            gradeCol = dsCols.find((c) => c !== nameCol && c !== noCol && /(?:ordGrd|stuGrd|schlGrd|curGrd|grdNm|grdCd|shyr|^grd$|grade)/i.test(c) && !/ayr|schyr|year|acYr/i.test(c)) || '';
          }
          if (!classCol && !gradeClassCol) {
            classCol = dsCols.find((c) => c !== nameCol && c !== noCol && c !== gradeCol && !/dddepNm/i.test(c) && /(?:clsNm|clsCd|classNm|classNo|banNm|clrmNm|clrmCd|^ban$|^cls$)/i.test(c)) || '';
          }
          const isIdCol = (c) => c === nameCol || c === noCol || c === gradeCol || c === classCol || c === gradeClassCol;
          if (!noCol) {
            noCol = dsCols.find((c) => !isIdCol(c) && /atndNo|atndncNo|stuNo|stdntNo|stdntNum|schlNo/i.test(c))
              || dsCols.find((c) => !isIdCol(c) && /clsNo|sn$/i.test(c))
              || '';
          }
          if (!dateCol) dateCol = dsCols.find((c) => /actYmd|obsrvYmd|rcrdYmd|nugaYmd|allTiYmd|ymd$/i.test(c) && !/brdt|birth/i.test(c)) || '';

          if (cfg.isNugaMode) {
            for (const m of colMeta) {
              if (isIdCol(m.colName) || isNumericOrCodeCol(m.colName)) continue;
              if (isSummaryOnlyHeader(m.header) || isSummaryOnlyColName(m.colName)) continue;
              if (/누가|관찰내용|기록내용|활동내용/.test(m.header)) {
                textCol = m.colName;
                textCellIdx = m.cellIdx;
                break;
              }
            }
            if (!textCol) {
              textCol = dsCols.find((c) => !isIdCol(c) && !isNumericOrCodeCol(c) && isNugaTextColName(c)) || '';
            }
          } else {
            for (const m of colMeta) {
              if (isIdCol(m.colName)) continue;
              if (/누가/.test(m.header)) continue;
              if (hintRe.test(m.header) && !isNumericOrCodeCol(m.colName)) {
                textCol = m.colName;
                textCellIdx = m.cellIdx;
                break;
              }
            }
            if (!textCol) {
              textCol = dsCols.find((c) => !isIdCol(c) && !isNumericOrCodeCol(c) && !isNugaTextColName(c) && /spabl|spcl|setuk|sbjt.*cn|bhvr.*cn|act.*cn|atnd.*cn|dtl.*cn|cmpr.*cn|opnn.*cn|cn$|cntn/i.test(c)) || '';
            }
          }
          if (!nameCol) continue;

          const readCellOrDs = (r, row, colName, cellIdx) => {
            let v = colName ? clean(row[colName]) : '';
            if ((!v || v.length > 6) && cellIdx >= 0 && typeof ctrl.getCellText === 'function') {
              try { const ct = clean(ctrl.getCellText(r, cellIdx)); if (ct) v = ct; } catch {}
            }
            return v;
          };

          let bestIdx = -1;
          let bestScore = 0;
          for (let r = 0; r < rowCount; r++) {
            const row = ds.getRowData(r) || {};
            if (clean(row[nameCol]) !== cfg.targetName) continue;
            const rp = parseIdParts(
              readCellOrDs(r, row, noCol, noCellIdx),
              readCellOrDs(r, row, gradeCol, gradeCellIdx),
              gradeClassCol ? readCellOrDs(r, row, gradeClassCol, gradeClassCellIdx) : readCellOrDs(r, row, classCol, classCellIdx),
            );
            // 학년 또는 반이 양쪽 다 존재하는데 불일치하면 동명이인 오입력 방지를 위해 즉시 제외!
            if (cfg.targetGrade && rp.grade && rp.grade !== cfg.targetGrade) continue;
            if (cfg.targetClassNo && rp.classNo && rp.classNo !== cfg.targetClassNo) continue;
            let sc = 100;
            if (cfg.targetGrade && rp.grade && rp.grade === cfg.targetGrade) sc += 150;
            if (cfg.targetClassNo && rp.classNo && rp.classNo === cfg.targetClassNo) sc += 150;
            if (cfg.targetNo && rp.no) {
              if (Number(rp.no) === Number(cfg.targetNo)) sc += 200;
              else sc -= 50;
            }
            if (sc > bestScore) { bestScore = sc; bestIdx = r; }
          }
          if (bestIdx === -1 || bestScore < 80) continue;

          // 해당 학생 행을 화면으로 스크롤 + 선택
          try { if (typeof ctrl.selectRows === 'function') ctrl.selectRows([bestIdx], true); } catch {}
          try { if (typeof ctrl.focusCell === 'function') ctrl.focusCell(bestIdx, textCellIdx >= 0 ? textCellIdx : 0); } catch {}

          // 데이터셋에 직접 쓸 수 있는 본문 컬럼이 있으면 즉시 안전 입력
          if (textCol && typeof ds.setValue === 'function') {
            const existing = String(ds.getValue(bestIdx, textCol) || '').trim();
            if (cfg.fillStrategy === 'empty-only' && existing.length > 0) {
              return { found: true, handled: true, ok: true, status: 'skipped_non_empty' };
            }
            const finalText = (cfg.fillStrategy === 'append' && existing.length > 0)
              ? (existing + ' ' + cfg.inputText)
              : cfg.inputText;

            if (typeof ctrl.setCellValue === 'function' && textCellIdx >= 0) {
              try { ctrl.setCellValue(bestIdx, textCellIdx, finalText); } catch { ds.setValue(bestIdx, textCol, finalText); }
            } else {
              ds.setValue(bestIdx, textCol, finalText);
            }
            if (cfg.isNugaMode && cfg.inputDate && dateCol) {
              const ymd = cfg.inputDate.replace(/[^0-9]/g, '');
              if (ymd.length === 8) {
                try { ds.setValue(bestIdx, dateCol, ymd); } catch {}
              }
            }
            try { if (typeof ctrl.redraw === 'function') ctrl.redraw(); } catch {}
            const verified = String(ds.getValue(bestIdx, textCol) || '').includes(cfg.inputText.slice(0, 8));
            if (verified) {
              return { found: true, handled: true, ok: true, status: 'filled', method: 'cpr-dataset', rowIdx: bestIdx };
            }
          }

          // 누가기록 모드인데 현재 그리드에 특기사항/종합의견 컬럼만 있고 누가기록 컬럼이 없는 경우:
          // 마스터-디테일 하단 누가기록 입력칸이 있는지 DOM 단계에서 확인하도록 넘김
          return { found: true, handled: false, scrolledViaCpr: true, rowIdx: bestIdx };
        }
      }
      return { found: false };
    } catch {
      return { found: false };
    }
  })(${JSON.stringify({ targetName, targetGrade, targetClassNo, targetNo, columnHints, fillStrategy, inputText, inputDate, isNugaMode })})`;

  for (const frame of frames) {
    const cprRes = await execInFrame(frame, cprFillScript, 2000);
    if (cprRes && cprRes.found && cprRes.handled) {
      await sleep(Math.min(180, Math.max(60, Math.floor((Number(delayMs) || 320) / 3))));
      return { ok: Boolean(cprRes.ok), status: cprRes.status, method: cprRes.method || 'cpr' };
    }
    if (cprRes && cprRes.found && cprRes.scrolledViaCpr) {
      await sleep(140);
      break;
    }
  }

  // ==================== 2순위: DOM 탐색 + 가상 스크롤 탐색으로 학생 행 찾기 & 클릭 ====================
  const locateAndClickScript = `(async (cfg) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 10) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const toViewport = (el) => {
      const r = el.getBoundingClientRect();
      let vx = r.left + Math.min(r.width / 2, 80);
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
      return { vx, vy };
    };
    const clickEl = (el) => {
      try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (e) { /* ignore */ }
      const r = el.getBoundingClientRect();
      const common = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
      el.dispatchEvent(new MouseEvent('mousedown', common));
      el.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
    };

    const normGrade = (raw) => { const s = clean(raw).replace(/학년$/g, '').trim(); const m = s.match(/^0*([1-9])$/); return m ? m[1] : ''; };
    const normClass = (raw) => { const s = clean(raw).replace(/(?:반|학급)$/g, '').trim(); if (!s) return ''; if (/^\\d+$/.test(s)) { const n = parseInt(s, 10); return n >= 1 && n <= 99 ? String(n) : ''; } return s.length <= 4 ? s : ''; };
    const normNo = (raw) => { const s = clean(raw).replace(/번$/g, '').trim(); const m = s.match(/^0*(\\d{1,3})$/); return m ? String(parseInt(m[1], 10)) : s.replace(/[^0-9]/g, ''); };
    const parseIdParts = (rawNo, rawGrade, rawClassNo) => {
      let grade = normGrade(rawGrade);
      let classNo = normClass(rawClassNo);
      if (!grade && rawClassNo) {
        const gc = clean(rawClassNo);
        const mGcKo = gc.match(/^(\\d{1,2})\\s*학년\\s*([0-9가-힣A-Za-z]{1,4})\\s*반?$/);
        const mGcDash = gc.match(/^([1-9])\\s*[-/.·]\\s*(\\d{1,2})$/);
        if (mGcKo) { grade = normGrade(mGcKo[1]); classNo = normClass(mGcKo[2]); }
        else if (mGcDash) { grade = normGrade(mGcDash[1]); classNo = normClass(mGcDash[2]); }
      }
      let no = '';
      const ns = clean(rawNo);
      if (ns) {
        const mKo = ns.match(/^(\\d{1,2})\\s*학년\\s*([0-9가-힣A-Za-z]{1,4})\\s*반\\s*(\\d{1,3})\\s*번?$/);
        const mDash = ns.match(/^([1-9])\\s*[-/.·]\\s*([0-9가-힣A-Za-z]{1,4})\\s*[-/.·\\s]\\s*(\\d{1,3})\\s*번?$/);
        const mClsNo = ns.match(/^([0-9가-힣A-Za-z]{1,4})\\s*반\\s*(\\d{1,3})\\s*번?$/);
        const m5 = (!grade && !classNo) ? ns.match(/^([1-6])(\\d{2})(\\d{2})$/) : null;
        const m4 = (!grade && !classNo) ? ns.match(/^([1-6])([1-9])(\\d{2})$/) : null;
        if (mKo) { if (!grade) grade = normGrade(mKo[1]); if (!classNo) classNo = normClass(mKo[2]); no = normNo(mKo[3]); }
        else if (mDash) { if (!grade) grade = normGrade(mDash[1]); if (!classNo) classNo = normClass(mDash[2]); no = normNo(mDash[3]); }
        else if (mClsNo) { if (!classNo) classNo = normClass(mClsNo[1]); no = normNo(mClsNo[2]); }
        else if (m5 && parseInt(m5[2], 10) >= 1 && parseInt(m5[2], 10) <= 30 && parseInt(m5[3], 10) >= 1 && parseInt(m5[3], 10) <= 60) {
          grade = m5[1]; classNo = String(parseInt(m5[2], 10)); no = String(parseInt(m5[3], 10));
        } else if (m4 && parseInt(m4[3], 10) >= 1 && parseInt(m4[3], 10) <= 60) {
          grade = m4[1]; classNo = m4[2]; no = String(parseInt(m4[3], 10));
        } else no = normNo(ns);
      }
      return { grade, classNo, no };
    };

    const matchRowInContainer = (rows, colIdxMap, cellSel) => {
      const { nameColIdx, gradeColIdx, classColIdx, gradeClassColIdx, noColIdx, textColIdx } = colIdxMap;
      let bestRow = null;
      let bestScore = 0;
      let bestCells = null;

      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri];
        const cells = Array.from(row.querySelectorAll(cellSel));
        if (cells.length <= nameColIdx) continue;
        const rName = clean(cells[nameColIdx].textContent);
        if (rName !== cfg.targetName) continue;
        const rp = parseIdParts(
          noColIdx >= 0 && cells[noColIdx] ? clean(cells[noColIdx].textContent) : '',
          gradeColIdx >= 0 && cells[gradeColIdx] ? clean(cells[gradeColIdx].textContent) : '',
          (gradeClassColIdx >= 0 && cells[gradeClassColIdx]
            ? clean(cells[gradeClassColIdx].textContent)
            : (classColIdx >= 0 && cells[classColIdx] ? clean(cells[classColIdx].textContent) : '')),
        );
        if (cfg.targetGrade && rp.grade && rp.grade !== cfg.targetGrade) continue;
        if (cfg.targetClassNo && rp.classNo && rp.classNo !== cfg.targetClassNo) continue;
        let score = 100;
        if (cfg.targetGrade && rp.grade && rp.grade === cfg.targetGrade) score += 150;
        if (cfg.targetClassNo && rp.classNo && rp.classNo === cfg.targetClassNo) score += 150;
        if (cfg.targetNo && rp.no) {
          if (Number(rp.no) === Number(cfg.targetNo)) score += 200;
          else score -= 50;
        }
        if (score > bestScore) {
          bestScore = score;
          bestRow = row;
          bestCells = cells;
        }
      }
      if (!bestRow || bestScore < 80) return null;

      const clickTarget = bestCells[nameColIdx] || bestRow;
      clickEl(clickTarget);
      const rowPt = toViewport(clickTarget);

      let inlineCellPt = null;
      let hasInlineTextarea = false;
      if (textColIdx >= 0 && bestCells[textColIdx]) {
        const tCell = bestCells[textColIdx];
        inlineCellPt = toViewport(tCell);
        const ta = tCell.querySelector('textarea, input[type="text"], input:not([type])');
        if (ta && !ta.readOnly && !ta.disabled) {
          hasInlineTextarea = true;
        }
      }

      return {
        found: true,
        rowPt,
        inlineCellPt,
        hasInlineTextarea,
        textColIdx,
        rowText: clean(bestRow.textContent).slice(0, 80),
      };
    };

    const hintRe = new RegExp(cfg.columnHints.join('|'), 'i');
    const buildColIdxMap = (headers) => ({
      nameColIdx: headers.findIndex((h) => /성명|이름|학생명/.test(h)),
      gradeColIdx: headers.findIndex((h) => /^(?:학생)?학년$/.test(h)),
      classColIdx: headers.findIndex((h) => /^(?:반|학급|반명|학급명|소속반)$/.test(h)),
      gradeClassColIdx: headers.findIndex((h) => /^학년[/·\\s-]*반$/.test(h)),
      noColIdx: headers.findIndex((h) => /^(?:번호|번|출석번호|학번|학생번호)$|학년[/·\\s-]*반[/·\\s-]*번호/.test(h)),
      textColIdx: headers.findIndex((h) => hintRe.test(h)),
    });

    // 1) eXBuilder6 .cl-grid (현재 보이는 행 먼저 확인 → 없으면 가상 스크롤로 위→아래 탐색)
    const clGrids = Array.from(document.querySelectorAll('.cl-grid')).filter(isVis);
    for (let gi = 0; gi < clGrids.length; gi++) {
      const g = clGrids[gi];
      const allHdrCells = Array.from(g.querySelectorAll('.cl-grid-header .cl-grid-cell')).filter(isVis);
      const leafHdrs = allHdrCells.filter((c) => {
        const r = c.getBoundingClientRect();
        return !allHdrCells.some((o) => {
          if (o === c) return false;
          const or = o.getBoundingClientRect();
          return or.top >= r.bottom - 2 && or.left < r.right - 2 && or.right > r.left + 2;
        });
      });
      leafHdrs.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
      const headers = (leafHdrs.length > 0 ? leafHdrs : allHdrCells).map((c) => clean(c.textContent));
      const colIdxMap = buildColIdxMap(headers);
      if (colIdxMap.nameColIdx === -1) continue;

      const tryMatchNow = () => {
        const rows = g.querySelectorAll('.cl-grid-detail .cl-grid-row, .cl-grid-body .cl-grid-row');
        return matchRowInContainer(rows, colIdxMap, '.cl-grid-cell');
      };

      let m = tryMatchNow();
      if (m) return { ...m, gridType: 'cl-grid' };

      // 가상 스크롤 탐색: 맨 위로 이동 후 아래로 스캔
      const detailEl = g.querySelector('.cl-grid-detail') || g;
      const scrollHost = [
        g.querySelector('.cl-scrollbar.cl-vertical'),
        g.querySelector('.cl-scrollbar'),
        detailEl,
        ...Array.from(g.querySelectorAll('div')).filter((el) => el.scrollHeight > el.clientHeight + 20),
      ].find((el) => el && el.scrollHeight > el.clientHeight + 10) || null;

      if (scrollHost) {
        try { scrollHost.scrollTop = 0; scrollHost.dispatchEvent(new Event('scroll', { bubbles: true })); } catch {}
      }
      for (let up = 0; up < 14; up++) {
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -700, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(20);
      }
      m = tryMatchNow();
      if (m) return { ...m, gridType: 'cl-grid-vscroll' };

      let prevSig = '';
      let stale = 0;
      for (let step = 0; step < 50; step++) {
        if (scrollHost && scrollHost.scrollHeight > scrollHost.clientHeight + 5) {
          scrollHost.scrollTop = Math.min(scrollHost.scrollHeight, scrollHost.scrollTop + Math.max(120, Math.floor(scrollHost.clientHeight * 0.7)));
          scrollHost.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: 320, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(45);
        m = tryMatchNow();
        if (m) return { ...m, gridType: 'cl-grid-vscroll' };
        const sig = Array.from(g.querySelectorAll('.cl-grid-detail .cl-grid-row')).map((r) => clean(r.textContent).slice(0, 20)).join('|');
        if (sig === prevSig) {
          stale++;
          if (stale >= 3) break;
        } else {
          stale = 0;
          prevSig = sig;
        }
      }
    }

    // 2) 표준 HTML table
    const tables = Array.from(document.querySelectorAll('table, [role="grid"]')).filter(isVis);
    for (let ti = 0; ti < tables.length; ti++) {
      const tbl = tables[ti];
      const headers = Array.from(tbl.querySelectorAll('thead th, [role="columnheader"]')).map((c) => clean(c.textContent));
      const colIdxMap = buildColIdxMap(headers);
      if (colIdxMap.nameColIdx === -1) continue;
      const rows = tbl.querySelectorAll('tbody tr, [role="row"]');
      const m = matchRowInContainer(rows, colIdxMap, 'td, [role="gridcell"]');
      if (m) return { ...m, gridType: 'table' };
    }

    return { found: false };
  })(${JSON.stringify({ targetName, targetGrade, targetClassNo, targetNo, columnHints })})`;

  let matchedFrame = null;
  let locRes = null;
  for (const frame of frames) {
    const r = await execInFrame(frame, locateAndClickScript, 7000);
    if (r && r.found) {
      matchedFrame = frame;
      locRes = r;
      break;
    }
  }

  if (!matchedFrame || !locRes) {
    return { ok: false, status: 'not_found', reason: `화면에서 '${targetIdLabel ? `${targetIdLabel} ` : ''}${targetName}' 행을 찾지 못함` };
  }

  // 신뢰 클릭 보강 (eXBuilder6 행 선택 이벤트 확실히 발동)
  if (locRes.rowPt) {
    await sendTrustedClick(webContents, locRes.rowPt.vx, locRes.rowPt.vy);
  }
  await sleep(Math.max(180, Number(delayMs) || 320));

  // 인라인 셀 편집형이면 해당 셀도 클릭해서 에디터 활성화
  if (locRes.inlineCellPt && !locRes.hasInlineTextarea) {
    await sendTrustedClick(webContents, locRes.inlineCellPt.vx, locRes.inlineCellPt.vy);
    await sleep(160);
  }

  // 3단계: 활성화된 입력칸(인라인 셀 textarea/input 또는 우측/하단 상세 textarea)에 안전하게 입력
  const writeValueScript = `((cfg) => {
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 60 || r.height < 16) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const setNativeVal = (el, val) => {
      try {
        el.focus();
        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
        if (setter) setter.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }));
        return true;
      } catch (e) {
        return false;
      }
    };

    const toViewport = (el) => {
      const r = el.getBoundingClientRect();
      let vx = r.left + Math.min(r.width / 2, 100);
      let vy = r.top + Math.min(r.height / 2, 40);
      let win = window;
      try {
        while (win && win !== win.top && win.frameElement) {
          const fr = win.frameElement.getBoundingClientRect();
          vx += fr.left;
          vy += fr.top;
          win = win.parent;
        }
      } catch (e) { /* ignore */ }
      return { vx, vy };
    };

    let targetEl = null;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && (!ae.type || ae.type === 'text'))) && !ae.readOnly && !ae.disabled && isVis(ae)) {
      targetEl = ae;
    }

    if (!targetEl) {
      const tas = Array.from(document.querySelectorAll('textarea')).filter((el) => !el.readOnly && !el.disabled && isVis(el));
      if (cfg.isNugaMode) {
        // 누가기록 모드: 종합의견/특기사항 입력칸을 실수로 덮어쓰지 않도록 라벨이 '누가/관찰/기록'인 입력칸만 허용
        const nugaTas = tas.filter((el) => {
          const ctx = (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '') + ' ' + ((el.closest('.cl-layout-content, .cl-control, tr, div') || {}).textContent || '').slice(0, 80);
          if (/종합의견|특기사항|세부능력/.test(ctx) && !/누가/.test(ctx)) return false;
          return /누가|관찰|기록/.test(ctx);
        });
        if (nugaTas.length > 0) targetEl = nugaTas[0];
        else return { ok: false, status: 'wrong_screen', reason: '현재 나이스 화면에 누가기록 입력칸이 없습니다. 나이스에서 [누가기록] 메뉴/탭을 열어 주세요.' };
      } else if (tas.length > 0) {
        tas.sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return (rb.width * rb.height) - (ra.width * ra.height);
        });
        targetEl = tas[0];
      }
    }

    if (!targetEl) return { ok: false, status: 'no_editor', reason: '입력 가능한 텍스트 칸을 찾지 못함' };

    const existing = String(targetEl.value || '').trim();
    if (cfg.fillStrategy === 'empty-only' && existing.length > 0) {
      return { ok: true, status: 'skipped_non_empty', existingLen: existing.length };
    }

    const finalText = (cfg.fillStrategy === 'append' && existing.length > 0)
      ? (existing + ' ' + cfg.inputText)
      : cfg.inputText;

    const ok = setNativeVal(targetEl, finalText);
    return {
      ok,
      status: ok ? 'filled' : 'write_failed',
      finalText,
      editorPt: toViewport(targetEl),
      verified: String(targetEl.value || '').includes(cfg.inputText.slice(0, 8)),
    };
  })(${JSON.stringify({ fillStrategy, inputText, isNugaMode })})`;

  const writeRes = await execInFrame(matchedFrame, writeValueScript, 1500);
  if (!writeRes) {
    return { ok: false, status: 'write_timeout', reason: '입력 시간 초과' };
  }
  if (writeRes.status === 'skipped_non_empty') {
    return { ok: true, status: 'skipped_non_empty' };
  }

  if (writeRes.editorPt && !writeRes.verified && !webContents.isDestroyed()) {
    try {
      await sendTrustedClick(webContents, writeRes.editorPt.vx, writeRes.editorPt.vy);
      await sleep(80);
      webContents.selectAll();
      await sleep(30);
      await webContents.insertText(writeRes.finalText || inputText);
      await sleep(60);
      return { ok: true, status: 'filled', method: 'native-insert' };
    } catch {
      // ignore
    }
  }

  return {
    ok: Boolean(writeRes.ok),
    status: writeRes.status || 'filled',
    reason: writeRes.reason || '',
  };
}

/**
 * 4세대 나이스 누가기록 화면의 왼쪽 [활동일자] 표(일자 · 시간표내역) 전체 자동 추출
 * - 1순위: eXBuilder6(cpr) 내부 Grid/DataSet 직접 조회
 * - 2순위: DOM .cl-grid 가상 스크롤 자동 순회 수집
 */
async function readNeisActivityDatesFromView(webContents) {
  if (!webContents || webContents.isDestroyed()) {
    return { ok: false, error: '열려 있는 나이스 탭이 없습니다. 먼저 나이스 [누가기록] 화면을 열어 주세요.', dates: [] };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, error: '나이스 화면 프레임을 찾지 못했습니다.', dates: [] };

  const script = `(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const clean = (s) => String(s ?? '').replace(/\\s+/g, ' ').trim();
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 12) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
    const parseDateInfo = (raw) => {
      const s = clean(raw);
      if (!s) return null;
      let y = ''; let m = ''; let d = ''; let dow = '';
      let match = s.match(/(20\\d{2})[.\\-/년\\s]+(\\d{1,2})[.\\-/월\\s]+(\\d{1,2})\\.?(?:\\(([일월화수목금토])\\))?/);
      if (match) {
        y = match[1];
        m = match[2].padStart(2, '0');
        d = match[3].padStart(2, '0');
        dow = match[4] || '';
      } else if (/^(20\\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])$/.test(s)) {
        y = s.slice(0, 4);
        m = s.slice(4, 6);
        d = s.slice(6, 8);
      } else {
        return null;
      }
      if (!dow) {
        const dt = new Date(Number(y), Number(m) - 1, Number(d));
        if (!Number.isNaN(dt.getTime())) dow = DAYS[dt.getDay()];
      }
      return {
        ymd: y + m + d,
        iso: y + '-' + m + '-' + d,
        label: y + '.' + m + '.' + d + '.' + (dow ? '(' + dow + ')' : ''),
      };
    };

    // 홈 대시보드(월간일정 / 학교일지/전달사항)가 열려 있으면 활동일자 표로 오인하지 않도록 즉시 중단!
    try {
      const bodyHead = (document.body ? (document.body.innerText || '') : '').slice(0, 1200);
      if (/학교일지|전달사항/.test(bodyHead) && !/활동일자|누가기록|시간표내역/.test(bodyHead)) {
        return { ok: false, dates: [], reason: 'home_dashboard' };
      }
    } catch {}
    let activeYmdHint = '';
    try {
      const bodyTxt = document.body ? (document.body.innerText || '') : '';
      const hm = bodyTxt.match(/활동일자\\s*[-:]\\s*(20\\d{2}[.\\-/]\\d{1,2}[.\\-/]\\d{1,2})/);
      if (hm) {
        const pi = parseDateInfo(hm[1]);
        if (pi) activeYmdHint = pi.ymd;
      }
    } catch {}

    // ==================== 1순위: eXBuilder6 (cpr) 활동일자 Grid/DataSet ====================
    try {
      const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
      if (plat && typeof plat.getAllRunningAppInstances === 'function') {
        const apps = plat.getAllRunningAppInstances() || [];
        let best = null;

        for (const app of apps) {
          const container = typeof app.getContainer === 'function' ? app.getContainer() : null;
          if (!container) continue;
          const children = typeof container.getAllRecursiveChildren === 'function'
            ? (container.getAllRecursiveChildren() || [])
            : [];

          for (const ctrl of children) {
            if (!ctrl || ctrl.type !== 'grid' || ctrl.visible === false) continue;
            const ds = ctrl.dataSet || (typeof ctrl.getDataSet === 'function' ? ctrl.getDataSet() : null);
            if (!ds || typeof ds.getRowCount !== 'function') continue;
            const rowCount = ds.getRowCount();
            if (rowCount <= 0 || rowCount > 400) continue;

            let dsCols = [];
            try { if (typeof ds.getColumnNames === 'function') dsCols = ds.getColumnNames() || []; } catch {}
            if (dsCols.length === 0) dsCols = Object.keys(ds.getRowData(0) || {});

            // 학생 명렬 그리드 및 학교일지/공지사항/업무요청 그리드 제외!
            if (dsCols.some((c) => /stuFlnm|stdntNm|stuInvlNo|ntc|bbs|bltn|notice|memo|diary|schlLog/i.test(c))) continue;
            // 학교일지/전달사항 표(제목 + 날짜 + 순번)는 actYmd/atndYmd가 없으므로 제외
            const hasActDateColName = dsCols.some((c) => /actYmd|atndYmd|nugaYmd|obsrvYmd|rcrdYmd|allTiYmd/i.test(c));
            const looksLikeNoticeGrid = dsCols.some((c) => /^sj$|nttSj|title|ttl|bdtCn/i.test(c)) && !hasActDateColName;
            if (looksLikeNoticeGrid) continue;

            // 날짜 열 찾기 (값 중 60% 이상이 유효한 20xx 날짜인 열)
            const sampleN = Math.min(rowCount, 15);
            let dateCol = '';
            for (const c of dsCols) {
              if (/brdt|birth/i.test(c)) continue;
              let hits = 0;
              for (let r = 0; r < sampleN; r++) {
                const v = (ds.getRowData(r) || {})[c];
                if (parseDateInfo(v)) hits++;
              }
              if (hits >= Math.max(1, Math.ceil(sampleN * 0.6))) {
                dateCol = c;
                break;
              }
            }
            if (!dateCol) continue;

            // 시간표내역 / 활동명 열 찾기 (rmkCn 최우선, actYmdNm 등 날짜 표시 열은 절대 제외!)
            const isDateLikeCol = (c) => /ymd|dte|date/i.test(c);
            let schedCol = dsCols.find((c) => c !== dateCol && !isDateLikeCol(c) && /^rmkCn$|tmtbl|timetable|sched|prid|act.*nm|act.*cn|ctnt|dtls|desc|sbjt|title|cn$/i.test(c)) || '';
            if (!schedCol) {
              let bestHits = 0;
              for (const c of dsCols) {
                if (c === dateCol || isDateLikeCol(c)) continue;
                let hits = 0;
                for (let r = 0; r < sampleN; r++) {
                  const v = clean((ds.getRowData(r) || {})[c]);
                  if (v && (/[가-힣]/.test(v) || /교시/.test(v)) && !parseDateInfo(v)) hits++;
                }
                if (hits > bestHits) { bestHits = hits; schedCol = c; }
              }
            }

            let visBoost = 0;
            try {
              const rect = typeof ctrl.getActualRect === 'function' ? ctrl.getActualRect() : null;
              if (rect && rect.width > 80 && rect.height > 60) visBoost = 1000;
            } catch {}

            let selectedRowIdx = -1;
            try {
              if (typeof ctrl.getSelectedRowIndices === 'function') {
                const sel = ctrl.getSelectedRowIndices() || [];
                if (sel.length > 0) selectedRowIdx = sel[0];
              }
            } catch {}

            const dates = [];
            for (let r = 0; r < rowCount; r++) {
              const row = ds.getRowData(r) || {};
              const pi = parseDateInfo(row[dateCol]);
              if (!pi) continue;
              const sched = schedCol ? clean(row[schedCol]) : '';
              dates.push({
                rowIdx: r,
                ymd: pi.ymd,
                iso: pi.iso,
                dateLabel: pi.label,
                schedule: sched,
                selected: r === selectedRowIdx || (selectedRowIdx === -1 && activeYmdHint && pi.ymd === activeYmdHint),
              });
            }
            if (dates.length === 0) continue;

            const score = visBoost + dates.length * 10 + (schedCol ? 200 : 0);
            if (!best || score > best.score) {
              best = { score, dates, dateCol, schedCol, dsCols: dsCols.slice(0, 20) };
            }
          }
        }

        if (best && best.dates.length > 0) {
          return {
            ok: true,
            source: 'cpr-dates',
            dates: best.dates,
            debug: { dateCol: best.dateCol, schedCol: best.schedCol, dsCols: best.dsCols, activeYmdHint },
          };
        }
      }
    } catch {}

    // ==================== 2순위: DOM .cl-grid 가상 스크롤 순회 (일자 · 시간표내역 표) ====================
    const clGrids = Array.from(document.querySelectorAll('.cl-grid')).filter(isVis);
    for (let gi = 0; gi < clGrids.length; gi++) {
      const grid = clGrids[gi];
      const hdrs = Array.from(grid.querySelectorAll('.cl-grid-header .cl-grid-cell')).filter(isVis).map((c) => clean(c.textContent));
      const dateColIdx = hdrs.findIndex((h) => /^일자$|활동일자/.test(h));
      const schedColIdx = hdrs.findIndex((h) => /시간표|내역|활동명|활동내용/.test(h));
      if (dateColIdx === -1) continue;
      if (hdrs.some((h) => /성명|이름|학생명|제목|요청내용/.test(h))) continue;

      const map = new Map();
      const collect = () => {
        let added = 0;
        const sigs = [];
        const rows = grid.querySelectorAll('.cl-grid-detail .cl-grid-row, .cl-grid-body .cl-grid-row');
        for (let ri = 0; ri < rows.length; ri++) {
          const cells = Array.from(rows[ri].querySelectorAll('.cl-grid-cell'));
          if (cells.length <= dateColIdx) continue;
          const pi = parseDateInfo(cells[dateColIdx].textContent);
          if (!pi) continue;
          const sched = (schedColIdx >= 0 && cells[schedColIdx]) ? clean(cells[schedColIdx].textContent) : '';
          const key = pi.ymd + '|' + sched;
          sigs.push(key);
          if (!map.has(key)) {
            const isSel = rows[ri].classList.contains('cl-selected') || (activeYmdHint && pi.ymd === activeYmdHint);
            map.set(key, {
              rowIdx: map.size,
              ymd: pi.ymd,
              iso: pi.iso,
              dateLabel: pi.label,
              schedule: sched,
              selected: Boolean(isSel),
            });
            added++;
          }
        }
        return { added, sig: sigs.join(';;') };
      };

      const detailEl = grid.querySelector('.cl-grid-detail') || grid;
      const scrollHost = [
        grid.querySelector('.cl-scrollbar.cl-vertical'),
        grid.querySelector('.cl-scrollbar'),
        detailEl,
        ...Array.from(grid.querySelectorAll('div')).filter((el) => el.scrollHeight > el.clientHeight + 20),
      ].find((el) => el && el.scrollHeight > el.clientHeight + 10) || null;

      if (scrollHost) {
        try { scrollHost.scrollTop = 0; scrollHost.dispatchEvent(new Event('scroll', { bubbles: true })); } catch {}
      }
      for (let up = 0; up < 15; up++) {
        const b = collect().sig;
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(22);
        if (collect().sig === b) break;
      }
      map.clear();

      let lastSig = collect().sig;
      let stale = 0;
      for (let step = 0; step < 60; step++) {
        if (scrollHost && scrollHost.scrollHeight > scrollHost.clientHeight + 5) {
          scrollHost.scrollTop = Math.min(scrollHost.scrollHeight, scrollHost.scrollTop + Math.max(120, Math.floor(scrollHost.clientHeight * 0.72)));
          scrollHost.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: 320, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(45);
        const cur = collect();
        if (cur.added === 0 && cur.sig === lastSig) {
          stale++;
          if (stale >= 3) break;
        } else {
          stale = 0;
          lastSig = cur.sig;
        }
      }

      const list = Array.from(map.values());
      if (list.length > 0) return { ok: true, source: 'cl-grid-dates', dates: list };
    }

    return { ok: false, dates: [] };
  })()`;

  let bestRes = null;
  for (const frame of frames) {
    const res = await execInFrame(frame, script, 9000);
    if (res && res.ok && Array.isArray(res.dates) && res.dates.length > 0) {
      if (!bestRes || res.dates.length > bestRes.dates.length) bestRes = res;
    }
  }

  if (bestRes) return bestRes;
  return {
    ok: false,
    error: '현재 나이스 화면에서 [활동일자] 표를 찾지 못했습니다. 나이스에서 [누가기록] 탭을 연 뒤 [조회]를 눌러 주세요.',
    dates: [],
  };
}

/**
 * 4세대 나이스 누가기록 화면의 왼쪽 [활동일자] 표에서 특정 일자 행을 선택·클릭
 */
async function selectNeisActivityDateInView(webContents, target = {}) {
  const targetYmd = String(target.ymd || target.iso || target.dateLabel || '').replace(/[^0-9]/g, '').slice(0, 8);
  const targetSched = String(target.schedule || '').replace(/\s+/g, ' ').trim();
  const targetRowIdx = typeof target.rowIdx === 'number' ? target.rowIdx : -1;

  if (!targetYmd) return { ok: false, reason: '선택할 활동일자가 비어 있습니다.' };
  if (!webContents || webContents.isDestroyed()) return { ok: false, reason: '열려 있는 나이스 탭이 없습니다.' };

  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, reason: '나이스 프레임을 찾지 못했습니다.' };

  const script = `(async (cfg) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const clean = (s) => String(s ?? '').replace(/\\s+/g, ' ').trim();
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 12 || r.height < 10) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };
    const extractYmd = (raw) => {
      const s = clean(raw);
      const m = s.match(/(20\\d{2})[.\\-/년\\s]+(\\d{1,2})[.\\-/월\\s]+(\\d{1,2})/);
      if (m) return m[1] + m[2].padStart(2, '0') + m[3].padStart(2, '0');
      if (/^(20\\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\\d|3[01])$/.test(s)) return s;
      return '';
    };
    const toViewport = (el) => {
      const r = el.getBoundingClientRect();
      let vx = r.left + Math.min(r.width / 2, 60);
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
      return { vx, vy };
    };
    const clickEl = (el) => {
      try { el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch {}
      const r = el.getBoundingClientRect();
      const common = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
      el.dispatchEvent(new MouseEvent('mousedown', common));
      el.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
      el.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
    };

    // 1순위: eXBuilder6 (cpr) 활동일자 그리드에서 행 선택 + 스크롤
    try {
      const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
      if (plat && typeof plat.getAllRunningAppInstances === 'function') {
        const apps = plat.getAllRunningAppInstances() || [];
        for (const app of apps) {
          const container = typeof app.getContainer === 'function' ? app.getContainer() : null;
          if (!container) continue;
          const children = typeof container.getAllRecursiveChildren === 'function'
            ? (container.getAllRecursiveChildren() || [])
            : [];
          for (const ctrl of children) {
            if (!ctrl || ctrl.type !== 'grid' || ctrl.visible === false) continue;
            const ds = ctrl.dataSet || (typeof ctrl.getDataSet === 'function' ? ctrl.getDataSet() : null);
            if (!ds || typeof ds.getRowCount !== 'function') continue;
            const rowCount = ds.getRowCount();
            if (rowCount <= 0 || rowCount > 400) continue;

            let dsCols = [];
            try { if (typeof ds.getColumnNames === 'function') dsCols = ds.getColumnNames() || []; } catch {}
            if (dsCols.length === 0) dsCols = Object.keys(ds.getRowData(0) || {});
            if (dsCols.some((c) => /stuFlnm|stdntNm|stuInvlNo/i.test(c))) continue;

            let dateCol = '';
            const sampleN = Math.min(rowCount, 12);
            for (const c of dsCols) {
              if (/brdt|birth/i.test(c)) continue;
              let hits = 0;
              for (let r = 0; r < sampleN; r++) {
                if (extractYmd((ds.getRowData(r) || {})[c])) hits++;
              }
              if (hits >= Math.max(1, Math.ceil(sampleN * 0.6))) { dateCol = c; break; }
            }
            if (!dateCol) continue;

            let bestIdx = -1;
            let bestScore = 0;
            for (let r = 0; r < rowCount; r++) {
              const row = ds.getRowData(r) || {};
              if (extractYmd(row[dateCol]) !== cfg.targetYmd) continue;
              let sc = 100;
              if (cfg.targetSched) {
                const rowStr = Object.values(row).map((v) => clean(v)).join(' ');
                if (rowStr.includes(cfg.targetSched)) sc += 100;
              }
              if (cfg.targetRowIdx >= 0 && r === cfg.targetRowIdx) sc += 50;
              if (sc > bestScore) { bestScore = sc; bestIdx = r; }
            }
            if (bestIdx === -1) continue;

            try { if (typeof ctrl.focusCell === 'function') ctrl.focusCell(bestIdx, 0); } catch {}
            try { if (typeof ctrl.selectRows === 'function') ctrl.selectRows([bestIdx], true); } catch {}
            await wait(120);

            // 포커스된 날짜 셀의 화면 좌표도 찾아 신뢰 클릭 보강
            let clickPt = null;
            const clGrids = Array.from(document.querySelectorAll('.cl-grid')).filter(isVis);
            for (const g of clGrids) {
              const rows = g.querySelectorAll('.cl-grid-detail .cl-grid-row, .cl-grid-body .cl-grid-row');
              for (const rowEl of rows) {
                const cells = Array.from(rowEl.querySelectorAll('.cl-grid-cell'));
                const dateCell = cells.find((c) => extractYmd(c.textContent) === cfg.targetYmd);
                if (dateCell) {
                  if (!cfg.targetSched || clean(rowEl.textContent).includes(cfg.targetSched)) {
                    clickEl(dateCell);
                    clickPt = toViewport(dateCell);
                    break;
                  }
                }
              }
              if (clickPt) break;
            }

            return { ok: true, method: 'cpr-select', rowIdx: bestIdx, clickPt };
          }
        }
      }
    } catch {}

    // 2순위: DOM .cl-grid 가상 스크롤 탐색 후 클릭
    const clGrids = Array.from(document.querySelectorAll('.cl-grid')).filter(isVis);
    for (const g of clGrids) {
      const hdrs = Array.from(g.querySelectorAll('.cl-grid-header .cl-grid-cell')).filter(isVis).map((c) => clean(c.textContent));
      const dateColIdx = hdrs.findIndex((h) => /^일자$|활동일자|^날짜$/.test(h));
      if (dateColIdx === -1 || hdrs.some((h) => /성명|이름|학생명/.test(h))) continue;

      const findVisibleDateCell = () => {
        const rows = g.querySelectorAll('.cl-grid-detail .cl-grid-row, .cl-grid-body .cl-grid-row');
        for (const rowEl of rows) {
          const cells = Array.from(rowEl.querySelectorAll('.cl-grid-cell'));
          if (cells.length <= dateColIdx) continue;
          if (extractYmd(cells[dateColIdx].textContent) === cfg.targetYmd) {
            if (!cfg.targetSched || clean(rowEl.textContent).includes(cfg.targetSched)) {
              clickEl(cells[dateColIdx]);
              return toViewport(cells[dateColIdx]);
            }
          }
        }
        return null;
      };

      let pt = findVisibleDateCell();
      if (pt) return { ok: true, method: 'dom-click', clickPt: pt };

      const detailEl = g.querySelector('.cl-grid-detail') || g;
      const scrollHost = [
        g.querySelector('.cl-scrollbar.cl-vertical'),
        g.querySelector('.cl-scrollbar'),
        detailEl,
      ].find((el) => el && el.scrollHeight > el.clientHeight + 10) || null;

      if (scrollHost) { try { scrollHost.scrollTop = 0; scrollHost.dispatchEvent(new Event('scroll', { bubbles: true })); } catch {} }
      for (let up = 0; up < 14; up++) {
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -700, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(20);
      }
      pt = findVisibleDateCell();
      if (pt) return { ok: true, method: 'dom-vscroll', clickPt: pt };

      for (let step = 0; step < 55; step++) {
        if (scrollHost && scrollHost.scrollHeight > scrollHost.clientHeight + 5) {
          scrollHost.scrollTop = Math.min(scrollHost.scrollHeight, scrollHost.scrollTop + Math.max(120, Math.floor(scrollHost.clientHeight * 0.7)));
          scrollHost.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        detailEl.dispatchEvent(new WheelEvent('wheel', { deltaY: 320, deltaMode: 0, bubbles: true, cancelable: true }));
        await wait(45);
        pt = findVisibleDateCell();
        if (pt) return { ok: true, method: 'dom-vscroll', clickPt: pt };
      }
    }

    return { ok: false, reason: '활동일자 행을 찾지 못했습니다.' };
  })(${JSON.stringify({ targetYmd, targetSched, targetRowIdx })})`;

  for (const frame of frames) {
    const res = await execInFrame(frame, script, 7000);
    if (res && res.ok) {
      if (res.clickPt) {
        await sendTrustedClick(webContents, res.clickPt.vx, res.clickPt.vy);
      }
      await sleep(190);
      const alertCheck = await checkAndDismissNeisAlertInView(webContents, { dismissOnPermission: true });
      if (alertCheck && alertCheck.permissionError) {
        return { ok: false, permissionError: true, reason: alertCheck.text || '자료권한이 존재하지 않습니다. [CM000]' };
      }
      return { ok: true, method: res.method, rowIdx: res.rowIdx };
    }
  }

  return { ok: false, reason: `나이스 활동일자 표에서 '${target.dateLabel || targetYmd}' 행을 찾지 못했습니다.` };
}

/**
 * 4세대 나이스 화면 내 상단 서브탭 / 프로세스 스텝 버튼(예: [동아리활동관리] 스텝 / [누가기록] / [학생부자료기록] / [출결특기사항등록]) 자동 전환
 */
async function clickNeisSubTabInView(webContents, tabLabel = '누가기록', options = {}) {
  const { isStepperButton = false } = options || {};
  const targets = (Array.isArray(tabLabel) ? tabLabel : [tabLabel])
    .map((s) => String(s || '').replace(/\s+/g, '').trim())
    .filter(Boolean);
  if (targets.length === 0 || !webContents || webContents.isDestroyed()) {
    return { ok: false, reason: '대상 탭 이름이 없거나 나이스 탭이 닫혀 있습니다.' };
  }
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, reason: '나이스 프레임을 찾지 못했습니다.' };

  const script = `((cfg) => {
    const targetList = cfg.targets || [];
    const isStepper = Boolean(cfg.isStepperButton);
    const clean = (s) => String(s || '').replace(/\\s+/g, '').trim();
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 16 || r.height > 76) return false;
      if (r.right <= 0 || r.bottom <= 0) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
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
      return { vx, vy };
    };

    const selectors = [
      '.cl-tabfolder-item',
      '[role="tab"]',
      '.cl-button',
      'button',
      'a',
      'li',
      'div[tabindex]',
      '.cl-group',
      '.cl-container',
      '.cl-output',
      'span',
    ];
    // 스텝 버튼 모드: 같은 가로줄에 '이수시간기준등록' / '동아리활동출결관리'가 있는 Y좌표를 기준선으로 탐지
    let stepperRowY = -1;
    if (isStepper) {
      const peers = Array.from(document.querySelectorAll('.cl-button, .cl-group, .cl-output, button, div, span'));
      for (const p of peers) {
        if (!isVis(p)) continue;
        const pt = clean(p.textContent);
        if (pt === '이수시간기준등록' || pt === '동아리활동출결관리') {
          const pr = p.getBoundingClientRect();
          if (pr.top >= 25 && pr.top <= 280) {
            stepperRowY = pr.top + pr.height / 2;
            break;
          }
        }
      }
    }

    const activeClassRe = /(?:^|[\\s_-])(?:cl-selected|selected|active|is-active|current|on)(?:$|[\\s_-])/i;
    const cands = [];
    for (const sel of selectors) {
      const els = Array.from(document.querySelectorAll(sel));
      for (const el of els) {
        if (!isVis(el)) continue;
        const txt = clean(el.textContent);
        if (!txt || txt.length > 22) continue;
        const r = el.getBoundingClientRect();
        const cls = String(el.className || '') + ' ' + String((el.parentElement && el.parentElement.className) || '');
        if (isStepper) {
          // 상단 좌측 화면 타이틀('▪ 동아리활동관리')이나 브레드크럼('...동아리활동관리') 제외!
          if (/title|breadcrumb|navi|path|header-tit/i.test(cls) || /^h[1-6]$/i.test(el.tagName)) continue;
          if (r.left < 240 || r.top < 30 || r.top > 280) continue;
        }
        const isTabClass = /tab|cl-tabfolder|step|cl-button/i.test(cls);
        const exactIdx = targetList.indexOf(txt);
        const partialIdx = exactIdx === -1 && isTabClass
          ? targetList.findIndex((t) => txt.includes(t) || t.includes(txt))
          : -1;
        if (exactIdx >= 0 || partialIdx >= 0) {
          const alreadyActive = isStepper
            ? (/(?:^|[\\s_-])(?:cl-selected|selected|is-active)(?:$|[\\s_-])/i.test(String(el.className || '')) || el.getAttribute('aria-selected') === 'true')
            : (activeClassRe.test(String(el.className || '')) || el.getAttribute('aria-selected') === 'true');
          const matchBonus = exactIdx >= 0 ? (600 - exactIdx * 40) : (250 - partialIdx * 40);
          const cy = r.top + r.height / 2;
          const sameStepperRow = isStepper && stepperRowY > 0 && Math.abs(cy - stepperRowY) <= 28;
          // 스텝 버튼 모드에서는 '이수시간기준등록'과 같은 줄의 우측 카드 버튼 최우선!
          const stepperBonus = isStepper
            ? ((sameStepperRow ? 1200 : 0) + (r.width >= 90 && r.height >= 24 ? 350 : 0) + (r.left >= 500 ? 250 : 0))
            : -r.width * 0.1;
          const score = matchBonus + (isTabClass ? 500 : 100) + (r.top < 360 ? 200 : 0) + stepperBonus;
          cands.push({ el, score, alreadyActive });
        }
      }
    }
    if (cands.length === 0) return { found: false };
    cands.sort((a, b) => b.score - a.score);
    const best = cands[0];
    if (!best.alreadyActive) {
      const r = best.el.getBoundingClientRect();
      const common = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
      best.el.dispatchEvent(new MouseEvent('mousedown', common));
      best.el.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
      best.el.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
    }
    return { found: true, alreadyActive: best.alreadyActive, clickPt: toViewport(best.el) };
  })(${JSON.stringify({ targets, isStepperButton })})`;

  for (const frame of frames) {
    const res = await execInFrame(frame, script, 2000);
    if (res && res.found) {
      if (!res.alreadyActive && res.clickPt) {
        await sendTrustedClick(webContents, res.clickPt.vx, res.clickPt.vy);
        await sleep(750);
      }
      return { ok: true, alreadyActive: Boolean(res.alreadyActive) };
    }
  }
  return { ok: false, reason: `현재 나이스 화면에서 [${tabLabel}] 탭을 찾지 못했습니다.` };
}

/**
 * 현재 열려 있는 4세대 나이스 화면의 활성 제목(예: 자율·자치활동관리 / 동아리활동관리 / 진로활동관리 / 행동특성및종합의견) 탐지
 */
async function probeNeisCurrentScreenInView(webContents) {
  if (!webContents || webContents.isDestroyed()) return { ok: false, title: '', hasStudentRows: false, hasDateRows: false };
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, title: '', hasStudentRows: false, hasDateRows: false };

  const script = `(() => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 12) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
    };

    const titles = [];
    // 1) eXBuilder6 MDI 활성 탭 또는 상단 화면 타이틀
    const titleSels = [
      '.cl-mdifolder-item.cl-selected',
      '.cl-tabfolder-item.cl-selected',
      '[class*="title"]',
      'h1', 'h2', 'h3', 'h4',
    ];
    for (const sel of titleSels) {
      const els = Array.from(document.querySelectorAll(sel));
      for (const el of els) {
        if (!isVis(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.top > 360 || r.height > 70) continue;
        const t = clean(el.textContent);
        if (t && t.length >= 2 && t.length <= 40 && !titles.includes(t)) {
          titles.push(t);
        }
      }
    }

    let hasStudentRows = false;
    let hasDateRows = false;
    const isCprCtrlVisible = (ctrl, appInst) => {
      try {
        let cur = ctrl;
        let curApp = appInst || (typeof ctrl.getAppInstance === 'function' ? ctrl.getAppInstance() : null);
        let guard = 0;
        while (cur && guard++ < 40) {
          if (cur.visible === false) return false;
          const parent = typeof cur.getParent === 'function' ? cur.getParent() : null;
          if (parent && (parent.type === 'tabfolder' || parent.type === 'mdifolder') && typeof parent.getSelectedTabItem === 'function') {
            const selItem = parent.getSelectedTabItem();
            if (selItem && selItem.content && selItem.content !== cur) return false;
          }
          if (!parent && curApp && typeof curApp.getHost === 'function') {
            const host = curApp.getHost();
            if (host && host !== cur) {
              cur = host;
              curApp = typeof host.getAppInstance === 'function' ? host.getAppInstance() : null;
              continue;
            }
          }
          cur = parent;
        }
        if (typeof ctrl.getActualRect === 'function') {
          const r = ctrl.getActualRect();
          if (r && (r.width <= 40 || r.height <= 20)) return false;
        }
        const domEl = (typeof ctrl.getElement === 'function' ? ctrl.getElement() : null)
          || (ctrl.id ? document.getElementById(ctrl.id) : null);
        if (domEl && domEl.getBoundingClientRect) {
          const dr = domEl.getBoundingClientRect();
          if (dr.width <= 40 || dr.height <= 20) return false;
        }
      } catch {}
      return true;
    };
    try {
      const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
      if (plat && typeof plat.getAllRunningAppInstances === 'function') {
        for (const app of (plat.getAllRunningAppInstances() || [])) {
          const cont = typeof app.getContainer === 'function' ? app.getContainer() : null;
          if (!cont || typeof cont.getAllRecursiveChildren !== 'function') continue;
          for (const ctrl of (cont.getAllRecursiveChildren() || [])) {
            if (!ctrl || ctrl.type !== 'grid' || !isCprCtrlVisible(ctrl, app)) continue;
            const ds = ctrl.dataSet || (typeof ctrl.getDataSet === 'function' ? ctrl.getDataSet() : null);
            if (!ds || typeof ds.getRowCount !== 'function' || ds.getRowCount() <= 0) continue;
            let cols = [];
            try { cols = ds.getColumnNames() || []; } catch {}
            if (cols.some((c) => /stuFlnm|stdntNm|stuInvlNo/i.test(c))) hasStudentRows = true;
            else if (cols.some((c) => /actYmd|ymd|dte|date/i.test(c)) && !cols.some((c) => /ntc|bbs|notice/i.test(c))) hasDateRows = true;
          }
        }
      }
    } catch {}

    // 2차 인증 / 본인인증 / 공동인증서 / 간편인증 / 비밀번호 재확인 모달 감지
    let needsSecondAuth = false;
    try {
      const authRe = /2차\\s*인증|추가\\s*인증|본인\\s*인증|본인\\s*확인|간편\\s*인증|모바일\\s*인증|보안\\s*인증|공동인증서|금융인증서|교육부인증|EPKI|GPKI|디지털원패스|인증서\\s*(?:선택|암호|로그인)|인증\\s*수단|전자서명|인증번호\\s*입력|교원\\s*인증/i;
      const dialogs = Array.from(document.querySelectorAll('.cl-dialog, [role="dialog"], .modal, .popup, .layer_pop, [class*="auth"], [class*="cert"]')).filter(isVis);
      for (const dlg of dialogs) {
        const txt = clean(dlg.textContent).slice(0, 600);
        if (authRe.test(txt)) {
          needsSecondAuth = true;
          break;
        }
      }
      if (!needsSecondAuth) {
        const pwds = Array.from(document.querySelectorAll('input[type="password"]')).filter(isVis);
        if (pwds.length > 0) needsSecondAuth = true;
      }
      if (!needsSecondAuth && titles.some((t) => authRe.test(t))) {
        needsSecondAuth = true;
      }
    } catch {}

    return { ok: true, title: titles.join(' | '), hasStudentRows, hasDateRows, needsSecondAuth };
  })()`;

  const merged = { ok: false, title: '', hasStudentRows: false, hasDateRows: false, needsSecondAuth: false };
  const parts = [];
  for (const frame of frames) {
    const r = await execInFrame(frame, script, 1500);
    if (r && r.ok) {
      merged.ok = true;
      if (r.title) parts.push(r.title);
      if (r.hasStudentRows) merged.hasStudentRows = true;
      if (r.hasDateRows) merged.hasDateRows = true;
      if (r.needsSecondAuth) merged.needsSecondAuth = true;
    }
  }
  merged.title = parts.join(' | ');
  return merged;
}

/**
 * 4세대 나이스 활성 화면의 필수 조회 조건(미선택 콤보박스) 자동 선택 + [조회] 버튼 클릭
 */
async function clickNeisSearchButtonInView(webContents, options = {}) {
  const {
    preferredSubject = '',
    forcePickAll = false,
    allowAutoPickCombo = true,
  } = options || {};
  if (!webContents || webContents.isDestroyed()) return { ok: false };
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false };

  const script = `(async (cfg) => {
    const clean = (s) => String(s || '').replace(/\\s+/g, '').trim();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 16 || r.height > 64) return false;
      if (r.right <= 0 || r.bottom <= 0) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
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
      return { vx, vy };
    };
    const isCprCtrlVisible = (ctrl, appInst) => {
      try {
        let cur = ctrl;
        let curApp = appInst || (typeof ctrl.getAppInstance === 'function' ? ctrl.getAppInstance() : null);
        let guard = 0;
        while (cur && guard++ < 40) {
          if (cur.visible === false) return false;
          const parent = typeof cur.getParent === 'function' ? cur.getParent() : null;
          if (parent && (parent.type === 'tabfolder' || parent.type === 'mdifolder') && typeof parent.getSelectedTabItem === 'function') {
            const selItem = parent.getSelectedTabItem();
            if (selItem && selItem.content && selItem.content !== cur) return false;
          }
          if (!parent && curApp && typeof curApp.getHost === 'function') {
            const host = curApp.getHost();
            if (host && host !== cur) {
              cur = host;
              curApp = typeof host.getAppInstance === 'function' ? host.getAppInstance() : null;
              continue;
            }
          }
          cur = parent;
        }
        if (typeof ctrl.getActualRect === 'function') {
          const r = ctrl.getActualRect();
          if (r && (r.width <= 12 || r.height <= 12)) return false;
        }
        const domEl = (typeof ctrl.getElement === 'function' ? ctrl.getElement() : null)
          || (ctrl.id ? document.getElementById(ctrl.id) : null);
        if (domEl && domEl.getBoundingClientRect) {
          const dr = domEl.getBoundingClientRect();
          if (dr.width <= 12 || dr.height <= 12) return false;
        }
      } catch {}
      return true;
    };

    const pickedCombos = [];
    const cprButtons = [];

    // 1) eXBuilder6 (cpr) 활성 화면 상단 조회 조건 콤보박스 중 미선택 항목('선택' / 빈값) 자동 선택
    try {
      const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
      if (plat && typeof plat.getAllRunningAppInstances === 'function') {
        const combos = [];
        for (const app of (plat.getAllRunningAppInstances() || [])) {
          const cont = typeof app.getContainer === 'function' ? app.getContainer() : null;
          if (!cont || typeof cont.getAllRecursiveChildren !== 'function') continue;
          for (const ctrl of (cont.getAllRecursiveChildren() || [])) {
            if (!ctrl || !isCprCtrlVisible(ctrl, app)) continue;
            if (ctrl.enabled === false || ctrl.readOnly === true) continue;
            const domEl = (typeof ctrl.getElement === 'function' ? ctrl.getElement() : null)
              || (ctrl.id ? document.getElementById(ctrl.id) : null);
            const rect = domEl && domEl.getBoundingClientRect
              ? domEl.getBoundingClientRect()
              : (typeof ctrl.getActualRect === 'function' ? ctrl.getActualRect() : null);
            if (!rect || rect.top > 480) continue;

            if (ctrl.type === 'combobox' && rect.top < 420) {
              combos.push({ ctrl, rect });
            } else if (ctrl.type === 'button') {
              const lbl = clean(ctrl.value || ctrl.text || (domEl ? domEl.textContent : ''));
              if (/^(?:조회|검색)(?:\\(.*\\))?$/.test(lbl)) {
                const isExact = lbl === '조회';
                const score = (isExact ? 600 : 200) + (rect.left > 240 ? 200 : 50) + (rect.top < 360 ? 150 : 0) - rect.top * 0.2;
                cprButtons.push({ ctrl, domEl, rect, score, lbl });
              }
            }
          }
        }

        // 좌→우, 상→하 순으로 미선택 콤보 자동 채우기 (담임 1개 학급 화면에서는 학년/반 오선택 방지를 위해 건너뜀!)
        if (cfg.allowAutoPickCombo) {
          combos.sort((a, b) => (Math.abs(a.rect.top - b.rect.top) > 18 ? a.rect.top - b.rect.top : a.rect.left - b.rect.left));
          const prefSubj = clean(cfg.preferredSubject || '');
          for (const { ctrl } of combos) {
            try {
              const curVal = clean(ctrl.value);
              const selItems = typeof ctrl.getSelection === 'function' ? (ctrl.getSelection() || []) : [];
              const curLbl = selItems[0] ? clean(selItems[0].label || selItems[0].text || '') : '';
              const isPlaceholder = !curVal
                || /^-?선택-?$/.test(curLbl)
                || (cfg.forcePickAll && /^-?전체-?$/.test(curLbl));
              if (!isPlaceholder) continue;

              const items = typeof ctrl.getItems === 'function' ? (ctrl.getItems() || []) : [];
              const realItems = items.filter((it) => {
                const v = clean(it && it.value);
                const l = clean((it && (it.label || it.text)) || '');
                if (!v) return false;
                if (/^-?(?:선택|전체)-?$/.test(l)) return false;
                return true;
              });
              if (realItems.length === 0) continue;

              let targetItem = realItems[0];
              if (prefSubj) {
                const matched = realItems.find((it) => clean((it && (it.label || it.text)) || '').includes(prefSubj));
                if (matched) targetItem = matched;
              }
              const realIdx = items.indexOf(targetItem);
              if (typeof ctrl.selectItem === 'function' && realIdx >= 0) {
                ctrl.selectItem(realIdx);
              } else {
                ctrl.value = targetItem.value;
              }
              if (typeof ctrl.redraw === 'function') ctrl.redraw();
              pickedCombos.push(clean(targetItem.label || targetItem.value));
              await wait(280);
            } catch {}
          }
        }
      }
    } catch {}

    // 2) 활성 cpr [조회] 버튼 최우선 클릭 (배경 MDI 탭의 학교일지 조회 버튼 오클릭 방지!)
    if (cprButtons.length > 0) {
      cprButtons.sort((a, b) => b.score - a.score);
      const best = cprButtons[0];
      if (best.domEl && isVis(best.domEl)) {
        return { found: true, method: 'cpr-dom-pt', clickPt: toViewport(best.domEl), pickedCombos };
      }
      if (typeof best.ctrl.click === 'function') {
        try {
          best.ctrl.click();
          return { found: true, method: 'cpr-click', clickPt: null, pickedCombos };
        } catch {}
      }
    }

    // 3) DOM 폴백: 현재 보이는 [조회] 버튼 탐색
    const cands = [];
    const els = Array.from(document.querySelectorAll('.cl-button, button, a, div[role="button"]'));
    for (const el of els) {
      if (!isVis(el) || el.disabled || /disabled/i.test(String(el.className || ''))) continue;
      const txt = clean(el.textContent);
      if (!/^(?:조회|검색)$/.test(txt)) continue;
      const r = el.getBoundingClientRect();
      if (r.top > 560) continue;
      const score = (txt === '조회' ? 400 : 100) + (r.left > 240 ? 200 : 50) + (r.top < 360 ? 150 : 0) - r.top * 0.2;
      cands.push({ el, score });
    }
    if (cands.length === 0) return { found: false, pickedCombos };
    cands.sort((a, b) => b.score - a.score);
    return { found: true, method: 'dom-pt', clickPt: toViewport(cands[0].el), pickedCombos };
  })(${JSON.stringify({ preferredSubject, forcePickAll, allowAutoPickCombo })})`;

  for (const frame of frames) {
    const res = await execInFrame(frame, script, 3500);
    if (res && res.found) {
      if (res.clickPt) await sendTrustedClick(webContents, res.clickPt.vx, res.clickPt.vy);
      await sleep(750);
      const alertCheck = await checkAndDismissNeisAlertInView(webContents, { dismissOnPermission: true });
      if (alertCheck && alertCheck.permissionError) {
        return { ok: false, permissionError: true, reason: alertCheck.text || '자료권한이 존재하지 않습니다. [CM000]' };
      }
      if (alertCheck && alertCheck.requiredFieldError) {
        return { ok: false, requiredFieldError: true, reason: alertCheck.text || '필수 입력 항목 로딩 중' };
      }
      return { ok: true, method: res.method, pickedCombos: res.pickedCombos || [] };
    }
  }
  return { ok: false };
}

/**
 * 4세대 나이스 알림 다이얼로그(예: "[안내] : 자료권한이 존재하지 않습니다. [CM000]") 감지 및 선택적 [확인] 닫기
 */
async function checkAndDismissNeisAlertInView(webContents, { dismissOnPermission = true } = {}) {
  if (!webContents || webContents.isDestroyed()) return { found: false, permissionError: false, text: '' };
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { found: false, permissionError: false, text: '' };

  const script = `((cfg) => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isVis = (el) => {
      if (!el || !el.getBoundingClientRect) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 80 || r.height < 40) return false;
      const st = window.getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && st.opacity !== '0';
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
      return { vx, vy };
    };

    const permRe = /자료권한이\\s*존재하지\\s*않|권한이\\s*없|CM000|접근\\s*권한/i;
    const reqRe = /필수\\s*입력입니다|선택해\\s*주세요|선택하시기\\s*바랍니다/i;
    const dialogs = Array.from(document.querySelectorAll('.cl-dialog, [role="dialog"], .modal, .popup')).filter(isVis);
    for (const dlg of dialogs) {
      const txt = clean(dlg.textContent).slice(0, 400);
      if (!txt) continue;
      const isPerm = permRe.test(txt);
      const isReq = !isPerm && reqRe.test(txt);
      if (isPerm || isReq) {
        let okPt = null;
        if (cfg.dismissOnPermission || isReq) {
          const btns = Array.from(dlg.querySelectorAll('.cl-button, button, a, div[role="button"]')).filter(isVis);
          const okBtn = btns.find((b) => /^확인$|^닫기$/.test(clean(b.textContent)));
          if (okBtn) {
            const r = okBtn.getBoundingClientRect();
            const common = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, buttons: 1 };
            okBtn.dispatchEvent(new MouseEvent('mousedown', common));
            okBtn.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }));
            okBtn.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }));
            okPt = toViewport(okBtn);
          }
        }
        return { found: true, permissionError: isPerm, requiredFieldError: isReq, text: txt, okPt };
      }
    }
    return { found: false, permissionError: false, requiredFieldError: false, text: '' };
  })(${JSON.stringify({ dismissOnPermission })})`;

  for (const frame of frames) {
    const res = await execInFrame(frame, script, 1200);
    if (res && res.found) {
      if (res.okPt) {
        await sendTrustedClick(webContents, res.okPt.vx, res.okPt.vy);
        await sleep(180);
      }
      return { found: true, permissionError: Boolean(res.permissionError), requiredFieldError: Boolean(res.requiredFieldError), text: res.text || '' };
    }
  }
  return { found: false, permissionError: false, requiredFieldError: false, text: '' };
}

/**
 * 4세대 나이스 활성 화면 상단의 부서명(동아리)·반·과목·강의실 드롭다운(ComboBox) 목록 읽기
 */
async function readNeisFilterGroupsInView(webContents) {
  if (!webContents || webContents.isDestroyed()) return { ok: false, groups: [] };
  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, groups: [] };

  const script = `(() => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const isCprCtrlVisible = (ctrl, appInst) => {
      try {
        let cur = ctrl;
        let curApp = appInst || (typeof ctrl.getAppInstance === 'function' ? ctrl.getAppInstance() : null);
        let guard = 0;
        while (cur && guard++ < 40) {
          if (cur.visible === false) return false;
          const parent = typeof cur.getParent === 'function' ? cur.getParent() : null;
          if (parent && (parent.type === 'tabfolder' || parent.type === 'mdifolder') && typeof parent.getSelectedTabItem === 'function') {
            const selItem = parent.getSelectedTabItem();
            if (selItem && selItem.content && selItem.content !== cur) return false;
          }
          if (!parent && curApp && typeof curApp.getHost === 'function') {
            const host = curApp.getHost();
            if (host && host !== cur) {
              cur = host;
              curApp = typeof host.getAppInstance === 'function' ? host.getAppInstance() : null;
              continue;
            }
          }
          cur = parent;
        }
        if (typeof ctrl.getActualRect === 'function') {
          const r = ctrl.getActualRect();
          if (r && (r.width <= 12 || r.height <= 12)) return false;
        }
        const domEl = (typeof ctrl.getElement === 'function' ? ctrl.getElement() : null)
          || (ctrl.id ? document.getElementById(ctrl.id) : null);
        if (domEl && domEl.getBoundingClientRect) {
          const dr = domEl.getBoundingClientRect();
          if (dr.width <= 12 || dr.height <= 12) return false;
        }
      } catch {}
      return true;
    };

    const labels = [];
    try {
      const lblEls = Array.from(document.querySelectorAll('.cl-output, label, span, th'));
      for (const el of lblEls) {
        if (!el || !el.getBoundingClientRect) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 10 || r.width > 160 || r.height < 10 || r.height > 48 || r.top > 440) continue;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
        const t = clean(el.textContent).replace(/^(?:필수\\s*입력|\\*)+/g, '').trim();
        if (!t || t.length > 16) continue;
        labels.push({ text: t, left: r.left, right: r.right, cy: r.top + r.height / 2 });
      }
    } catch {}

    const findLeftLabel = (rect) => {
      if (!rect) return '';
      const cy = rect.top + rect.height / 2;
      let best = '';
      let bestDist = 9999;
      for (const l of labels) {
        if (Math.abs(l.cy - cy) > 22) continue;
        const dist = rect.left - l.right;
        if (dist >= -10 && dist <= 130 && dist < bestDist) {
          bestDist = dist;
          best = l.text;
        }
      }
      return best;
    };

    const rawCombos = [];
    try {
      const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
      if (plat && typeof plat.getAllRunningAppInstances === 'function') {
        for (const app of (plat.getAllRunningAppInstances() || [])) {
          const cont = typeof app.getContainer === 'function' ? app.getContainer() : null;
          if (!cont || typeof cont.getAllRecursiveChildren !== 'function') continue;
          for (const ctrl of (cont.getAllRecursiveChildren() || [])) {
            if (!ctrl || ctrl.type !== 'combobox' || !isCprCtrlVisible(ctrl, app)) continue;
            if (ctrl.enabled === false || ctrl.readOnly === true) continue;
            const domEl = (typeof ctrl.getElement === 'function' ? ctrl.getElement() : null)
              || (ctrl.id ? document.getElementById(ctrl.id) : null);
            const rect = domEl && domEl.getBoundingClientRect
              ? domEl.getBoundingClientRect()
              : (typeof ctrl.getActualRect === 'function' ? ctrl.getActualRect() : null);
            if (!rect || rect.top > 420) continue;

            const items = typeof ctrl.getItems === 'function' ? (ctrl.getItems() || []) : [];
            const realItems = [];
            for (const it of items) {
              const val = String((it && it.value) ?? '').trim();
              const lbl = clean((it && (it.label || it.text)) || val);
              if (!val || !lbl) continue;
              if (/^-?\\s*(?:선택|전체)\\s*-?$/.test(lbl)) continue;
              realItems.push({ value: val, label: lbl });
            }
            if (realItems.length === 0) continue;

            const comboLabel = findLeftLabel(rect) || clean(ctrl.fieldLabel || '');
            const isMetaCombo = /학년도|학기|구분|기준|정렬|상태|출력|보기/.test(comboLabel)
              || realItems.every((x) => /^20\\d{2}$/.test(x.label) || /^[12]학기$/.test(x.label));
            if (isMetaCombo) continue;

            const sel = typeof ctrl.getSelection === 'function' ? (ctrl.getSelection() || []) : [];
            const currentValue = String((sel[0] && sel[0].value) ?? ctrl.value ?? '').trim();
            const currentLabel = clean((sel[0] && (sel[0].label || sel[0].text)) || '');
            const isTargetLabel = /부서명|동아리|부서|강의실|과목|교과|학급|반|학년/.test(comboLabel);

            if (realItems.length >= 2 || isTargetLabel) {
              rawCombos.push({
                top: rect.top,
                left: rect.left,
                comboLabel: comboLabel || '선택 항목',
                currentValue,
                currentLabel,
                items: realItems,
                priority: /부서명|동아리|부서/.test(comboLabel) ? 300
                  : /강의실|학급|반/.test(comboLabel) ? 260
                    : /과목|교과/.test(comboLabel) ? 220
                      : /학년/.test(comboLabel) ? 140
                        : 100,
              });
            }
          }
        }
      }
    } catch {}

    rawCombos.sort((a, b) => (Math.abs(a.top - b.top) > 18 ? a.top - b.top : a.left - b.left));
    const groups = rawCombos.map((c, idx) => ({
      comboIndex: idx,
      comboLabel: c.comboLabel,
      currentValue: c.currentValue,
      currentLabel: c.currentLabel,
      priority: c.priority,
      items: c.items,
    }));
    return { ok: groups.length > 0, groups };
  })()`;

  for (const frame of frames) {
    const res = await execInFrame(frame, script, 1800);
    if (res && res.ok && Array.isArray(res.groups) && res.groups.length > 0) {
      return res;
    }
  }
  return { ok: false, groups: [] };
}

/**
 * 4세대 나이스 활성 화면 상단의 특정 부서명/반/과목/강의실 콤보박스 항목 선택 + [조회] 자동 클릭
 */
async function selectNeisFilterGroupInView(webContents, target = {}) {
  if (!webContents || webContents.isDestroyed()) return { ok: false, reason: '열려 있는 나이스 탭이 없습니다.' };
  const targetVal = String((target && target.value) || '').trim();
  const targetLbl = String((target && target.label) || '').trim();
  const targetComboLbl = String((target && target.comboLabel) || '').replace(/^(?:필수\s*입력|\*)+/g, '').trim();
  if (!targetVal && !targetLbl) return { ok: false, reason: '선택할 항목이 비어 있습니다.' };

  const frames = getFramesSafely(webContents);
  if (frames.length === 0) return { ok: false, reason: '나이스 프레임을 찾지 못했습니다.' };

  const readRosterSig = async () => {
    const sigScript = `(() => {
      try {
        const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
        if (!plat || typeof plat.getAllRunningAppInstances !== 'function') return '';
        const parts = [];
        for (const app of (plat.getAllRunningAppInstances() || [])) {
          const cont = typeof app.getContainer === 'function' ? app.getContainer() : null;
          if (!cont || typeof cont.getAllRecursiveChildren !== 'function') continue;
          for (const ctrl of (cont.getAllRecursiveChildren() || [])) {
            if (!ctrl || ctrl.type !== 'grid' || ctrl.visible === false) continue;
            const ds = ctrl.dataSet || (typeof ctrl.getDataSet === 'function' ? ctrl.getDataSet() : null);
            if (!ds || typeof ds.getRowCount !== 'function' || ds.getRowCount() <= 0) continue;
            let cols = [];
            try { cols = ds.getColumnNames() || []; } catch {}
            const nmCol = cols.find((c) => /stuFlnm|stdntNm/i.test(c));
            if (!nmCol) continue;
            const r0 = ds.getRowData(0) || {};
            const rLast = ds.getRowData(ds.getRowCount() - 1) || {};
            parts.push(ds.getRowCount() + ':' + String(r0[nmCol] || '') + ':' + String(rLast[nmCol] || ''));
          }
        }
        return parts.join('|');
      } catch { return ''; }
    })()`;
    const out = [];
    for (const f of frames) {
      const s = await execInFrame(f, sigScript, 800);
      if (s) out.push(s);
    }
    return out.join('||');
  };

  const beforeSig = await readRosterSig();

  const script = `(async (cfg) => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const cleanLbl = (s) => clean(s).replace(/^(?:필수\\s*입력|\\*)+/g, '').trim();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const isCprCtrlVisible = (ctrl, appInst) => {
      try {
        let cur = ctrl;
        let curApp = appInst || (typeof ctrl.getAppInstance === 'function' ? ctrl.getAppInstance() : null);
        let guard = 0;
        while (cur && guard++ < 40) {
          if (cur.visible === false) return false;
          const parent = typeof cur.getParent === 'function' ? cur.getParent() : null;
          if (parent && (parent.type === 'tabfolder' || parent.type === 'mdifolder') && typeof parent.getSelectedTabItem === 'function') {
            const selItem = parent.getSelectedTabItem();
            if (selItem && selItem.content && selItem.content !== cur) return false;
          }
          if (!parent && curApp && typeof curApp.getHost === 'function') {
            const host = curApp.getHost();
            if (host && host !== cur) {
              cur = host;
              curApp = typeof host.getAppInstance === 'function' ? host.getAppInstance() : null;
              continue;
            }
          }
          cur = parent;
        }
        if (typeof ctrl.getActualRect === 'function') {
          const r = ctrl.getActualRect();
          if (r && (r.width <= 12 || r.height <= 12)) return false;
        }
      } catch {}
      return true;
    };

    const labels = [];
    try {
      const lblEls = Array.from(document.querySelectorAll('.cl-output, label, span, th'));
      for (const el of lblEls) {
        if (!el || !el.getBoundingClientRect) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 10 || r.width > 160 || r.height < 10 || r.height > 48 || r.top > 440) continue;
        const st = window.getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
        const t = cleanLbl(el.textContent);
        if (!t || t.length > 16) continue;
        labels.push({ text: t, left: r.left, right: r.right, cy: r.top + r.height / 2 });
      }
    } catch {}

    const findLeftLabel = (rect) => {
      if (!rect) return '';
      const cy = rect.top + rect.height / 2;
      let best = '';
      let bestDist = 9999;
      for (const l of labels) {
        if (Math.abs(l.cy - cy) > 22) continue;
        const dist = rect.left - l.right;
        if (dist >= -10 && dist <= 130 && dist < bestDist) {
          bestDist = dist;
          best = l.text;
        }
      }
      return best;
    };

    try {
      const plat = window.cpr && window.cpr.core && window.cpr.core.Platform && window.cpr.core.Platform.INSTANCE;
      if (!plat || typeof plat.getAllRunningAppInstances !== 'function') return { ok: false };

      const candidates = [];
      for (const app of (plat.getAllRunningAppInstances() || [])) {
        const cont = typeof app.getContainer === 'function' ? app.getContainer() : null;
        if (!cont || typeof cont.getAllRecursiveChildren !== 'function') continue;
        for (const ctrl of (cont.getAllRecursiveChildren() || [])) {
          if (!ctrl || ctrl.type !== 'combobox' || !isCprCtrlVisible(ctrl, app)) continue;
          if (ctrl.enabled === false || ctrl.readOnly === true) continue;
          const domEl = (typeof ctrl.getElement === 'function' ? ctrl.getElement() : null)
            || (ctrl.id ? document.getElementById(ctrl.id) : null);
          const rect = domEl && domEl.getBoundingClientRect
            ? domEl.getBoundingClientRect()
            : (typeof ctrl.getActualRect === 'function' ? ctrl.getActualRect() : null);
          if (!rect || rect.top > 440) continue;

          const cLbl = findLeftLabel(rect) || cleanLbl(ctrl.fieldLabel || '');
          // 학년도·학기·구분 같은 메타 콤보는 절대 오선택하지 않음!
          if (/학년도|학기|구분|기준|정렬|상태/.test(cLbl)) continue;

          const items = typeof ctrl.getItems === 'function' ? (ctrl.getItems() || []) : [];
          let matchIdx = -1;
          for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const v = String((it && it.value) ?? '').trim();
            const l = clean((it && (it.label || it.text)) || v);
            if ((cfg.targetVal && v === cfg.targetVal) || (cfg.targetLbl && l === cfg.targetLbl)) {
              matchIdx = i;
              break;
            }
          }
          if (matchIdx < 0) continue;

          const labelExact = Boolean(cfg.targetComboLbl && cLbl && cLbl === cfg.targetComboLbl);
          const labelPartial = Boolean(cfg.targetComboLbl && cLbl && (cLbl.includes(cfg.targetComboLbl) || cfg.targetComboLbl.includes(cLbl)));
          // targetComboLbl(예: '강의실', '부서명')이 지정돼 있으면 다른 라벨(예: '학년')은 제외!
          if (cfg.targetComboLbl && !labelExact && !labelPartial) continue;

          const score = (labelExact ? 1000 : labelPartial ? 600 : 100) + rect.left * 0.1;
          candidates.push({ ctrl, items, matchIdx, cLbl, score });
        }
      }

      if (candidates.length > 0) {
        candidates.sort((a, b) => b.score - a.score);
        const best = candidates[0];
        const matchedItem = best.items[best.matchIdx];
        const curVal = String(best.ctrl.value ?? '').trim();
        const nextVal = String((matchedItem && matchedItem.value) ?? '').trim();
        const already = curVal === nextVal;
        if (!already) {
          if (typeof best.ctrl.selectItem === 'function') {
            best.ctrl.selectItem(best.matchIdx, true);
          } else {
            best.ctrl.value = matchedItem.value;
          }
          if (typeof best.ctrl.redraw === 'function') best.ctrl.redraw();
          await wait(380);
        }
        return {
          ok: true,
          already,
          comboLabel: best.cLbl,
          selectedValue: nextVal,
          selectedLabel: clean((matchedItem && (matchedItem.label || matchedItem.text)) || ''),
        };
      }
    } catch {}
    return { ok: false };
  })(${JSON.stringify({ targetVal, targetLbl, targetComboLbl })})`;

  for (const frame of frames) {
    const res = await execInFrame(frame, script, 2500);
    if (res && res.ok) {
      const searchRes = await clickNeisSearchButtonInView(webContents, { forcePickAll: false, allowAutoPickCombo: false });
      if (searchRes && searchRes.permissionError) {
        return { ok: false, permissionError: true, reason: searchRes.reason };
      }
      // 이전 반/강의실의 명렬이 새 반/강의실 명렬로 바뀔 때까지 최대 2.4초 대기!
      if (!res.already && beforeSig) {
        const t0 = Date.now();
        while (Date.now() - t0 < 2400) {
          await sleep(220);
          const nowSig = await readRosterSig();
          if (nowSig && nowSig !== beforeSig) break;
        }
      } else {
        await sleep(500);
      }
      return {
        ok: true,
        already: Boolean(res.already),
        comboLabel: res.comboLabel,
        selectedValue: res.selectedValue,
        selectedLabel: res.selectedLabel,
      };
    }
  }
  return { ok: false, reason: `나이스 화면에서 '${targetLbl || targetVal}' 항목을 찾지 못했습니다.` };
}

module.exports = {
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
};
