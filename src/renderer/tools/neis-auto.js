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

  // ==================== 학년 · 반 · 번호 파싱 및 표시 유틸 ====================
  function normalizeGradeToken(raw) {
    const s = String(raw ?? '').trim().replace(/학년$/g, '').trim();
    const m = s.match(/^0*([1-9])$/);
    return m ? m[1] : '';
  }

  function normalizeClassToken(raw) {
    const s = String(raw ?? '').trim().replace(/(?:반|학급)$/g, '').trim();
    if (!s) return '';
    if (/^\d+$/.test(s)) {
      const n = parseInt(s, 10);
      return n >= 1 && n <= 99 ? String(n) : '';
    }
    return s.length <= 4 ? s : '';
  }

  function normalizeNoToken(raw) {
    const s = String(raw ?? '').trim().replace(/번$/g, '').trim();
    const m = s.match(/^0*(\d{1,3})$/);
    return m ? String(parseInt(m[1], 10)) : s.replace(/[^0-9]/g, '');
  }

  function parseStudentIdParts(rawNo = '', rawGrade = '', rawClassNo = '') {
    let grade = normalizeGradeToken(rawGrade);
    let classNo = normalizeClassToken(rawClassNo);
    if (!grade && rawClassNo) {
      const gcStr = String(rawClassNo).trim();
      const mGcKo = gcStr.match(/^(\d{1,2})\s*학년\s*([0-9가-힣A-Za-z]{1,4})\s*반?$/);
      const mGcDash = gcStr.match(/^([1-9])\s*[-/.·]\s*(\d{1,2})$/);
      if (mGcKo) { grade = normalizeGradeToken(mGcKo[1]); classNo = normalizeClassToken(mGcKo[2]); }
      else if (mGcDash) { grade = normalizeGradeToken(mGcDash[1]); classNo = normalizeClassToken(mGcDash[2]); }
    }
    let no = '';
    const ns = String(rawNo ?? '').trim();
    if (ns) {
      const mKo = ns.match(/^(\d{1,2})\s*학년\s*([0-9가-힣A-Za-z]{1,4})\s*반\s*(\d{1,3})\s*번?$/);
      const mDash = ns.match(/^([1-9])\s*[-/.·]\s*([0-9가-힣A-Za-z]{1,4})\s*[-/.·\s]\s*(\d{1,3})\s*번?$/);
      const mClsNo = ns.match(/^([0-9가-힣A-Za-z]{1,4})\s*반\s*(\d{1,3})\s*번?$/);
      const m5 = (!grade && !classNo) ? ns.match(/^([1-6])(\d{2})(\d{2})$/) : null;
      const m4 = (!grade && !classNo) ? ns.match(/^([1-6])([1-9])(\d{2})$/) : null;
      if (mKo) {
        if (!grade) grade = normalizeGradeToken(mKo[1]);
        if (!classNo) classNo = normalizeClassToken(mKo[2]);
        no = normalizeNoToken(mKo[3]);
      } else if (mDash) {
        if (!grade) grade = normalizeGradeToken(mDash[1]);
        if (!classNo) classNo = normalizeClassToken(mDash[2]);
        no = normalizeNoToken(mDash[3]);
      } else if (mClsNo) {
        if (!classNo) classNo = normalizeClassToken(mClsNo[1]);
        no = normalizeNoToken(mClsNo[2]);
      } else if (m5 && parseInt(m5[2], 10) >= 1 && parseInt(m5[2], 10) <= 30 && parseInt(m5[3], 10) >= 1 && parseInt(m5[3], 10) <= 60) {
        grade = m5[1];
        classNo = String(parseInt(m5[2], 10));
        no = String(parseInt(m5[3], 10));
      } else if (m4 && parseInt(m4[3], 10) >= 1 && parseInt(m4[3], 10) <= 60) {
        grade = m4[1];
        classNo = m4[2];
        no = String(parseInt(m4[3], 10));
      } else {
        no = normalizeNoToken(ns);
      }
    }
    return { grade, classNo, no };
  }

  function formatStudentNo(st) {
    if (!st) return '';
    const { grade, classNo, no } = parseStudentIdParts(st.no, st.grade, st.classNo);
    if (grade && classNo && no) return `${grade}-${classNo}-${no}`;
    if (grade && classNo) return `${grade}-${classNo}`;
    if (classNo && no) return `${classNo}-${no}`;
    if (grade && no) return `${grade}-${no}`;
    return no || String(st.no || '').trim();
  }

  function formatStudentNoTitle(st) {
    if (!st) return '';
    const { grade, classNo, no } = parseStudentIdParts(st.no, st.grade, st.classNo);
    const parts = [];
    if (grade) parts.push(`${grade}학년`);
    if (classNo) parts.push(`${classNo}반`);
    if (no) parts.push(`${no}번`);
    return parts.join(' ');
  }

  function formatStudentLabel(st) {
    if (!st) return '이름없음';
    const { grade, classNo, no } = parseStudentIdParts(st.no, st.grade, st.classNo);
    const name = String(st.name || '').trim() || '이름없음';
    if (grade && classNo) return `${grade}-${classNo}-${no || '?'} ${name}`;
    if (classNo) return `${classNo}반 ${no ? `${no}번 ` : ''}${name}`;
    return `${no ? `${no}번 ` : ''}${name}`;
  }

  function isClubContext() {
    return (activeMode === 'creative' || activeMode === 'creativeNuga') && (persisted.creativeSubArea || 'auto') === 'club';
  }

  function hasGradeClassInfo(rows = []) {
    return Array.isArray(rows) && rows.some((r) => {
      if (!r) return false;
      const p = parseStudentIdParts(r.no, r.grade, r.classNo);
      return Boolean(p.grade || p.classNo);
    });
  }

  function applyTypedNoToStudent(st, rawVal) {
    if (!st) return;
    const trimmed = String(rawVal ?? '').trim();
    if (!trimmed) {
      st.grade = '';
      st.classNo = '';
      st.no = '';
      return;
    }
    const p = parseStudentIdParts(trimmed, '', '');
    st.grade = p.grade;
    st.classNo = p.classNo;
    st.no = p.no || trimmed;
  }

  function findPreviousStudentMatch(prevList, inc) {
    if (!Array.isArray(prevList) || prevList.length === 0 || !inc) return null;
    const p = parseStudentIdParts(inc.no, inc.grade, inc.classNo);
    const nm = String(inc.name || '').trim();
    if (!nm) return null;
    // 1순위: 학년+반+번호+성명 완전 일치
    if (p.grade || p.classNo) {
      const exact = prevList.find((s) => {
        const sp = parseStudentIdParts(s.no, s.grade, s.classNo);
        return String(s.name || '').trim() === nm
          && sp.grade === p.grade
          && sp.classNo === p.classNo
          && (!p.no || !sp.no || sp.no === p.no);
      });
      if (exact) return exact;
    }
    // 2순위: 번호+성명 일치 (학년/반이 상충하지 않을 때)
    if (p.no) {
      const byNoNm = prevList.find((s) => {
        const sp = parseStudentIdParts(s.no, s.grade, s.classNo);
        if (String(s.name || '').trim() !== nm) return false;
        if (p.grade && sp.grade && p.grade !== sp.grade) return false;
        if (p.classNo && sp.classNo && p.classNo !== sp.classNo) return false;
        return sp.no === p.no;
      });
      if (byNoNm) return byNoNm;
    }
    // 3순위: 기존 구버전 데이터(grade/classNo 없음) 호환용 성명 단일 일치
    const sameNameList = prevList.filter((s) => {
      const sp = parseStudentIdParts(s.no, s.grade, s.classNo);
      if (String(s.name || '').trim() !== nm) return false;
      if (p.grade && sp.grade && p.grade !== sp.grade) return false;
      if (p.classNo && sp.classNo && p.classNo !== sp.classNo) return false;
      return true;
    });
    return sameNameList.length === 1 ? sameNameList[0] : null;
  }

  function getActiveModeMeta() {
    return modes.find((m) => m.id === activeMode) || modes[0] || { id: 'setuk', name: '과목별 세특', maxBytes: 1500, desc: '' };
  }

  function getBehaviorMaxBytes() {
    return Number(persisted.behaviorMaxBytes) === 1500 ? 1500 : 900;
  }

  function getMaxBytes() {
    if (activeMode === 'behavior' || activeMode === 'behaviorNuga') {
      return getBehaviorMaxBytes();
    }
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
        behaviorMaxBytes: getBehaviorMaxBytes(),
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

  const KOREAN_SINGLE_SURNAMES = new Set(
    '김이박최정강조윤장임한오서신권황안송전홍류유고문양손배백허노남심하주구곽성차우민진지엄채원천방공현함변염여추도소석선설마길연위표명기반라왕금옥육인맹제모탁국어은편용예경봉사부가복태목형계피두감음빈동온호범좌팽승간상시갈단견당화창'.split(''),
  );
  const KOREAN_COMPOUND_SURNAMES = new Set([
    '남궁', '황보', '제갈', '사공', '선우', '서문', '독고', '동방', '어금', '망절', '소봉', '장곡',
  ]);
  const NON_PERSON_3CHAR_WORDS = new Set([
    '동아리', '학부모', '교직원', '청소년', '어린이', '구성원', '참여자', '상대방', '원어민',
    '학생회', '자치회', '위원회', '협의회', '연합회', '유치원', '어린이집', '한의원', '복지관',
    '수련원', '교육원', '연수원', '연구원', '연구소', '도서관', '박물관', '미술관', '기념관',
    '문화원', '과학관', '천문대', '식물원', '동물원', '보육원', '요양원', '상담원', '소아과',
    '정신과', '피부과', '가정의', '전문의', '부회장', '사회자', '진행자', '발표자', '토론자',
    '참가자', '관계자', '담당자', '실무자', '전문가', '연구자', '과학자', '교육자', '기업가',
    '창업가', '예술가', '작곡가', '연주가', '고고학', '천문학', '생명과', '지구과', '컴퓨터',
    '별자리', '에너지', '학교별', '학급별', '학년별', '모둠별', '반대표', '조대표', '팀대표',
    '남다른', '색다른', '또다른', '다양한', '뛰어난', '탁월한', '우수한', '훌륭한', '따뜻한',
    '친절한', '유능한', '유명한', '저명한', '성실한', '정직한', '진정한', '건강한', '올바른',
    '새로운', '수많은', '정확한', '분명한', '명확한', '원활한', '충분한', '솔직한', '적절한',
    '합당한', '유익한', '소중한', '귀중한', '성숙한', '신중한', '주도한', '활발한', '왕성한',
    '풍부한', '유연한', '신속한', '긴밀한', '긴급한', '독특한', '특별한', '특정한', '유사한',
    '동일한', '비슷한', '간단한', '복잡한', '어려운', '진실한', '온화한', '차분한', '꼼꼼한',
    '치밀한', '세심한', '능숙한', '강력한', '명쾌한', '유창한', '쾌활한', '활달한', '온전한',
    '완벽한', '철저한', '겸손한', '정중한', '단정한', '강인한', '냉철한', '예리한', '명석한',
    '총명한', '현명한', '고귀한', '숭고한', '위대한', '거대한', '방대한', '대단한', '놀라운',
    '즐거운', '기꺼운', '자신감', '자발적', '주체적', '합리적', '윤리적', '민주적', '적극적',
    '체계적', '객관적', '논리적', '비판적', '창의적', '전문적', '효과적', '효율적', '실질적',
    '구체적', '독창적', '협동적', '주도적', '능동적', '긍정적', '부정적', '개별적', '집단적',
    '공식적', '직접적', '간접적', '상호적', '지속적', '과학적', '역사적', '예술적', '사회적',
    '도덕적', '의학적',
  ]);
  const GENERIC_UNIV_PREFIX_RE = /^(?:일반|전문|특수|교육|국립|사립|공립|국내|해외|외국|지역|인근|주변|관내|해당|관련|희망|목표|선호|주요|명문|유명|종합|거점|지방|수도권|사이버|방송통신|여자|남자|의과|치과|한의과|약학|간호|공과|자연|인문|사회|사범|예술|체육|음악|미술|경영|법학|농업|수산|해양|교원|과학기술|연구중심|진학|탐방|연계|협력|소속|인접|가까운|원하는|관심)(?:대학교|교육대학|대학원|전문대학|전문대|과기원)$/;

  function isLikelyExternalPersonMention(matchText, fullText = '', matchIndex = 0) {
    const s = String(matchText || '');
    if (/^(?:https?:\/\/|www\.)/i.test(s) || s.includes('@')) return true;
    const m = s.match(/^([가-힣]{3,4})\s*(강사|교수|박사|원장|대표|변호사|의사|기자)(?:님)?(?:의|와|과|에게|께|은|는|이|가|을|를)?$/);
    if (!m) return false;
    const candidate = m[1];
    const title = m[2];
    const afterText = String(fullText || '').slice(matchIndex + s.length);
    if (/(?:적인|적|다른|로운|스러운|같은|하는|되는|있는|없는|맞춤형|별|의)$/.test(candidate)) return false;
    if (NON_PERSON_3CHAR_WORDS.has(candidate)) return false;
    const hasCompoundSurname = (candidate.length === 3 || candidate.length === 4) && KOREAN_COMPOUND_SURNAMES.has(candidate.slice(0, 2));
    const hasSingleSurname3 = candidate.length === 3 && KOREAN_SINGLE_SURNAMES.has(candidate[0]);
    if (!hasCompoundSurname && !hasSingleSurname3) return false;
    if (title === '교수' && /^\s*(?:능력|법|학습|전략|역량|방법|활동|자료|설계|매체|기법|기술|이론|모형|원리|과정|방식|지도|·|및\s*학습|와\s*학습)/.test(afterText)) return false;
    if (title === '의사' && /^\s*(?:소통|결정|표현|전달|교환|반영|존중|확인|조율|합의|타진|표명|개진|수렴|제시|통합|능력|역량|밝|드러|물|묻|여쭙|따라|대로|없이|있|없)/.test(afterText)) return false;
    if (title === '대표' && /^\s*(?:적|성|작|곡|품|선수|팀|단|자격|로서|로\s*(?:선출|뽑|선발|출전|참가|참여|활동|발표|나서|임명|활약|위촉)|에\s*(?:선출|뽑|지원|출마)|가\s*되)/.test(afterText)) return false;
    if (title === '기자' && /^\s*(?:단|증|활동|체험|실습|회견|로서|로\s*(?:활동|선발|참여|활약))/.test(afterText)) return false;
    if (title === '박사' && /^\s*(?:과정|학위|논문|급)/.test(afterText)) return false;
    return true;
  }

  function isSpecificUniversityMatch(matchText) {
    const s = String(matchText || '');
    if (/^[A-Za-z]+$/.test(s)) {
      if (s === 'Caltech') return true;
      return s === s.toUpperCase();
    }
    if (GENERIC_UNIV_PREFIX_RE.test(s)) return false;
    return true;
  }

  function isCertifiedExamMatch(matchText) {
    const s = String(matchText || '');
    if (/^[A-Za-z-]+$/.test(s)) {
      if (/^(?:OPIc|TestDaF|G-TELP|K-MOOC)$/i.test(s)) return true;
      return s === s.toUpperCase();
    }
    return true;
  }

  function isOutsideAwardOrPatentMatch(matchText, fullText = '', matchIndex = 0) {
    const s = String(matchText || '');
    if (/^[A-Za-z&]+$/.test(s)) return s === s.toUpperCase();
    if (/^특허\s*(?:출원|등록)$/.test(s)) {
      const after = String(fullText || '').slice(matchIndex + s.length, matchIndex + s.length + 24);
      if (/^\s*(?:절차|제도|요건|기준|사례|현황|동향|과정|방법)/.test(after)) return false;
    }
    return true;
  }

  function isFamilySocioeconomicMatch(matchText, fullText = '', matchIndex = 0) {
    const s = String(matchText || '');
    const after = String(fullText || '').slice(matchIndex + s.length, matchIndex + s.length + 14);
    if (/의사$/.test(s) && /^\s*(?:소통|결정|표현|전달|교환|반영|존중|확인|조율|합의|타진|표명|개진)/.test(after)) return false;
    if (/검사$/.test(s) && /^\s*(?:지|결과|법|도구|항목|분석|방법|과정|보고)/.test(after)) return false;
    if (/교수$/.test(s) && /^\s*(?:법|능력|학습|전략|역량|방법)/.test(after)) return false;
    return true;
  }

  function isSensitivePersonalInfoMatch(matchText, fullText = '', matchIndex = 0) {
    const s = String(matchText || '');
    if (/^[A-Za-z]+$/.test(s) && s !== s.toUpperCase()) return false;
    const after = String(fullText || '').slice(matchIndex + s.length, matchIndex + s.length + 28);
    const before = String(fullText || '').slice(Math.max(0, matchIndex - 20), matchIndex);
    const personalHint = /(?:본인|학생의|앓|겪|진단|복용\s*중|치료\s*중|결석|조퇴|지각|가정\s*형편|출신|학생으로서)/.test(before + after);
    if (!personalHint && /^(?:의\s*(?:원인|기전|증상|예방|실태|문제|현황|차별|인식|이해|극복|해결)|\s*(?:치료제|예방\s*(?:방안|교육|활동|캠페인)|지원\s*(?:정책|방안|제도|사업)|복지\s*(?:정책|제도|방안|지원|사업)|관련\s*(?:탐구|조사|연구|발표|보고서|정책|법률|주제)|주제로|에\s*대한\s*(?:탐구|조사|연구|발표|보고서|인식|이해)|문제를\s*(?:탐구|조사|분석|발표|토론)))/.test(after)) {
      return false;
    }
    return true;
  }

  function isSchoolViolenceRecordMatch(matchText, fullText = '', matchIndex = 0) {
    const s = String(matchText || '');
    if (/^학교폭력\s*(?:가해|피해|신고)$/.test(s)) {
      const around = String(fullText || '').slice(Math.max(0, matchIndex - 24), matchIndex + s.length + 28);
      const hasDisciplinary = /(?:조치|처분|학폭위|심의|징계|전학|출석정지|서면사과|학급교체)/.test(around);
      const hasPrevention = /(?:예방|교육|캠페인|인식|탐구|조사|토론|대처|절차|방지|근절|역할극|포스터|표어|공감)/.test(around);
      if (!hasDisciplinary && hasPrevention) return false;
    }
    return true;
  }

  function isAwardDuplicateMatch(matchText, fullText = '', matchIndex = 0) {
    const s = String(matchText || '');
    if (/^대상/.test(s)) {
      const before = String(fullText || '').slice(Math.max(0, matchIndex - 14), matchIndex);
      if (/(?:연구|관찰|지원|교육|비교|분석|조사|평가|설문|인터뷰|멘토링|상담|봉사|실험|측정|탐구|학습|보호|관리)\s*$/.test(before)) {
        return false;
      }
    }
    return true;
  }

  function isNegativeLabelMatch(matchText, fullText = '', matchIndex = 0) {
    const s = String(matchText || '');
    if (/^(?:게으름|나태함)$/.test(s)) {
      const after = String(fullText || '').slice(matchIndex + s.length, matchIndex + s.length + 14);
      if (/^(?:을|를)?\s*(?:없이|피우지\s*않|경계|극복|이겨내|멀리|버리)/.test(after)) return false;
    }
    return true;
  }

  const PROHIBITED_RULES = [
    {
      category: '대학명',
      severity: 'error',
      pattern: /(?:(?<![A-Za-z])(?:KAIST|POSTECH|UNIST|DGIST|GIST|KENTECH|MIT|UCLA|NYU|Caltech)(?![A-Za-z])|(?<![가-힣])(?:서울대|연세대|고려대|서강대|성균관대|한양대|중앙대|경희대|한국외대|서울시립대|이화여대|숙명여대|건국대|동국대|홍익대|국민대|숭실대|세종대|단국대|광운대|명지대|상명대|가톨릭대|가천대|인하대|아주대|부산대|부경대|동아대|경북대|영남대|계명대|전남대|조선대|충남대|충북대|전북대|강원대|제주대|경상대|경찰대|예일대|콜롬비아대|도쿄대|칭화대|베이징대)(?!(?:상|표|회|륙|중|다수|통합|응|책|안|단|로|기|적|화|결|비|처|전|조))|카이스트|포스텍|유니스트|디지스트|지스트|켄텍|한국교원대|(?:서울|경인|춘천|청주|공주|전주|광주|대구|부산|진주|제주)교대|육군사관학교|해군사관학교|공군사관학교|국군간호사관학교|하버드|스탠퍼드|프린스턴|옥스퍼드|케임브리지|버클리|(?<![가-힣])[가-힣]{2,8}(?:대학교|교육대학|대학원|전문대학|과기원)|(?<![가-힣])[가-힣]{2,8}전문대(?![가-힣]))/gi,
      filterMatch: isSpecificUniversityMatch,
      tip: '특정 대학·과기원·교대·사관학교·대학원 명칭은 기재 금지입니다. "대학 탐방", "관련 학과" 등으로 순화하세요.',
    },
    {
      category: '공인어학·인증시험',
      severity: 'error',
      pattern: /(?:(?<![A-Za-z])(?:TOEIC(?:\s*Speaking)?|TOEFL|TEPS(?:-S)?|IELTS|HSK|JLPT|JPT|DELF|DALF|DELE|TCF|TestDaF|TORFL|OPIc|G-TELP|FLEX|PELT|TOSEL|TESOL|BCT|CPT|SAT|ACT|GRE|GMAT|ITQ|GTQ|MOS|K-MOOC)(?![A-Za-z])|(?<![A-Za-z])(?:AP|IB)\s*(?:시험|점수|성적|과목|미적분|물리|화학|생물|\d+점)|토익(?:\s*스피킹)?|토플|텝스|아이엘츠|오픽|지텔프|토셀|한국사능력검정(?:시험)?|한능검|KBS\s*한국어능력시험|한자능력검정(?:시험)?|컴퓨터활용능력|컴활|정보처리기능사|워드프로세서\s*\d급|민간\s*자격(?:증)?|어학\s*(?:성적|점수|등급))/gi,
      filterMatch: isCertifiedExamMatch,
      tip: '공인어학시험·해외 표준시험(SAT/ACT 등)·민간자격 및 인증시험 명칭·점수는 기재 금지입니다.',
    },
    {
      category: '교외수상·대회·논문·특허·모의고사',
      severity: 'error',
      pattern: /(?:교외\s*(?:수상|대회|입상|경시|활동|체험|캠프|봉사|장학)|올림피아드|학술지\s*(?:게재|투고|등재)|소논문|(?<![A-Za-z])R&E(?![A-Za-z])|논문\s*(?:발표|투고|게재|등재|작성)|특허\s*(?:출원|등록)|도서\s*출간|출판\s*등록|모의고사\s*(?:등급|백분위|성적|점수|\d등급)|수능\s*(?:등급|점수|백분위|\d등급)|모의유엔|(?<![A-Za-z])(?:MUN|KMO|KPhO|KChO|KBO|KAO|KOI|KSCY)(?![A-Za-z])|어학\s*연수|해외\s*(?:어학연수|유학|봉사|캠프)|장학금\s*(?:수혜|수여|지급)|장학생\s*선발)/gi,
      filterMatch: isOutsideAwardOrPatentMatch,
      tip: '교외 대회·수상·캠프·장학금, 소논문(R&E)·논문·특허, 모의고사·수능 성적, 어학연수는 기재 금지입니다.',
    },
    {
      category: '방과후학교·자율동아리 기재금지',
      severity: 'error',
      skipModes: ['attendance'],
      pattern: /(?:방과후\s*(?:학교|수업|강좌|프로그램|활동)|자율\s*동아리|교외\s*동아리|사설\s*동아리)/gi,
      tip: '방과후학교 활동 내용과 자율동아리는 현행 교육부 기재요령상 세특·창체·행특에 기재 금지입니다.',
    },
    {
      category: '부모·친인척 사회경제적 지위',
      severity: 'error',
      pattern: /(?:(?<![가-힣])(?:아버지|어머니|부친|모친|부모(?:님)?|친척|외삼촌|삼촌|고모|이모|할아버지|할머니|조부|조모|형|오빠|누나|언니)(?:이|가|은|는|의|께서)?\s*(?:의사|치과의사|한의사|약사|수의사|교수|박사|변호사|판사|검사|변리사|회계사|세무사|외교관|국회의원|파일럿|조종사|대표|사장|임원|CEO|공무원|기업인|사업가?|회사|병원|의원|로펌|법무법인|대기업|직업)|(?:유복한|부유한|넉넉한)\s*(?:가정|환경|집안)|경제적(?:으로)?\s*(?:여유|풍족|부유)|고소득|자산가|금수저)/gi,
      filterMatch: isFamilySocioeconomicMatch,
      tip: '부모·친인척의 직업·직장·학력 등 사회·경제적 지위를 암시하는 표현은 기재 금지입니다.',
    },
    {
      category: '질병·장애·가정환경 민감정보',
      severity: 'error',
      pattern: /(?:(?<![A-Za-z])ADHD(?![A-Za-z])|아스퍼거|자폐(?:스펙트럼)?|틱\s*장애|우울증|공황\s*장애|불안\s*장애|조현병|정신과\s*(?:진료|치료|상담|약)|약물\s*(?:복용|치료)|장애\s*(?:등급|등록|판정)|기초생활\s*수급|차상위\s*계층|한부모\s*가정|조손\s*가정|결손\s*가정|다문화\s*가정|부모(?:님)?(?:의)?\s*이혼|가정\s*불화|가정\s*폭력|생활고)/gi,
      filterMatch: isSensitivePersonalInfoMatch,
      tip: '학생·가정의 질병명, 장애, 가정환경 등 민감한 개인정보는 인권·개인정보 보호 원칙상 기재 금지입니다.',
    },
    {
      category: '학교폭력 임의 기재',
      severity: 'error',
      skipModes: ['attendance'],
      pattern: /(?:학교폭력\s*(?:조치|처분|위원회|대책심의위원회|가해|피해|신고)|학폭위|서면사과|출석정지|학급교체|전학\s*조치|퇴학\s*처분|[1-9]호\s*조치)/gi,
      filterMatch: isSchoolViolenceRecordMatch,
      tip: '학교폭력 조치사항은 전용 란에만 입력하며 세특·창체·행특에 임의로 서술하지 않습니다.',
    },
    {
      category: '기관·상호·플랫폼·교재명',
      severity: 'warn',
      pattern: /(?:삼성전자|현대자동차|기아자동차|LG전자|SK하이닉스|포스코|(?<![가-힣])네이버|(?<![가-힣])카카오(?!열매|빈|버터|닙스|함량|매스|파우더|농장|재배|초콜릿)|(?<![가-힣])구글|(?<![가-힣])애플(?!파이|민트|주스|사이다|망고)|유튜브|인스타그램|페이스북|틱톡|넷플릭스|(?<![가-힣])쿠팡|배달의민족|스타벅스|올리브영|(?<![가-힣])다이소|(?<![A-Za-z])EBS(?![A-Za-z])|메가스터디|대성마이맥|이투스|청담어학원|정상어학원|챗GPT|(?<![A-Za-z])(?:ChatGPT|Gemini|Claude|Notion|Canva|Padlet|Kahoot)(?![A-Za-z])|제미나이|(?<![가-힣])클로드|(?<![가-힣])노션|(?<![가-힣])캔바|미리캔버스|패들렛|(?<![가-힣])카훗|개념원리|자이스토리|마더텅|수능특강|수능완성|블랙라벨|쎈\s*수학|일품\s*수학|매3비|매3문|워드마스터|능률보카)/gi,
      tip: '특정 기업·플랫폼·AI 서비스·사설 교재명은 일반 명칭(예: 생성형 AI, 동영상 플랫폼, 협업 도구, 참고서)으로 순화하세요.',
    },
    {
      category: '교내 수상 중복·자격증',
      severity: 'warn',
      pattern: /(?:(?<![가-힣])(?:최우수상|우수상|장려상|대상|금상|은상|동상)\s*(?:을|를)?\s*(?:수상|받음|차지|거둠)|대회에서\s*(?:1위|2위|3위|입상|수상)|자격증(?:을|를)?\s*(?:취득|보유|합격))/gi,
      filterMatch: isAwardDuplicateMatch,
      tip: '수상 실적·자격증 취득 자체보다는 활동 과정 중심으로 서술하는 것을 권장합니다.',
    },
    {
      category: '사교육 유발 표현',
      severity: 'warn',
      pattern: /(?:(?:(?<![가-힣])|(?:영어|수학|국어|과학|논술|입시|보습|종합|단과|어|코딩|미술|음악|체육|피아노|태권도|속셈))학원(?:에서|을|에|의)?|과외(?:를|로|에서)?|사교육|선행\s*학습|인강|인터넷\s*강의)/gi,
      tip: '학원·과외·선행학습·인강 등 사교육 유발 표현은 생기부에 기재하지 않습니다.',
    },
    {
      category: 'URL·이메일·외부인물 실명',
      severity: 'warn',
      pattern: /(?:https?:\/\/\S+|www\.[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|(?<![가-힣])[가-힣]{3,4}\s*(?:강사|교수|박사|원장|대표|변호사|의사|기자)(?:님)?(?:의|와|과|에게|께|은|는|이|가|을|를)?(?![가-힣]))/gi,
      filterMatch: isLikelyExternalPersonMention,
      tip: '웹 주소(URL)·이메일·외부 강사/전문가 실명은 적지 않고 "관련 누리집", "전문가 특강" 등으로 일반화하세요.',
    },
    {
      category: '부정적 단정·은어 표현',
      severity: 'warn',
      skipModes: ['attendance'],
      pattern: /(?:불성실함|무책임함|이기적임|게으름|나태함|산만하기만|집중력이\s*전혀\s*없|능력이\s*(?:매우\s*)?부족함|태도가\s*불량함|문제아|꿀잼|노잼|갓생|레전드|어그로|멘붕|캐리함|존맛|개꿀|찐친)/gi,
      filterMatch: isNegativeLabelMatch,
      tip: '단점은 단정·낙인 표현 대신 변화 가능성과 개선 노력을 함께 서술하고, 은어·신조어는 표준어로 순화하세요.',
    },
    {
      category: '출결 단기 병명 기재 유의',
      severity: 'warn',
      onlyModes: ['attendance'],
      pattern: /(?:감기|몸살|독감|장염|복통|두통|치통|생리통|비염|코로나|인플루엔자|고열|구토|설사|발열|어지럼증|안과|치과|내과|이비인후과)/g,
      tip: '출결 특기사항에는 단기 질병결석의 구체적 병명·진료과를 적지 않는 것이 원칙입니다. (장기결석·반복 사유만 확인 후 기재)',
    },
  ];

  // 실시간 본문 빨간 밑줄용 맞춤법·오타·띄어쓰기 사전
  const LIVE_TYPO_RULES = [
    { wrong: '됌', fix: '됨', pattern: /됌/g, tip: "맞춤법 오류: '됌' → '됨'" },
    { wrong: '역활', fix: '역할', pattern: /역활/g, tip: "맞춤법 오류: '역활' → '역할'" },
    { wrong: '몇일', fix: '며칠', pattern: /몇일/g, tip: "맞춤법 오류: '몇일' → '며칠'" },
    { wrong: '금새', fix: '금세', pattern: /금새/g, tip: "맞춤법 오류: '금새' → '금세'" },
    { wrong: '설레임', fix: '설렘', pattern: /설레임/g, tip: "맞춤법 오류: '설레임' → '설렘'" },
    { wrong: '오랫만', fix: '오랜만', pattern: /오랫만/g, tip: "맞춤법 오류: '오랫만' → '오랜만'" },
    { wrong: '어떻해', fix: '어떻게', pattern: /어떻해/g, tip: "맞춤법 오류: '어떻해' → '어떻게'" },
    { wrong: '할려고', fix: '하려고', pattern: /할려고/g, tip: "맞춤법 오류: '할려고' → '하려고'" },
    { wrong: '갈켜', fix: '가르쳐', pattern: /갈켜/g, tip: "맞춤법 오류: '갈켜' → '가르쳐'" },
    { wrong: '깨끗히', fix: '깨끗이', pattern: /깨끗히/g, tip: "맞춤법 오류: '깨끗히' → '깨끗이'" },
    { wrong: '곰곰히', fix: '곰곰이', pattern: /곰곰히/g, tip: "맞춤법 오류: '곰곰히' → '곰곰이'" },
    { wrong: '일찍히', fix: '일찍이', pattern: /일찍히/g, tip: "맞춤법 오류: '일찍히' → '일찍이'" },
    { wrong: '일일히', fix: '일일이', pattern: /일일히/g, tip: "맞춤법 오류: '일일히' → '일일이'" },
    { wrong: '어의없', fix: '어이없', pattern: /어의없/g, tip: "맞춤법 오류: '어의없' → '어이없'" },
    { wrong: '희안하', fix: '희한하', pattern: /희안하/g, tip: "맞춤법 오류: '희안하' → '희한하'" },
    { wrong: '문안하', fix: '무난하', pattern: /문안하/g, tip: "맞춤법 오류: '문안하' → '무난하'" },
    { wrong: '문안히', fix: '무난히', pattern: /문안히/g, tip: "맞춤법 오류: '문안히' → '무난히'" },
    { wrong: '되요', fix: '돼요', pattern: /되요/g, tip: "맞춤법 오류: '되요' → '됨.'(명사형 권장)" },
    { wrong: '됬', fix: '됐', pattern: /됬/g, tip: "맞춤법 오류: '됬' → '됐'" },
    { wrong: '안되서', fix: '안 돼서', pattern: /안되서/g, tip: "맞춤법·띄어쓰기: '안되서' → '안 돼서'" },
    { wrong: '안됬', fix: '안 됐', pattern: /안됬/g, tip: "맞춤법·띄어쓰기: '안됬' → '안 됐'" },
    { wrong: '갯수', fix: '개수', pattern: /갯수/g, tip: "맞춤법 오류: '갯수' → '개수'" },
    { wrong: '할께', fix: '할게', pattern: /할께/g, tip: "맞춤법 오류: '할께' → '할게'" },
    { wrong: '뵈요', fix: '봬요', pattern: /뵈요/g, tip: "맞춤법 오류: '뵈요' → '봬요'" },
    { wrong: '웬지', fix: '왠지', pattern: /웬지/g, tip: "맞춤법 오류: '웬지' → '왠지'" },
    { wrong: '어느세', fix: '어느새', pattern: /어느세(?![가-힣])/g, tip: "맞춤법 오류: '어느세' → '어느새'" },
    { wrong: '참여합.', fix: '참여함.', pattern: /참여합\./g, tip: "오타: '참여합.' → '참여함.'" },
    { wrong: '우수합.', fix: '우수함.', pattern: /우수합\./g, tip: "오타: '우수합.' → '우수함.'" },
    { wrong: '드러넴', fix: '드러냄', pattern: /드러넴/g, tip: "오타: '드러넴' → '드러냄'" },
    { wrong: '바탕르로', fix: '바탕으로', pattern: /바탕르로/g, tip: "오타: '바탕르로' → '바탕으로'" },
    { wrong: '할수있', fix: '할 수 있', pattern: /할수있/g, tip: "띄어쓰기 오류: '할수있' → '할 수 있'" },
    { wrong: '할수없', fix: '할 수 없', pattern: /할수없/g, tip: "띄어쓰기 오류: '할수없' → '할 수 없'" },
    { wrong: '볼수있', fix: '볼 수 있', pattern: /볼수있/g, tip: "띄어쓰기 오류: '볼수있' → '볼 수 있'" },
    { wrong: '알수있', fix: '알 수 있', pattern: /알수있/g, tip: "띄어쓰기 오류: '알수있' → '알 수 있'" },
    { wrong: '될수있', fix: '될 수 있', pattern: /될수있/g, tip: "띄어쓰기 오류: '될수있' → '될 수 있'" },
    { wrong: '수있음', fix: '수 있음', pattern: /수있음/g, tip: "띄어쓰기 오류: '수있음' → '수 있음'" },
    { wrong: '수있다', fix: '수 있다', pattern: /수있다/g, tip: "띄어쓰기 오류: '수있다' → '수 있다'" },
    { wrong: '수없음', fix: '수 없음', pattern: /수없음/g, tip: "띄어쓰기 오류: '수없음' → '수 없음'" },
    { wrong: '것같', fix: '것 같', pattern: /것같/g, tip: "띄어쓰기 오류: '것같' → '것 같'" },
    { wrong: '있을것', fix: '있을 것', pattern: /있을것/g, tip: "띄어쓰기 오류: '있을것' → '있을 것'" },
    { wrong: '뿐만아니라', fix: '뿐만 아니라', pattern: /뿐만아니라/g, tip: "띄어쓰기 오류: '뿐만아니라' → '뿐만 아니라'" },
    { wrong: '다름아닌', fix: '다름 아닌', pattern: /다름아닌/g, tip: "띄어쓰기 오류: '다름아닌' → '다름 아닌'" },
    { wrong: '데있어', fix: '데 있어', pattern: /데있어/g, tip: "띄어쓰기 오류: '데있어' → '데 있어'" },
    { wrong: '에대해', fix: '에 대해', pattern: /에대해/g, tip: "띄어쓰기 오류: '에대해' → '에 대해'" },
    { wrong: '에대한', fix: '에 대한', pattern: /에대한/g, tip: "띄어쓰기 오류: '에대한' → '에 대한'" },
    { wrong: '을통해', fix: '을 통해', pattern: /을통해/g, tip: "띄어쓰기 오류: '을통해' → '을 통해'" },
    { wrong: '를통해', fix: '를 통해', pattern: /를통해/g, tip: "띄어쓰기 오류: '를통해' → '를 통해'" },
    { wrong: '을바탕으로', fix: '을 바탕으로', pattern: /을바탕으로/g, tip: "띄어쓰기 오류: '을바탕으로' → '을 바탕으로'" },
    { wrong: '를바탕으로', fix: '를 바탕으로', pattern: /를바탕으로/g, tip: "띄어쓰기 오류: '를바탕으로' → '를 바탕으로'" },
  ];

  function buildPersonNameRegex(name) {
    const nm = String(name || '').trim();
    if (nm.length < 2) return null;
    const escNm = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const josa = '(?:은|는|이|가|을|를|과|와|의|에게|한테|랑|이랑|도|만|처럼|같이|보다)';
    const title = '\\s*(?:학생|군|양|씨|님|친구)';
    return nm.length === 2
      ? new RegExp(`(?<![가-힣])${escNm}(?:${josa}(?![가-힣])|${title}|(?=[)'"”’\\]]))`, 'g')
      : new RegExp(`(?<![가-힣])${escNm}(?:${title}|${josa}(?![가-힣])|(?![가-힣]))`, 'g');
  }

  function findByteOverflowStartIndex(text, maxBytes) {
    const s = String(text || '').replace(/\r\n/g, '\n');
    let bytes = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      const add = c === 10 ? 2 : (c <= 0x7f ? 1 : 3);
      if (bytes + add > maxBytes) return i;
      bytes += add;
    }
    return -1;
  }

  function auditStudent(st) {
    const maxBytes = getMaxBytes();
    const raw = String((st && st.text) || '');
    const bytes = calcNeisBytes(raw);
    const issues = [];
    const spans = [];

    const pushRegexSpans = (re, severity) => {
      const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
      let m;
      while ((m = rx.exec(raw)) !== null) {
        if (m[0].length > 0) {
          spans.push({ start: m.index, end: m.index + m[0].length, severity });
        }
        if (m.index === rx.lastIndex) rx.lastIndex++;
      }
    };

    if (bytes > maxBytes) {
      issues.push({
        category: '바이트 초과',
        severity: 'error',
        match: `${bytes} / ${maxBytes} B (+${bytes - maxBytes}B)`,
        tip: `나이스 허용치(${maxBytes}B)를 초과했습니다. [✂ AI 축약]으로 줄여 주세요.`,
      });
      const overIdx = findByteOverflowStartIndex(raw, maxBytes);
      if (overIdx >= 0 && overIdx < raw.length) {
        spans.push({ start: overIdx, end: raw.length, severity: 'error' });
      }
    }

    if (raw.trim()) {
      // 1) 교육부 기재금지어 · 유의사항
      for (const rule of PROHIBITED_RULES) {
        if (Array.isArray(rule.onlyModes) && !rule.onlyModes.includes(activeMode)) continue;
        if (Array.isArray(rule.skipModes) && rule.skipModes.includes(activeMode)) continue;
        rule.pattern.lastIndex = 0;
        const hits = new Set();
        let m;
        while ((m = rule.pattern.exec(raw)) !== null) {
          if (typeof rule.filterMatch === 'function' && !rule.filterMatch(m[0], raw, m.index)) {
            if (m.index === rule.pattern.lastIndex) rule.pattern.lastIndex++;
            continue;
          }
          hits.add(m[0]);
          spans.push({ start: m.index, end: m.index + m[0].length, severity: rule.severity });
          if (m.index === rule.pattern.lastIndex) rule.pattern.lastIndex++;
        }
        if (hits.size > 0) {
          issues.push({ category: rule.category, severity: rule.severity, match: Array.from(hits).slice(0, 4).join(', '), tip: rule.tip });
        }
      }

      // 2) 본인 실명 기재 & 같은 반 타인 실명 혼입
      const ownName = String((st && st.name) || '').trim();
      if (ownName.length >= 2) {
        const ownRe = buildPersonNameRegex(ownName);
        if (ownRe && ownRe.test(raw)) {
          ownRe.lastIndex = 0;
          pushRegexSpans(ownRe, 'warn');
          issues.push({
            category: '학생 실명 기재',
            severity: 'warn',
            match: ownName,
            tip: '생기부 본문에는 학생 성명을 직접 적지 않고 주어를 생략하는 것이 원칙입니다.',
          });
        }
      }
      const rosterRows = getRows();
      const otherHits = new Set();
      for (const other of rosterRows) {
        const oNm = String((other && other.name) || '').trim();
        if (!oNm || oNm.length < 2 || oNm === ownName || otherHits.has(oNm)) continue;
        const oRe = buildPersonNameRegex(oNm);
        if (oRe && oRe.test(raw)) {
          otherHits.add(oNm);
          oRe.lastIndex = 0;
          pushRegexSpans(oRe, 'error');
        }
      }
      if (otherHits.size > 0) {
        issues.push({
          category: '타인 실명 혼입',
          severity: 'error',
          match: Array.from(otherHits).slice(0, 4).join(', '),
          tip: '다른 학생의 이름이 본문에 섞여 있습니다. 복붙 오류 여부를 반드시 확인하세요!',
        });
      }

      // 3) 자모 낱자 오타
      const jamoRe = /[ㄱ-ㅎㅏ-ㅣ]+/g;
      const jamoMatches = raw.match(jamoRe);
      if (jamoMatches && jamoMatches.length > 0) {
        pushRegexSpans(jamoRe, 'error');
        issues.push({
          category: '자모 낱자 오타',
          severity: 'error',
          match: Array.from(new Set(jamoMatches)).slice(0, 4).join(', '),
          tip: '완성되지 않은 한글 자음·모음(오타)이 포함되어 있습니다.',
        });
      }

      // 4) 조사·어미 중복
      const dupJosaRe = /(?:을를|를을|에서에서|으로으로|하고하고|하며하며)(?=\s|$|[.,])|(?:함함|임임|됨됨|보임보임)/g;
      const dupJosa = raw.match(dupJosaRe);
      if (dupJosa && dupJosa.length > 0) {
        pushRegexSpans(dupJosaRe, 'error');
        issues.push({
          category: '조사·어미 중복',
          severity: 'error',
          match: Array.from(new Set(dupJosa)).slice(0, 4).join(', '),
          tip: '조사 또는 어미가 중복 입력되었습니다. 문장을 확인해 주세요.',
        });
      }

      // 5) 맞춤법 · 띄어쓰기 사전
      const typoHits = [];
      for (const rule of LIVE_TYPO_RULES) {
        rule.pattern.lastIndex = 0;
        if (rule.pattern.test(raw)) {
          rule.pattern.lastIndex = 0;
          pushRegexSpans(rule.pattern, 'warn');
          typoHits.push(`${rule.wrong}→${rule.fix}`);
        }
      }
      if (typoHits.length > 0) {
        issues.push({
          category: '맞춤법·띄어쓰기',
          severity: 'warn',
          match: typoHits.slice(0, 5).join(', '),
          tip: '맞춤법 또는 띄어쓰기 오류가 감지되었습니다. 상단 [🔧 오타 정돈]으로 바로 교정할 수 있습니다.',
        });
      }

      // 6) 이중 공백 · 중복 문장부호
      const dblSpaceRe = / {2,}/g;
      if (dblSpaceRe.test(raw)) {
        dblSpaceRe.lastIndex = 0;
        pushRegexSpans(dblSpaceRe, 'warn');
        issues.push({
          category: '이중 공백',
          severity: 'warn',
          match: '연속 공백(  )',
          tip: '불필요한 연속 공백이 있습니다. [🔧 오타 정돈]으로 한 번에 정리하세요.',
        });
      }
      const dupPunctRe = /\.{2,}|,{2,}/g;
      const dupPunct = raw.match(dupPunctRe);
      if (dupPunct && dupPunct.length > 0) {
        pushRegexSpans(dupPunctRe, 'warn');
        issues.push({
          category: '문장부호 중복',
          severity: 'warn',
          match: Array.from(new Set(dupPunct)).slice(0, 3).join(' '),
          tip: '마침표(..)나 쉼표(,,)가 중복 입력되었습니다.',
        });
      }

      // 7) 비권장 특수기호 / 이모티콘
      const badSymRe = /[!?★☆♥♡※▲△■□]+|\^\^|:\)/g;
      const badSym = raw.match(badSymRe);
      if (badSym && badSym.length > 0) {
        pushRegexSpans(badSymRe, 'warn');
        issues.push({
          category: '비권장 기호',
          severity: 'warn',
          match: Array.from(new Set(badSym)).slice(0, 4).join(' '),
          tip: '생기부에는 느낌표·물음표·특수기호·이모티콘을 사용하지 않는 것이 원칙입니다.',
        });
      }

      // 8) 종결어미 / 추측성 표현 / 끝 마침표 누락
      if (activeMode !== 'attendance' && raw.trim().length >= 15) {
        const endRe = /(?:합니다|했습니다|했어요|이에요|예요|입니다|였습니다|이다)\.?$/g;
        const trimmed = raw.trimEnd();
        const endMatch = trimmed.match(/(?:합니다|했습니다|했어요|이에요|예요|입니다|였습니다|이다)\.?$/);
        if (endMatch) {
          const stIdx = trimmed.length - endMatch[0].length;
          spans.push({ start: stIdx, end: trimmed.length, severity: 'warn' });
          issues.push({
            category: '종결어미 권고',
            severity: 'warn',
            match: endMatch[0],
            tip: '명사형 종결어미(~함., ~임., ~보임., ~드러남.)로 끝맺는 것을 권장합니다.',
          });
        }
        const vagueRe = /(?:인\s*것\s*같음|인\s*듯함|했음\.|한다\.|했다\.|같다\.)/g;
        const vague = raw.match(vagueRe);
        if (vague && vague.length > 0) {
          pushRegexSpans(vagueRe, 'warn');
          issues.push({
            category: '문체·어미 권장',
            severity: 'warn',
            match: Array.from(new Set(vague)).slice(0, 3).join(', '),
            tip: '추측성(~인 듯함)이나 평서형(~했다./~한다.) 대신 객관적 관찰 명사형(~함., ~보임.)을 권장합니다.',
          });
        }
        if (!/[.]$/.test(trimmed)) {
          const tailStart = Math.max(0, trimmed.length - 3);
          spans.push({ start: tailStart, end: trimmed.length, severity: 'warn' });
          issues.push({
            category: '마침표 누락',
            severity: 'warn',
            match: trimmed.slice(-6),
            tip: '문장 끝이 마침표(.)로 끝나지 않았습니다.',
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
      spans,
    };
  }

  function renderEdTextBackdrop(raw, spans = []) {
    const backdrop = $('edTextBackdrop');
    if (!backdrop) return;
    const text = String(raw || '');
    if (!text) {
      backdrop.innerHTML = '';
      return;
    }
    if (!Array.isArray(spans) || spans.length === 0) {
      backdrop.innerHTML = escHtml(text) + (text.endsWith('\n') ? '\n' : '');
      return;
    }
    const sev = new Uint8Array(text.length);
    for (const sp of spans) {
      const s = Math.max(0, Math.min(text.length, sp.start || 0));
      const e = Math.max(s, Math.min(text.length, sp.end || 0));
      const lvl = sp.severity === 'error' ? 2 : 1;
      for (let i = s; i < e; i++) {
        if (lvl > sev[i]) sev[i] = lvl;
      }
    }
    let html = '';
    let idx = 0;
    while (idx < text.length) {
      const cur = sev[idx];
      let end = idx + 1;
      while (end < text.length && sev[end] === cur) end++;
      const chunk = escHtml(text.slice(idx, end));
      if (cur === 2) html += `<mark class="ed-u-err">${chunk}</mark>`;
      else if (cur === 1) html += `<mark class="ed-u-warn">${chunk}</mark>`;
      else html += chunk;
      idx = end;
    }
    if (text.endsWith('\n')) html += '\n';
    backdrop.innerHTML = html;
    const ed = $('edText');
    if (ed) backdrop.scrollTop = ed.scrollTop;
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
    const hasHeader = first.some((h) => /^(?:학년|반|학급|반명|번호|번|순번|학번|성명|이름|학생명|키워드|메모|내용|세특|특기사항|행동특성|누가기록)/.test(h));
    let gradeIdx = -1; let classIdx = -1; let gradeClassIdx = -1;
    let noIdx = -1; let nameIdx = -1; let kwIdx = -1; let textIdx = -1; let dateIdx = -1;
    let startRow = 0;

    if (hasHeader) {
      startRow = 1;
      first.forEach((h, idx) => {
        if (gradeIdx === -1 && /^(?:학생)?학년$/.test(h)) gradeIdx = idx;
        else if (classIdx === -1 && /^(?:반|학급|반명|학급명|소속반)$/.test(h)) classIdx = idx;
        else if (gradeClassIdx === -1 && /^학년[/·-]?반$/.test(h)) gradeClassIdx = idx;
        else if (noIdx === -1 && /번호|순번|학번|^번$/.test(h)) noIdx = idx;
        else if (nameIdx === -1 && /성명|이름|학생명/.test(h)) nameIdx = idx;
        else if (kwIdx === -1 && /키워드|메모|관찰/.test(h)) kwIdx = idx;
        else if (dateIdx === -1 && /일자|날짜/.test(h)) dateIdx = idx;
        else if (textIdx === -1 && /내용|세특|특기|행동|종합|창체|누가|기록|문구/.test(h)) textIdx = idx;
      });
    } else {
      const sample = rows.slice(0, 10);
      const maxCols = Math.max(...sample.map((r) => r.length));
      const threshold = Math.ceil(sample.length * 0.6);
      const isGradeVal = (v) => /^[1-6](?:학년)?$/.test(String(v || '').trim());
      const isClassVal = (v) => /^\d{1,2}반?$/.test(String(v || '').trim());
      const isNoVal = (v) => /^\d{1,3}번?$/.test(String(v || '').trim());
      const isKoNameVal = (v) => /^[가-힣]{2,5}$/.test(String(v || '').trim());
      const isCombinedIdVal = (v) => {
        const s = String(v || '').trim();
        return /^\d{1,5}$/.test(s)
          || /^[1-9]\s*[-/.·]\s*\d{1,2}\s*[-/.·\s]\s*\d{1,3}번?$/.test(s)
          || /^\d{1,2}\s*학년\s*\d{1,2}\s*반\s*\d{1,3}\s*번?$/.test(s);
      };

      const looksLikeGradeClassNoName = maxCols >= 4
        && sample.filter((r) => isGradeVal(r[0]) && isClassVal(r[1]) && isNoVal(r[2]) && isKoNameVal(r[3])).length >= threshold;

      if (looksLikeGradeClassNoName) {
        gradeIdx = 0; classIdx = 1; noIdx = 2; nameIdx = 3;
        if (maxCols >= 6) { kwIdx = 4; textIdx = 5; }
        else if (maxCols === 5) { textIdx = 4; }
      } else {
        const col0Id = sample.filter((r) => isCombinedIdVal(r[0])).length >= threshold;
        if (col0Id) {
          noIdx = 0;
          if (maxCols >= 4) { nameIdx = 1; kwIdx = 2; textIdx = 3; }
          else if (maxCols === 3) { nameIdx = 1; textIdx = 2; }
          else { nameIdx = 1; }
        } else if (maxCols >= 3) { nameIdx = 0; kwIdx = 1; textIdx = 2; }
        else if (maxCols === 2) { nameIdx = 0; textIdx = 1; }
        else { textIdx = 0; }
      }
    }

    const out = [];
    for (let i = startRow; i < rows.length; i++) {
      const r = rows[i];
      const rawGrade = gradeIdx >= 0 ? (r[gradeIdx] || '') : '';
      const rawClass = gradeClassIdx >= 0 ? (r[gradeClassIdx] || '') : (classIdx >= 0 ? (r[classIdx] || '') : '');
      const rawNo = noIdx >= 0 ? (r[noIdx] || '') : '';
      const idParts = parseStudentIdParts(rawNo, rawGrade, rawClass);
      const name = nameIdx >= 0 ? (r[nameIdx] || '') : '';
      const keywords = kwIdx >= 0 ? (r[kwIdx] || '') : '';
      const val = textIdx >= 0 ? (r[textIdx] || '') : '';
      const date = dateIdx >= 0 ? (r[dateIdx] || '') : '';
      if (!name && !keywords && !val) continue;
      out.push({
        grade: idParts.grade,
        classNo: idParts.classNo,
        no: idParts.no || String(out.length + 1),
        name,
        keywords,
        text: val,
        date,
      });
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
          <td><span class="stu-name-cell"><strong title="${escHtml(formatStudentNoTitle(it))}">${escHtml(formatStudentLabel(it))}</strong>${renderStatusBadge(it.status)}</span></td>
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
    $('adStudentBadge').textContent = `[${item.modeName}] ${formatStudentLabel(item)}${stSuffix}`;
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
      behaviorMaxBytes: getBehaviorMaxBytes(),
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
    if (activeMode === 'behavior') {
      const bMax = getBehaviorMaxBytes();
      $('activeModeDesc').textContent = bMax === 1500
        ? '행동특성 및 종합의견 (1,500 Byte · 한글 약 500자 · 2015 개정 교육과정)'
        : '행동특성 및 종합의견 (900 Byte · 한글 약 300자 · 2022 개정 교육과정)';
    } else {
      $('activeModeDesc').textContent = meta.desc;
    }
    $('byteLimitBadge').textContent = `최대 ${maxB.toLocaleString('ko-KR')} B`;

    const behSel = $('behaviorByteSelect');
    if (behSel) {
      const isBeh = activeMode === 'behavior' || activeMode === 'behaviorNuga';
      behSel.classList.toggle('hidden', !isBeh);
      behSel.value = String(getBehaviorMaxBytes());
    }
    const auditBehOpt = $('auditScopeSelect') && $('auditScopeSelect').querySelector('option[value="behavior"]');
    if (auditBehOpt) {
      auditBehOpt.textContent = `행동특성 · 종합의견 (${getBehaviorMaxBytes().toLocaleString('ko-KR')}B)`;
    }

    // 창체/창체누가는 상단 3분할 서브 탭으로 표시 (우측 중복 드롭다운은 숨김)
    $('creativeSubAreaSelect').classList.add('hidden');
    $('creativeSubAreaSelect').value = persisted.creativeSubArea || 'auto';
    renderCreativeSubTabs();
    renderNeisGroupBar();
    $('subjectNameInput').classList.toggle('hidden', activeMode !== 'setuk');
    $('subjectNameInput').value = persisted.subjectName || '';
    $('edDate').classList.add('hidden');
    $('fillStrategySelect').value = persisted.fillStrategy || 'overwrite';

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
    const showGradeClass = isClubContext() || hasGradeClassInfo(rows);
    const thNo = $('thNoCol');
    if (thNo) {
      thNo.textContent = showGradeClass ? '학년·반·번호' : '번호';
      thNo.style.width = showGradeClass ? '76px' : '46px';
    }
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

      const displayNo = formatStudentNo(st);
      const noTitle = formatStudentNoTitle(st) || '학년-반-번호 (예: 1-3-4)';

      tr.innerHTML = `
        <td style="text-align:center;"><input type="checkbox" class="row-chk" data-idx="${idx}"${checkedSet.has(idx) ? ' checked' : ''} /></td>
        <td><input type="text" class="cell-input no${showGradeClass ? ' wide' : ''}" data-field="no" data-idx="${idx}" value="${escHtml(displayNo)}" title="${escHtml(noTitle)}" placeholder="${showGradeClass ? '1-3-4' : '번호'}" /></td>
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
        if (window.GyomuExternalAi && window.GyomuExternalAi.isOpen()) window.GyomuExternalAi.refresh();
      });

      tr.querySelector('.row-chk').addEventListener('change', (e) => {
        if (e.target.checked) checkedSet.add(idx);
        else checkedSet.delete(idx);
      });

      tr.querySelectorAll('.cell-input').forEach((inp) => {
        inp.addEventListener('input', () => {
          if (inp.dataset.field === 'no') {
            applyTypedNoToStudent(rows[idx], inp.value);
          } else {
            rows[idx][inp.dataset.field] = inp.value;
          }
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

    const showGradeClass = isClubContext() || hasGradeClassInfo(rows);
    $('edNo').classList.toggle('wide', showGradeClass);
    $('edNo').placeholder = showGradeClass ? '1-3-4' : '번호';

    if (!st) {
      $('edNo').value = '';
      $('edNo').title = '';
      $('edName').value = '';
      $('edDate').value = '';
      $('edKeywords').value = '';
      $('edText').value = '';
      updateByteAndAudit({ name: '', text: '' });
      return;
    }

    if (skipField !== 'no') $('edNo').value = formatStudentNo(st);
    $('edNo').title = formatStudentNoTitle(st) || '학년-반-번호 (예: 1-3-4)';
    if (skipField !== 'name') $('edName').value = st.name || '';
    if (skipField !== 'date') $('edDate').value = st.date || '';
    if (skipField !== 'keywords') $('edKeywords').value = st.keywords || '';
    if (skipField !== 'text') $('edText').value = st.text || '';

    autoFitTextarea($('edKeywords'), 66);
    autoFitTextarea($('edText'), 150);
    updateByteAndAudit(st);
  }

  function updateByteAndAudit(st) {
    const a = auditStudent(st);
    const rawText = String((st && st.text) || '');
    renderEdTextBackdrop(rawText, a.spans);
    const charLen = rawText.length;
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

  // ==================== 핵심 액션: 오프라인 초안 / 나이스 입력 ====================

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
    await api.fillOne({
      mode: activeMode,
      subArea: persisted.creativeSubArea || 'auto',
      subject: persisted.subjectName || '',
      groupSelection: getActiveGroupSelection(),
      student: st,
      activityDate: null,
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
      incoming.forEach((inc) => {
        const target = findPreviousStudentMatch(cur, inc);
        if (target) {
          if (inc.grade) target.grade = inc.grade;
          if (inc.classNo) target.classNo = inc.classNo;
          if (inc.no) target.no = inc.no;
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
    if ($('behaviorByteSelect')) {
      $('behaviorByteSelect').addEventListener('change', () => {
        persisted.behaviorMaxBytes = Number($('behaviorByteSelect').value) === 1500 ? 1500 : 900;
        renderModeHeader();
        renderRosterTable();
        renderDetailPanel();
        scheduleSave();
      });
    }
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
        if (field === 'no') {
          applyTypedNoToStudent(st, $(elId).value);
          $('edNo').title = formatStudentNoTitle(st) || '학년-반-번호 (예: 1-3-4)';
        } else {
          st[field] = $(elId).value;
        }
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

    $('edText').addEventListener('scroll', () => {
      const bd = $('edTextBackdrop');
      if (bd) bd.scrollTop = $('edText').scrollTop;
    });

    const navigateStudent = (delta) => {
      if (activeMode === 'audit') {
        const filtered = getFilteredAuditItems();
        if (filtered.length === 0) return;
        const curIdx = filtered.findIndex((it) => it.key === selectedAuditKey);
        const nextIdx = Math.max(0, Math.min(filtered.length - 1, (curIdx < 0 ? 0 : curIdx) + delta));
        if (nextIdx === curIdx && curIdx >= 0) return;
        selectedAuditKey = filtered[nextIdx].key;
        $('adAiFindings').classList.add('hidden');
        renderAuditList();
        renderAuditDetail();
        const selRow = $('auditResultTbody') && $('auditResultTbody').querySelector('tr.selected');
        if (selRow && typeof selRow.scrollIntoView === 'function') selRow.scrollIntoView({ block: 'nearest' });
        return;
      }
      const rows = getRows();
      if (rows.length === 0) return;
      const nextIdx = Math.max(0, Math.min(rows.length - 1, selectedIdx + delta));
      if (nextIdx === selectedIdx) return;
      selectedIdx = nextIdx;
      renderRosterTable();
      renderDetailPanel();
      const activeRow = $('rosterTbody') && $('rosterTbody').querySelector('tr.active');
      if (activeRow && typeof activeRow.scrollIntoView === 'function') activeRow.scrollIntoView({ block: 'nearest' });
    };

    $('btnPrevStudent').addEventListener('click', () => navigateStudent(-1));
    $('btnNextStudent').addEventListener('click', () => navigateStudent(1));

    // 키보드 좌우 방향키(←/→)로 이전/다음 학생 빠른 전환 (입력창 편집 중에는 Alt+← / Alt+→)
    document.addEventListener('keydown', (e) => {
      const pasteOpen = Boolean($('pasteModal') && !$('pasteModal').classList.contains('hidden'));
      const dockOpen = Boolean(window.GyomuExternalAi && window.GyomuExternalAi.isOpen());
      const modalOpen = pasteOpen || dockOpen;
      if (e.key === 'Escape' && modalOpen) {
        if (pasteOpen) $('pasteModal').classList.add('hidden');
        if (dockOpen) window.GyomuExternalAi.closeDock();
        return;
      }
      if (modalOpen) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;

      const el = document.activeElement;
      const isEditing = Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable));
      if (isEditing && !e.altKey) return;

      e.preventDefault();
      navigateStudent(e.key === 'ArrowLeft' ? -1 : 1);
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
          const prevList = getRows();
          const synced = res.students.map((inc) => {
            const prev = findPreviousStudentMatch(prevList, inc);
            return {
              grade: String(inc.grade || (prev && prev.grade) || ''),
              classNo: String(inc.classNo || (prev && prev.classNo) || ''),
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
            const synced = res.students.map((inc) => {
              const prev = findPreviousStudentMatch(prevArr, inc);
              return {
                grade: String(inc.grade || (prev && prev.grade) || ''),
                classNo: String(inc.classNo || (prev && prev.classNo) || ''),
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
        const res = await api.readRoster({
          mode: activeMode,
          subArea,
          subject: persisted.subjectName || '',
          groupSelection: getActiveGroupSelection(),
          autoNavigate: true,
        });
        // 나이스 상단에 다중 부서(동아리)/담당 반이 있으면 드롭다운 바 자동 생성 및 현재 부서 키로 저장!
        const syncedGroup = (res && Array.isArray(res.filterGroups) && res.filterGroups.length > 0)
          ? applyFilterGroupsFromNeis(res.filterGroups, activeMode, subArea)
          : null;
        if (res && res.ok && Array.isArray(res.students) && res.students.length > 0) {
          const prevList = getRows();
          const synced = res.students.map((inc) => {
            const prev = findPreviousStudentMatch(prevList, inc);
            const prevText = prev ? String(prev.text || '').trim() : '';
            const prevIsJunkNo = prev && /^\d{1,3}$/.test(prevText) && prevText === String(prev.no || '').trim();
            return {
              grade: String(inc.grade || (prev && prev.grade) || ''),
              classNo: String(inc.classNo || (prev && prev.classNo) || ''),
              no: String(inc.no || ''),
              name: String(inc.name || ''),
              status: inc.status ? String(inc.status) : ((prev && prev.status) ? prev.status : ''),
              keywords: (prev && prev.keywords) ? prev.keywords : '',
              text: inc.text ? String(inc.text) : (prevIsJunkNo ? '' : prevText),
              date: inc.date ? String(inc.date) : ((prev && prev.date) ? prev.date : ''),
            };
          });
          mergeOrReplaceStudents(synced, 'replace');
          renderCreativeSubTabs();
          renderNeisGroupBar();
          const withText = synced.filter((s) => s.text && s.text.trim()).length;
          if (res.notice) {
            showToast(res.notice, 'warn');
          } else {
            const grpSuffix = syncedGroup
              ? ` · [${syncedGroup.selectedLabel}] (${syncedGroup.items.length}개 ${syncedGroup.comboLabel} 감지)`
              : '';
            showToast(`나이스 화면에서 학생 ${synced.length}명 명렬(입력 본문 ${withText}명)${grpSuffix}을 가져왔습니다!`, 'success');
          }
        } else {
          renderNeisGroupBar();
          showToast((res && res.error) || '나이스 화면에서 학생 명렬을 찾지 못했습니다.', 'warn');
        }
      } finally {
        btn.disabled = false;
      }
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

    $('btnAiGenerateOne').addEventListener('click', () => {
      openPromptStudio('single', 'generate');
    });

    $('btnFixOneTypos').addEventListener('click', async () => {
      const rows = getRows();
      const st = rows[selectedIdx];
      if (!st || !(st.text || '').trim()) {
        showToast('정돈할 본문이 비어 있습니다.', 'warn');
        return;
      }
      let nextText = String(st.text || '');
      const fixes = [];
      for (const rule of LIVE_TYPO_RULES) {
        rule.pattern.lastIndex = 0;
        if (rule.pattern.test(nextText)) {
          rule.pattern.lastIndex = 0;
          nextText = nextText.replace(rule.pattern, rule.fix);
          fixes.push(`${rule.wrong}→${rule.fix}`);
        }
      }
      const res = await api.autoFixTypos({ text: nextText, mode: activeMode });
      if (res && res.ok && res.fixedText !== undefined) {
        nextText = res.fixedText;
        if (Array.isArray(res.appliedFixes)) {
          res.appliedFixes.forEach((f) => { if (!fixes.includes(f)) fixes.push(f); });
        }
      }
      if (nextText !== st.text) {
        st.text = nextText;
        scheduleSave();
        renderRosterTable();
        renderDetailPanel();
        showToast(`오타·띄어쓰기 정돈 완료: ${fixes.slice(0, 4).join(', ')}`, 'success');
      } else {
        showToast('자동 정돈할 오타나 띄어쓰기 오류가 없습니다!', 'info');
      }
    });

    // ==================== 외부 웹 AI 프롬프트 스튜디오 (개인 / 일괄 · 작성/축약/순화/교정) ====================
    let promptStudioMode = 'single'; // 'single' | 'batch'
    let promptStudioTask = 'generate'; // 'generate' | 'trim' | 'polish' | 'proofread'
    let promptAuditTarget = null; // 생기부 점검기에서 열었을 때 대상 auditItem
    const pmState = { includeExisting: false, onlyEmpty: false, includeAllActivities: true, onlyAuditIssues: false };

    const getPromptTargetRows = () => {
      if (promptAuditTarget && promptAuditTarget.modeId) {
        return (persisted.datasets && persisted.datasets[promptAuditTarget.modeId]) || [];
      }
      return getRows();
    };

    const getAuditIssueMapForMode = (modeId) => {
      const map = new Map();
      if (!modeId || !auditReport || !Array.isArray(auditReport.items)) return map;
      auditReport.items.forEach((it) => {
        if (it && it.modeId === modeId && typeof it.rowIdx === 'number') {
          map.set(it.rowIdx, it);
        }
      });
      return map;
    };

    const getPromptTargetDatasetKey = () => {
      if (promptAuditTarget && promptAuditTarget.modeId) return promptAuditTarget.modeId;
      return getDatasetKey(activeMode, persisted.creativeSubArea);
    };

    const getPromptTargetBaseMode = () => {
      if (promptAuditTarget) return promptAuditTarget.baseMode || String(promptAuditTarget.modeId || '').split('::')[0];
      if (activeMode === 'creative') return `creative_${persisted.creativeSubArea || 'auto'}`;
      return activeMode;
    };

    // 학생 1명의 전 영역 활동(진로희망/진로활동 · 자율·자치 · 동아리 · 세특 · 행특 · 출결 · 누가기록) 자동 수집
    const collectStudentCrossActivities = (st, { excludeDatasetKey = '', maxPerItem = 360 } = {}) => {
      if (!st) return [];
      const targetName = String(st.name || '').trim();
      const targetParts = parseStudentIdParts(st.no, st.grade, st.classNo);
      if (!targetName) return [];

      const isSameStudent = (cand) => {
        if (!cand) return false;
        if (String(cand.name || '').trim() !== targetName) return false;
        const cp = parseStudentIdParts(cand.no, cand.grade, cand.classNo);
        if (targetParts.grade && cp.grade && targetParts.grade !== cp.grade) return false;
        if (targetParts.classNo && cp.classNo && targetParts.classNo !== cp.classNo) return false;
        if (targetParts.no && cp.no && !targetParts.grade && !cp.grade && !targetParts.classNo && !cp.classNo) {
          // 같은 반 명렬 추정 시 번호가 다르면 동명이인 방지
          if (targetParts.no !== cp.no) return false;
        }
        return true;
      };

      const clip = (s, lim) => {
        const t = String(s || '').replace(/\s+/g, ' ').trim();
        if (!t) return '';
        return t.length > lim ? `${t.slice(0, lim)}…` : t;
      };

      const datasets = (persisted && persisted.datasets) || {};
      const areaMetaList = [
        { prefix: 'creative_career', priority: 1, label: '진로희망·진로활동' },
        { prefix: 'creative_auto', priority: 2, label: '자율·자치활동' },
        { prefix: 'creative_club', priority: 3, label: '동아리활동' },
        { prefix: 'setuk', priority: 4, label: '교과 세특' },
        { prefix: 'behavior', priority: 5, label: '행동특성·종합의견' },
        { prefix: 'attendance', priority: 6, label: '출결 특기사항' },
        { prefix: 'creativeNuga_career', priority: 7, label: '진로 누가기록' },
        { prefix: 'creativeNuga_auto', priority: 8, label: '자율·자치 누가기록' },
        { prefix: 'creativeNuga_club', priority: 9, label: '동아리 누가기록' },
        { prefix: 'behaviorNuga', priority: 10, label: '행동특성 누가기록' },
      ];

      // 다중 부서/반 분리 키(::)가 있으면 구버전 단일 키 중복 제외
      const scopedBases = new Set();
      for (const k of Object.keys(datasets)) {
        if (k.includes('::') && Array.isArray(datasets[k]) && datasets[k].length > 0) {
          scopedBases.add(k.slice(0, k.indexOf('::')));
        }
      }

      const collected = [];
      for (const [dsKey, arr] of Object.entries(datasets)) {
        if (!Array.isArray(arr) || arr.length === 0) continue;
        if (excludeDatasetKey && dsKey === excludeDatasetKey) continue;
        if (!dsKey.includes('::') && scopedBases.has(dsKey)) continue;

        const baseKey = dsKey.includes('::') ? dsKey.slice(0, dsKey.indexOf('::')) : dsKey;
        const groupSuffix = dsKey.includes('::') ? dsKey.slice(dsKey.indexOf('::') + 2).trim() : '';
        const meta = areaMetaList.find((m) => m.prefix === baseKey);
        if (!meta) continue;

        const matchedRow = arr.find(isSameStudent);
        if (!matchedRow) continue;
        const kw = clip(matchedRow.keywords, Math.round(maxPerItem * 0.6));
        const txt = clip(matchedRow.text, maxPerItem);
        if (!kw && !txt) continue;

        const parts = [];
        if (txt) parts.push(txt);
        if (kw && (!txt || !txt.includes(kw.slice(0, 14)))) parts.push(`[메모] ${kw}`);
        const areaName = groupSuffix ? `${meta.label}(${groupSuffix})` : meta.label;
        collected.push({ priority: meta.priority, label: areaName, content: parts.join(' / ') });
      }

      // 일자별 누가기록 아카이브(nugaArchive)도 함께 수집
      const archive = (persisted && persisted.nugaArchive) || {};
      const archiveMeta = [
        { key: 'creative:career', priority: 11, label: '진로 누적관찰' },
        { key: 'creative:auto', priority: 12, label: '자율·자치 누적관찰' },
        { key: 'creative:club', priority: 13, label: '동아리 누적관찰' },
        { key: 'behavior', priority: 14, label: '행동특성 누적관찰' },
      ];
      for (const am of archiveMeta) {
        const logs = Array.isArray(archive[am.key]) ? archive[am.key] : [];
        const matchedLogs = logs.filter((lg) => {
          if (!lg || !String(lg.text || '').trim()) return false;
          if (String(lg.name || '').trim() !== targetName) return false;
          if (targetParts.no && lg.no && String(lg.no).trim() !== targetParts.no) return false;
          return true;
        });
        if (matchedLogs.length === 0) continue;
        const merged = matchedLogs
          .slice(-4)
          .map((lg) => `${lg.date ? `(${lg.date}) ` : ''}${String(lg.text || '').trim()}`)
          .join(' / ');
        const clipped = clip(merged, maxPerItem);
        if (clipped) {
          collected.push({ priority: am.priority, label: am.label, content: clipped });
        }
      }

      collected.sort((a, b) => a.priority - b.priority);
      return collected;
    };

    const getHolisticWeavingGuide = (targetBaseMode) => {
      if (targetBaseMode === 'behavior' || targetBaseMode === 'behaviorNuga') {
        return '[전 영역 활동 융합 작성 전략 — 행동특성 및 종합의견]\n'
          + '- 아래 제공된 학생의 진로희망·진로활동, 자율·자치활동, 동아리활동, 교과 세특, 출결, 누가기록을 입체적으로 종합하여 학생의 핵심 인성·학습태도·협업·리더십·자기주도성·성장 가능성을 하나의 일관된 서사로 녹여내세요.\n'
          + '- 타 영역의 문장을 그대로 복사해 나열하지 말고, 여러 활동에서 공통으로 드러나는 학생만의 강점·태도 변화·공동체 기여로 승화하여 작성하세요.';
      }
      if (targetBaseMode === 'setuk') {
        return '[전 영역 활동 융합 작성 전략 — 과목별 세특]\n'
          + '- 해당 교과 수업의 성취기준·탐구 과정·학업 역량을 중심축으로 서술하되, 학생의 진로희망·동아리·자율활동에서 드러난 관심사와 강점이 교과 심화 탐구로 자연스럽게 확장·연계되도록 녹여내세요.\n'
          + '- 타 영역 활동 자체를 그대로 옮겨 적지 말고(영역 간 중복 금지), 교과 학습 맥락 안에서 진로·탐구 연계성이 빛나도록 재해석해 주세요.';
      }
      if (targetBaseMode === 'creative_career') {
        return '[전 영역 활동 융합 작성 전략 — 진로활동]\n'
          + '- 학생의 진로희망과 진로 탐색 과정을 중심으로 서술하되, 자율·자치·동아리·교과 세특에서 쌓아 온 탐구 역량과 태도가 진로 구체화·자기 이해·진로 설계로 이어지는 성장 서사를 보여주세요.\n'
          + '- 타 영역 문장을 그대로 중복 기재하지 말고, 진로 탐색의 동기와 확장 관점으로 유기적으로 연결하세요.';
      }
      if (targetBaseMode === 'creative_auto' || targetBaseMode === 'creative_club') {
        return '[전 영역 활동 융합 작성 전략 — 창의적 체험활동]\n'
          + '- 본 영역 활동의 구체적 역할·참여 과정·배우고 느낀 점을 중심으로 서술하되, 학생의 진로희망 및 타 창체·교과 활동과 맞물리는 일관된 관심사와 공동체 성장 스토리가 드러나게 버무려 주세요.\n'
          + '- 타 영역 문장과 겹치지 않도록 본 영역만의 고유한 경험과 변화에 초점을 맞춰 표현을 차별화하세요.';
      }
      return '[전 영역 활동 융합 작성 전략]\n'
        + '- 제공된 타 영역 활동(진로희망·자율자치·동아리·세특·행특)을 참고하여 학생의 일관된 강점과 성장 맥락이 자연스럽게 연결되도록 작성하되, 타 영역 문장을 그대로 복사하지 마세요.';
    };

    const getPromptTargetAreaLabel = () => {
      if (promptAuditTarget) {
        return promptAuditTarget.modeFullName || promptAuditTarget.modeName || '학교생활기록부';
      }
      const meta = getActiveModeMeta();
      const subMap = { auto: '자율·자치활동', club: '동아리활동', career: '진로활동' };
      if (activeMode === 'setuk') {
        const subj = (persisted.subjectName || '').trim();
        const grp = getActiveGroupSelection();
        return `교과 세부능력 및 특기사항${subj ? ` (${subj})` : ''}${grp ? ` [${grp.label}]` : ''}`;
      }
      if (activeMode === 'behavior') return '행동특성 및 종합의견';
      if (activeMode === 'creative') {
        const subLbl = subMap[persisted.creativeSubArea || 'auto'] || '자율·자치활동';
        const grp = getActiveGroupSelection();
        return `창의적 체험활동 - ${subLbl}${grp ? ` [${grp.label}]` : ''}`;
      }
      if (activeMode === 'attendance') return '출결 특기사항';
      return meta.name || '학교생활기록부';
    };

    const getPromptTargetMaxBytes = () => (promptAuditTarget && promptAuditTarget.maxBytes) || getMaxBytes();

    const getPromptBatchTargetIndices = () => {
      const rows = getPromptTargetRows();
      if (promptAuditTarget && promptAuditTarget.modeId) {
        const issueMap = getAuditIssueMapForMode(promptAuditTarget.modeId);
        let idxs = rows.map((_, i) => i);
        if (pmState.onlyAuditIssues) {
          const flagged = idxs.filter((i) => {
            const it = issueMap.get(i);
            return it && ((it.errorCount || 0) > 0 || (it.warnCount || 0) > 0);
          });
          if (flagged.length > 0) idxs = flagged;
        } else if (promptStudioTask !== 'generate') {
          const nonEmpty = idxs.filter((i) => rows[i] && String(rows[i].text || '').trim());
          if (nonEmpty.length > 0) idxs = nonEmpty;
        }
        return idxs;
      }
      if (checkedSet.size > 0) return Array.from(checkedSet).sort((a, b) => a - b).filter((i) => rows[i]);
      return rows.map((_, i) => i);
    };

    const getTaskDirective = (task, maxB, approxChars, targetMinChars, targetMaxChars) => {
      if (task === 'trim') {
        return `[작업 목표: 바이트 축약] 기존 작성 본문의 핵심 역량과 구체적 활동 사례는 최대한 살리면서, 반드시 4세대 나이스 3바이트 기준 ${maxB.toLocaleString('ko-KR')} Byte(한글 약 ${approxChars}자, 권장 ${targetMinChars}~${targetMaxChars}자) 이내로 자연스럽게 압축·축약해 주세요.`;
      }
      if (task === 'polish') {
        return '[작업 목표: 기재금지어 순화 및 문체 다듬기] 기존 본문에서 교육부 기재금지 항목(대학명·공인어학시험·교외수상·기업/상호명·사교육·부모직업·학생실명)을 자연스러운 일반 표현으로 순화하고, 모든 문장을 객관적 관찰 명사형 종결어미(~함., ~임., ~보임., ~드러남.)로 품격 있게 다듬어 주세요.';
      }
      if (task === 'proofread') {
        return '[작업 목표: 정밀 맞춤법·오타·문맥·기재요령 검수 및 교정] 기존 본문의 한국어 맞춤법·오타·띄어쓰기·조사 중복·비문·타인 실명 혼입·기재금지어·어미 오류를 모두 찾아 완벽하게 교정한 최종 문구를 작성해 주세요.';
      }
      return `[작업 목표: 생기부 문구 작성] 학생의 관찰 키워드·활동 메모를 바탕으로 구체적인 활동 과정, 태도, 성장과 발전 가능성이 생생하게 드러나는 생기부 문구를 작성해 주세요 (권장 분량: 공백 포함 약 ${targetMinChars}~${targetMaxChars}자).`;
    };

    const buildExternalAiPrompt = (customNoteArg = '') => {
      const rows = getPromptTargetRows();
      const maxB = getPromptTargetMaxBytes();
      const approxChars = Math.floor(maxB / 3);
      const targetMinChars = Math.max(60, Math.floor(approxChars * 0.78));
      const targetMaxChars = Math.max(80, Math.floor(approxChars * 0.92));
      const areaLabel = getPromptTargetAreaLabel();
      const targetDsKey = getPromptTargetDatasetKey();
      const targetBaseMode = getPromptTargetBaseMode();
      const isEditTask = promptStudioTask !== 'generate';
      const includeExisting = isEditTask || pmState.includeExisting;
      const includeAllActivities = pmState.includeAllActivities !== false && targetBaseMode !== 'attendance';
      const customNote = String(customNoteArg || '').trim();

      const commonRules = [
        `[작성 대상] ${areaLabel}`,
        getTaskDirective(promptStudioTask, maxB, approxChars, targetMinChars, targetMaxChars),
        `[4세대 나이스 용량 제한] 최대 ${maxB.toLocaleString('ko-KR')} Byte (한글 3B / 영문·공백 1B / 줄바꿈 2B 기준, 한글 약 ${approxChars}자 이내 — 절대 초과 금지!)`,
        '',
        '[교육부 학교생활기록부 기재요령 필수 준수사항]',
        '1. 기재 금지 항목 절대 미포함: 특정 대학·과기원·교대·사관학교명, 공인어학·인증시험(TOEIC/TOEFL/SAT/한능검/컴활 등), 교외 대회·수상·캠프·장학금·어학연수·모의유엔, 소논문(R&E)·논문·특허·도서 출간, 모의고사·수능 등급/점수, 방과후학교·자율동아리 활동, 특정 기업·플랫폼·AI·사설교재 상호명, 사교육(학원·과외·인강), 부모·친인척의 직업 및 사회·경제적 지위, 질병·장애·가정환경 민감정보, 학교폭력 조치 임의 서술, URL·이메일·외부 강사 실명.',
        '2. 학생 실명 기재 금지: 본문에 학생 이름을 직접 적지 말고 주어를 생략하여 서술.',
        targetBaseMode === 'attendance'
          ? '3. 출결 특기사항 기준에 맞춰 간결하고 객관적으로 기재하며, 단기 질병결석의 구체적 병명·진료과는 기재하지 않음.'
          : '3. 문체 및 서술 원칙: 구체적 활동 동기 → 과정·역할 → 배움·성장 변화 중심으로 서술하며, 단점이나 보완점은 단정·낙인 표현 대신 변화 가능성과 개선 노력을 함께 기술. 모든 문장은 명사형 종결어미(~함., ~임., ~보임., ~드러남., ~돋보임.)로 끝맺고 마침표(.)를 붙임. 느낌표(!), 물음표(?), 말줄임표(..), 은어·줄임말, 추측성 표현(~인 듯함) 사용 금지.',
        '4. 맞춤법과 띄어쓰기를 정확하게 지키고, 한 문단(줄바꿈 없이)으로 자연스럽게 연결.',
      ];
      if (includeAllActivities) {
        commonRules.push('', getHolisticWeavingGuide(targetBaseMode));
      }
      if (customNote) {
        commonRules.push('', `[교사 추가 지시사항]\n- ${customNote}`);
      }

      if (promptStudioMode === 'single') {
        let st = null;
        let issueHint = '';
        if (promptAuditTarget) {
          const arr = (persisted.datasets && persisted.datasets[promptAuditTarget.modeId]) || [];
          st = arr[promptAuditTarget.rowIdx] || promptAuditTarget;
          issueHint = (promptAuditTarget.issues || []).map((x) => `${x.category}${x.match ? `(${x.match})` : ''}`).join(', ');
        } else {
          st = rows[selectedIdx];
        }
        if (!st) return '학생을 먼저 선택하거나 명렬을 불러와 주세요.';
        const idTitle = formatStudentNoTitle(st) || `${st.no || selectedIdx + 1}번`;
        const curText = String(st.text || '').trim();
        const curBytes = calcNeisBytes(curText);
        const crossActivities = includeAllActivities
          ? collectStudentCrossActivities(st, { excludeDatasetKey: targetDsKey, maxPerItem: 380 })
          : [];
        const dataLines = [
          '',
          `[학생 참고 자료 — ${idTitle} / 성명: ${st.name || '미입력'} (※ 성명은 본문에 기재 금지)]`,
        ];
        if (!isEditTask || (st.keywords || '').trim()) {
          dataLines.push(`- 현재 영역 관찰 키워드·활동 메모: ${(st.keywords || '').trim() || '(미입력)'}`);
        }
        if (issueHint) {
          dataLines.push(`- 자동 점검에서 탐지된 의심 항목: ${issueHint}`);
        }
        if (includeExisting && curText) {
          dataLines.push(`- 기존 작성 본문 (현재 ${curBytes.toLocaleString('ko-KR')} / ${maxB.toLocaleString('ko-KR')} Byte):\n  ${curText}`);
        }
        if (crossActivities.length > 0) {
          dataLines.push('', '[학생의 타 영역 연계 활동 기록 (진로희망·자율자치·동아리·세특·행특·누가 — 유기적으로 버무려 반영, 문장 직복붙 금지)]');
          crossActivities.forEach((act) => {
            dataLines.push(`- ${act.label}: ${act.content}`);
          });
        }
        dataLines.push(
          '',
          '[출력 형식]',
          '- 인사말, 설명, 번호, 학생 이름, 글자수 표기 없이 바로 나이스에 붙여넣을 수 있는 최종 생기부 본문 한 문단만 출력해 주세요.',
        );
        return [...commonRules, ...dataLines].join('\n');
      }

      // 일괄 모드
      const indices = getPromptBatchTargetIndices();
      if (indices.length === 0) return '명렬에 학생이 없습니다. 먼저 [📥 나이스 명렬] 또는 [📋 엑셀 복붙]으로 학생을 불러와 주세요.';
      const useGradeClassTag = hasGradeClassInfo(indices.map((i) => rows[i]));
      const tagFormatHint = useGradeClassTag ? '[학년-반-번호|성명]' : '[번호|성명]';
      const batchPerItemLimit = indices.length >= 20 ? 130 : (indices.length >= 10 ? 180 : 240);
      const lines = [
        ...commonRules,
        '',
        '[개별화 원칙]',
        '- 학생마다 문장 구조, 첫 문장 시작 패턴, 핵심 어휘가 중복되지 않도록 각 학생의 관찰 자료와 타 영역 활동(진로희망·자율·동아리·세특 등)에 맞춰 개성 있게 작성.',
        '',
        '[출력 형식 — 아래 구분 태그를 반드시 정확히 지켜 주세요 (자동 매칭 반영용)]',
        tagFormatHint,
        '해당 학생의 생기부 본문 (줄바꿈 없는 한 문단)',
        '',
        '※ 위 형식 외에 인사말·요약·글자수 표기·코드블록(```)은 출력하지 마세요.',
        '',
        `[학생별 자료 — 총 ${indices.length}명]`,
      ];
      const batchIssueMap = promptAuditTarget && promptAuditTarget.modeId
        ? getAuditIssueMapForMode(promptAuditTarget.modeId)
        : new Map();
      indices.forEach((idx) => {
        const st = rows[idx];
        const noStr = formatStudentNo(st) || String(st.no || idx + 1).trim();
        const nmStr = String(st.name || `학생${noStr}`).trim();
        const kw = (st.keywords || '').trim();
        const curText = (st.text || '').trim();
        const auditIt = batchIssueMap.get(idx);
        const issueHint = auditIt && Array.isArray(auditIt.issues) && auditIt.issues.length > 0
          ? auditIt.issues.map((x) => `${x.category}${x.match ? `(${x.match})` : ''}`).join(', ')
          : '';
        const crossActivities = includeAllActivities
          ? collectStudentCrossActivities(st, { excludeDatasetKey: targetDsKey, maxPerItem: batchPerItemLimit })
          : [];
        lines.push(`\n[${noStr}|${nmStr}]`);
        if (kw) lines.push(`- 현재 영역 관찰 키워드: ${kw}`);
        if (issueHint) lines.push(`- 자동 점검 탐지 항목: ${issueHint}`);
        if (includeExisting && curText) {
          lines.push(`- 기존 본문(${calcNeisBytes(curText)}B): ${curText}`);
        }
        if (crossActivities.length > 0) {
          crossActivities.forEach((act) => {
            lines.push(`- [연계·${act.label}] ${act.content}`);
          });
        }
        if (!kw && !(includeExisting && curText) && crossActivities.length === 0) {
          lines.push('- 관찰 키워드: (미입력 — 교과/학급 기본 성실 참여 중심으로 자연스럽게 작성)');
        }
      });
      return lines.join('\n');
    };

    const cleanSingleAiResult = (rawText) => {
      let s = String(rawText || '').replace(/\r\n/g, '\n').trim();
      s = s.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
      // JSON 형태({"text":"..."})로 붙여넣었을 때도 자동 추출
      if (s.startsWith('{') && s.endsWith('}')) {
        try {
          const obj = JSON.parse(s);
          if (obj && typeof obj.text === 'string' && obj.text.trim()) s = obj.text.trim();
        } catch {}
      }
      // 혹시 첫 줄에 [1-3-4|김규리] / [1|김민준] / 1학년 3반 4번 김규리: / 1번 김민준: 같은 헤더가 섞여 있으면 제거
      s = s.replace(/^\*{0,2}\[\s*(?:\d+\s*학년\s*\d+\s*반\s*\d+\s*번?|\d+\s*[-/.·]\s*\d+\s*[-/.·]\s*\d+|\d+)\s*[|·\-:/\s]+\s*[가-힣]{2,5}\s*\]\*{0,2}\s*\n?/, '');
      s = s.replace(/^(?:#{1,4}\s*)?\*{0,2}(?:\d+\s*학년\s*\d+\s*반\s*\d+\s*번?|\d+\s*[-/.·]\s*\d+\s*[-/.·]\s*\d+|\d+\s*(?:번|[.)]))\s*[가-힣]{2,5}\*{0,2}\s*[:：\-]?\s*\n?/, '');
      // 괄호로 붙은 (485자 / 1,420B) 꼬리표 제거
      s = s.replace(/\s*\(\s*(?:약\s*)?\d+\s*자(?:\s*[,/|·]\s*\d[\d,]*\s*(?:B|Byte|바이트))?\s*\)\s*$/i, '');
      return s.trim();
    };

    const parseExternalAiBatchOutput = (rawText, rosterRows) => {
      const cleaned = String(rawText || '')
        .replace(/\r\n/g, '\n')
        .replace(/^```[a-zA-Z]*\n?/gm, '')
        .replace(/\n?```$/gm, '')
        .trim();
      if (!cleaned) return [];

      const byFullIdName = new Map();
      const byFullId = new Map();
      const byNoName = new Map();
      const byNameCount = new Map();
      const byName = new Map();
      const byNoCount = new Map();
      const byNo = new Map();
      const parsedRoster = rosterRows.map((r) => ({
        ...parseStudentIdParts(r.no, r.grade, r.classNo),
        name: String(r.name || '').trim(),
      }));
      parsedRoster.forEach((p, idx) => {
        const fullId = (p.grade || p.classNo) ? `${p.grade}-${p.classNo}-${p.no}` : '';
        if (fullId && p.name) byFullIdName.set(`${fullId}|${p.name}`, idx);
        if (fullId && !byFullId.has(fullId)) byFullId.set(fullId, idx);
        if (p.no && p.name && !byNoName.has(`${p.no}|${p.name}`)) byNoName.set(`${p.no}|${p.name}`, idx);
        if (p.name) {
          byNameCount.set(p.name, (byNameCount.get(p.name) || 0) + 1);
          if (!byName.has(p.name)) byName.set(p.name, idx);
        }
        if (p.no) {
          byNoCount.set(p.no, (byNoCount.get(p.no) || 0) + 1);
          if (!byNo.has(p.no)) byNo.set(p.no, idx);
        }
      });

      const resolveRowIdx = (noRaw, nameRaw, gradeRaw = '', classRaw = '') => {
        const p = parseStudentIdParts(noRaw, gradeRaw, classRaw);
        const nm = String(nameRaw || '').trim();
        const fullId = (p.grade || p.classNo) ? `${p.grade}-${p.classNo}-${p.no}` : '';
        if (fullId && nm && byFullIdName.has(`${fullId}|${nm}`)) return byFullIdName.get(`${fullId}|${nm}`);
        if (fullId && byFullId.has(fullId)) return byFullId.get(fullId);
        // 학년/반이 명시됐는데 명렬과 충돌하는 동명이인 오매칭 차단
        if (nm) {
          const candidates = [];
          parsedRoster.forEach((rp, idx) => {
            if (rp.name !== nm) return;
            if (p.grade && rp.grade && p.grade !== rp.grade) return;
            if (p.classNo && rp.classNo && p.classNo !== rp.classNo) return;
            candidates.push({ idx, rp });
          });
          if (candidates.length === 1) return candidates[0].idx;
          if (candidates.length > 1 && p.no) {
            const byN = candidates.find((c) => c.rp.no === p.no);
            if (byN) return byN.idx;
          }
        }
        if (p.no && nm && byNoName.has(`${p.no}|${nm}`)) return byNoName.get(`${p.no}|${nm}`);
        if (nm && byName.has(nm) && byNameCount.get(nm) === 1) return byName.get(nm);
        if (!p.grade && !p.classNo && p.no && byNo.has(p.no) && byNoCount.get(p.no) === 1) return byNo.get(p.no);
        return -1;
      };

      const sanitizeBody = (body) => String(body || '')
        .replace(/\s*\(\s*(?:약\s*)?\d+\s*자(?:\s*[,/|·]\s*\d[\d,]*\s*(?:B|Byte|바이트))?\s*\)\s*$/i, '')
        .replace(/^\s*[-–—:]+\s*/, '')
        .replace(/\n+/g, ' ')
        .replace(/ {2,}/g, ' ')
        .trim();

      // 1순위: JSON 배열 파싱 시도
      if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
        try {
          const arr = JSON.parse(cleaned);
          if (Array.isArray(arr)) {
            const out = [];
            arr.forEach((it) => {
              if (!it || typeof it !== 'object') return;
              const txt = sanitizeBody(it.text || it.content || it.body || it.내용 || '');
              const rowIdx = resolveRowIdx(it.no || it.번호 || it.학번, it.name || it.성명 || it.이름, it.grade || it.학년, it.classNo || it.반);
              if (rowIdx >= 0 && txt) out.push({ rowIdx, no: formatStudentNo(rosterRows[rowIdx]), name: rosterRows[rowIdx].name, text: txt });
            });
            if (out.length > 0) return out;
          }
        } catch {}
      }

      // 2순위: 라인 기반 헤더 파서 ([1-3-4|김규리], [1학년 3반 4번 김규리], [1|김민준], ### 1-3-4 김규리, 1\t3\t4\t김규리\t내용 등)
      const lines = cleaned.split('\n');
      const entries = [];
      let current = null;

      const flush = () => {
        if (!current) return;
        const txt = sanitizeBody(current.lines.join(' '));
        if (txt && current.rowIdx >= 0) {
          entries.push({
            rowIdx: current.rowIdx,
            no: formatStudentNo(rosterRows[current.rowIdx]),
            name: rosterRows[current.rowIdx].name,
            text: txt,
          });
        }
        current = null;
      };

      const idTokenPattern = '(?:\\d{1,2}\\s*학년\\s*[0-9가-힣A-Za-z]{1,4}\\s*반\\s*\\d{1,3}\\s*번?|[1-9]\\s*[-/.·]\\s*[0-9가-힣A-Za-z]{1,4}\\s*[-/.·]\\s*\\d{1,3}|\\d{1,5})';
      const reBracket = new RegExp(`^(?:#{1,4}\\s*)?(?:\\*{1,2})?\\[\\s*(${idTokenPattern})\\s*(?:번|[|·\\-:/.,\\s])+\\s*([가-힣]{2,5})\\s*\\](?:\\*{1,2})?\\s*[:：\\-]?\\s*(.*)$`);
      const reIdName = new RegExp(`^(?:#{1,4}\\s*)?(?:\\*{1,2})?(${idTokenPattern})\\s*(?:번|[.)]|\\s+)\\s*([가-힣]{2,5})(?:\\*{1,2})?\\s*(?:[:：\\-–—]\\s*(.*)|$)`);

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || /^[-=]{3,}$/.test(line)) continue;

        // 탭 구분 (학년\t반\t번호\t성명\t내용 OR 1-3-4\t성명\t내용 OR 번호\t성명\t내용)
        if (rawLine.includes('\t')) {
          const cols = rawLine.split('\t').map((c) => c.trim());
          if (cols.length >= 5) {
            const rIdx5 = resolveRowIdx(cols[2], cols[3], cols[0], cols[1]);
            const body5 = sanitizeBody(cols.slice(4).join(' '));
            if (rIdx5 >= 0 && body5) {
              flush();
              entries.push({ rowIdx: rIdx5, no: formatStudentNo(rosterRows[rIdx5]), name: rosterRows[rIdx5].name, text: body5 });
              continue;
            }
          }
          if (cols.length >= 3) {
            const rIdx = resolveRowIdx(cols[0], cols[1]);
            const body = sanitizeBody(cols.slice(2).join(' '));
            if (rIdx >= 0 && body) {
              flush();
              entries.push({ rowIdx: rIdx, no: formatStudentNo(rosterRows[rIdx]), name: rosterRows[rIdx].name, text: body });
              continue;
            }
          } else if (cols.length === 2) {
            const rIdx = resolveRowIdx('', cols[0]);
            const body = sanitizeBody(cols[1]);
            if (rIdx >= 0 && body) {
              flush();
              entries.push({ rowIdx: rIdx, no: formatStudentNo(rosterRows[rIdx]), name: rosterRows[rIdx].name, text: body });
              continue;
            }
          }
        }

        // 마크다운 표 (| 1 | 3 | 4 | 김규리 | 내용 | OR | 1-3-4 | 김규리 | 내용 | OR | 1 | 김민준 | 내용 |)
        if (line.startsWith('|') && line.endsWith('|')) {
          const cells = line.slice(1, -1).split('|').map((c) => c.trim());
          if (cells.length >= 5 && !/^[-:\s]+$/.test(cells[0])) {
            const rIdx5 = resolveRowIdx(cells[2], cells[3], cells[0], cells[1]);
            const body5 = sanitizeBody(cells.slice(4).join(' '));
            if (rIdx5 >= 0 && body5) {
              flush();
              entries.push({ rowIdx: rIdx5, no: formatStudentNo(rosterRows[rIdx5]), name: rosterRows[rIdx5].name, text: body5 });
              continue;
            }
          }
          if (cells.length >= 3 && !/^[-:\s]+$/.test(cells[0])) {
            const rIdx = resolveRowIdx(cells[0], cells[1]);
            const body = sanitizeBody(cells.slice(2).join(' '));
            if (rIdx >= 0 && body) {
              flush();
              entries.push({ rowIdx: rIdx, no: formatStudentNo(rosterRows[rIdx]), name: rosterRows[rIdx].name, text: body });
              continue;
            }
          }
        }

        // 헤더 패턴 1: [1-3-4|김규리] / [1학년 3반 4번 김규리] / [1|김민준] / **[1|김민준]**
        const mBracket = line.match(reBracket);
        if (mBracket) {
          const rIdx = resolveRowIdx(mBracket[1], mBracket[2]);
          if (rIdx >= 0) {
            flush();
            current = { rowIdx: rIdx, lines: mBracket[3] ? [mBracket[3]] : [] };
            continue;
          }
        }

        // 헤더 패턴 2: ### 1-3-4 김규리 / **1학년 3반 4번 김규리** / 1번 김민준: / 1. 김민준:
        const mNumName = line.match(reIdName);
        if (mNumName) {
          const rIdx = resolveRowIdx(mNumName[1], mNumName[2]);
          if (rIdx >= 0) {
            flush();
            current = { rowIdx: rIdx, lines: mNumName[3] ? [mNumName[3]] : [] };
            continue;
          }
        }

        // 헤더 패턴 3: [김민준] / **김민준**: / 김민준: (명렬에 실제 있는 이름일 때만!)
        const mNameOnly = line.match(/^(?:#{1,4}\s*)?(?:\*{1,2}|\[)?([가-힣]{2,5})(?:\*{1,2}|\])?\s*[:：]\s*(.*)$/);
        if (mNameOnly) {
          const rIdx = resolveRowIdx('', mNameOnly[1]);
          if (rIdx >= 0) {
            flush();
            current = { rowIdx: rIdx, lines: mNameOnly[2] ? [mNameOnly[2]] : [] };
            continue;
          }
        }

        if (current) {
          current.lines.push(line);
        }
      }
      flush();

      // 중복 rowIdx가 있으면 마지막 항목 유지
      const dedup = new Map();
      entries.forEach((e) => dedup.set(e.rowIdx, e));
      return Array.from(dedup.values()).sort((a, b) => a.rowIdx - b.rowIdx);
    };

    // ==================== 우측 도킹 웹 AI 패널 (Gemini · ChatGPT · Claude 임베디드) ====================
    let promptDock = null;

    const getPromptScopeText = () => {
      if (promptAuditTarget && promptStudioMode === 'single') {
        return `점검 교정: [${promptAuditTarget.modeName}] ${formatStudentLabel(promptAuditTarget)}`;
      }
      if (promptAuditTarget && promptStudioMode === 'batch') {
        const targets = getPromptBatchTargetIndices();
        return `점검 일괄: [${promptAuditTarget.modeName}] ${targets.length}명`;
      }
      if (promptStudioMode === 'single') {
        const st = getRows()[selectedIdx];
        return st ? `대상: ${formatStudentLabel(st)} (1명)` : '대상: 선택된 학생 없음';
      }
      const targets = getPromptBatchTargetIndices();
      return checkedSet.size > 0 ? `대상: 체크된 ${targets.length}명 (일괄)` : `대상: 전체 ${targets.length}명 (일괄)`;
    };

    const getPromptResultInfo = (raw) => {
      const maxB = getPromptTargetMaxBytes();
      if (promptStudioMode === 'single') {
        const cleanTxt = cleanSingleAiResult(raw);
        const bytes = calcNeisBytes(cleanTxt);
        if (bytes > maxB) {
          return { level: 'err', text: `${bytes.toLocaleString('ko-KR')} / ${maxB.toLocaleString('ko-KR')}B (+${bytes - maxB}B 초과)` };
        }
        return { level: 'ok', text: `적용 가능 · ${bytes.toLocaleString('ko-KR')} / ${maxB.toLocaleString('ko-KR')}B` };
      }
      const matched = parseExternalAiBatchOutput(raw, getPromptTargetRows());
      const targetCnt = getPromptBatchTargetIndices().length;
      if (matched.length === 0) {
        return { level: 'warn', text: '매칭 0명 ([학년-반-번호|성명] 또는 [번호|성명] 확인)' };
      }
      const overCnt = matched.filter((m) => calcNeisBytes(m.text) > maxB).length;
      return overCnt > 0
        ? { level: 'warn', text: `${matched.length}/${targetCnt}명 매칭 (바이트 초과 ${overCnt}명)` }
        : { level: 'ok', text: `✅ ${matched.length}/${targetCnt}명 자동 매칭됨` };
    };

    const applyPromptResult = (raw) => {
      if (promptAuditTarget && promptStudioMode === 'single') {
        const arr = (persisted.datasets && persisted.datasets[promptAuditTarget.modeId]) || [];
        const st = arr[promptAuditTarget.rowIdx];
        const cleanTxt = cleanSingleAiResult(raw);
        if (!st || !cleanTxt) {
          showToast('적용할 교정 문구가 비어 있습니다.', 'warn');
          return false;
        }
        st.text = cleanTxt;
        $('adEditText').value = cleanTxt;
        scheduleSave(promptAuditTarget.modeId);
        runFullAudit({ preserveKey: true }).catch(() => {});
        showToast(`'${st.name || '학생'}' 본문에 외부 AI 교정 결과를 적용했습니다!`, 'success');
        return true;
      }
      const rows = getPromptTargetRows();
      if (promptStudioMode === 'single') {
        const st = rows[selectedIdx];
        if (!st) return false;
        const cleanTxt = cleanSingleAiResult(raw);
        if (!cleanTxt) {
          showToast('적용할 문구가 비어 있습니다.', 'warn');
          return false;
        }
        st.text = cleanTxt;
        scheduleSave();
        renderRosterTable();
        renderDetailPanel();
        showToast(`'${st.name || '학생'}' 본문에 외부 AI 생성 문구를 적용했습니다!`, 'success');
        return true;
      }
      const matched = parseExternalAiBatchOutput(raw, rows);
      if (matched.length === 0) {
        showToast('매칭된 학생이 없습니다. [학년-반-번호|성명] 또는 [번호|성명] 형식인지 확인해 주세요.', 'warn');
        return false;
      }
      let applied = 0;
      let skipped = 0;
      matched.forEach((m) => {
        const st = rows[m.rowIdx];
        if (!st) return;
        if (!promptAuditTarget && pmState.onlyEmpty && (st.text || '').trim()) {
          skipped++;
          return;
        }
        st.text = m.text;
        applied++;
      });
      if (promptAuditTarget && promptAuditTarget.modeId) {
        const curSel = getSelectedAuditItem();
        if (curSel && curSel.modeId === promptAuditTarget.modeId && rows[curSel.rowIdx]) {
          $('adEditText').value = rows[curSel.rowIdx].text || '';
        }
        scheduleSave(promptAuditTarget.modeId);
        runFullAudit({ preserveKey: true }).catch(() => {});
        showToast(`✅ [${promptAuditTarget.modeName}] ${applied}명의 학생 본문에 일괄 교정 결과를 적용했습니다!`, 'success');
        return true;
      }
      scheduleSave();
      renderRosterTable();
      renderDetailPanel();
      showToast(
        skipped > 0
          ? `${applied}명 일괄 적용 완료! (기존 본문 보호 ${skipped}명 건너뜀)`
          : `✅ ${applied}명의 학생 본문에 외부 AI 생성 문구를 일괄 적용했습니다!`,
        'success',
      );
      return true;
    };

    const renderPromptControls = (container, refreshDock) => {
      const draw = () => {
        const isAudit = Boolean(promptAuditTarget);
        const targetRows = getPromptTargetRows();
        const flaggedAuditCount = isAudit
          ? Array.from(getAuditIssueMapForMode(promptAuditTarget.modeId).values())
            .filter((it) => (it.errorCount || 0) > 0 || (it.warnCount || 0) > 0).length
          : 0;
        const modeBtns = [['single', '👤 개인'], ['batch', '👥 일괄']].map(([id, label]) => (
          `<button type="button" data-pmode="${id}" class="${promptStudioMode === id ? 'active' : ''}"${id === 'batch' && targetRows.length === 0 ? ' disabled' : ''}>${label}</button>`
        )).join('');
        const taskBtns = [['generate', '✨ 새로 작성'], ['trim', '✂ 바이트 축약'], ['polish', '🛡 금지어 순화'], ['proofread', '🔍 정밀 교정']].map(([id, label]) => (
          `<button type="button" data-ptask="${id}" class="${promptStudioTask === id ? 'active' : ''}">${label}</button>`
        )).join('');
        const targetDsKey = getPromptTargetDatasetKey();
        const crossCount = (() => {
          if (promptStudioMode === 'single') {
            const st = isAudit
              ? (targetRows[promptAuditTarget.rowIdx] || promptAuditTarget)
              : targetRows[selectedIdx];
            return collectStudentCrossActivities(st, { excludeDatasetKey: targetDsKey, maxPerItem: 100 }).length;
          }
          let linkedStudents = 0;
          getPromptBatchTargetIndices().forEach((idx) => {
            if (collectStudentCrossActivities(targetRows[idx], { excludeDatasetKey: targetDsKey, maxPerItem: 80 }).length > 0) {
              linkedStudents++;
            }
          });
          return linkedStudents;
        })();
        const crossLabelSuffix = crossCount > 0
          ? (promptStudioMode === 'single' ? ` (${crossCount}개 영역 연동됨)` : ` (${crossCount}명 연동됨)`)
          : '';
        container.innerHTML = `
          <div class="gai-ctrl-row">
            <div class="gai-seg" id="gaiSegMode">${modeBtns}</div>
            <div class="gai-seg" id="gaiSegTask">${taskBtns}</div>
          </div>
          <div class="gai-ctrl-row">
            <span class="gai-pill" id="gaiScopePill">${escHtml(getPromptScopeText())}</span>
            <label title="학생의 진로희망·자율자치·동아리·세특·행특·누가기록을 자동으로 모아 유기적으로 버무려 프롬프트를 생성합니다"><input type="checkbox" id="gaiChkAllActivities"${pmState.includeAllActivities ? ' checked' : ''} /> 🔗 전 영역 활동 통합 반영${escHtml(crossLabelSuffix)}</label>
            <label><input type="checkbox" id="gaiChkExisting"${pmState.includeExisting ? ' checked' : ''} /> 기존 본문 참고</label>
            <label id="gaiChkOnlyEmptyWrap" style="${promptStudioMode === 'batch' && !isAudit ? '' : 'display:none;'}"><input type="checkbox" id="gaiChkOnlyEmpty"${pmState.onlyEmpty ? ' checked' : ''} /> 빈 칸인 학생만 채우기</label>
            <label id="gaiChkOnlyAuditIssuesWrap" style="${promptStudioMode === 'batch' && isAudit && flaggedAuditCount > 0 ? '' : 'display:none;'}"><input type="checkbox" id="gaiChkOnlyAuditIssues"${pmState.onlyAuditIssues ? ' checked' : ''} /> 지적 항목 학생만 (${flaggedAuditCount}명)</label>
          </div>`;
        container.querySelectorAll('[data-pmode]').forEach((b) => b.addEventListener('click', () => {
          promptStudioMode = b.dataset.pmode === 'batch' ? 'batch' : 'single';
          draw();
          refreshDock();
        }));
        container.querySelectorAll('[data-ptask]').forEach((b) => b.addEventListener('click', () => {
          promptStudioTask = b.dataset.ptask || 'generate';
          if (promptStudioTask !== 'generate') pmState.includeExisting = true;
          draw();
          refreshDock();
        }));
        container.querySelector('#gaiChkAllActivities').addEventListener('change', (ev) => {
          pmState.includeAllActivities = ev.target.checked;
          draw();
          refreshDock();
        });
        container.querySelector('#gaiChkExisting').addEventListener('change', (ev) => {
          pmState.includeExisting = ev.target.checked;
          refreshDock();
        });
        container.querySelector('#gaiChkOnlyEmpty').addEventListener('change', (ev) => {
          pmState.onlyEmpty = ev.target.checked;
        });
        const chkAuditOnly = container.querySelector('#gaiChkOnlyAuditIssues');
        if (chkAuditOnly) {
          chkAuditOnly.addEventListener('change', (ev) => {
            pmState.onlyAuditIssues = ev.target.checked;
            draw();
            refreshDock();
          });
        }
      };
      draw();
      return draw;
    };

    const openPromptStudio = (mode = 'single', task = 'generate', { auditItem = null } = {}) => {
      promptAuditTarget = auditItem || null;
      if (!promptAuditTarget) {
        const rows = getRows();
        if (rows.length === 0) {
          showToast('먼저 [📥 나이스 명렬] 또는 [📋 엑셀 복붙]으로 학생을 추가해 주세요.', 'warn');
          return;
        }
        if ((task === 'trim' || task === 'polish' || task === 'proofread') && mode === 'single') {
          const st = rows[selectedIdx];
          if (!st || !(st.text || '').trim()) {
            showToast('다듬을 나이스 입력 본문이 비어 있습니다.', 'warn');
            return;
          }
        }
      }
      if (!window.GyomuExternalAi) {
        showToast('외부 AI 패널을 불러오지 못했습니다.', 'warn');
        return;
      }
      promptStudioMode = mode === 'batch' ? 'batch' : 'single';
      promptStudioTask = task || 'generate';
      pmState.includeExisting = promptStudioTask !== 'generate';
      pmState.onlyEmpty = false;
      pmState.onlyAuditIssues = Boolean(promptAuditTarget && promptStudioTask !== 'generate');

      let redrawControls = () => {};
      promptDock = window.GyomuExternalAi.openDock({
        title: '외부 AI 프롬프트 스튜디오 — 나이스 생기부',
        api,
        showToast,
        instructionPlaceholder: '예: 탐구 과정의 구체적 변화와 협업 역량을 강조하고, 진로 연계성이 드러나게 작성해 주세요.',
        applyLabel: '✅ 본문에 적용',
        promptBuilder: (instr) => buildExternalAiPrompt(instr),
        onResultChange: getPromptResultInfo,
        onApply: applyPromptResult,
        onRefreshClick: () => redrawControls(),
        renderControls: (container, { refresh }) => {
          redrawControls = renderPromptControls(container, refresh);
        },
      });
    };

    $('btnPromptBatch').addEventListener('click', () => openPromptStudio('batch', 'generate'));
    if ($('btnOpenPromptRail')) {
      $('btnOpenPromptRail').addEventListener('click', () => {
        if (activeMode === 'audit') {
          const item = getSelectedAuditItem();
          if (item && item.text && item.text.trim()) {
            openPromptStudio('single', 'proofread', { auditItem: item });
          } else {
            showToast('교정할 학생 항목을 먼저 선택해 주세요.', 'warn');
          }
        } else {
          const rows = getRows();
          openPromptStudio(rows.length > 1 ? 'batch' : 'single', 'generate');
        }
      });
    }

    $('btnAiTrimOne').addEventListener('click', () => {
      openPromptStudio('single', 'trim');
    });

    $('btnAiPolishOne').addEventListener('click', () => {
      openPromptStudio('single', 'polish');
    });

    $('btnCopyOneText').addEventListener('click', async () => {
      const st = getRows()[selectedIdx];
      if (!st || !st.text) return;
      await api.copyText(st.text);
      showToast(`'${st.name || '학생'}' 본문을 클립보드에 복사했습니다!`, 'success');
    });

    // 전체/선택 학생 키워드 기반 오프라인 일괄 초안 생성
    $('btnBatchAiGen').addEventListener('click', () => {
      const rows = getRows();
      const indices = checkedSet.size > 0
        ? Array.from(checkedSet)
        : rows.map((_, i) => i).filter((i) => (rows[i].keywords || '').trim() && !(rows[i].text || '').trim());

      if (indices.length === 0) {
        showToast('키워드가 입력된 미작성 학생이 없습니다. 고품질 AI 작성은 [✨ AI 프롬프트]를 이용해 주세요!', 'warn');
        return;
      }

      let done = 0;
      for (const idx of indices) {
        const draft = buildOfflineDraft(rows[idx]);
        if (draft) {
          rows[idx].text = draft;
          done++;
        }
      }
      if (done > 0) {
        scheduleSave();
        renderRosterTable();
        renderDetailPanel();
        showToast(`⚡ ${done}명의 오프라인 초안을 생성했습니다! (더 자연스러운 문장은 [✨ AI 프롬프트] 이용)`, 'success');
      }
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
            grade: String(s.grade || ''),
            classNo: String(s.classNo || ''),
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

    $('btnAdAiProofread').addEventListener('click', () => {
      const item = getSelectedAuditItem();
      if (!item || !item.text.trim()) {
        showToast('교정할 학생 본문이 비어 있습니다.', 'warn');
        return;
      }
      openPromptStudio('single', 'proofread', { auditItem: item });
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
        const res = await api.runBatch({
          mode: activeMode,
          subArea: persisted.creativeSubArea || 'auto',
          subject: persisted.subjectName || '',
          groupSelection: getActiveGroupSelection(),
          students: targetList,
          activityDate: null,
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
        `🚀 나이스 입력 중: ${formatStudentLabel(info.student)} (${info.current}/${info.total} · 성공 ${info.filled} / 건너뜀 ${info.skipped})`,
        pct,
      );
    });

    // 공통 모달 닫기
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden'));
    });

    // 업무포털 로그인 열기 & 로그인/2차인증 즉시 연장
    if ($('btnNeisOpenPortal')) {
      $('btnNeisOpenPortal').addEventListener('click', async () => {
        if (typeof api.openPortalLogin === 'function') {
          await api.openPortalLogin();
        }
      });
    }
    if ($('btnNeisExtendNow')) {
      $('btnNeisExtendNow').addEventListener('click', async () => {
        if (typeof api.extendSessionNow === 'function') {
          await api.extendSessionNow();
          await refreshNeisSessionBar();
        }
      });
    }
  }

  function formatRemainMin(sec) {
    if (typeof sec !== 'number' || Number.isNaN(sec) || sec < 0) return '';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return m > 0 ? `${m}분` : `${s}초`;
  }

  async function refreshNeisSessionBar() {
    const bar = $('neisSessionBar');
    const txt = $('neisSessionText');
    const btnPortal = $('btnNeisOpenPortal');
    const btnExt = $('btnNeisExtendNow');
    if (!bar || !txt || typeof api.getSessionStatus !== 'function') return;
    try {
      const st = await api.getSessionStatus();
      if (!st || !st.ok) return;
      const kaTag = st.keepAliveEnabled ? '자동연장 ON' : '자동연장 OFF';
      const timeParts = [];
      const loginStr = formatRemainMin(st.remainingSeconds);
      const auth2Str = formatRemainMin(st.secondAuthSeconds);
      if (loginStr) timeParts.push(`로그인 ${loginStr}`);
      if (auth2Str) timeParts.push(`2차인증 ${auth2Str}`);
      const timeSuffix = timeParts.length > 0 ? ` (${timeParts.join(' · ')})` : '';

      if (st.neisReady) {
        bar.className = 'neis-session-bar ok';
        txt.textContent = `🟢 나이스 로그인됨 · ${kaTag}${timeSuffix}`;
        if (btnPortal) btnPortal.classList.add('hidden');
        if (btnExt) btnExt.classList.remove('hidden');
      } else if (st.portalReady || st.neisOpen) {
        bar.className = 'neis-session-bar ready';
        txt.textContent = st.portalReady
          ? `🟡 업무포털 로그인됨 · ${kaTag}${timeSuffix} (명렬·입력 시 나이스 자동 연결)`
          : `🟡 나이스 로그인 화면 열림 · 로그인 완료 후 이용하세요`;
        if (btnPortal) btnPortal.classList.toggle('hidden', Boolean(st.portalReady));
        if (btnExt) btnExt.classList.toggle('hidden', !st.portalReady);
      } else {
        bar.className = 'neis-session-bar warn';
        txt.textContent = '🔴 업무포털 로그인 필요 — 나이스 명렬·자동입력은 로그인 후 작동합니다';
        if (btnPortal) btnPortal.classList.remove('hidden');
        if (btnExt) btnExt.classList.add('hidden');
      }
    } catch {
      // ignore
    }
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
    refreshNeisSessionBar();
    setInterval(refreshNeisSessionBar, 10000);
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
