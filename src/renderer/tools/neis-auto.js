/* global neisAutoApi */

(() => {
  const api = window.neisAutoApi;

  let persisted = {
    activeMode: 'setuk',
    creativeSubArea: 'auto',
    subjectName: '',
    fillStrategy: 'overwrite',
    delayMs: 320,
    useNugaForAi: true,
    datasets: {
      setuk: [],
      behavior: [],
      creative_auto: [],
      creative_club: [],
      creative_career: [],
      creativeNuga_auto: [],
      creativeNuga_club: [],
      creativeNuga_career: [],
      behaviorNuga: [],
      attendance: [],
    },
    nugaArchive: { 'creative:auto': [], 'creative:club': [], 'creative:career': [], behavior: [] },
    neisGroups: {},
    geminiApiKey: '',
    geminiModel: 'auto',
  };

  let modes = [];
  let commonPhrases = {};
  let sampleStudents = [];

  let activeMode = 'setuk';
  let selectedIdx = 0;
  let checkedSet = new Set();
  let saveTimer = null;
  let toastTimer = null;
  let batchRunning = false;
  let aiBatchCancelled = false;

  // 🔍 생기부 종합 점검기 상태
  let auditScope = 'all';
  let auditFilter = 'all';
  let auditReport = null;
  let selectedAuditKey = '';
  let auditEditTimer = null;

  // 📅 누가기록 나이스 활동일자 목록 (창체누가 / 행동누가)
  let nugaActivityDates = [];
  let selectedActivityDateIdx = -1;
  let linkedNugaExpanded = false;

  const $ = (id) => document.getElementById(id);

  function showToast(msg, type = 'info') {
    const el = $('naToast');
    if (!el) return;
    el.textContent = msg;
    el.className = `na-toast ${type}`;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getActiveModeMeta() {
    return modes.find((m) => m.id === activeMode) || modes[0] || { id: 'setuk', name: '과목별 세특', maxBytes: 1500, desc: '' };
  }

  function getMaxBytes() {
    const meta = getActiveModeMeta();
    if ((activeMode === 'creative' || activeMode === 'creativeNuga') && Array.isArray(meta.subAreas)) {
      const sub = meta.subAreas.find((s) => s.id === (persisted.creativeSubArea || 'auto'));
      if (sub) return sub.maxBytes;
    }
    return meta.maxBytes || 1500;
  }

  function getBaseDatasetKey(modeId = activeMode, subArea = persisted.creativeSubArea) {
    const sub = subArea || 'auto';
    if (modeId === 'creative') return `creative_${sub}`;
    if (modeId === 'creativeNuga') return `creativeNuga_${sub}`;
    return modeId;
  }

  function isMultiGroupCapable(modeId = activeMode, subArea = persisted.creativeSubArea) {
    return modeId === 'setuk' || (modeId === 'creative' && (subArea || 'auto') === 'club');
  }

  function getActiveGroupEntry(modeId = activeMode, subArea = persisted.creativeSubArea) {
    if (!isMultiGroupCapable(modeId, subArea)) return null;
    if (!persisted.neisGroups || typeof persisted.neisGroups !== 'object') return null;
    const baseKey = getBaseDatasetKey(modeId, subArea);
    const entry = persisted.neisGroups[baseKey];
    if (!entry || !Array.isArray(entry.items) || entry.items.length < 2) return null;
    return entry;
  }

  function getActiveGroupSelection(modeId = activeMode, subArea = persisted.creativeSubArea) {
    const entry = getActiveGroupEntry(modeId, subArea);
    if (!entry) return null;
    const selLabel = String(entry.selectedLabel || (entry.items[0] && entry.items[0].label) || '').trim();
    const selVal = String(entry.selectedValue || (entry.items[0] && entry.items[0].value) || '').trim();
    if (!selLabel) return null;
    return { comboLabel: entry.comboLabel || '', value: selVal, label: selLabel };
  }

  function getDatasetKey(modeId = activeMode, subArea = persisted.creativeSubArea) {
    const baseKey = getBaseDatasetKey(modeId, subArea);
    const sel = getActiveGroupSelection(modeId, subArea);
    if (sel && sel.label) {
      const scopedKey = `${baseKey}::${sel.label}`;
      if (persisted.datasets && Array.isArray(persisted.datasets[baseKey]) && persisted.datasets[baseKey].length > 0) {
        if (!Array.isArray(persisted.datasets[scopedKey]) || persisted.datasets[scopedKey].length === 0) {
          persisted.datasets[scopedKey] = persisted.datasets[baseKey];
          persisted.datasets[baseKey] = [];
        }
      }
      return scopedKey;
    }
    return baseKey;
  }

  function countRowsForBaseKey(baseKey) {
    if (!persisted.datasets) return 0;
    let total = 0;
    for (const [k, arr] of Object.entries(persisted.datasets)) {
      if ((k === baseKey || k.startsWith(`${baseKey}::`)) && Array.isArray(arr)) {
        total += arr.length;
      }
    }
    return total;
  }

  function applyFilterGroupsFromNeis(filterGroups, modeId = activeMode, subArea = persisted.creativeSubArea) {
    // 다중 부서/반 선택 바는 동아리(*부서명)와 과목별 세특(*반/*과목)에서만 활성화 (담임 단일 반 화면의 CM000 오선택 방지!)
    if (!isMultiGroupCapable(modeId, subArea)) return null;
    if (!Array.isArray(filterGroups) || filterGroups.length === 0) return null;
    // 항목이 2개 이상인 최우선 그룹 콤보(예: 동아리 *부서명, 세특 *반/*강의실/*과목) 채택
    const multi = filterGroups
      .filter((g) => g && Array.isArray(g.items) && g.items.length >= 2)
      .sort((a, b) => (b.priority || 0) - (a.priority || 0));
    if (multi.length === 0) return null;

    const best = multi[0];
    const baseKey = getBaseDatasetKey(modeId, subArea);
    if (!persisted.neisGroups) persisted.neisGroups = {};
    const curItem = best.items.find((it) => it.value === best.currentValue || it.label === best.currentLabel) || best.items[0];
    persisted.neisGroups[baseKey] = {
      comboLabel: best.comboLabel || '부서/반',
      selectedValue: curItem ? curItem.value : '',
      selectedLabel: curItem ? curItem.label : '',
      items: best.items.map((it) => ({ value: String(it.value || ''), label: String(it.label || '') })),
    };
    api.saveState({ neisGroups: persisted.neisGroups });
    return persisted.neisGroups[baseKey];
  }

  function renderNeisGroupBar() {
    const bar = $('neisGroupBar');
    if (!bar) return;
    const entry = getActiveGroupEntry(activeMode, persisted.creativeSubArea);
    if (!entry) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const lblText = String(entry.comboLabel || '부서/반').replace(/^(?:필수\s*입력|\*)+/g, '').trim() || '부서/반';
    $('neisGroupLabel').textContent = `🏷 ${lblText}`;
    const baseKey = getBaseDatasetKey(activeMode, persisted.creativeSubArea);
    const sel = $('neisGroupSelect');
    sel.innerHTML = '';
    entry.items.forEach((it) => {
      const ds = (persisted.datasets && persisted.datasets[`${baseKey}::${it.label}`]) || [];
      const opt = document.createElement('option');
      opt.value = it.label;
      opt.dataset.rawVal = it.value;
      opt.textContent = ds.length > 0 ? `${it.label} (${ds.length}명)` : `${it.label} (클릭해 불러오기)`;
      if (it.label === entry.selectedLabel) opt.selected = true;
      sel.appendChild(opt);
    });
    const savedGroups = entry.items.filter((it) => ((persisted.datasets && persisted.datasets[`${baseKey}::${it.label}`]) || []).length > 0).length;
    $('neisGroupHint').textContent = `${entry.items.length}개 ${lblText} 중 ${savedGroups}개 저장됨 · 저장된 ${lblText}은 즉시 전환`;
  }

  function getRows(modeId = activeMode, subArea = persisted.creativeSubArea) {
    if (!persisted.datasets) persisted.datasets = {};
    const k = getDatasetKey(modeId, subArea);
    if (!Array.isArray(persisted.datasets[k])) persisted.datasets[k] = [];
    return persisted.datasets[k];
  }

  function setRows(nextRows) {
    if (!persisted.datasets) persisted.datasets = {};
    const k = getDatasetKey(activeMode, persisted.creativeSubArea);
    persisted.datasets[k] = nextRows;
    if (selectedIdx >= nextRows.length) selectedIdx = Math.max(0, nextRows.length - 1);
    renderCreativeSubTabs();
    scheduleSave();
  }

  function scheduleSave(specificDatasetKey = null) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const patch = {
        activeMode: activeMode === 'audit' ? (persisted.activeMode || 'setuk') : activeMode,
        creativeSubArea: persisted.creativeSubArea,
        subjectName: persisted.subjectName,
        fillStrategy: persisted.fillStrategy,
        useNugaForAi: persisted.useNugaForAi !== false,
      };
      if (specificDatasetKey && specificDatasetKey !== 'audit') {
        patch.datasets = { [specificDatasetKey]: (persisted.datasets && persisted.datasets[specificDatasetKey]) || [] };
      } else if (activeMode !== 'audit') {
        const dsKey = getDatasetKey(activeMode, persisted.creativeSubArea);
        patch.datasets = { [dsKey]: getRows() };
      } else if (persisted.datasets) {
        patch.datasets = persisted.datasets;
      }
      if (persisted.nugaArchive) {
        patch.nugaArchive = persisted.nugaArchive;
      }
      api.saveState(patch);
    }, 350);
  }

  // ==================== 4세대 나이스 3-Byte 정확 계산 & 교육부 기재요령 점검 ====================
  function calcNeisBytes(text) {
    const s = String(text || '').replace(/\r\n/g, '\n');
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 10) bytes += 2;
      else if (c <= 0x7f) bytes += 1;
      else bytes += 3;
    }
    return bytes;
  }

  const PROHIBITED_RULES = [
    {
      category: '대학명',
      severity: 'error',
      pattern: /(?:서울대|연세대|고려대|카이스트|KAIST|포스텍|POSTECH|서강대|성균관대|한양대|중앙대|경희대|한국외대|서울시립대|이화여대|숙명여대|건국대|동국대|홍익대|부산대|경북대|전남대|충남대|전북대|충북대|인하대|아주대|하버드|스탠퍼드|MIT|옥스퍼드|케임브리지|[가-힣]{2,8}대학교)/gi,
      tip: '특정 대학명은 기재 금지입니다. "대학 탐방", "관련 학과" 등으로 순화하세요.',
    },
    {
      category: '공인어학시험',
      severity: 'error',
      pattern: /(?:TOEIC|토익|TOEFL|토플|TEPS|텝스|IELTS|아이엘츠|HSK|JLPT|JPT|DELF|DELE|OPIc|오픽|G-TELP|지텔프|FLEX)/gi,
      tip: '공인어학시험 명칭·점수는 기재 금지 항목입니다.',
    },
    {
      category: '교외수상·논문·특허',
      severity: 'error',
      pattern: /(?:교외\s*(?:수상|대회|입상)|올림피아드|학술지\s*게재|논문\s*(?:발표|투고|게재|등재)|특허\s*(?:출원|등록)|도서\s*출간|모의고사\s*(?:등급|백분위|성적)|수능\s*(?:등급|점수)|KMO|KPhO|KChO)/gi,
      tip: '교외 대회·수상, 논문·특허, 모의고사 성적은 생기부 기재 금지입니다.',
    },
    {
      category: '기관·상호·브랜드명',
      severity: 'warn',
      pattern: /(?:삼성전자|현대자동차|LG전자|SK하이닉스|네이버|카카오|구글|애플|유튜브|인스타그램|페이스북|틱톡|넷플릭스|EBS|메가스터디|대성마이맥|이투스|청담어학원|정상어학원)/gi,
      tip: '특정 기업·상호명은 일반 명칭(예: 동영상 플랫폼, 온라인 강의, IT 기업)으로 순화하세요.',
    },
    {
      category: '부모·가족 사회경제적 지위',
      severity: 'error',
      pattern: /(?:아버지(?:가|는|의)?\s*(?:의사|교수|변호사|판사|검사|대표|사장|사업|공무원)|어머니(?:가|는|의)?\s*(?:의사|교수|변호사|판사|검사|대표|사장|사업|공무원)|부모님(?:의)?\s*(?:직업|사업|회사|병원)|유복한\s*가정|경제적(?:으로)?\s*(?:여유|풍족))/gi,
      tip: '부모·친인척의 사회·경제적 지위 암시 표현은 기재 금지입니다.',
    },
    {
      category: '교내 수상 중복·자격증',
      severity: 'warn',
      pattern: /(?:(?:최우수상|우수상|장려상|대상|금상|은상|동상)\s*(?:을|를)?\s*수상|자격증(?:을|를)?\s*취득)/gi,
      tip: '수상 실적·자격증 취득 자체보다는 활동 과정 중심으로 서술하는 것을 권장합니다.',
    },
  ];

  function auditStudent(st) {
    const maxBytes = getMaxBytes();
    const raw = String((st && st.text) || '');
    const bytes = calcNeisBytes(raw);
    const issues = [];

    if (bytes > maxBytes) {
      issues.push({
        category: '바이트 초과',
        severity: 'error',
        match: `${bytes} / ${maxBytes} B (+${bytes - maxBytes}B)`,
        tip: `나이스 허용치(${maxBytes}B)를 초과했습니다. [✂ AI 축약]으로 줄여 주세요.`,
      });
    }

    if (raw.trim()) {
      for (const rule of PROHIBITED_RULES) {
        rule.pattern.lastIndex = 0;
        const hits = new Set();
        let m;
        while ((m = rule.pattern.exec(raw)) !== null) {
          hits.add(m[0]);
          if (hits.size >= 4) break;
        }
        if (hits.size > 0) {
          issues.push({ category: rule.category, severity: rule.severity, match: Array.from(hits).join(', '), tip: rule.tip });
        }
      }

      const name = String((st && st.name) || '').trim();
      if (name.length >= 2) {
        const escNm = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const josa = '(?:은|는|이|가|을|를|과|와|의|에게|한테|랑|이랑|도|만|처럼|같이|보다)';
        const title = '\\s*(?:학생|군|양|씨|님|친구)';
        const nameRe = name.length === 2
          ? new RegExp(`(?<![가-힣])${escNm}(?:${josa}(?![가-힣])|${title}|(?=[)'"”’\\]]))`)
          : new RegExp(`(?<![가-힣])${escNm}(?:${title}|${josa}(?![가-힣])|(?![가-힣]))`);
        if (nameRe.test(raw)) {
          issues.push({
            category: '학생 실명 기재',
            severity: 'warn',
            match: name,
            tip: '생기부 본문에는 학생 성명을 직접 적지 않고 주어를 생략하는 것이 원칙입니다.',
          });
        }
      }

      if (activeMode !== 'attendance' && raw.trim().length >= 15) {
        if (/(?:합니다|했습니다|했어요|이에요|예요|입니다|였습니다|이다)\.?$/.test(raw.trim())) {
          issues.push({
            category: '종결어미 권고',
            severity: 'warn',
            match: raw.trim().slice(-6),
            tip: '명사형 종결어미(~함., ~임., ~보임., ~드러남.)로 끝맺는 것을 권장합니다.',
          });
        }
      }
    }

    return {
      bytes,
      maxBytes,
      errorCount: issues.filter((i) => i.severity === 'error').length,
      warnCount: issues.filter((i) => i.severity === 'warn').length,
      issues,
    };
  }

  function buildOfflineDraft(st) {
    const kws = String((st && st.keywords) || '').split(/[,/\n;]+/).map((s) => s.trim()).filter(Boolean);
    if (kws.length === 0) return '';
    if (activeMode === 'attendance') return kws.join(', ');

    const subj = (persisted.subjectName || '').trim();
    const parts = [];
    if (activeMode === 'setuk') {
      parts.push(`${subj ? `${subj} ` : ''}수업에 성실히 참여하며 '${kws[0]}'과(와) 관련된 핵심 개념을 깊이 있게 탐구함.`);
      if (kws[1]) parts.push(`특히 ${kws[1]} 활동 과정에서 자기주도적으로 자료를 분석하고 자신의 생각을 논리적으로 정리하여 표현하는 역량이 돋보임.`);
      if (kws.length > 2) parts.push(`또한 ${kws.slice(2).join(', ')} 등을 통해 교과 지식을 확장하는 발전 가능성을 보임.`);
    } else if (activeMode === 'behavior') {
      parts.push(`평소 ${kws[0]}의 면모를 보이며 학교생활 전반에 성실하고 바른 태도로 임함.`);
      if (kws[1]) parts.push(`학급 및 공동체 활동에서 ${kws[1]}을(를) 실천하며 주변 친구들에게 긍정적인 영향을 미침.`);
      if (kws.length > 2) parts.push(`${kws.slice(2).join(', ')} 등의 강점을 바탕으로 지속적인 성장이 기대되는 학생임.`);
    } else if (activeMode === 'creative' || activeMode === 'creativeNuga') {
      const areaLabel = persisted.creativeSubArea === 'club' ? '동아리 활동' : persisted.creativeSubArea === 'career' ? '진로 탐색 활동' : '자율·자치 활동';
      parts.push(`${areaLabel}에 주도적으로 참여하여 ${kws[0]}을(를) 성실히 수행함.`);
      if (kws.length > 1) parts.push(`이 과정에서 ${kws.slice(1).join(', ')} 역량을 발휘하며 자기주도적 성장 태도를 보여줌.`);
    } else if (activeMode === 'behaviorNuga') {
      parts.push(`평소 학급 생활에서 ${kws[0]} 모습을 보이며 성실한 태도로 활동에 임함.`);
      if (kws.length > 1) parts.push(`${kws.slice(1).join(', ')} 등 긍정적인 행동 특성이 관찰됨.`);
    } else {
      parts.push(`${kws.join(', ')} 활동에 적극 참여하며 성실한 태도를 보임.`);
    }
    return parts.join(' ');
  }

  // ==================== 엑셀/구글시트 복사 붙여넣기 파서 ====================
  function parseBulkPaste(rawText) {
    const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!text) return [];
    const firstLine = text.split('\n')[0] || '';
    const delim = firstLine.includes('\t') ? '\t' : ',';

    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else cell += ch;
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(cell.trim()); cell = '';
      } else if (ch === '\n') {
        row.push(cell.trim());
        if (row.some((c) => c)) rows.push(row);
        row = []; cell = '';
      } else {
        cell += ch;
      }
    }
    row.push(cell.trim());
    if (row.some((c) => c)) rows.push(row);
    if (rows.length === 0) return [];

    const first = rows[0].map((c) => c.replace(/\s+/g, '').toLowerCase());
    const hasHeader = first.some((h) => /^(?:번호|번|순번|학번|성명|이름|키워드|메모|내용|세특|특기사항|행동특성|누가기록)/.test(h));
    let noIdx = -1; let nameIdx = -1; let kwIdx = -1; let textIdx = -1; let dateIdx = -1;
    let startRow = 0;

    if (hasHeader) {
      startRow = 1;
      first.forEach((h, idx) => {
        if (noIdx === -1 && /번호|순번|학번|^번$/.test(h)) noIdx = idx;
        else if (nameIdx === -1 && /성명|이름|학생명/.test(h)) nameIdx = idx;
        else if (kwIdx === -1 && /키워드|메모|관찰/.test(h)) kwIdx = idx;
        else if (dateIdx === -1 && /일자|날짜/.test(h)) dateIdx = idx;
        else if (textIdx === -1 && /내용|세특|특기|행동|종합|창체|누가|기록|문구/.test(h)) textIdx = idx;
      });
    } else {
      const maxCols = Math.max(...rows.slice(0, 10).map((r) => r.length));
      const col0Num = rows.slice(0, 10).filter((r) => /^\d{1,4}$/.test(r[0] || '')).length >= Math.ceil(Math.min(rows.length, 10) * 0.6);
      if (col0Num) {
        noIdx = 0;
        if (maxCols >= 4) { nameIdx = 1; kwIdx = 2; textIdx = 3; }
        else if (maxCols === 3) { nameIdx = 1; textIdx = 2; }
        else { nameIdx = 1; }
      } else if (maxCols >= 3) { nameIdx = 0; kwIdx = 1; textIdx = 2; }
      else if (maxCols === 2) { nameIdx = 0; textIdx = 1; }
      else { textIdx = 0; }
    }

    const out = [];
    for (let i = startRow; i < rows.length; i++) {
      const r = rows[i];
      const no = noIdx >= 0 ? (r[noIdx] || '') : String(out.length + 1);
      const name = nameIdx >= 0 ? (r[nameIdx] || '') : '';
      const keywords = kwIdx >= 0 ? (r[kwIdx] || '') : '';
      const val = textIdx >= 0 ? (r[textIdx] || '') : '';
      const date = dateIdx >= 0 ? (r[dateIdx] || '') : '';
      if (!name && !keywords && !val) continue;
      out.push({ no: no || String(out.length + 1), name, keywords, text: val, date });
    }
    return out;
  }

  // ==================== UI 렌더링 ====================
  function syncWorkspaceVisibility() {
    const isAudit = activeMode === 'audit';
    $('rosterPane').classList.toggle('hidden', isAudit);
    $('editorPane').classList.toggle('hidden', isAudit);
    $('auditListPane').classList.toggle('hidden', !isAudit);
    $('auditDetailPane').classList.toggle('hidden', !isAudit);
  }

  function renderRail() {
    const nav = $('modeTabs');
    nav.innerHTML = '';
    modes.filter((m) => !m.isNuga).forEach((m) => {
      const btn = document.createElement('button');
      btn.className = `na-tab-btn${m.id === activeMode ? ' active' : ''}`;
      btn.title = `${m.name} — ${m.desc}`;
      btn.innerHTML = `<span class="tab-ico">${m.icon}</span><span class="tab-lbl">${escHtml(m.shortName)}</span>`;
      btn.addEventListener('click', () => {
        activeMode = m.id;
        selectedIdx = 0;
        checkedSet.clear();
        syncWorkspaceVisibility();
        renderRail();
        renderModeHeader();
        renderRosterTable();
        renderDetailPanel();
        scheduleSave();
      });
      nav.appendChild(btn);
    });

    // 구분선 + 마지막 탭: 🔍 생기부 점검기
    const divider = document.createElement('div');
    divider.className = 'rail-divider';
    nav.appendChild(divider);

    const auditBtn = document.createElement('button');
    auditBtn.className = `na-tab-btn audit-tab${activeMode === 'audit' ? ' active' : ''}`;
    auditBtn.title = '생기부 점검기 — 타인 실명 혼입 · 학생/영역 교차 중복 · 오타 · 기재금지어 · 바이트 종합 점검';
    const hasErr = auditReport && auditReport.summary && auditReport.summary.errorEntries > 0;
    const hasWarn = auditReport && auditReport.summary && auditReport.summary.warnEntries > 0;
    const alertDotHtml = hasErr
      ? '<i class="rail-alert-dot"></i>'
      : hasWarn
        ? '<i class="rail-alert-dot warn"></i>'
        : '';
    auditBtn.innerHTML = `<span class="tab-ico">🔍</span><span class="tab-lbl">점검기</span>${alertDotHtml}`;
    auditBtn.addEventListener('click', () => {
      openAuditTab('all');
    });
    nav.appendChild(auditBtn);

    const dot = $('aiStatusDot');
    if (dot) dot.classList.toggle('on', Boolean((persisted.geminiApiKey || '').trim()));
  }

  async function openAuditTab(scope = null) {
    activeMode = 'audit';
    if (scope) auditScope = scope;
    $('auditScopeSelect').value = auditScope;
    syncWorkspaceVisibility();
    renderRail();
    await runFullAudit({ preserveKey: false });
  }

  function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function buildHighlightedHtml(text, issues = []) {
    const raw = String(text || '');
    if (!raw.trim()) return '<span style="color:#94a3b8;">입력된 내용이 없습니다.</span>';

    const tokens = [];
    const seen = new Set();
    for (const iss of issues) {
      const h = String(iss.highlight || '').trim();
      if (!h || h.length < 1 || seen.has(h)) continue;
      seen.add(h);
      tokens.push({ word: h, cls: iss.severity === 'error' ? 'hl-err' : 'hl-warn', tip: `${iss.category}: ${iss.tip || ''}` });
    }
    if (tokens.length === 0) return escHtml(raw);

    // 긴 토큰 우선 매칭
    tokens.sort((a, b) => b.word.length - a.word.length);
    const pattern = new RegExp(tokens.map((t) => escapeRegExp(t.word)).join('|'), 'g');
    let out = '';
    let lastIdx = 0;
    let m;
    while ((m = pattern.exec(raw)) !== null) {
      if (m.index > lastIdx) out += escHtml(raw.slice(lastIdx, m.index));
      const matched = m[0];
      const tok = tokens.find((t) => t.word === matched) || tokens[0];
      out += `<mark class="${tok.cls}" title="${escHtml(tok.tip)}">${escHtml(matched)}</mark>`;
      lastIdx = m.index + matched.length;
      if (m.index === pattern.lastIndex) pattern.lastIndex++;
    }
    if (lastIdx < raw.length) out += escHtml(raw.slice(lastIdx));
    return out;
  }

  function getFilteredAuditItems() {
    if (!auditReport || !Array.isArray(auditReport.items)) return [];
    const items = auditReport.items;
    if (auditFilter === 'all') return items;
    if (auditFilter === 'pass') return items.filter((it) => !it.isEmpty && it.errorCount === 0 && it.warnCount === 0);
    return items.filter((it) => (it.issues || []).some((iss) => iss.type === auditFilter));
  }

  function getAuditAreaMeta(item) {
    const base = item.baseMode || item.modeId || '';
    const sub = item.subArea || '';
    if (base === 'setuk') return { icon: '📚', cls: 'm-setuk', order: 1 };
    if (base === 'behavior' || base === 'behaviorNuga') return { icon: '💡', cls: 'm-behavior', order: 2 };
    if (base === 'creative' || base === 'creativeNuga') {
      if (sub === 'club') return { icon: '🎨', cls: 'm-club', order: 4 };
      if (sub === 'career') return { icon: '🧭', cls: 'm-career', order: 5 };
      return { icon: '🌱', cls: 'm-auto', order: 3 };
    }
    if (base === 'attendance') return { icon: '📅', cls: 'm-attendance', order: 6 };
    return { icon: '📄', cls: 'm-setuk', order: 9 };
  }

  function renderAuditAreaTabs() {
    const wrap = $('auditAreaTabs');
    if (!wrap) return;
    const ds = persisted.datasets || {};
    const countBase = (baseKey) => {
      const scopedKeys = Object.keys(ds).filter((k) => k.startsWith(`${baseKey}::`) && Array.isArray(ds[k]) && ds[k].length > 0);
      if (scopedKeys.length > 0) {
        return scopedKeys.reduce((acc, k) => acc + ds[k].length, 0);
      }
      return Array.isArray(ds[baseKey]) ? ds[baseKey].length : 0;
    };
    const areaDefs = [
      { id: 'all', icon: '📋', label: '전체', count: countBase('setuk') + countBase('behavior') + countBase('creative_auto') + countBase('creative_club') + countBase('creative_career') + countBase('attendance') },
      { id: 'setuk', icon: '📚', label: '세특', count: countBase('setuk') },
      { id: 'behavior', icon: '💡', label: '행특', count: countBase('behavior') },
      { id: 'creative_auto', icon: '🌱', label: '자율·자치', count: countBase('creative_auto') },
      { id: 'creative_club', icon: '🎨', label: '동아리', count: countBase('creative_club') },
      { id: 'creative_career', icon: '🧭', label: '진로', count: countBase('creative_career') },
      { id: 'attendance', icon: '📅', label: '출결특기', count: countBase('attendance') },
    ];
    const areaStats = (auditReport && auditReport.summary && auditReport.summary.areaStats) || {};
    wrap.innerHTML = '';
    areaDefs.forEach((a) => {
      if (a.id !== 'all' && a.count === 0 && auditScope !== a.id) return;
      const st = areaStats[a.id] || { err: 0, warn: 0 };
      const stateCls = st.err > 0 ? ' has-err' : (st.warn > 0 ? ' has-warn' : '');
      const errBadge = st.err > 0 ? `<span class="aa-badge-err" title="심각 오류 ${st.err}건">🚨${st.err}</span>` : '';
      const warnBadge = st.warn > 0 ? `<span class="aa-badge-warn" title="주의 항목 ${st.warn}건">⚠${st.warn}</span>` : '';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `aa-tab${stateCls}${auditScope === a.id ? ' active' : ''}`;
      btn.innerHTML = `${a.icon} ${escHtml(a.label)} <span class="aa-cnt">${a.count}</span>${errBadge}${warnBadge}`;
      btn.addEventListener('click', () => {
        auditScope = a.id;
        if ($('auditScopeSelect')) $('auditScopeSelect').value = a.id;
        runFullAudit({ preserveKey: false });
      });
      wrap.appendChild(btn);
    });
  }

  function renderStatusBadge(status) {
    const st = String(status || '').trim();
    if (!st) return '';
    const isNormal = st === '재학';
    return `<span class="stu-status-badge ${isNormal ? 'is-normal' : 'is-changed'}" title="학적변동 구분: ${escHtml(st)}">${escHtml(st)}</span>`;
  }

  function renderAuditList() {
    if (!auditReport) return;
    renderAuditAreaTabs();
    const s = auditReport.summary || {};
    $('akChecked').textContent = String(s.checked || 0);
    $('akEmpty').textContent = String(s.emptyCount || 0);
    $('akError').textContent = String(s.errorEntries || 0);
    $('akWarn').textContent = String(s.warnEntries || 0);
    $('akPass').textContent = String(s.passEntries || 0);

    $('afAll').textContent = String(s.total || 0);
    $('afCross').textContent = String(s.crossCount || 0);
    $('afTypo').textContent = String(s.typoCount || 0);
    $('afProhibited').textContent = String(s.prohibitedCount || 0);
    $('afByte').textContent = String(s.byteOverCount || 0);
    $('afStyle').textContent = String(s.styleCount || 0);
    $('afPass').textContent = String(s.passEntries || 0);

    document.querySelectorAll('#auditFilterBar .af-chip').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === auditFilter);
    });

    const filtered = getFilteredAuditItems();
    const tbody = $('auditResultTbody');
    tbody.innerHTML = '';

    if (filtered.length === 0) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="5" style="text-align:center;padding:34px 14px;color:#64748b;">
        ${(s.total || 0) === 0
          ? '점검할 생기부 데이터가 없습니다.<br/>각 입력 탭에 데이터를 입력하거나 상단 <strong>[📥 나이스 화면 불러와 점검]</strong>을 눌러 보세요!'
          : '선택한 필터 조건에 해당하는 항목이 없습니다.'}
      </td>`;
      tbody.appendChild(tr);
      return;
    }

    if (!filtered.some((it) => it.key === selectedAuditKey)) {
      selectedAuditKey = filtered[0].key;
    }

    // 영역/부서/반 단위로 깔끔하게 묶어서 섹션 헤더와 함께 표시!
    const groupedMap = new Map();
    filtered.forEach((it) => {
      const gKey = it.modeId || 'etc';
      if (!groupedMap.has(gKey)) {
        const meta = getAuditAreaMeta(it);
        groupedMap.set(gKey, {
          gKey,
          fullName: it.modeFullName || it.modeName || gKey,
          meta,
          items: [],
        });
      }
      groupedMap.get(gKey).items.push(it);
    });

    const groupedList = Array.from(groupedMap.values()).sort((a, b) => {
      if (a.meta.order !== b.meta.order) return a.meta.order - b.meta.order;
      return a.fullName.localeCompare(b.fullName, 'ko');
    });

    groupedList.forEach((grp) => {
      const errCnt = grp.items.filter((x) => x.errorCount > 0).length;
      const warnCnt = grp.items.filter((x) => x.errorCount === 0 && x.warnCount > 0).length;
      const okCnt = grp.items.filter((x) => !x.isEmpty && x.errorCount === 0 && x.warnCount === 0).length;

      const hdrTr = document.createElement('tr');
      hdrTr.className = 'audit-group-hdr';
      hdrTr.innerHTML = `<td colspan="5">
        <div class="ag-bar">
          <span class="ag-title">${grp.meta.icon} ${escHtml(grp.fullName)}</span>
          <span class="ag-meta">
            <span>총 ${grp.items.length}명</span>
            ${errCnt > 0 ? `<span class="ag-err">🚨 심각 ${errCnt}</span>` : ''}
            ${warnCnt > 0 ? `<span class="ag-warn">⚠️ 주의 ${warnCnt}</span>` : ''}
            ${okCnt > 0 ? `<span class="ag-ok">✅ 통과 ${okCnt}</span>` : ''}
          </span>
        </div>
      </td>`;
      tbody.appendChild(hdrTr);

      grp.items.forEach((it) => {
        const tr = document.createElement('tr');
        if (it.isEmpty) tr.classList.add('is-empty');
        if (it.key === selectedAuditKey) tr.classList.add('selected');

        const statusBadge = it.isEmpty
          ? '<span class="mini-badge empty">⬜ 미입력</span>'
          : it.errorCount > 0
            ? `<span class="mini-badge err">🚨 심각 ${it.errorCount}</span>`
            : it.warnCount > 0
              ? `<span class="mini-badge warn">⚠️ 주의 ${it.warnCount}</span>`
              : '<span class="mini-badge ok">✅ 통과</span>';

        const issueTags = (it.issues || []).length === 0
          ? (it.isEmpty
            ? '<span class="issue-mini-tag empty">내용 미입력</span>'
            : '<span class="issue-mini-tag ok">이상 없음</span>')
          : it.issues.slice(0, 3).map((iss) => {
            const ico = iss.type === 'cross' ? '🔀' : iss.type === 'typo' ? '✏️' : iss.type === 'byte' ? '📏' : iss.type === 'style' ? '📝' : '🚫';
            const cls = iss.severity === 'error' ? 'err' : 'warn';
            return `<span class="issue-mini-tag ${cls}" title="${escHtml(iss.tip || '')}">${ico} ${escHtml(iss.category)}${iss.match ? `: ${escHtml(iss.match)}` : ''}</span>`;
          }).join('') + (it.issues.length > 3 ? `<span class="issue-mini-tag warn">+${it.issues.length - 3}건</span>` : '');

        const overByte = it.bytes > it.maxBytes;
        tr.innerHTML = `
          <td><span class="mode-pill ${grp.meta.cls}">${escHtml(it.modeName)}</span></td>
          <td><span class="stu-name-cell"><strong>${escHtml(it.no ? `${it.no}번 ` : '')}${escHtml(it.name || '이름없음')}</strong>${renderStatusBadge(it.status)}</span></td>
          <td>${statusBadge}</td>
          <td><div class="issue-tag-wrap">${issueTags}</div></td>
          <td style="font-size:11px;font-weight:700;color:${overByte ? '#dc2626' : '#475569'};">${it.bytes}/${it.maxBytes}B</td>
        `;
        tr.addEventListener('click', () => {
          selectedAuditKey = it.key;
          $('adAiFindings').classList.add('hidden');
          renderAuditList();
          renderAuditDetail();
        });
        tbody.appendChild(tr);
      });
    });
  }

  function getSelectedAuditItem() {
    if (!auditReport || !Array.isArray(auditReport.items)) return null;
    return auditReport.items.find((it) => it.key === selectedAuditKey) || null;
  }

  function autoFitTextarea(el, minH = 150) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(minH, el.scrollHeight + 4)}px`;
  }

  function renderAuditDetail({ keepEditorValue = false } = {}) {
    const item = getSelectedAuditItem();
    if (!item) {
      $('adStudentBadge').textContent = '항목을 선택해 주세요';
      $('adBytePill').textContent = '0 / 1,500 B';
      $('adHighlightPreview').innerHTML = '<span style="color:#94a3b8;">점검 목록에서 학생을 선택하면 문제 표현이 색상으로 표시됩니다.</span>';
      $('adStatusBadge').className = 'audit-badge ok';
      $('adStatusBadge').textContent = '대기';
      $('adIssueList').innerHTML = '<div class="audit-empty">왼쪽 목록에서 학생을 클릭해 상세 점검 내용을 확인하세요.</div>';
      if (!keepEditorValue) {
        $('adEditText').value = '';
        autoFitTextarea($('adEditText'));
      }
      return;
    }

    const stSuffix = item.status ? ` · ${item.status}` : '';
    $('adStudentBadge').textContent = `[${item.modeName}] ${item.no ? `${item.no}번 ` : ''}${item.name || '이름없음'}${stSuffix}`;
    $('adBytePill').textContent = `${item.bytes.toLocaleString('ko-KR')} / ${item.maxBytes.toLocaleString('ko-KR')} B`;
    $('adBytePill').style.color = item.bytes > item.maxBytes ? '#dc2626' : '';
    $('adHighlightPreview').innerHTML = buildHighlightedHtml(item.text, item.issues);

    const badge = $('adStatusBadge');
    if (item.isEmpty) {
      badge.className = 'audit-badge';
      badge.textContent = '미입력';
    } else if (item.errorCount > 0) {
      badge.className = 'audit-badge err';
      badge.textContent = `🚨 심각 ${item.errorCount} · 주의 ${item.warnCount}`;
    } else if (item.warnCount > 0) {
      badge.className = 'audit-badge warn';
      badge.textContent = `⚠️ 주의 ${item.warnCount}건`;
    } else {
      badge.className = 'audit-badge ok';
      badge.textContent = '✅ 점검 통과';
    }

    const listEl = $('adIssueList');
    if (!item.issues || item.issues.length === 0) {
      listEl.innerHTML = `<div class="audit-empty">${item.isEmpty ? '아직 내용이 비어 있습니다.' : '✅ 타인 실명 혼입 · 학생/영역 교차 중복 · 맞춤법 오타 · 기재금지어 · 바이트 초과가 발견되지 않았습니다!'}</div>`;
    } else {
      listEl.innerHTML = item.issues.map((iss) => {
        const ico = iss.type === 'cross' ? '🔀' : iss.type === 'typo' ? '✏️' : iss.type === 'byte' ? '📏' : iss.type === 'style' ? '📝' : '🚫';
        return `<div class="audit-item ${iss.severity}"><strong>${ico} [${escHtml(iss.category)}]</strong>${iss.match ? `<code>${escHtml(iss.match)}</code> ` : ''}${escHtml(iss.tip || '')}</div>`;
      }).join('');
    }

    if (!keepEditorValue && document.activeElement !== $('adEditText')) {
      $('adEditText').value = item.text || '';
    }
    autoFitTextarea($('adEditText'));
  }

  async function runFullAudit({ preserveKey = true, keepEditorValue = false } = {}) {
    const prevKey = preserveKey ? selectedAuditKey : '';
    const res = await api.runAudit({
      datasets: persisted.datasets || {},
      creativeSubArea: persisted.creativeSubArea || 'auto',
      scopeMode: auditScope,
    });
    if (res && res.ok) {
      auditReport = { summary: res.summary, items: res.items || [] };
      if (prevKey && auditReport.items.some((x) => x.key === prevKey)) {
        selectedAuditKey = prevKey;
      } else {
        selectedAuditKey = auditReport.items[0] ? auditReport.items[0].key : '';
      }
      renderRail();
      renderAuditList();
      renderAuditDetail({ keepEditorValue });
    }
  }

  function renderCreativeSubTabs() {
    const isCreativeLike = activeMode === 'creative' || activeMode === 'creativeNuga';
    const bar = $('creativeSubTabs');
    if (!bar) return;
    bar.classList.toggle('hidden', !isCreativeLike);
    if (!isCreativeLike) return;

    const sub = persisted.creativeSubArea || 'auto';
    const prefix = activeMode === 'creativeNuga' ? 'creativeNuga' : 'creative';
    $('subByteAuto').textContent = '1,500B';
    $('subByteClub').textContent = '1,500B';
    $('subByteCareer').textContent = activeMode === 'creativeNuga' ? '1,500B' : '2,100B';
    $('subCntAuto').textContent = String(countRowsForBaseKey(`${prefix}_auto`));
    $('subCntClub').textContent = String(countRowsForBaseKey(`${prefix}_club`));
    $('subCntCareer').textContent = String(countRowsForBaseKey(`${prefix}_career`));

    bar.querySelectorAll('.cs-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.sub === sub);
    });
  }

  function renderModeHeader() {
    const meta = getActiveModeMeta();
    const maxB = getMaxBytes();
    const subLabelMap = { auto: '자율·자치', club: '동아리', career: '진로' };
    const subTitle = (activeMode === 'creative' || activeMode === 'creativeNuga')
      ? ` (${subLabelMap[persisted.creativeSubArea || 'auto'] || '자율·자치'})`
      : '';
    $('activeModeTitle').textContent = `${meta.name}${subTitle} 자동입력`;
    $('activeModeDesc').textContent = meta.desc;
    $('byteLimitBadge').textContent = `최대 ${maxB.toLocaleString('ko-KR')} B`;

    // 창체/창체누가는 상단 3분할 서브 탭으로 표시 (우측 중복 드롭다운은 숨김)
    $('creativeSubAreaSelect').classList.add('hidden');
    $('creativeSubAreaSelect').value = persisted.creativeSubArea || 'auto';
    renderCreativeSubTabs();
    renderNeisGroupBar();
    $('subjectNameInput').classList.toggle('hidden', activeMode !== 'setuk');
    $('subjectNameInput').value = persisted.subjectName || '';
    const isNuga = activeMode === 'creativeNuga' || activeMode === 'behaviorNuga';
    const isSynthTarget = activeMode === 'creative' || activeMode === 'behavior';
    $('edDate').classList.toggle('hidden', !isNuga);
    $('nugaDateBar').classList.toggle('hidden', !isNuga);
    $('nugaLinkBar').classList.toggle('hidden', !isSynthTarget);
    $('fillStrategySelect').value = persisted.fillStrategy || 'overwrite';
    if ($('chkUseNugaForAi')) $('chkUseNugaForAi').checked = persisted.useNugaForAi !== false;
    renderNugaStatusBars();

    // 자주 쓰는 공통 문구 칩
    const cpWrap = $('commonPhraseChips');
    cpWrap.innerHTML = '';
    (commonPhrases[activeMode] || []).forEach((phrase) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'cp-chip';
      chip.textContent = phrase;
      chip.title = phrase;
      chip.addEventListener('click', () => {
        $('commonPhraseInput').value = phrase;
      });
      cpWrap.appendChild(chip);
    });
  }

  function renderStats() {
    const rows = getRows();
    let ready = 0; let warn = 0; let err = 0;
    rows.forEach((r) => {
      if ((r.name || '').trim() && (r.text || '').trim()) ready++;
      const a = auditStudent(r);
      if (a.errorCount > 0) err++;
      else if (a.warnCount > 0) warn++;
    });
    $('statTotal').textContent = String(rows.length);
    $('statReady').textContent = String(ready);
    $('statWarn').textContent = String(warn);
    $('statErr').textContent = String(err);
  }

  function renderRosterTable() {
    const rows = getRows();
    const tbody = $('rosterTbody');
    tbody.innerHTML = '';

    if (rows.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:34px 16px;color:#64748b;line-height:1.7;">
        아직 등록된 학생이 없습니다.<br />
        상단의 <strong>[📥 나이스 명렬]</strong>(열린 나이스에서 바로 가져오기), <strong>[📋 엑셀 복붙]</strong>, <strong>[📂 엑셀열기]</strong> 또는 <strong>[🪄 예시]</strong>를 눌러 시작해 보세요!
      </td></tr>`;
      renderStats();
      return;
    }

    rows.forEach((st, idx) => {
      const a = auditStudent(st);
      const tr = document.createElement('tr');
      if (idx === selectedIdx) tr.classList.add('active');

      const byteCls = a.bytes === 0 ? 'muted' : (a.bytes > a.maxBytes ? 'err' : (a.bytes >= a.maxBytes * 0.9 ? 'warn' : 'ok'));
      const auditChip = a.errorCount > 0
        ? `<span class="b-chip err">금지/초과 ${a.errorCount}</span>`
        : (a.warnCount > 0
          ? `<span class="b-chip warn">주의 ${a.warnCount}</span>`
          : (a.bytes > 0 ? '<span class="b-chip ok">✓ 통과</span>' : '<span class="b-chip muted">미작성</span>'));

      tr.innerHTML = `
        <td style="text-align:center;"><input type="checkbox" class="row-chk" data-idx="${idx}"${checkedSet.has(idx) ? ' checked' : ''} /></td>
        <td><input type="text" class="cell-input no" data-field="no" data-idx="${idx}" value="${escHtml(st.no)}" /></td>
        <td><div class="stu-name-cell"><input type="text" class="cell-input name" data-field="name" data-idx="${idx}" value="${escHtml(st.name)}" placeholder="이름" />${renderStatusBadge(st.status)}</div></td>
        <td><input type="text" class="cell-input" data-field="keywords" data-idx="${idx}" value="${escHtml(st.keywords)}" placeholder="관찰 키워드" /></td>
        <td><div class="preview-snippet${st.text ? '' : ' empty'}">${escHtml(st.text || '클릭해서 작성하거나 AI 생성')}</div></td>
        <td><div class="row-badge-col"><span class="b-chip ${byteCls}">${a.bytes} B</span>${auditChip}</div></td>
        <td>
          <div class="row-ops">
            <button type="button" class="mini-act btn-push-one" data-idx="${idx}" title="이 학생만 나이스에 테스트 입력">▶</button>
            <button type="button" class="mini-act del btn-del-row" data-idx="${idx}" title="행 삭제">✕</button>
          </div>
        </td>
      `;

      tr.addEventListener('click', (e) => {
        if (e.target.closest('input[type="checkbox"], button')) return;
        selectedIdx = idx;
        renderRosterTable();
        renderDetailPanel();
      });

      tr.querySelector('.row-chk').addEventListener('change', (e) => {
        if (e.target.checked) checkedSet.add(idx);
        else checkedSet.delete(idx);
      });

      tr.querySelectorAll('.cell-input').forEach((inp) => {
        inp.addEventListener('input', () => {
          rows[idx][inp.dataset.field] = inp.value;
          if (idx === selectedIdx) renderDetailPanel(inp.dataset.field);
          scheduleSave();
        });
      });

      tr.querySelector('.btn-push-one').addEventListener('click', async () => {
        selectedIdx = idx;
        renderRosterTable();
        renderDetailPanel();
        await pushSingleStudent(idx);
      });

      tr.querySelector('.btn-del-row').addEventListener('click', () => {
        rows.splice(idx, 1);
        checkedSet.clear();
        setRows(rows);
        renderRosterTable();
        renderDetailPanel();
      });

      tbody.appendChild(tr);
    });

    $('chkAllRows').checked = rows.length > 0 && checkedSet.size === rows.length;
    renderStats();
  }

  function renderDetailPanel(skipField = null) {
    const rows = getRows();
    const st = rows[selectedIdx];
    const hasStudent = Boolean(st);

    $('edNo').disabled = !hasStudent;
    $('edName').disabled = !hasStudent;
    $('edDate').disabled = !hasStudent;
    $('edKeywords').disabled = !hasStudent;
    $('edText').disabled = !hasStudent;

    if (!st) {
      $('edNo').value = '';
      $('edName').value = '';
      $('edDate').value = '';
      $('edKeywords').value = '';
      $('edText').value = '';
      renderLinkedNugaBox(null);
      updateByteAndAudit({ name: '', text: '' });
      return;
    }

    if (skipField !== 'no') $('edNo').value = st.no || '';
    if (skipField !== 'name') $('edName').value = st.name || '';
    if (skipField !== 'date') $('edDate').value = st.date || '';
    if (skipField !== 'keywords') $('edKeywords').value = st.keywords || '';
    if (skipField !== 'text') $('edText').value = st.text || '';

    autoFitTextarea($('edKeywords'), 66);
    autoFitTextarea($('edText'), 150);
    renderLinkedNugaBox(st);
    updateByteAndAudit(st);
  }

  function updateByteAndAudit(st) {
    const a = auditStudent(st);
    const charLen = String((st && st.text) || '').length;
    const pct = Math.min(100, Math.round((a.bytes / Math.max(1, a.maxBytes)) * 100));

    $('byteCountLabel').innerHTML = `<strong>${a.bytes.toLocaleString('ko-KR')}</strong> / ${a.maxBytes.toLocaleString('ko-KR')} Byte <small>(공백 포함 ${charLen}자 · 한글 3B / 영문·공백 1B / 줄바꿈 2B)</small>`;
    const fill = $('byteBarFill');
    const tag = $('byteStatusTag');
    fill.style.width = `${pct}%`;

    if (a.bytes > a.maxBytes) {
      fill.className = 'byte-bar-fill err';
      tag.className = 'byte-status-tag err';
      tag.textContent = `+${a.bytes - a.maxBytes}B 초과!`;
    } else if (pct >= 90) {
      fill.className = 'byte-bar-fill warn';
      tag.className = 'byte-status-tag warn';
      tag.textContent = `마감 임박 (${pct}%)`;
    } else {
      fill.className = 'byte-bar-fill';
      tag.className = 'byte-status-tag';
      tag.textContent = a.bytes === 0 ? '미작성' : `여유 (${pct}%)`;
    }

    const badge = $('auditSummaryBadge');
    const list = $('auditList');
    if (!String((st && st.text) || '').trim()) {
      badge.className = 'audit-badge ok';
      badge.textContent = '대기 중';
      list.innerHTML = '<div class="audit-empty">내용을 입력하면 대학명·상호·교외수상·가족직업·학생실명·어미·바이트 초과 여부를 실시간 점검합니다.</div>';
      return;
    }

    if (a.issues.length === 0) {
      badge.className = 'audit-badge ok';
      badge.textContent = '✓ 기재요령 통과';
      list.innerHTML = '<div class="audit-empty" style="color:#059669;font-weight:700;">✅ 금지어·실명 기재·바이트 초과·어미 오류가 발견되지 않았습니다. 나이스에 바로 입력하셔도 좋습니다!</div>';
      return;
    }

    badge.className = a.errorCount > 0 ? 'audit-badge err' : 'audit-badge warn';
    badge.textContent = a.errorCount > 0 ? `✕ 오류 ${a.errorCount} · 주의 ${a.warnCount}` : `⚠ 권고 ${a.warnCount}건`;

    list.innerHTML = a.issues.map((it) => `
      <div class="audit-item ${it.severity}">
        <strong>[${escHtml(it.category)}]</strong><code>${escHtml(it.match)}</code>
        <div style="margin-top:2px;">${escHtml(it.tip)}</div>
      </div>
    `).join('');
  }

  function setProgress(visible, text = '', pct = 0) {
    $('batchProgressWrap').classList.toggle('hidden', !visible);
    if (visible) {
      $('batchProgressText').textContent = text;
      $('batchProgressPct').textContent = `${Math.min(100, Math.round(pct))}%`;
      $('batchProgressFill').style.width = `${Math.min(100, Math.round(pct))}%`;
    }
  }

  function getSelectedActivityDate() {
    if (selectedActivityDateIdx < 0 || selectedActivityDateIdx >= nugaActivityDates.length) return null;
    return nugaActivityDates[selectedActivityDateIdx] || null;
  }

  function renderActivityDateSelect() {
    const sel = $('nugaActivityDateSelect');
    if (!sel) return;
    sel.innerHTML = '';
    if (!Array.isArray(nugaActivityDates) || nugaActivityDates.length === 0) {
      sel.innerHTML = '<option value="">활동일자를 먼저 불러와 주세요 (예: 2026.03.04.(수) · [7교시] 학급회)</option>';
      return;
    }
    nugaActivityDates.forEach((d, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = d.schedule ? `${d.dateLabel} · ${d.schedule}` : d.dateLabel;
      sel.appendChild(opt);
    });
    if (selectedActivityDateIdx >= 0 && selectedActivityDateIdx < nugaActivityDates.length) {
      sel.value = String(selectedActivityDateIdx);
    }
  }

  async function loadActivityDatesFromNeis({ silent = false, autoNavigate = true } = {}) {
    const res = await api.readActivityDates({
      mode: activeMode,
      subArea: persisted.creativeSubArea || 'auto',
      autoNavigate,
    });
    if (res && res.ok && Array.isArray(res.dates) && res.dates.length > 0) {
      nugaActivityDates = res.dates;
      const selIdx = nugaActivityDates.findIndex((d) => d.selected);
      selectedActivityDateIdx = selIdx >= 0 ? selIdx : 0;
      renderActivityDateSelect();
      if (!silent) {
        const cur = getSelectedActivityDate();
        showToast(`나이스 활동일자 ${nugaActivityDates.length}건을 불러왔습니다!${cur ? ` (현재: ${cur.dateLabel})` : ''}`, 'success');
      }
      return true;
    }
    if (!silent) {
      showToast((res && res.error) || '나이스 화면에서 [활동일자] 표를 찾지 못했습니다.', 'warn');
    }
    return false;
  }

  // ==================== 누가기록 아카이브 & 창체/행특 종합의견 자동 연결 ====================
  function getNugaBucketKey(modeId = activeMode) {
    if (modeId === 'creative' || modeId === 'creativeNuga') {
      const sub = persisted.creativeSubArea || 'auto';
      const base = `creative:${sub}`;
      const sel = getActiveGroupSelection('creative', sub);
      return (sel && sel.label) ? `${base}::${sel.label}` : base;
    }
    if (modeId === 'behavior' || modeId === 'behaviorNuga') {
      return 'behavior';
    }
    return '';
  }

  function getNugaBucketLabel(modeId = activeMode) {
    if (modeId === 'creative' || modeId === 'creativeNuga') {
      const sub = persisted.creativeSubArea || 'auto';
      return sub === 'club' ? '동아리 누가기록' : sub === 'career' ? '진로 누가기록' : '자율·자치 누가기록';
    }
    return '행동특성 누가기록';
  }

  function mergeIntoNugaArchive(bucketKey, records = []) {
    if (!bucketKey || !Array.isArray(records) || records.length === 0) return 0;
    if (!persisted.nugaArchive) {
      persisted.nugaArchive = { 'creative:auto': [], 'creative:club': [], 'creative:career': [], behavior: [] };
    }
    const existing = Array.isArray(persisted.nugaArchive[bucketKey]) ? persisted.nugaArchive[bucketKey] : [];
    const map = new Map();
    const normKey = (r) => {
      const nm = String((r && r.name) || '').trim();
      const dt = String((r && r.date) || '').replace(/[^0-9]/g, '').slice(0, 8) || String((r && r.date) || '').trim();
      const sc = String((r && r.schedule) || '').trim();
      const tx = String((r && r.text) || '').trim();
      return `${nm}|${dt}|${sc || tx.slice(0, 24)}`;
    };
    const push = (r) => {
      if (!r) return;
      const name = String(r.name || '').trim();
      const text = String(r.text || '').trim();
      if (!name || !text) return;
      const rec = {
        no: String(r.no || '').trim(),
        name,
        date: String(r.date || '').trim(),
        schedule: String(r.schedule || '').trim(),
        text,
      };
      map.set(normKey(rec), rec);
    };
    existing.forEach(push);
    const beforeSize = map.size;
    records.forEach(push);
    persisted.nugaArchive[bucketKey] = Array.from(map.values()).sort((a, b) => {
      const da = a.date.replace(/[^0-9]/g, '') || '99999999';
      const db = b.date.replace(/[^0-9]/g, '') || '99999999';
      if (da !== db) return da.localeCompare(db);
      return (parseInt(a.no, 10) || 0) - (parseInt(b.no, 10) || 0);
    });
    renderNugaStatusBars();
    return persisted.nugaArchive[bucketKey].length - beforeSize;
  }

  function getAllNugaLogsForMode(modeId = activeMode) {
    const bucketKey = getNugaBucketKey(modeId);
    if (!bucketKey) return [];
    const archived = (persisted.nugaArchive && Array.isArray(persisted.nugaArchive[bucketKey]))
      ? persisted.nugaArchive[bucketKey]
      : [];
    const liveDatasetKey = (modeId === 'creative' || modeId === 'creativeNuga')
      ? `creativeNuga_${persisted.creativeSubArea || 'auto'}`
      : 'behaviorNuga';
    const liveRows = (persisted.datasets && Array.isArray(persisted.datasets[liveDatasetKey]))
      ? persisted.datasets[liveDatasetKey]
      : [];

    const map = new Map();
    const isJunkNugaText = (t) => {
      const s = String(t || '').trim();
      return /^\d{4}년\s*\d{1,2}월\s*\d{1,2}일$/.test(s)
        || /<\/?font\b|<br\s*\/?>|^결시\s*:|^(?:질병|인정|미인정|기타)(?:결석|지각|조퇴|결과)$/.test(s);
    };
    const push = (r) => {
      if (!r) return;
      const name = String(r.name || '').trim();
      const text = String(r.text || '').trim();
      if (!name || !text || isJunkNugaText(text)) return;
      const date = String(r.date || '').trim();
      let schedule = String(r.schedule || '').trim();
      if (schedule && date && schedule === date) schedule = '';
      const k = `${name}|${date.replace(/[^0-9]/g, '').slice(0, 8) || date}|${schedule || text.slice(0, 24)}`;
      map.set(k, { no: String(r.no || '').trim(), name, date, schedule, text });
    };
    archived.forEach(push);
    liveRows.forEach(push);

    return Array.from(map.values()).sort((a, b) => {
      const da = a.date.replace(/[^0-9]/g, '') || '99999999';
      const db = b.date.replace(/[^0-9]/g, '') || '99999999';
      if (da !== db) return da.localeCompare(db);
      return (parseInt(a.no, 10) || 0) - (parseInt(b.no, 10) || 0);
    });
  }

  function getLinkedNugaLogsForStudent(studentName, modeId = activeMode) {
    const cleanNm = String(studentName || '').trim();
    if (!cleanNm) return [];
    return getAllNugaLogsForMode(modeId).filter((r) => r.name === cleanNm);
  }

  function renderNugaStatusBars() {
    if (activeMode === 'creativeNuga' || activeMode === 'behaviorNuga') {
      const allLogs = getAllNugaLogsForMode(activeMode);
      const badge = $('nugaArchiveCountBadge');
      if (badge) badge.textContent = `누적 ${allLogs.length}건`;
    }
    if (activeMode === 'creative' || activeMode === 'behavior') {
      const allLogs = getAllNugaLogsForMode(activeMode);
      const stuCount = new Set(allLogs.map((l) => l.name)).size;
      const lbl = getNugaBucketLabel(activeMode);
      const el = $('nugaLinkSummary');
      if (el) {
        el.textContent = allLogs.length > 0
          ? `🔗 연결된 ${lbl}: ${stuCount}명 · 총 ${allLogs.length}건`
          : `🔗 연결된 ${lbl} 없음 (우측 [📥 나이스 누가기록 불러오기]를 눌러 연결하세요)`;
      }
    }
  }

  function renderLinkedNugaBox(st) {
    const box = $('linkedNugaBox');
    if (!box) return;
    const isSynthTarget = activeMode === 'creative' || activeMode === 'behavior';
    if (!isSynthTarget || !st || !(st.name || '').trim()) {
      box.classList.add('hidden');
      return;
    }
    const logs = getLinkedNugaLogsForStudent(st.name, activeMode);
    box.classList.remove('hidden');
    $('linkedNugaCount').textContent = String(logs.length);
    const listEl = $('linkedNugaList');
    if (logs.length === 0) {
      listEl.innerHTML = `<div class="ln-empty">'${escHtml(st.name)}' 학생의 연결된 ${escHtml(getNugaBucketLabel(activeMode))}이 아직 없습니다. 상단 <strong>[📥 나이스 누가기록 불러오기]</strong>를 눌러 수집해 주세요.</div>`;
    } else {
      const limit = linkedNugaExpanded ? logs.length : 5;
      const shown = logs.slice(0, limit);
      const itemsHtml = shown.map((l) => {
        const meta = [l.date, (l.schedule && l.schedule !== l.date) ? l.schedule : ''].filter(Boolean).join(' · ');
        return `<div class="ln-item">${meta ? `<span class="ln-meta">[${escHtml(meta)}]</span>` : ''}${escHtml(l.text)}</div>`;
      }).join('');
      const moreBtnHtml = logs.length > 5
        ? `<button type="button" class="ln-more-btn">${linkedNugaExpanded ? '▲ 간단히 접기' : `▼ 전체 ${logs.length}건 펼쳐보기 (스크롤 없이 전체 보기)`}</button>`
        : '';
      listEl.innerHTML = itemsHtml + moreBtnHtml;
      const toggleBtn = listEl.querySelector('.ln-more-btn');
      if (toggleBtn) {
        toggleBtn.addEventListener('click', () => {
          linkedNugaExpanded = !linkedNugaExpanded;
          renderLinkedNugaBox(st);
        });
      }
    }
  }

  async function syncSelectedActivityDateAndRoster() {
    const act = getSelectedActivityDate();
    if (!act) {
      showToast('먼저 [📅 활동일자 불러오기]로 활동일자를 가져와 주세요.', 'warn');
      return;
    }
    const selRes = await api.selectActivityDate(act);
    if (!selRes || !selRes.ok) {
      showToast((selRes && selRes.reason) || '나이스 활동일자 행을 선택하지 못했습니다.', 'warn');
      return;
    }
    const rosterRes = await api.readRoster({ mode: activeMode, subArea: persisted.creativeSubArea || 'auto', autoNavigate: false });
    if (rosterRes && rosterRes.ok && Array.isArray(rosterRes.students) && rosterRes.students.length > 0) {
      const prevByName = new Map(getRows().map((s) => [String(s.name || '').trim(), s]));
      const synced = rosterRes.students.map((inc) => {
        const prev = prevByName.get(String(inc.name || '').trim());
        return {
          no: String(inc.no || ''),
          name: String(inc.name || ''),
          keywords: (prev && prev.keywords) ? prev.keywords : '',
          text: inc.text ? String(inc.text) : '',
          date: act.dateLabel || inc.date || '',
        };
      });
      // 일자별 누가기록 자동 아카이브 누적
      const bucket = getNugaBucketKey(activeMode);
      mergeIntoNugaArchive(bucket, synced.filter((s) => s.text).map((s) => ({ ...s, schedule: act.schedule || '' })));
      mergeOrReplaceStudents(synced, 'replace');
      const withText = synced.filter((s) => s.text && s.text.trim()).length;
      showToast(
        `${act.dateLabel}${act.schedule ? ` (${act.schedule})` : ''} 연동 완료 · 학생 ${synced.length}명 (기존 누가기록 ${withText}명)`,
        'success',
      );
    } else {
      // 학생 목록이 이미 있으면 날짜만 일괄 반영
      const rows = getRows();
      rows.forEach((r) => { r.date = act.dateLabel || r.date; });
      setRows(rows);
      renderRosterTable();
      renderDetailPanel();
      showToast(`나이스 활동일자를 ${act.dateLabel}(으)로 전환했습니다!`, 'success');
    }
  }

  // ==================== 핵심 액션: AI 생성 / 누가기록 종합 / 나이스 입력 ====================
  async function runAiForStudent(idx, action) {
    const rows = getRows();
    const st = rows[idx];
    if (!st) return false;

    const isSynthTarget = activeMode === 'creative' || activeMode === 'behavior';
    const useNuga = isSynthTarget && (action === 'synthesize' || persisted.useNugaForAi !== false);
    const linkedLogs = useNuga ? getLinkedNugaLogsForStudent(st.name, activeMode) : [];

    if ((action === 'generate' || action === 'synthesize') && !(st.keywords || '').trim() && !(st.text || '').trim() && linkedLogs.length === 0) {
      showToast(
        action === 'synthesize'
          ? `'${st.name || '학생'}'의 연결된 누가기록이나 관찰 키워드가 없습니다.`
          : '관찰 키워드나 활동 메모를 먼저 입력해 주세요.',
        'warn',
      );
      return false;
    }
    if ((action === 'trim' || action === 'polish') && !(st.text || '').trim()) {
      showToast('다듬을 나이스 입력 본문이 비어 있습니다.', 'warn');
      return false;
    }

    if (!(persisted.geminiApiKey || '').trim()) {
      if (action === 'generate' || action === 'synthesize') {
        if (linkedLogs.length > 0 && !(st.keywords || '').trim()) {
          st.text = linkedLogs.slice(0, 6).map((l) => {
            const t = String(l.text || '').trim().replace(/\.$/, '');
            const sched = String(l.schedule || '').replace(/^\[[^\]]+\]\s*/, '').trim();
            if (activeMode === 'creative' && sched && l.date && !t.includes(l.date.slice(0, 7))) {
              return `${sched}(${l.date})에서 ${t}.`;
            }
            return `${t}.`;
          }).join(' ');
        } else {
          st.text = buildOfflineDraft(st);
        }
        scheduleSave();
        renderRosterTable();
        renderDetailPanel();
        showToast('오프라인 초안을 생성했습니다! (자연스러운 AI 종합은 좌측 하단 ✨ AI 키 연결)', 'success');
        return true;
      }
      showToast('AI 축약/순화는 좌측 하단 [✨ AI]에서 무료 Gemini API 키를 연결해 주세요.', 'warn');
      return false;
    }

    const actDate = (activeMode === 'creativeNuga' || activeMode === 'behaviorNuga') ? getSelectedActivityDate() : null;
    const extraCtx = actDate
      ? `활동일자: ${actDate.dateLabel}${actDate.schedule ? `, 시간표내역: ${actDate.schedule}` : ''}`
      : '';

    const res = await api.generateAi({
      action: (action === 'generate' && linkedLogs.length > 0 && isSynthTarget) ? 'synthesize' : action,
      mode: activeMode,
      subArea: persisted.creativeSubArea || 'auto',
      subject: persisted.subjectName || '',
      maxBytes: getMaxBytes(),
      student: st,
      extraInstruction: extraCtx,
      nugaLogs: linkedLogs,
    });

    if (res && res.ok && res.text) {
      st.text = res.text;
      if (activeMode === 'creativeNuga' || activeMode === 'behaviorNuga') {
        mergeIntoNugaArchive(getNugaBucketKey(activeMode), [{ ...st, schedule: actDate ? actDate.schedule : '' }]);
      }
      scheduleSave();
      renderRosterTable();
      renderDetailPanel();
      return true;
    }
    showToast((res && res.error) || 'AI 생성에 실패했습니다.', 'error');
    return false;
  }

  async function pushSingleStudent(idx) {
    const rows = getRows();
    const st = rows[idx];
    if (!st) return;
    if (!(st.name || '').trim() || !(st.text || '').trim()) {
      showToast('학생 성명과 입력 본문이 모두 채워져 있어야 합니다.', 'warn');
      return;
    }
    const a = auditStudent(st);
    if (a.bytes > a.maxBytes) {
      showToast(`바이트 초과(${a.bytes}/${a.maxBytes}B) 상태입니다. 축약 후 입력해 주세요.`, 'warn');
      return;
    }
    const actDate = (activeMode === 'creativeNuga' || activeMode === 'behaviorNuga') ? getSelectedActivityDate() : null;
    await api.fillOne({
      mode: activeMode,
      subArea: persisted.creativeSubArea || 'auto',
      subject: persisted.subjectName || '',
      groupSelection: getActiveGroupSelection(),
      student: st,
      activityDate: actDate,
      fillStrategy: persisted.fillStrategy || 'overwrite',
      delayMs: persisted.delayMs || 320,
    });
  }

  function mergeOrReplaceStudents(incoming, mode = 'replace') {
    if (!Array.isArray(incoming) || incoming.length === 0) {
      showToast('가져올 학생 데이터가 없습니다.', 'warn');
      return;
    }
    if (mode === 'replace') {
      checkedSet.clear();
      selectedIdx = 0;
      setRows(incoming);
    } else {
      const cur = getRows();
      const byName = new Map(cur.map((s) => [(s.name || '').trim(), s]));
      incoming.forEach((inc) => {
        const key = (inc.name || '').trim();
        if (key && byName.has(key)) {
          const target = byName.get(key);
          if (inc.keywords) target.keywords = inc.keywords;
          if (inc.text) target.text = inc.text;
          if (inc.date) target.date = inc.date;
        } else {
          cur.push(inc);
        }
      });
      setRows(cur);
    }
    renderRosterTable();
    renderDetailPanel();
  }

  // ==================== 이벤트 바인딩 ====================
  function bindEvents() {
    // 창체 3분할 서브 탭 (자율·자치 / 동아리 / 진로 독립 전환)
    const switchCreativeSub = (nextSub) => {
      if (!nextSub || persisted.creativeSubArea === nextSub) return;
      persisted.creativeSubArea = nextSub;
      selectedIdx = 0;
      checkedSet.clear();
      nugaActivityDates = [];
      selectedActivityDateIdx = -1;
      renderActivityDateSelect();
      renderModeHeader();
      renderRosterTable();
      renderDetailPanel();
      scheduleSave();
    };
    document.querySelectorAll('#creativeSubTabs .cs-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchCreativeSub(btn.dataset.sub));
    });
    $('creativeSubAreaSelect').addEventListener('change', () => {
      switchCreativeSub($('creativeSubAreaSelect').value);
    });
    $('subjectNameInput').addEventListener('input', () => {
      persisted.subjectName = $('subjectNameInput').value;
      scheduleSave();
    });
    $('fillStrategySelect').addEventListener('change', () => {
      persisted.fillStrategy = $('fillStrategySelect').value;
      scheduleSave();
    });

    // 전체 체크박스
    $('chkAllRows').addEventListener('change', (e) => {
      const rows = getRows();
      checkedSet.clear();
      if (e.target.checked) rows.forEach((_, i) => checkedSet.add(i));
      renderRosterTable();
    });

    // 우측 상세 편집 동기화
    const syncDetail = (elId, field) => {
      $(elId).addEventListener('input', () => {
        if (elId === 'edText') autoFitTextarea($(elId), 150);
        if (elId === 'edKeywords') autoFitTextarea($(elId), 66);
        const rows = getRows();
        const st = rows[selectedIdx];
        if (!st) return;
        st[field] = $(elId).value;
        updateByteAndAudit(st);
        renderRosterTable();
        scheduleSave();
      });
    };
    syncDetail('edNo', 'no');
    syncDetail('edName', 'name');
    syncDetail('edDate', 'date');
    syncDetail('edKeywords', 'keywords');
    syncDetail('edText', 'text');

    $('btnPrevStudent').addEventListener('click', () => {
      if (selectedIdx > 0) {
        selectedIdx--;
        renderRosterTable();
        renderDetailPanel();
      }
    });
    $('btnNextStudent').addEventListener('click', () => {
      const rows = getRows();
      if (selectedIdx < rows.length - 1) {
        selectedIdx++;
        renderRosterTable();
        renderDetailPanel();
      }
    });

    // 학생 추가 / 예시 / 비우기
    $('btnAddRow').addEventListener('click', () => {
      const rows = getRows();
      rows.push({ no: String(rows.length + 1), name: '', keywords: '', text: '', date: '' });
      selectedIdx = rows.length - 1;
      setRows(rows);
      renderRosterTable();
      renderDetailPanel();
      $('edName').focus();
    });

    $('btnLoadSample').addEventListener('click', () => {
      const cloned = JSON.parse(JSON.stringify(sampleStudents));
      cloned.forEach((s) => { s.text = buildOfflineDraft(s); });
      mergeOrReplaceStudents(cloned, 'replace');
      showToast('예시 학생 4명과 초안을 불러왔습니다!', 'success');
    });

    $('btnClearRoster').addEventListener('click', () => {
      checkedSet.clear();
      setRows([]);
      renderRosterTable();
      renderDetailPanel();
      showToast('현재 영역의 명렬을 비웠습니다.');
    });

    // 공통 문구 일괄 적용
    $('btnApplyCommon').addEventListener('click', () => {
      const phrase = $('commonPhraseInput').value.trim();
      if (!phrase) {
        showToast('적용할 공통 문구를 입력하거나 위 칩을 선택해 주세요.', 'warn');
        return;
      }
      const rows = getRows();
      const targetIndices = checkedSet.size > 0 ? Array.from(checkedSet) : rows.map((_, i) => i);
      if (targetIndices.length === 0) {
        showToast('먼저 학생 명렬을 추가해 주세요.', 'warn');
        return;
      }
      targetIndices.forEach((i) => {
        if (rows[i]) rows[i].text = phrase;
      });
      setRows(rows);
      renderRosterTable();
      renderDetailPanel();
      showToast(`${targetIndices.length}명에게 공통 문구를 적용했습니다!`, 'success');
    });

    // 엑셀 복사·붙여넣기 모달
    const openPasteModal = () => {
      $('pasteBulkInput').value = '';
      $('pasteModal').classList.remove('hidden');
      $('pasteBulkInput').focus();
    };
    $('btnOpenPasteModal').addEventListener('click', openPasteModal);

    $('btnApplyBulkPaste').addEventListener('click', () => {
      const parsed = parseBulkPaste($('pasteBulkInput').value);
      const modeVal = (document.querySelector('input[name="pasteMode"]:checked') || {}).value || 'replace';
      mergeOrReplaceStudents(parsed, modeVal);
      if (parsed.length > 0) {
        $('pasteModal').classList.add('hidden');
        showToast(`${parsed.length}명의 데이터를 반영했습니다!`, 'success');
      }
    });

    // 엑셀 복붙 모달은 상단 [📋 엑셀 복붙] 버튼에서 그대로 이용 가능

    // 나이스 다중 부서(동아리)·반/과목(세특) 전환 + 자동 조회·불러오기
    const syncSelectedNeisGroup = async (nextLabel, { forcePull = true } = {}) => {
      const entry = getActiveGroupEntry(activeMode, persisted.creativeSubArea);
      if (!entry) return;
      const item = entry.items.find((it) => it.label === nextLabel) || entry.items[0];
      if (!item) return;

      entry.selectedLabel = item.label;
      entry.selectedValue = item.value;
      selectedIdx = 0;
      checkedSet.clear();
      await api.saveState({ neisGroups: persisted.neisGroups });
      renderModeHeader();
      renderRosterTable();
      renderDetailPanel();

      if (!forcePull) return;
      const btn = $('btnSyncGroupNow');
      const selEl = $('neisGroupSelect');
      if (btn) btn.disabled = true;
      if (selEl) selEl.disabled = true;
      try {
        showToast(`나이스 화면을 [${item.label}](으)로 전환·조회하는 중…`, 'info');
        const subArea = persisted.creativeSubArea || 'auto';
        const res = await api.switchGroup({
          mode: activeMode,
          subArea,
          subject: persisted.subjectName || '',
          groupSelection: { comboLabel: entry.comboLabel || '', value: item.value, label: item.label },
        });
        if (res && Array.isArray(res.filterGroups) && res.filterGroups.length > 0) {
          applyFilterGroupsFromNeis(res.filterGroups, activeMode, subArea);
        }
        if (res && res.ok && Array.isArray(res.students) && res.students.length > 0) {
          const prevByName = new Map(getRows().map((s) => [String(s.name || '').trim(), s]));
          const synced = res.students.map((inc) => {
            const prev = prevByName.get(String(inc.name || '').trim());
            return {
              no: String(inc.no || ''),
              name: String(inc.name || ''),
              status: inc.status ? String(inc.status) : ((prev && prev.status) ? prev.status : ''),
              keywords: (prev && prev.keywords) ? prev.keywords : '',
              text: inc.text ? String(inc.text) : ((prev && prev.text) ? prev.text : ''),
              date: inc.date ? String(inc.date) : ((prev && prev.date) ? prev.date : ''),
            };
          });
          mergeOrReplaceStudents(synced, 'replace');
          renderCreativeSubTabs();
          renderNeisGroupBar();
          const withText = synced.filter((s) => s.text && s.text.trim()).length;
          showToast(`[${item.label}] 전환 완료! 학생 ${synced.length}명 (기존 본문 ${withText}명)을 불러왔습니다.`, 'success');
        } else {
          showToast((res && res.error) || `[${item.label}] 화면에서 학생 명렬을 찾지 못했습니다.`, 'warn');
        }
      } finally {
        if (btn) btn.disabled = false;
        if (selEl) selEl.disabled = false;
      }
    };

    $('neisGroupSelect').addEventListener('change', (e) => {
      const nextLabel = e.target.value;
      const baseKey = getBaseDatasetKey(activeMode, persisted.creativeSubArea);
      const cached = (persisted.datasets && persisted.datasets[`${baseKey}::${nextLabel}`]) || [];
      // 이미 한 번 불러와 저장된 부서/반이면 나이스를 다시 조회하지 않고 0초 만에 화면만 즉시 전환!
      syncSelectedNeisGroup(nextLabel, { forcePull: cached.length === 0 });
    });
    $('btnSyncGroupNow').addEventListener('click', () => {
      syncSelectedNeisGroup($('neisGroupSelect').value, { forcePull: true });
    });

    // 드롭다운의 모든 반/강의실/부서를 한 번에 일괄 순회 불러오기!
    $('btnPullAllGroups').addEventListener('click', async () => {
      if (batchRunning) return;
      const entry = getActiveGroupEntry(activeMode, persisted.creativeSubArea);
      if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) {
        showToast('먼저 [📥 나이스 명렬]을 눌러 반/부서 목록을 불러와 주세요.', 'warn');
        return;
      }
      const btn = $('btnPullAllGroups');
      const selEl = $('neisGroupSelect');
      const syncBtn = $('btnSyncGroupNow');
      batchRunning = true;
      aiBatchCancelled = false;
      btn.disabled = true;
      if (selEl) selEl.disabled = true;
      if (syncBtn) syncBtn.disabled = true;
      $('btnStopNeisBatch').classList.remove('hidden');

      const baseKey = getBaseDatasetKey(activeMode, persisted.creativeSubArea);
      const subArea = persisted.creativeSubArea || 'auto';
      const comboName = String(entry.comboLabel || '부서/반').replace(/^(?:필수\s*입력|\*)+/g, '').trim() || '부서/반';
      const dsPatch = {};
      let okGroups = 0;
      let totalStudents = 0;
      let totalTexts = 0;

      try {
        for (let i = 0; i < entry.items.length; i++) {
          if (aiBatchCancelled) break;
          const item = entry.items[i];
          setProgress(
            true,
            `📥 [${comboName}] 전체 일괄 불러오는 중 (${i + 1}/${entry.items.length}): ${item.label}`,
            ((i + 1) / entry.items.length) * 100,
          );
          const res = await api.switchGroup({
            mode: activeMode,
            subArea,
            subject: persisted.subjectName || '',
            groupSelection: { comboLabel: comboName, value: item.value, label: item.label },
            keepOnNeis: true,
          });
          if (res && res.ok && Array.isArray(res.students) && res.students.length > 0) {
            const scopedKey = `${baseKey}::${item.label}`;
            const prevArr = (persisted.datasets && Array.isArray(persisted.datasets[scopedKey])) ? persisted.datasets[scopedKey] : [];
            const prevByName = new Map(prevArr.map((s) => [String(s.name || '').trim(), s]));
            const synced = res.students.map((inc) => {
              const prev = prevByName.get(String(inc.name || '').trim());
              return {
                no: String(inc.no || ''),
                name: String(inc.name || ''),
                status: inc.status ? String(inc.status) : ((prev && prev.status) ? prev.status : ''),
                keywords: (prev && prev.keywords) ? prev.keywords : '',
                text: inc.text ? String(inc.text) : ((prev && prev.text) ? prev.text : ''),
                date: inc.date ? String(inc.date) : ((prev && prev.date) ? prev.date : ''),
              };
            });
            if (!persisted.datasets) persisted.datasets = {};
            persisted.datasets[scopedKey] = synced;
            dsPatch[scopedKey] = synced;
            okGroups++;
            totalStudents += synced.length;
            totalTexts += synced.filter((s) => s.text && s.text.trim()).length;
          }
        }
        if (Object.keys(dsPatch).length > 0) {
          // 구버전 단일 키 유령 중복 방지
          if (persisted.datasets && Array.isArray(persisted.datasets[baseKey]) && persisted.datasets[baseKey].length > 0) {
            persisted.datasets[baseKey] = [];
            dsPatch[baseKey] = [];
          }
          await api.saveState({ datasets: dsPatch, neisGroups: persisted.neisGroups });
        }
      } finally {
        await api.restoreToolTab();
        batchRunning = false;
        btn.disabled = false;
        if (selEl) selEl.disabled = false;
        if (syncBtn) syncBtn.disabled = false;
        $('btnStopNeisBatch').classList.add('hidden');
        setProgress(false);
        renderCreativeSubTabs();
        renderNeisGroupBar();
        renderRosterTable();
        renderDetailPanel();
        api.runAudit({
          datasets: persisted.datasets || {},
          creativeSubArea: persisted.creativeSubArea || 'auto',
          scopeMode: 'all',
        }).then((r) => {
          if (r && r.ok) {
            auditReport = { summary: r.summary, items: r.items || [] };
            renderRail();
          }
        }).catch(() => {});
      }

      if (okGroups > 0) {
        showToast(
          aiBatchCancelled
            ? `일괄 불러오기 중지됨 (${okGroups}/${entry.items.length}개 ${comboName} · ${totalStudents}명 저장)`
            : `✅ 전체 ${okGroups}개 ${comboName}(총 ${totalStudents}명 · 입력 본문 ${totalTexts}명)을 한 번에 불러왔습니다!`,
          'success',
        );
      } else {
        showToast('불러온 학생 명렬이 없습니다. 나이스 화면 상태를 확인해 주세요.', 'warn');
      }
    });

    // 4세대 나이스 명렬 바로 가져오기 (나이스 화면 자동 이동·조회 후 자동 복귀!)
    $('btnReadNeisRoster').addEventListener('click', async () => {
      const btn = $('btnReadNeisRoster');
      btn.disabled = true;
      try {
        const subArea = persisted.creativeSubArea || 'auto';
        const isNuga = activeMode === 'creativeNuga' || activeMode === 'behaviorNuga';
        // 누가기록 모드에서는 해당 화면으로 자동 이동 후 왼쪽 활동일자 표도 함께 자동 수집!
        if (isNuga && nugaActivityDates.length === 0) {
          await loadActivityDatesFromNeis({ silent: true, autoNavigate: true });
        }
        const actDate = isNuga ? getSelectedActivityDate() : null;
        const res = await api.readRoster({
          mode: activeMode,
          subArea,
          subject: persisted.subjectName || '',
          groupSelection: getActiveGroupSelection(),
          autoNavigate: !(isNuga && nugaActivityDates.length > 0),
        });
        // 나이스 상단에 다중 부서(동아리)/담당 반이 있으면 드롭다운 바 자동 생성 및 현재 부서 키로 저장!
        const syncedGroup = (res && Array.isArray(res.filterGroups) && res.filterGroups.length > 0)
          ? applyFilterGroupsFromNeis(res.filterGroups, activeMode, subArea)
          : null;
        if (res && res.ok && Array.isArray(res.students) && res.students.length > 0) {
          const prevByName = new Map(getRows().map((s) => [String(s.name || '').trim(), s]));
          const synced = res.students.map((inc) => {
            const prev = prevByName.get(String(inc.name || '').trim());
            const prevText = prev ? String(prev.text || '').trim() : '';
            const prevIsJunkNo = prev && /^\d{1,3}$/.test(prevText) && prevText === String(prev.no || '').trim();
            return {
              no: String(inc.no || ''),
              name: String(inc.name || ''),
              status: inc.status ? String(inc.status) : ((prev && prev.status) ? prev.status : ''),
              keywords: (prev && prev.keywords) ? prev.keywords : '',
              text: inc.text ? String(inc.text) : (prevIsJunkNo ? '' : prevText),
              date: inc.date ? String(inc.date) : (actDate ? actDate.dateLabel : ((prev && prev.date) ? prev.date : '')),
            };
          });
          mergeOrReplaceStudents(synced, 'replace');
          renderCreativeSubTabs();
          renderNeisGroupBar();
          if (activeMode === 'creativeNuga' || activeMode === 'behaviorNuga') {
            mergeIntoNugaArchive(
              getNugaBucketKey(activeMode),
              synced.filter((s) => s.text && s.text.trim()).map((s) => ({ ...s, schedule: actDate ? actDate.schedule : '' })),
            );
          }
          const withText = synced.filter((s) => s.text && s.text.trim()).length;
          if (res.notice) {
            showToast(res.notice, 'warn');
          } else {
            const grpSuffix = syncedGroup
              ? ` · [${syncedGroup.selectedLabel}] (${syncedGroup.items.length}개 ${syncedGroup.comboLabel} 감지)`
              : '';
            const dateSuffix = nugaActivityDates.length > 0 && (activeMode === 'creativeNuga' || activeMode === 'behaviorNuga')
              ? ` · 활동일자 ${nugaActivityDates.length}건`
              : '';
            showToast(`나이스 화면에서 학생 ${synced.length}명 명렬(입력 본문 ${withText}명)${grpSuffix}${dateSuffix}을 가져왔습니다!`, 'success');
          }
        } else {
          renderNeisGroupBar();
          showToast((res && res.error) || '나이스 화면에서 학생 명렬을 찾지 못했습니다.', 'warn');
        }
      } finally {
        btn.disabled = false;
      }
    });

    // 누가기록 활동일자 불러오기 / 선택 / 동기화
    $('btnReadActivityDates').addEventListener('click', async () => {
      const btn = $('btnReadActivityDates');
      btn.disabled = true;
      try {
        await loadActivityDatesFromNeis({ silent: false });
      } finally {
        btn.disabled = false;
      }
    });

    $('nugaActivityDateSelect').addEventListener('change', async (e) => {
      const idx = parseInt(e.target.value, 10);
      selectedActivityDateIdx = Number.isNaN(idx) ? -1 : idx;
      if (selectedActivityDateIdx >= 0) {
        await syncSelectedActivityDateAndRoster();
      }
    });

    $('btnSyncActivityDate').addEventListener('click', async () => {
      const btn = $('btnSyncActivityDate');
      btn.disabled = true;
      try {
        await syncSelectedActivityDateAndRoster();
      } finally {
        btn.disabled = false;
      }
    });

    // 누가기록: 나이스의 모든 활동일자 순회 자동 수집 → nugaArchive 누적 (나이스 화면 자동 이동 후 복귀!)
    $('btnCollectAllNugaDates').addEventListener('click', async () => {
      if (batchRunning) return;
      const btn = $('btnCollectAllNugaDates');
      btn.disabled = true;
      batchRunning = true;
      aiBatchCancelled = false;
      $('btnStopNeisBatch').classList.remove('hidden');
      try {
        const subArea = persisted.creativeSubArea || 'auto';
        setProgress(true, '🧭 나이스 누가기록 화면으로 이동 및 조회 중…', 5);
        const prep = await api.prepareScreen({
          mode: activeMode,
          subArea,
          subject: persisted.subjectName || '',
          groupSelection: getActiveGroupSelection(),
          wantNuga: true,
          autoSearch: true,
          keepOnNeis: true,
        });
        if (!prep || !prep.ok) {
          showToast((prep && prep.error) || '나이스 누가기록 화면을 열지 못했습니다.', 'warn');
          return;
        }
        if (nugaActivityDates.length === 0) {
          const loaded = await loadActivityDatesFromNeis({ silent: true, autoNavigate: false });
          if (!loaded || nugaActivityDates.length === 0) {
            showToast('나이스 [누가기록] 화면에서 활동일자 표를 찾지 못했습니다.', 'warn');
            return;
          }
        }
        const bucket = getNugaBucketKey(activeMode);
        let collectedLogs = 0;
        let visitedDates = 0;
        let permErrStreak = 0;
        for (let i = 0; i < nugaActivityDates.length; i++) {
          if (aiBatchCancelled) break;
          const act = nugaActivityDates[i];
          setProgress(
            true,
            `📥 활동일자 누가기록 수집 중 (${i + 1}/${nugaActivityDates.length}): ${act.dateLabel}${act.schedule ? ` · ${act.schedule}` : ''}`,
            ((i + 1) / nugaActivityDates.length) * 100,
          );
          const selRes = await api.selectActivityDate(act);
          if (selRes && selRes.permissionError) {
            permErrStreak++;
            if (permErrStreak >= 2) {
              showToast('나이스 [자료권한이 존재하지 않습니다 (CM000)] 안내가 연속 발생해 수집을 중단했습니다. 담당 학급·영역 권한을 확인해 주세요.', 'warn');
              break;
            }
            continue;
          }
          permErrStreak = 0;
          if (!selRes || !selRes.ok) continue;
          visitedDates++;
          const rRes = await api.readRoster({ mode: activeMode, subArea, autoNavigate: false, fastCprOnly: true });
          if (rRes && rRes.ok && Array.isArray(rRes.students)) {
            const valid = rRes.students
              .filter((s) => s && (s.name || '').trim() && (s.text || '').trim())
              .map((s) => ({
                no: String(s.no || ''),
                name: String(s.name || ''),
                date: act.dateLabel || String(s.date || ''),
                schedule: act.schedule || '',
                text: String(s.text || ''),
              }));
            if (valid.length > 0) {
              mergeIntoNugaArchive(bucket, valid);
              collectedLogs += valid.length;
            }
          }
        }
        await api.saveState({ nugaArchive: persisted.nugaArchive });
        renderNugaStatusBars();
        const totalAll = getAllNugaLogsForMode(activeMode).length;
        const targetLabel = activeMode === 'creativeNuga' ? '[🎯 창체]' : '[💡 행특]';
        showToast(
          aiBatchCancelled
            ? `수집 중지됨 (${visitedDates}일 확인 · 누적 ${totalAll}건)`
            : `활동일자 ${visitedDates}일 수집 완료! (신규 ${collectedLogs}건 · 누적 ${totalAll}건 → ${targetLabel} 종합의견 AI에 자동 연결됨)`,
          'success',
        );
      } finally {
        await api.restoreToolTab();
        batchRunning = false;
        btn.disabled = false;
        $('btnStopNeisBatch').classList.add('hidden');
        setProgress(false);
      }
    });

    // 창체 / 행특: 현재 화면에서 바로 나이스 [누가기록] 불러오기 (자동 메뉴 이동 → 누가기록 탭 → 전체 일자 수집 → 도구 탭 복귀!)
    $('btnDirectPullNugaFromNeis').addEventListener('click', async () => {
      if (batchRunning) return;
      const btn = $('btnDirectPullNugaFromNeis');
      btn.disabled = true;
      batchRunning = true;
      aiBatchCancelled = false;
      $('btnStopNeisBatch').classList.remove('hidden');

      const subArea = persisted.creativeSubArea || 'auto';
      const nugaMode = activeMode === 'creative' ? 'creativeNuga' : 'behaviorNuga';
      const bucket = getNugaBucketKey(activeMode);
      const areaLabel = getNugaBucketLabel(activeMode);

      try {
        setProgress(true, `🧭 나이스 [${areaLabel}] 화면으로 자동 이동·조회 중…`, 5);

        const prep = await api.prepareScreen({
          mode: activeMode,
          subArea,
          subject: persisted.subjectName || '',
          groupSelection: getActiveGroupSelection(),
          wantNuga: true,
          autoSearch: true,
          keepOnNeis: true,
        });
        if (!prep || !prep.ok) {
          showToast((prep && prep.error) || `나이스 [${areaLabel}] 화면을 열지 못했습니다.`, 'warn');
          return;
        }

        const datesRes = await api.readActivityDates({ mode: nugaMode, subArea, autoNavigate: false });
        let collectedCount = 0;
        let visitedDates = 0;

        if (datesRes && datesRes.ok && Array.isArray(datesRes.dates) && datesRes.dates.length > 0) {
          const dates = datesRes.dates;
          let permErrStreak = 0;
          for (let i = 0; i < dates.length; i++) {
            if (aiBatchCancelled) break;
            const act = dates[i];
            setProgress(
              true,
              `📥 [${areaLabel}] 수집 중 (${i + 1}/${dates.length}): ${act.dateLabel}${act.schedule ? ` · ${act.schedule}` : ''}`,
              ((i + 1) / dates.length) * 100,
            );
            const selRes = await api.selectActivityDate(act);
            if (selRes && selRes.permissionError) {
              permErrStreak++;
              if (permErrStreak >= 2) {
                showToast('나이스 [자료권한이 존재하지 않습니다 (CM000)] 안내가 연속 발생해 수집을 중단했습니다. 담당 학급·동아리·영역 권한을 확인해 주세요.', 'warn');
                break;
              }
              continue;
            }
            permErrStreak = 0;
            if (!selRes || !selRes.ok) continue;
            visitedDates++;
            const rRes = await api.readRoster({ mode: nugaMode, subArea, autoNavigate: false, fastCprOnly: true });
            if (rRes && rRes.ok && Array.isArray(rRes.students)) {
              const valid = rRes.students
                .filter((s) => s && (s.name || '').trim() && (s.text || '').trim())
                .map((s) => ({
                  no: String(s.no || ''),
                  name: String(s.name || ''),
                  date: act.dateLabel || String(s.date || ''),
                  schedule: act.schedule || '',
                  text: String(s.text || ''),
                }));
              if (valid.length > 0) {
                mergeIntoNugaArchive(bucket, valid);
                collectedCount += valid.length;
              }
            }
          }
        } else {
          // 활동일자 표가 없는 단일 그리드형 누가기록(예: 행동특성 누가기록) 직접 읽기
          setProgress(true, `📥 [${areaLabel}] 데이터 읽는 중…`, 50);
          const rRes = await api.readRoster({ mode: nugaMode, subArea, autoNavigate: false });
          if (rRes && rRes.ok && Array.isArray(rRes.students)) {
            const valid = rRes.students
              .filter((s) => s && (s.name || '').trim() && (s.text || '').trim())
              .map((s) => ({
                no: String(s.no || ''),
                name: String(s.name || ''),
                date: String(s.date || ''),
                schedule: '',
                text: String(s.text || ''),
              }));
            if (valid.length > 0) {
              mergeIntoNugaArchive(bucket, valid);
              collectedCount += valid.length;
            }
          }
        }

        // 창체 화면이면 [학생부자료기록] 탭으로 깔끔히 복귀
        if (activeMode === 'creative') {
          await api.clickSubTab({ tabLabel: '학생부자료기록' });
        }

        await api.saveState({ nugaArchive: persisted.nugaArchive });
        renderNugaStatusBars();
        renderDetailPanel();

        const allLogs = getAllNugaLogsForMode(activeMode);
        const stuCnt = new Set(allLogs.map((l) => l.name)).size;
        if (allLogs.length > 0) {
          showToast(
            aiBatchCancelled
              ? `누가기록 수집 중지됨 (누적 ${stuCnt}명 · ${allLogs.length}건)`
              : `[${areaLabel}] 자동 불러오기 완료! (${visitedDates > 0 ? `${visitedDates}일 순회 · ` : ''}신규 ${collectedCount}건 / 누적 ${stuCnt}명 · ${allLogs.length}건)`,
            'success',
          );
        } else {
          showToast(`나이스 [${areaLabel}] 화면에 저장된 누가기록이 아직 없습니다.`, 'warn');
        }
      } finally {
        await api.restoreToolTab();
        batchRunning = false;
        btn.disabled = false;
        $('btnStopNeisBatch').classList.add('hidden');
        setProgress(false);
      }
    });

    // 창체 / 행특: 누가기록 자동 연결 컨트롤
    $('chkUseNugaForAi').addEventListener('change', (e) => {
      persisted.useNugaForAi = Boolean(e.target.checked);
      scheduleSave();
    });

    $('btnPullNugaToKeywords').addEventListener('click', () => {
      const allLogs = getAllNugaLogsForMode(activeMode);
      if (allLogs.length === 0) {
        showToast(`연결된 ${getNugaBucketLabel(activeMode)}이 없습니다. 먼저 누가기록 탭에서 수집하거나 입력해 주세요.`, 'warn');
        return;
      }
      const rows = getRows();
      const byName = new Map(rows.map((r) => [String(r.name || '').trim(), r]));
      // 명렬이 비어있으면 누가기록 학생 명단으로 자동 생성
      if (rows.length === 0) {
        const seen = new Set();
        allLogs.forEach((l) => {
          if (!l.name || seen.has(l.name)) return;
          seen.add(l.name);
          const item = { no: l.no || String(rows.length + 1), name: l.name, keywords: '', text: '', date: '' };
          rows.push(item);
          byName.set(l.name, item);
        });
      }
      let updated = 0;
      rows.forEach((st) => {
        const logs = getLinkedNugaLogsForStudent(st.name, activeMode);
        if (logs.length === 0) return;
        const summary = logs.map((l) => {
          const meta = [l.date, l.schedule].filter(Boolean).join(' ');
          return `${meta ? `[${meta}] ` : ''}${l.text}`;
        }).join('\n');
        st.keywords = summary;
        updated++;
      });
      setRows(rows);
      renderRosterTable();
      renderDetailPanel();
      showToast(`${updated}명의 누적 누가기록을 관찰 키워드 칸에 반영했습니다!`, 'success');
    });

    $('btnAiSynthOne').addEventListener('click', async () => {
      const btn = $('btnAiSynthOne');
      btn.disabled = true;
      try {
        const ok = await runAiForStudent(selectedIdx, 'synthesize');
        if (ok) showToast('연결된 일자별 누가기록을 종합해 문구를 완성했습니다!', 'success');
      } finally { btn.disabled = false; }
    });

    $('btnAiSynthFromNuga').addEventListener('click', async () => {
      const allLogs = getAllNugaLogsForMode(activeMode);
      let rows = getRows();
      // 명렬이 비어 있으면 누가기록 아카이브에서 학생 명단을 먼저 자동 구성
      if (rows.length === 0 && allLogs.length > 0) {
        const seen = new Set();
        allLogs.forEach((l) => {
          if (!l.name || seen.has(l.name)) return;
          seen.add(l.name);
          rows.push({ no: l.no || String(rows.length + 1), name: l.name, keywords: '', text: '', date: '' });
        });
        setRows(rows);
        renderRosterTable();
      }
      const indices = checkedSet.size > 0
        ? Array.from(checkedSet)
        : rows.map((_, i) => i).filter((i) => getLinkedNugaLogsForStudent(rows[i].name, activeMode).length > 0 || (rows[i].keywords || '').trim());

      if (indices.length === 0) {
        showToast(`종합할 누가기록이 연결된 학생이 없습니다. 먼저 ${activeMode === 'creative' ? '[📋 창체누가]' : '[📝 행동누가]'}에서 수집·입력해 주세요.`, 'warn');
        return;
      }

      aiBatchCancelled = false;
      $('btnStopNeisBatch').classList.remove('hidden');
      let done = 0;
      for (const idx of indices) {
        if (aiBatchCancelled) break;
        setProgress(true, `✨ '${rows[idx].name || `${idx + 1}번`}' 누가기록 → 종합의견 생성 중 (${done + 1}/${indices.length})`, (done / indices.length) * 100);
        await runAiForStudent(idx, 'synthesize');
        done++;
      }
      setProgress(false);
      $('btnStopNeisBatch').classList.add('hidden');
      showToast(
        aiBatchCancelled
          ? `종합 생성을 중지했습니다 (${done}명 완료)`
          : `${done}명의 일자별 누가기록을 종합해 ${activeMode === 'behavior' ? '행동특성(900B)' : '창체 특기사항'}을 완성했습니다!`,
        'success',
      );
    });

    $('btnGoNeisMenu').addEventListener('click', async () => {
      await api.navigateMenu({ mode: activeMode, subArea: persisted.creativeSubArea || 'auto' });
    });

    // 단일 학생 오프라인/AI 생성·축약·순화·복사
    $('btnOfflineDraft').addEventListener('click', () => {
      const rows = getRows();
      const st = rows[selectedIdx];
      if (!st) return;
      const draft = buildOfflineDraft(st);
      if (!draft) {
        showToast('관찰 키워드를 먼저 입력해 주세요.', 'warn');
        return;
      }
      st.text = draft;
      scheduleSave();
      renderRosterTable();
      renderDetailPanel();
      showToast('키워드 기반 오프라인 초안을 작성했습니다!', 'success');
    });

    $('btnAiGenerateOne').addEventListener('click', async () => {
      const btn = $('btnAiGenerateOne');
      btn.disabled = true;
      try {
        const ok = await runAiForStudent(selectedIdx, 'generate');
        if (ok) showToast('문구 생성을 완료했습니다!', 'success');
      } finally { btn.disabled = false; }
    });

    $('btnAiTrimOne').addEventListener('click', async () => {
      const btn = $('btnAiTrimOne');
      btn.disabled = true;
      try {
        const ok = await runAiForStudent(selectedIdx, 'trim');
        if (ok) showToast('허용 바이트 이내로 자연스럽게 축약했습니다!', 'success');
      } finally { btn.disabled = false; }
    });

    $('btnAiPolishOne').addEventListener('click', async () => {
      const btn = $('btnAiPolishOne');
      btn.disabled = true;
      try {
        const ok = await runAiForStudent(selectedIdx, 'polish');
        if (ok) showToast('기재금지어 순화 및 명사형 종결 교정을 완료했습니다!', 'success');
      } finally { btn.disabled = false; }
    });

    $('btnCopyOneText').addEventListener('click', async () => {
      const st = getRows()[selectedIdx];
      if (!st || !st.text) return;
      await api.copyText(st.text);
      showToast(`'${st.name || '학생'}' 본문을 클립보드에 복사했습니다!`, 'success');
    });

    // 전체/선택 학생 일괄 AI 생성
    $('btnBatchAiGen').addEventListener('click', async () => {
      const rows = getRows();
      const indices = checkedSet.size > 0
        ? Array.from(checkedSet)
        : rows.map((_, i) => i).filter((i) => (rows[i].keywords || '').trim() && !(rows[i].text || '').trim());

      if (indices.length === 0) {
        showToast('키워드가 입력된 미작성 학생이 없거나, 생성할 학생을 체크해 주세요.', 'warn');
        return;
      }

      aiBatchCancelled = false;
      $('btnStopNeisBatch').classList.remove('hidden');
      let done = 0;
      for (const idx of indices) {
        if (aiBatchCancelled) break;
        setProgress(true, `✨ '${rows[idx].name || `${idx + 1}번`}' 문구 생성 중 (${done + 1}/${indices.length})`, (done / indices.length) * 100);
        await runAiForStudent(idx, 'generate');
        done++;
      }
      setProgress(false);
      $('btnStopNeisBatch').classList.add('hidden');
      showToast(aiBatchCancelled ? `생성을 중지했습니다 (${done}명 완료)` : `${done}명의 문구 생성을 완료했습니다!`, 'success');
    });

    // 전체 기재요령·교차·오타 점검 → 생기부 점검기 탭으로 즉시 이동
    $('btnAuditAll').addEventListener('click', async () => {
      const curScope = activeMode === 'audit' ? 'all' : getDatasetKey(activeMode, persisted.creativeSubArea);
      await openAuditTab(curScope);
      const s = (auditReport && auditReport.summary) || {};
      if ((s.errorEntries || 0) === 0 && (s.warnEntries || 0) === 0) {
        showToast(`✅ 점검 완료! ${s.checked || 0}건 모두 교차·오타·기재금지어 검사를 통과했습니다.`, 'success');
      } else {
        showToast(`점검 완료: 심각 ${s.errorEntries || 0}건 · 주의 ${s.warnEntries || 0}건 (항목을 눌러 바로 수정하세요)`, 'warn');
      }
    });

    // ==================== 🔍 생기부 종합 점검기 이벤트 ====================
    $('auditScopeSelect').addEventListener('change', async (e) => {
      auditScope = e.target.value || 'all';
      await runFullAudit({ preserveKey: false });
    });

    document.querySelectorAll('#auditFilterBar .af-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        auditFilter = btn.dataset.filter || 'all';
        renderAuditList();
        renderAuditDetail();
      });
    });

    $('btnAuditRefresh').addEventListener('click', async () => {
      await runFullAudit({ preserveKey: true });
      showToast('생기부 교차·오타·기재금지어 점검을 새로고침했습니다!', 'success');
    });

    $('btnAuditImportNeis').addEventListener('click', async () => {
      const btn = $('btnAuditImportNeis');
      btn.disabled = true;
      try {
        const targetKey = auditScope === 'all' ? 'setuk' : auditScope;
        const readMode = targetKey.startsWith('creativeNuga_')
          ? 'creativeNuga'
          : targetKey.startsWith('creative_')
            ? 'creative'
            : targetKey;
        const readSub = targetKey.includes('_') ? targetKey.split('_')[1] : (persisted.creativeSubArea || 'auto');
        const res = await api.readRoster({
          mode: readMode,
          subArea: readSub,
          subject: persisted.subjectName || '',
          autoNavigate: true,
        });
        if (res && res.ok && Array.isArray(res.students) && res.students.length > 0) {
          if (!persisted.datasets) persisted.datasets = {};
          persisted.datasets[targetKey] = res.students.map((s, idx) => ({
            no: String(s.no || idx + 1),
            name: String(s.name || ''),
            status: String(s.status || ''),
            keywords: '',
            text: String(s.text || ''),
            date: String(s.date || ''),
          }));
          scheduleSave(targetKey);
          auditScope = targetKey;
          $('auditScopeSelect').value = targetKey;
          await runFullAudit({ preserveKey: false });
          const optEl = $('auditScopeSelect').selectedOptions[0];
          const lbl = optEl ? optEl.textContent : targetKey;
          showToast(
            res.notice || `나이스 화면에서 ${res.students.length}명을 불러와 [${lbl}] 교차·오타 점검을 완료했습니다!`,
            res.notice ? 'warn' : 'success',
          );
        } else {
          showToast((res && res.error) || '열려 있는 나이스 화면에서 학생 데이터를 찾지 못했습니다.', 'warn');
        }
      } finally {
        btn.disabled = false;
      }
    });

    $('btnAuditAutoFixAll').addEventListener('click', async () => {
      if (!auditReport || !Array.isArray(auditReport.items) || auditReport.items.length === 0) {
        showToast('교정할 항목이 없습니다.', 'warn');
        return;
      }
      let fixedCount = 0;
      const touchedModes = new Set();
      for (const it of auditReport.items) {
        if (!it.text || !it.text.trim()) continue;
        const res = await api.autoFixTypos({ text: it.text, mode: it.modeId });
        if (res && res.ok && res.changed) {
          const arr = (persisted.datasets && persisted.datasets[it.modeId]) || [];
          if (arr[it.rowIdx]) {
            arr[it.rowIdx].text = res.fixedText;
            touchedModes.add(it.modeId);
            fixedCount++;
          }
        }
      }
      if (fixedCount > 0) {
        const dsPatch = {};
        touchedModes.forEach((mId) => { dsPatch[mId] = persisted.datasets[mId]; });
        await api.saveState({ datasets: dsPatch });
        await runFullAudit({ preserveKey: true });
        showToast(`총 ${fixedCount}건의 오타·연속 공백·중복 마침표를 자동 교정했습니다!`, 'success');
      } else {
        showToast('자동 교정할 오타나 공백 오류가 없습니다!', 'info');
      }
    });

    $('btnAuditExportCsv').addEventListener('click', async () => {
      if (!auditReport || !Array.isArray(auditReport.items) || auditReport.items.length === 0) {
        showToast('내보낼 점검 결과가 없습니다.', 'warn');
        return;
      }
      await api.exportAuditCsv({ fileName: '생기부_교차오타_점검리포트', items: auditReport.items });
    });

    $('adEditText').addEventListener('input', (e) => {
      autoFitTextarea(e.target);
      const item = getSelectedAuditItem();
      if (!item) return;
      const arr = (persisted.datasets && persisted.datasets[item.modeId]) || [];
      if (!arr[item.rowIdx]) return;
      arr[item.rowIdx].text = e.target.value;
      scheduleSave(item.modeId);
      if (auditEditTimer) clearTimeout(auditEditTimer);
      auditEditTimer = setTimeout(() => {
        runFullAudit({ preserveKey: true, keepEditorValue: true });
      }, 220);
    });

    $('btnAdFixOne').addEventListener('click', async () => {
      const item = getSelectedAuditItem();
      if (!item) return;
      const arr = (persisted.datasets && persisted.datasets[item.modeId]) || [];
      if (!arr[item.rowIdx]) return;
      const res = await api.autoFixTypos({ text: arr[item.rowIdx].text || '', mode: item.modeId });
      if (res && res.ok && res.changed) {
        arr[item.rowIdx].text = res.fixedText;
        $('adEditText').value = res.fixedText;
        scheduleSave(item.modeId);
        await runFullAudit({ preserveKey: true });
        showToast(`교정 완료: ${(res.appliedFixes || []).join(', ')}`, 'success');
      } else {
        showToast('자동 정돈할 오타나 공백이 없습니다.', 'info');
      }
    });

    $('btnAdAiProofread').addEventListener('click', async () => {
      const item = getSelectedAuditItem();
      if (!item || !item.text.trim()) {
        showToast('교정할 학생 본문이 비어 있습니다.', 'warn');
        return;
      }
      if (!(persisted.geminiApiKey || '').trim()) {
        showToast('좌측 하단 [✨ AI]에서 무료 Gemini API 키를 연결하면 AI 정밀 오타·문맥 교정을 쓸 수 있습니다.', 'warn');
        return;
      }
      const btn = $('btnAdAiProofread');
      btn.disabled = true;
      btn.textContent = '✨ AI 정밀 교정 중…';
      try {
        const arr = (persisted.datasets && persisted.datasets[item.modeId]) || [];
        const st = arr[item.rowIdx];
        if (!st) return;
        const issueHint = (item.issues || []).map((x) => `${x.category}(${x.match || ''})`).join(', ');
        const res = await api.generateAi({
          action: 'proofread',
          mode: item.modeId,
          subArea: persisted.creativeSubArea || 'auto',
          subject: persisted.subjectName || '',
          maxBytes: item.maxBytes,
          student: st,
          extraInstruction: issueHint,
        });
        if (res && res.ok && res.text) {
          st.text = res.text;
          $('adEditText').value = res.text;
          scheduleSave(item.modeId);
          await runFullAudit({ preserveKey: true });
          const findings = Array.isArray(res.findings) ? res.findings : [];
          const fBox = $('adAiFindings');
          if (findings.length > 0) {
            fBox.innerHTML = `<strong>✨ AI(${escHtml(res.model || 'Gemini')}) 정밀 교정 내역</strong><ul>${findings.map((f) => `<li>${escHtml(f)}</li>`).join('')}</ul>`;
            fBox.classList.remove('hidden');
          } else {
            fBox.classList.add('hidden');
          }
          showToast(`AI(${res.model}) 정밀 오타·문맥 교정을 적용했습니다!`, 'success');
        } else {
          showToast((res && res.error) || 'AI 정밀 교정에 실패했습니다.', 'warn');
        }
      } finally {
        btn.disabled = false;
        btn.textContent = '✨ AI 정밀 교정';
      }
    });

    $('btnAdJumpToMode').addEventListener('click', () => {
      const item = getSelectedAuditItem();
      if (!item) return;
      let jumpMode = item.baseMode || item.modeId;
      if (jumpMode === 'creativeNuga') jumpMode = 'creative';
      else if (jumpMode === 'behaviorNuga') jumpMode = 'behavior';
      activeMode = jumpMode;
      if (item.subArea) persisted.creativeSubArea = item.subArea;
      if (item.groupLabel && persisted.neisGroups) {
        const bKey = getBaseDatasetKey(activeMode, persisted.creativeSubArea);
        const grp = persisted.neisGroups[bKey];
        if (grp && Array.isArray(grp.items)) {
          const found = grp.items.find((it) => it.label === item.groupLabel);
          if (found) {
            grp.selectedLabel = found.label;
            grp.selectedValue = found.value;
          }
        }
      }
      selectedIdx = item.rowIdx;
      checkedSet.clear();
      syncWorkspaceVisibility();
      renderRail();
      renderModeHeader();
      renderRosterTable();
      renderDetailPanel();
      scheduleSave();
    });

    $('btnAdCopyText').addEventListener('click', async () => {
      const val = $('adEditText').value;
      if (!val) return;
      await api.copyText(val);
      showToast('수정된 본문을 클립보드에 복사했습니다!', 'success');
    });

    // 4세대 나이스 1명 테스트 입력 & 전체 일괄 자동 입력
    $('btnFillOneStudent').addEventListener('click', () => pushSingleStudent(selectedIdx));

    $('btnRunNeisBatch').addEventListener('click', async () => {
      if (batchRunning) return;
      const rows = getRows();
      const targetList = (checkedSet.size > 0 ? Array.from(checkedSet).map((i) => rows[i]) : rows)
        .filter((s) => s && (s.name || '').trim() && (s.text || '').trim());

      if (targetList.length === 0) {
        showToast('입력할 학생 성명과 내용이 채워진 행이 없습니다.', 'warn');
        return;
      }

      const overCount = targetList.filter((s) => calcNeisBytes(s.text) > getMaxBytes()).length;
      if (overCount > 0) {
        showToast(`바이트 초과 학생이 ${overCount}명 있습니다. 먼저 [🔍 전체 점검] 후 축약해 주세요.`, 'warn');
        return;
      }

      batchRunning = true;
      $('btnRunNeisBatch').disabled = true;
      $('btnStopNeisBatch').classList.remove('hidden');
      setProgress(true, `4세대 나이스로 ${targetList.length}명 일괄 입력을 시작합니다…`, 2);

      try {
        const actDate = (activeMode === 'creativeNuga' || activeMode === 'behaviorNuga') ? getSelectedActivityDate() : null;
        const res = await api.runBatch({
          mode: activeMode,
          subArea: persisted.creativeSubArea || 'auto',
          subject: persisted.subjectName || '',
          groupSelection: getActiveGroupSelection(),
          students: targetList,
          activityDate: actDate,
          fillStrategy: persisted.fillStrategy || 'overwrite',
          delayMs: persisted.delayMs || 320,
        });
        if (res && !res.ok && res.error) {
          showToast(res.error, 'warn');
        }
      } finally {
        batchRunning = false;
        $('btnRunNeisBatch').disabled = false;
        $('btnStopNeisBatch').classList.add('hidden');
        setProgress(false);
      }
    });

    $('btnStopNeisBatch').addEventListener('click', async () => {
      aiBatchCancelled = true;
      await api.stopBatch();
      showToast('일괄 작업을 중지합니다…', 'warn');
    });

    api.onProgress((info) => {
      if (!info) return;
      const pct = info.total ? (info.current / info.total) * 100 : 0;
      setProgress(
        true,
        `🚀 나이스 입력 중: ${info.student.no || ''}번 ${info.student.name || ''} (${info.current}/${info.total} · 성공 ${info.filled} / 건너뜀 ${info.skipped})`,
        pct,
      );
    });

    // 공통 모달 닫기
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden'));
    });

    // AI 설정 모달 (공문/가정통신문 메이커와 키 자동 공유)
    const populateModels = (liveModels = [], selectedVal = 'auto', recommended = '') => {
      const sel = $('aiModelSelect');
      sel.innerHTML = `<option value="auto">${escHtml(recommended ? `✨ 자동 최신 모델 (현재 최신: ${recommended} · 권장)` : '✨ 자동 최신 모델 (권장)')}</option>`;
      const list = liveModels.length > 0 ? liveModels : [
        { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
        { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
      ];
      list.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.displayName && m.displayName !== m.id ? `${m.id} (${m.displayName})` : m.id;
        sel.appendChild(opt);
      });
      sel.value = Array.from(sel.options).some((o) => o.value === selectedVal) ? selectedVal : 'auto';
    };

    const refreshModels = async (keyOverride = null, forceRefresh = false) => {
      const key = (keyOverride !== null ? keyOverride : $('aiApiKeyInput').value).trim();
      if (!key) return null;
      $('aiModelStatus').textContent = '조회 중…';
      const res = await api.listModels({ apiKey: key, forceRefresh });
      if (res && res.ok && res.models.length > 0) {
        populateModels(res.models, $('aiModelSelect').value || persisted.geminiModel || 'auto', res.recommended);
        $('aiModelStatus').textContent = `최신 ${res.models.length}개 동기화됨`;
      } else {
        $('aiModelStatus').textContent = (res && res.error) || '';
      }
      return res;
    };

    $('btnOpenAiSettings').addEventListener('click', () => {
      $('aiApiKeyInput').value = persisted.geminiApiKey || '';
      populateModels([], persisted.geminiModel || 'auto');
      $('aiModal').classList.remove('hidden');
      if ((persisted.geminiApiKey || '').trim()) refreshModels(persisted.geminiApiKey, false);
    });

    $('btnFetchModels').addEventListener('click', async () => {
      const res = await refreshModels(null, true);
      if (res && res.ok) showToast(`최신 Gemini 모델 ${res.models.length}개를 불러왔습니다!`, 'success');
      else showToast((res && res.error) || 'API 키를 확인해 주세요.', 'error');
    });

    $('btnSaveAiSettings').addEventListener('click', async () => {
      const key = $('aiApiKeyInput').value.trim();
      const model = $('aiModelSelect').value || 'auto';
      const res = await api.saveState({ geminiApiKey: key, geminiModel: model });
      if (res && res.state) persisted = res.state;
      renderRail();
      $('aiModal').classList.add('hidden');
      showToast(key ? 'Gemini AI 설정을 저장했습니다! (모든 메이커 공유)' : '오프라인 모드로 설정했습니다.', 'success');
    });
  }

  async function init() {
    const initData = await api.getInitData();
    persisted = initData.state || persisted;
    // 이전 버전에서 생년월일(YYYY년 MM월 DD일)이나 결시 HTML(<font ...>)이 누가기록으로 잘못 들어간 데이터 자동 정리
    if (persisted.nugaArchive && typeof persisted.nugaArchive === 'object') {
      let cleanedJunk = false;
      const junkRe = /^\d{4}년\s*\d{1,2}월\s*\d{1,2}일$|<\/?font\b|<br\s*\/?>|^결시\s*:/;
      Object.keys(persisted.nugaArchive).forEach((k) => {
        const arr = persisted.nugaArchive[k];
        if (Array.isArray(arr)) {
          const next = arr.filter((r) => r && !junkRe.test(String(r.text || '').trim()));
          if (next.length !== arr.length) {
            persisted.nugaArchive[k] = next;
            cleanedJunk = true;
          }
        }
      });
      if (cleanedJunk) api.saveState({ nugaArchive: persisted.nugaArchive });
    }
    // 다중 부서/반 분리 키(creative_club::*, setuk::*)가 있으면 구버전 단일 키의 중복 유령 데이터 자동 정리
    if (persisted.datasets && typeof persisted.datasets === 'object') {
      const dsPatch = {};
      const scopedBases = new Set();
      Object.keys(persisted.datasets).forEach((k) => {
        if (k.includes('::') && Array.isArray(persisted.datasets[k]) && persisted.datasets[k].length > 0) {
          scopedBases.add(k.slice(0, k.indexOf('::')));
        }
      });
      scopedBases.forEach((baseKey) => {
        if (Array.isArray(persisted.datasets[baseKey]) && persisted.datasets[baseKey].length > 0) {
          persisted.datasets[baseKey] = [];
          dsPatch[baseKey] = [];
        }
      });
      if (Object.keys(dsPatch).length > 0) api.saveState({ datasets: dsPatch });
    }
    modes = initData.modes || [];
    commonPhrases = initData.commonPhrases || {};
    sampleStudents = initData.sampleStudents || [];
    activeMode = persisted.activeMode || 'setuk';
    if (activeMode === 'creativeNuga') activeMode = 'creative';
    else if (activeMode === 'behaviorNuga') activeMode = 'behavior';

    bindEvents();
    syncWorkspaceVisibility();
    renderRail();
    renderModeHeader();
    renderRosterTable();
    renderDetailPanel();
    // 백그라운드로 초기 교차 점검 실행해 좌측 점검기 알림 점 표시
    api.runAudit({
      datasets: persisted.datasets || {},
      creativeSubArea: persisted.creativeSubArea || 'auto',
      scopeMode: 'all',
    }).then((res) => {
      if (res && res.ok) {
        auditReport = { summary: res.summary, items: res.items || [] };
        renderRail();
      }
    }).catch(() => {});
  }

  init();
})();
