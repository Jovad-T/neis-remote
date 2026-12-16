/**
 * 나이스자동입력기 기본 영역 정의, 4세대 나이스 3-Byte 계산기,
 * 교육부 학교생활기록부 기재요령 금지어·어미 검사기, 오프라인 초안 도우미
 */

const NEIS_MODES = [
  {
    id: 'setuk',
    name: '과목별 세특',
    shortName: '세특',
    icon: '📚',
    maxBytes: 1500,
    desc: '교과 세부능력 및 특기사항 (1,500 Byte · 한글 약 500자)',
    menuPath: ['교과담임', '성적', '과목별세부능력및특기사항'],
    menuKeywords: ['과목별세부능력및특기사항', '세부능력및특기사항', '과목별세특'],
    columnHints: ['세부능력', '특기사항', '세특', '내용'],
  },
  {
    id: 'behavior',
    name: '행동특성 · 종합의견',
    shortName: '행특',
    icon: '💡',
    maxBytes: 900,
    desc: '행동특성 및 종합의견 (900 Byte · 한글 약 300자 · 2022 개정 교육과정)',
    menuPath: ['학급담임', '학생생활', '행동특성및종합의견'],
    menuKeywords: ['행동특성및종합의견', '행동특성 및 종합의견', '행동특성'],
    columnHints: ['행동특성', '종합의견', '특기사항', '내용'],
  },
  {
    id: 'creative',
    name: '창의적 체험활동',
    shortName: '창체',
    icon: '🎯',
    maxBytes: 1500,
    desc: '자율(1500B) · 동아리(1500B) · 진로(2100B) 특기사항',
    menuPath: ['학급담임', '학생생활', '창의적체험활동'],
    menuKeywords: ['창의적체험활동', '창의적 체험활동', '자율활동', '진로활동'],
    columnHints: ['특기사항', '활동내용', '내용'],
    subAreas: [
      { id: 'auto', name: '자율·자치활동', maxBytes: 1500 },
      { id: 'club', name: '동아리활동', maxBytes: 1500 },
      { id: 'career', name: '진로활동', maxBytes: 2100 },
    ],
  },
  {
    id: 'creativeNuga',
    name: '창체 누가기록',
    shortName: '창체누가',
    icon: '📋',
    maxBytes: 1500,
    isNuga: true,
    desc: '창의적 체험활동 일자별 누가기록 (자율·동아리·진로 별도 자동입력)',
    menuPath: ['학급담임', '학생생활', '창의적체험활동', '누가기록'],
    menuKeywords: ['창의적체험활동누가기록', '누가기록관리', '창의적체험활동', '누가기록'],
    columnHints: ['누가기록', '누가', '활동내용', '기록내용'],
    subAreas: [
      { id: 'auto', name: '자율·자치 누가기록', maxBytes: 1500 },
      { id: 'club', name: '동아리 누가기록', maxBytes: 1500 },
      { id: 'career', name: '진로 누가기록', maxBytes: 1500 },
    ],
  },
  {
    id: 'behaviorNuga',
    name: '행동특성 누가기록',
    shortName: '행동누가',
    icon: '📝',
    maxBytes: 900,
    isNuga: true,
    desc: '행동특성 및 종합의견 일자별 관찰 누가기록 (별도 자동입력 · 900B)',
    menuPath: ['학급담임', '학생생활', '행동특성및종합의견'],
    menuKeywords: ['행동특성누가기록', '행동특성및종합의견', '누가기록'],
    columnHints: ['누가기록', '누가', '관찰내용', '행동특성누가', '기록내용'],
  },
  {
    id: 'attendance',
    name: '출결 특기사항',
    shortName: '출결특기',
    icon: '📅',
    maxBytes: 1500,
    desc: '학급별 출결 특기사항 (개근, 장기결석 사유 등 일괄 입력)',
    menuPath: ['학급담임', '출결관리', '출결관리'],
    menuKeywords: ['출결관리', '출결특기사항', '학급별출결관리'],
    columnHints: ['특기사항', '출결특기사항', '비고'],
  },
];

const QUICK_COMMON_PHRASES = {
  setuk: [
    '수업 시간에 높은 집중력을 보이며 교과 핵심 개념을 정확히 이해하고 탐구 활동에 성실히 참여함.',
    '모둠 토론 및 발표 활동에서 친구들의 의견을 경청하고 논리적으로 자신의 생각을 정리하여 발표함.',
    '교과 관련 심화 자료를 스스로 탐색하여 보고서로 작성하는 등 자기주도적 학습 역량이 돋보임.',
  ],
  behavior: [
    '평소 온화하고 배려심이 깊은 성품으로 교우 관계가 원만하며 학급 일에 솔선수범하는 태도를 보임.',
    '맡은 역할에 끝까지 책임감을 가지고 성실히 임하며, 공동체의 규칙을 잘 준수하는 모범적인 학생임.',
    '어려운 과제에도 포기하지 않고 끈기 있게 도전하는 태도가 인상적이며 앞으로의 성장이 기대됨.',
  ],
  creative: [
    '학급 자치활동에 적극 참여하여 공동의 문제를 합리적으로 해결하려는 민주시민 의식을 함양함.',
    '동아리 활동 중 팀원들과 긴밀히 협업하며 탐구 주제를 심화하고 결과물을 완성도 높게 공유함.',
    '진로 탐색 특강 및 체험 활동에 주도적으로 참여하며 자신의 흥미와 적성에 맞는 진로 계획을 구체화함.',
  ],
  creativeNuga: [
    '학급 자치활동 및 교내 행사에 적극 참여하여 역할을 성실히 수행하고 친구들과 협력함.',
    '동아리·진로 체험 활동에서 스스로 주제를 탐색하고 활동 결과를 정리하여 발표함.',
  ],
  behaviorNuga: [
    '수업 및 학급 활동에 성실히 참여하고 친구들과 협력하여 맡은 과제를 충실히 완수함.',
    '교실 정리 및 환경 미화 활동에 자발적으로 참여하여 쾌적한 학급 분위기 조성에 기여함.',
  ],
  attendance: [
    '개근',
    '1년 개근',
    '성실한 출결 태도로 학기 중 지각·결석 없이 꾸준히 등교함.',
  ],
};

// ==================== 학년 · 반 · 번호 파싱 및 포맷 공용 유틸 ====================
function normalizeGradeToken(raw) {
  const s = String(raw ?? '').trim().replace(/학년$/g, '').trim();
  if (!s) return '';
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
  if (!s) return '';
  const m = s.match(/^0*(\d{1,3})$/);
  return m ? String(parseInt(m[1], 10)) : s.replace(/[^0-9]/g, '');
}

/**
 * 학년·반·번호를 개별 필드 또는 결합 문자열('1-3-4', '1학년 3반 4번', '10304', '1304', '3반 4번')에서 파싱
 */
function parseStudentIdParts(rawNo = '', rawGrade = '', rawClassNo = '') {
  let grade = normalizeGradeToken(rawGrade);
  let classNo = normalizeClassToken(rawClassNo);
  const noStr = String(rawNo ?? '').trim();

  // rawClassNo에 '1-3' 또는 '1학년 3반'처럼 학년+반이 같이 들어온 경우 분리
  if (!grade && rawClassNo) {
    const gcStr = String(rawClassNo).trim();
    const mGcKo = gcStr.match(/^(\d{1,2})\s*학년\s*([0-9가-힣A-Za-z]{1,4})\s*반?$/);
    const mGcDash = gcStr.match(/^([1-9])\s*[-/.·]\s*(\d{1,2})$/);
    if (mGcKo) {
      grade = normalizeGradeToken(mGcKo[1]);
      classNo = normalizeClassToken(mGcKo[2]);
    } else if (mGcDash) {
      grade = normalizeGradeToken(mGcDash[1]);
      classNo = normalizeClassToken(mGcDash[2]);
    }
  }

  let no = '';
  if (noStr) {
    // 1) '1학년 3반 4번' / '1학년3반4'
    const mKo = noStr.match(/^(\d{1,2})\s*학년\s*([0-9가-힣A-Za-z]{1,4})\s*반\s*(\d{1,3})\s*번?$/);
    // 2) '1-3-4' / '1/3/4' / '1.3.4' / '1-03-04' / '1-3 4번'
    const mDash = noStr.match(/^([1-9])\s*[-/.·]\s*([0-9가-힣A-Za-z]{1,4})\s*[-/.·\s]\s*(\d{1,3})\s*번?$/);
    // 3) '3반 4번' (반+번호)
    const mClsNo = noStr.match(/^([0-9가-힣A-Za-z]{1,4})\s*반\s*(\d{1,3})\s*번?$/);
    // 4) 5자리 학번 (예: 10304 -> 1-3-4, 21115 -> 2-11-15)
    const m5 = (!grade && !classNo) ? noStr.match(/^([1-6])(\d{2})(\d{2})$/) : null;
    // 5) 4자리 학번 (예: 1304 -> 1-3-4, 연도 2026 등은 2번째 자리가 0이므로 제외)
    const m4 = (!grade && !classNo) ? noStr.match(/^([1-6])([1-9])(\d{2})$/) : null;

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
      no = normalizeNoToken(noStr);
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

function formatStudentLabel(st) {
  if (!st) return '';
  const { grade, classNo, no } = parseStudentIdParts(st.no, st.grade, st.classNo);
  const name = String(st.name || '').trim() || '이름없음';
  if (grade && classNo) return `${grade}-${classNo}-${no || '?'} ${name}`;
  if (classNo) return `${classNo}반 ${no ? `${no}번 ` : ''}${name}`;
  return `${no ? `${no}번 ` : ''}${name}`;
}

function compareStudentId(a, b) {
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
  const pa = parseStudentIdParts(a && a.no, a && a.grade, a && a.classNo);
  const pb = parseStudentIdParts(b && b.no, b && b.grade, b && b.classNo);
  const gDiff = cmpPart(pa.grade, pb.grade);
  if (gDiff !== 0) return gDiff;
  const cDiff = cmpPart(pa.classNo, pb.classNo);
  if (cDiff !== 0) return cDiff;
  return cmpPart(pa.no, pb.no);
}

// ==================== 4세대 나이스 정확한 3-Byte 계산기 ====================
// 한글/한자/전각(코드 > 0x7F): 3 Byte, 영문/숫자/공백/반각기호: 1 Byte, 줄바꿈(\n): 2 Byte
function calcNeisBytes(text) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 10) {
      bytes += 2; // NEIS 줄바꿈 2바이트
    } else if (code <= 0x7f) {
      bytes += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

// ==================== 교육부 학교생활기록부 기재요령 금지어·어미 검사기 ====================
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
    category: '교외수상·대회·논문·특허',
    severity: 'error',
    pattern: /(?:교외\s*(?:수상|대회|입상)|올림피아드|학술지\s*게재|논문\s*(?:발표|투고|게재|등재)|특허\s*(?:출원|등록)|도서\s*출간|모의고사\s*(?:등급|백분위|성적)|수능\s*(?:등급|점수)|KMO|KPhO|KChO)/gi,
    tip: '교외 대회·수상, 논문·특허, 모의고사 성적은 생기부 기재 금지입니다.',
  },
  {
    category: '기관·상호·브랜드명',
    severity: 'warn',
    pattern: /(?:삼성전자|현대자동차|LG전자|SK하이닉스|네이버|카카오|구글|애플|유튜브|인스타그램|페이스북|틱톡|넷플릭스|EBS|메가스터디|대성마이맥|이투스|청담어학원|정상어학원)/gi,
    tip: '특정 기업·사설 기관·상호명은 일반 명칭(예: 동영상 플랫폼, 온라인 강의, IT 기업)으로 바꿔 주세요.',
  },
  {
    category: '부모·가족 사회경제적 지위',
    severity: 'error',
    pattern: /(?:아버지(?:가|는|의)?\s*(?:의사|교수|변호사|판사|검사|대표|사장|사업|공무원)|어머니(?:가|는|의)?\s*(?:의사|교수|변호사|판사|검사|대표|사장|사업|공무원)|부모님(?:의)?\s*(?:직업|사업|회사|병원)|유복한\s*가정|경제적(?:으로)?\s*(?:여유|풍족))/gi,
    tip: '부모·친인척의 사회·경제적 지위를 암시하는 표현은 기재 금지입니다.',
  },
  {
    category: '교내 수상 중복·자격증',
    severity: 'warn',
    pattern: /(?:(?:최우수상|우수상|장려상|대상|금상|은상|동상)\s*(?:을|를)?\s*수상|자격증(?:을|를)?\s*취득)/gi,
    tip: '수상 실적·자격증 취득 사실 자체는 세특/창체/행특에 중복 기재하지 않고 활동 과정 중심으로 서술합니다.',
  },
  {
    category: '사교육 유발 표현',
    severity: 'warn',
    pattern: /(?:학원(?:에서|을|에|의)?|과외(?:를|로|에서)?|사교육|선행\s*학습|인강)/gi,
    tip: '학원·과외·선행학습 등 사교육 유발 표현은 생기부에 기재하지 않습니다.',
  },
];

// ==================== 생기부 오타·맞춤법·문체 점검 사전 & 자동 교정 ====================
const TYPO_RULES = [
  { wrong: '됌', fix: '됨', pattern: /됌/g, tip: "'됌'은 잘못된 표기입니다. '됨'으로 교정하세요." },
  { wrong: '역활', fix: '역할', pattern: /역활/g, tip: "'역활' → '역할'로 교정하세요." },
  { wrong: '몇일', fix: '며칠', pattern: /몇일/g, tip: "'몇일' → '며칠'로 교정하세요." },
  { wrong: '금새', fix: '금세', pattern: /금새/g, tip: "'금새' → '금세'로 교정하세요." },
  { wrong: '설레임', fix: '설렘', pattern: /설레임/g, tip: "'설레임' → '설렘'으로 교정하세요." },
  { wrong: '오랫만', fix: '오랜만', pattern: /오랫만/g, tip: "'오랫만' → '오랜만'으로 교정하세요." },
  { wrong: '어떻해', fix: '어떻게', pattern: /어떻해/g, tip: "'어떻해' → '어떻게'로 교정하세요." },
  { wrong: '할려고', fix: '하려고', pattern: /할려고/g, tip: "'할려고' → '하려고'로 교정하세요." },
  { wrong: '갈켜', fix: '가르쳐', pattern: /갈켜/g, tip: "'갈켜' → '가르쳐'로 교정하세요." },
  { wrong: '깨끗히', fix: '깨끗이', pattern: /깨끗히/g, tip: "'깨끗히' → '깨끗이'로 교정하세요." },
  { wrong: '곰곰히', fix: '곰곰이', pattern: /곰곰히/g, tip: "'곰곰히' → '곰곰이'로 교정하세요." },
  { wrong: '일찍히', fix: '일찍이', pattern: /일찍히/g, tip: "'일찍히' → '일찍이'로 교정하세요." },
  { wrong: '어의없', fix: '어이없', pattern: /어의없/g, tip: "'어의없' → '어이없'으로 교정하세요." },
  { wrong: '문안하', fix: '무난하', pattern: /문안하/g, tip: "'문안하' → '무난하'로 교정하세요." },
  { wrong: '문안히', fix: '무난히', pattern: /문안히/g, tip: "'문안히' → '무난히'로 교정하세요." },
  { wrong: '되요', fix: '돼요', pattern: /되요/g, tip: "'되요'는 맞춤법 오류입니다. 생기부에서는 명사형('됨.')을 사용하세요." },
  { wrong: '됬', fix: '됐', pattern: /됬/g, tip: "'됬' → '됐'으로 교정하세요." },
  { wrong: '할수있', fix: '할 수 있', pattern: /할수있/g, tip: "띄어쓰기 오류: '할수있' → '할 수 있'으로 교정하세요." },
  { wrong: '참여합.', fix: '참여함.', pattern: /참여합\./g, tip: "오타: '참여합.' → '참여함.'으로 교정하세요." },
  { wrong: '우수합.', fix: '우수함.', pattern: /우수합\./g, tip: "오타: '우수합.' → '우수함.'으로 교정하세요." },
  { wrong: '드러넴', fix: '드러냄', pattern: /드러넴/g, tip: "오타: '드러넴' → '드러냄'으로 교정하세요." },
  { wrong: '바탕르로', fix: '바탕으로', pattern: /바탕르로/g, tip: "오타: '바탕르로' → '바탕으로'로 교정하세요." },
];

function auditNeisTypos(text, { mode = 'setuk' } = {}) {
  const raw = String(text || '');
  const trimmed = raw.trim();
  const issues = [];
  if (!trimmed) return issues;

  // 1) 자주 틀리는 맞춤법/오타 사전
  for (const rule of TYPO_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(raw)) {
      issues.push({
        type: 'typo',
        category: '맞춤법·오타',
        severity: 'warn',
        match: `${rule.wrong} → ${rule.fix}`,
        highlight: rule.wrong,
        tip: rule.tip,
        autoFixable: true,
      });
    }
  }

  // 2) 단독 자음·모음 낱자 오타 (예: ㄱ, ㅁ, ㅏ, ㅋㅋ)
  const jamoMatches = raw.match(/[ㄱ-ㅎㅏ-ㅣ]{1,}/g);
  if (jamoMatches && jamoMatches.length > 0) {
    const uniq = Array.from(new Set(jamoMatches)).slice(0, 4).join(', ');
    issues.push({
      type: 'typo',
      category: '자모 낱자 오타',
      severity: 'error',
      match: uniq,
      highlight: jamoMatches[0],
      tip: '완성되지 않은 한글 자음·모음(오타)이 포함되어 있습니다.',
    });
  }

  // 3) 중복 조사·어미 오타 (정상 명사 '놀이가·차이가·교과와' 오탐 방지를 위해 실제 불가능한 중복만 검출)
  const dupJosa = raw.match(/(?:을를|를을|에서에서|으로으로|하고하고|하며하며)(?=\s|$|[.,])|(?:함함|임임|됨됨|보임보임)/g);
  if (dupJosa && dupJosa.length > 0) {
    issues.push({
      type: 'typo',
      category: '조사·어미 중복',
      severity: 'error',
      match: Array.from(new Set(dupJosa)).slice(0, 4).join(', '),
      highlight: dupJosa[0],
      tip: '조사 또는 어미가 중복 입력되었습니다. 문장을 확인해 주세요.',
    });
  }

  // 4) 이중 공백 · 중복 문장부호 (.., ,,)
  if (/ {2,}/.test(raw)) {
    issues.push({
      type: 'typo',
      category: '이중 공백',
      severity: 'warn',
      match: '연속 공백(  )',
      tip: '불필요한 연속 공백이 있습니다. [오타·공백 정돈]으로 한 번에 정리할 수 있습니다.',
      autoFixable: true,
    });
  }
  const dupPunct = raw.match(/\.{2,}|,{2,}/g);
  if (dupPunct && dupPunct.length > 0) {
    issues.push({
      type: 'typo',
      category: '문장부호 중복',
      severity: 'warn',
      match: Array.from(new Set(dupPunct)).slice(0, 3).join(' '),
      highlight: dupPunct[0],
      tip: '마침표(..)나 쉼표(,,)가 중복 입력되었습니다. 말줄임표도 생기부에서는 권장하지 않습니다.',
      autoFixable: true,
    });
  }

  // 5) 괄호·큰따옴표 짝 불일치
  const pairChecks = [
    ['(', ')', '소괄호 ()'],
    ['[', ']', '대괄호 []'],
    ['‘', '’', '작은따옴표 ‘’'],
    ['“', '”', '큰따옴표 “”'],
  ];
  for (const [openCh, closeCh, label] of pairChecks) {
    const openCnt = (raw.split(openCh).length - 1);
    const closeCnt = (raw.split(closeCh).length - 1);
    if (openCnt !== closeCnt) {
      issues.push({
        type: 'typo',
        category: '괄호·따옴표 짝 오류',
        severity: 'warn',
        match: `${label} (${openCnt}/${closeCnt})`,
        tip: `${label}의 여는 기호와 닫는 기호 개수가 일치하지 않습니다.`,
      });
    }
  }
  const dqCount = raw.split('"').length - 1;
  if (dqCount % 2 === 1) {
    issues.push({
      type: 'typo',
      category: '괄호·따옴표 짝 오류',
      severity: 'warn',
      match: `큰따옴표 " (${dqCount}개)`,
      tip: '큰따옴표(")가 닫히지 않았습니다.',
    });
  }

  // 6) 비권장 특수기호 / 이모티콘 (!, ?, ★, ^^)
  const badSym = raw.match(/[!?★☆♥♡※▲△■□]+|\^\^|:\)/g);
  if (badSym && badSym.length > 0) {
    issues.push({
      type: 'style',
      category: '비권장 기호',
      severity: 'warn',
      match: Array.from(new Set(badSym)).slice(0, 4).join(' '),
      highlight: badSym[0],
      tip: '생기부에는 느낌표·물음표·특수기호·이모티콘을 사용하지 않는 것이 원칙입니다.',
    });
  }

  // 7) 추측성/구어체 표현 및 마침표 누락
  if (mode !== 'attendance' && trimmed.length >= 15) {
    const vague = raw.match(/(?:인\s*것\s*같음|인\s*듯함|했음\.|한다\.|했다\.|이다\.|같다\.)/g);
    if (vague && vague.length > 0) {
      issues.push({
        type: 'style',
        category: '문체·어미 권장',
        severity: 'warn',
        match: Array.from(new Set(vague)).slice(0, 3).join(', '),
        highlight: vague[0],
        tip: '추측성(~인 듯함)이나 평서형(~했다./~한다.) 대신 객관적 관찰 명사형(~함., ~보임., ~드러남.)을 권장합니다.',
      });
    }
    if (!/[.]$/.test(trimmed)) {
      issues.push({
        type: 'style',
        category: '마침표 누락',
        severity: 'warn',
        match: trimmed.slice(-8),
        tip: '문장 끝이 마침표(.)로 끝나지 않았습니다.',
        autoFixable: true,
      });
    }
  }

  return issues;
}

function autoFixNeisTypos(text, { mode = 'setuk' } = {}) {
  let out = String(text || '');
  const applied = [];

  for (const rule of TYPO_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(out)) {
      rule.pattern.lastIndex = 0;
      out = out.replace(rule.pattern, rule.fix);
      applied.push(`${rule.wrong}→${rule.fix}`);
    }
  }

  const beforeSpace = out;
  out = out
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/ {2,}/g, ' ').trim())
    .join('\n')
    .trim();
  if (out !== beforeSpace) applied.push('연속 공백 정리');

  const beforePunct = out;
  out = out.replace(/\.{2,}/g, '.').replace(/,{2,}/g, ',');
  if (out !== beforePunct) applied.push('중복 문장부호 정리');

  if (mode !== 'attendance' && out.length >= 15 && !/[.]$/.test(out) && /[가-힣a-zA-Z0-9)]$/.test(out)) {
    out = `${out}.`;
    applied.push('끝 마침표 추가');
  }

  return {
    fixedText: out,
    changed: out !== String(text || ''),
    appliedFixes: applied,
  };
}

/**
 * 한글 어절 경계 기반 실명 검출기
 * - '안전한/발전한/도전한' 속 '전한'처럼 단어 내부에 겹치는 오탐을 원천 차단
 * - 2글자 성명은 인명 조사·호칭('전한은', '전한과', '전한 학생')이나 괄호/따옴표('(전한)') 형태만 검출
 */
function containsPersonName(text, name) {
  const raw = String(text || '');
  const nm = String(name || '').trim();
  if (!raw || nm.length < 2) return false;
  const escaped = nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const josa = '(?:은|는|이|가|을|를|과|와|의|에게|한테|랑|이랑|도|만|처럼|같이|보다)';
  const title = '\\s*(?:학생|군|양|씨|님|친구)';
  const re = nm.length === 2
    ? new RegExp(`(?<![가-힣])${escaped}(?:${josa}(?![가-힣])|${title}|(?=[)'"”’\\]]))`, 'g')
    : new RegExp(`(?<![가-힣])${escaped}(?:${title}|${josa}(?![가-힣])|(?![가-힣]))`, 'g');
  return re.test(raw);
}

function auditNeisEntry(text, { maxBytes = 1500, studentName = '', mode = 'setuk' } = {}) {
  const raw = String(text || '');
  const bytes = calcNeisBytes(raw);
  const issues = [];

  if (bytes > maxBytes) {
    issues.push({
      category: '바이트 초과',
      severity: 'error',
      match: `${bytes} / ${maxBytes} Byte (+${bytes - maxBytes}B)`,
      tip: `나이스 허용치(${maxBytes}B)를 초과했습니다. 내용을 줄이거나 [✨ AI 축약]을 눌러 주세요.`,
    });
  }

  if (!raw.trim()) {
    return { bytes, maxBytes, overLimit: false, errorCount: 0, warnCount: 0, issues };
  }

  for (const rule of PROHIBITED_RULES) {
    rule.pattern.lastIndex = 0;
    const found = new Set();
    let m;
    while ((m = rule.pattern.exec(raw)) !== null) {
      found.add(m[0]);
      if (found.size >= 5) break;
    }
    if (found.size > 0) {
      issues.push({
        category: rule.category,
        severity: rule.severity,
        match: Array.from(found).join(', '),
        tip: rule.tip,
      });
    }
  }

  // 학생 실명이 본문에 직접 들어간 경우 경고
  const cleanName = String(studentName || '').trim();
  if (containsPersonName(raw, cleanName)) {
    issues.push({
      category: '학생 실명 기재',
      severity: 'warn',
      match: cleanName,
      tip: '생기부 본문에는 학생 성명을 직접 적지 않고 주어를 생략하는 것이 원칙입니다.',
    });
  }

  // 종결어미 체크 (출결 '개근' 같은 단답 제외)
  if (mode !== 'attendance' && raw.trim().length >= 15) {
    if (/(?:합니다|했습니다|했어요|이에요|예요|입니다|였습니다|이다)\.?$/.test(raw.trim())) {
      issues.push({
        category: '종결어미 권장',
        severity: 'warn',
        match: raw.trim().slice(-6),
        tip: '생기부 표준 문체인 명사형 종결(~함., ~임., ~보임., ~드러남.)을 권장합니다.',
      });
    }
  }

  return {
    bytes,
    maxBytes,
    overLimit: bytes > maxBytes,
    errorCount: issues.filter((i) => i.severity === 'error').length,
    warnCount: issues.filter((i) => i.severity === 'warn').length,
    issues,
  };
}

// ==================== 전체 영역 · 전체 학생 교차(타인실명/복붙/영역중복) + 오타 종합 점검기 ====================
// 학교 공통행사명 + 날짜 도입부(예: "개교기념 지역사회 기여 활동(2026.05.14.)으로", "학급 자치 활동 '공감 톡톡'(2026.03.03.-2026.12.31.)에서") 제거
function stripCommonEventHeaders(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    // 1) "행사명(YYYY.MM.DD.)" 또는 "행사명(YYYY.MM.DD.-YYYY.MM.DD.)" + 뒤따르는 조사/연결어 제거
    .replace(/(?:^|(?<=[.\n]\s*))[^\n.()]{2,42}\(\s*\d{4}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?(?:\s*[-~–]\s*\d{4}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?)?\s*\)(?:에서|으로|로|에|을|를|의|와|과|은|는)?(?:\s*(?:참여하여|참여해|참가하여|참가해|이수하며|이수하여|활동하며|통해|통하여))?/g, ' ')
    // 2) 문장 중간에 들어간 괄호 날짜(2026.05.14. / 2026.03.02.-2026.12.30.) 자체도 제거
    .replace(/\(\s*\d{4}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?(?:\s*[-~–]\s*\d{4}\s*\.\s*\d{1,2}\s*\.\s*\d{1,2}\s*\.?)?\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitSentencesForCompare(text) {
  return stripCommonEventHeaders(text)
    .split(/[.。\n]+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 42);
}

function buildBigrams(text) {
  const clean = stripCommonEventHeaders(text).replace(/[^가-힣a-zA-Z0-9]/g, '');
  const set = new Set();
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function jaccardSimilarity(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  const small = setA.size <= setB.size ? setA : setB;
  const big = setA.size <= setB.size ? setB : setA;
  for (const item of small) {
    if (big.has(item)) inter++;
  }
  return inter / (setA.size + setB.size - inter);
}

// 문장 일부만 복붙한 경우(행사명/날짜 제외 후 연속 45자 이상 순수 서술 구절 동일) 탐지
function findSharedClause(textA, textB, minLen = 45) {
  const a = String(textA || '').replace(/\s+/g, ' ').trim();
  const b = String(textB || '').replace(/\s+/g, ' ').trim();
  if (a.length < minLen || b.length < minLen) return '';
  const seedLen = 18;
  let best = '';
  for (let i = 0; i <= a.length - seedLen; i += 8) {
    const seed = a.slice(i, i + seedLen);
    let pos = b.indexOf(seed);
    while (pos !== -1) {
      let lA = i;
      let lB = pos;
      while (lA > 0 && lB > 0 && a[lA - 1] === b[lB - 1]) {
        lA--;
        lB--;
      }
      let rA = i + seedLen;
      let rB = pos + seedLen;
      while (rA < a.length && rB < b.length && a[rA] === b[rB]) {
        rA++;
        rB++;
      }
      const cand = a.slice(lA, rA).trim();
      if (cand.length >= minLen && cand.length > best.length) {
        best = cand;
      }
      pos = b.indexOf(seed, pos + seedLen);
    }
  }
  return best;
}

function getModeMaxBytes(modeId, creativeSubArea = 'auto') {
  const meta = NEIS_MODES.find((m) => m.id === modeId);
  if (!meta) return 1500;
  if (modeId === 'creative' && Array.isArray(meta.subAreas)) {
    const sub = meta.subAreas.find((s) => s.id === creativeSubArea);
    if (sub) return sub.maxBytes;
  }
  return meta.maxBytes || 1500;
}

const AUDIT_DOMAIN_DEFS = [
  { key: 'setuk', baseMode: 'setuk', subArea: '', shortName: '세특', fullName: '과목별 세특', maxBytes: 1500 },
  { key: 'behavior', baseMode: 'behavior', subArea: '', shortName: '행특', fullName: '행동특성 · 종합의견', maxBytes: 900 },
  { key: 'creative_auto', baseMode: 'creative', subArea: 'auto', shortName: '창체·자율', fullName: '창체 · 자율·자치활동', maxBytes: 1500 },
  { key: 'creative_club', baseMode: 'creative', subArea: 'club', shortName: '창체·동아리', fullName: '창체 · 동아리활동', maxBytes: 1500 },
  { key: 'creative_career', baseMode: 'creative', subArea: 'career', shortName: '창체·진로', fullName: '창체 · 진로활동', maxBytes: 2100 },
  { key: 'creativeNuga_auto', baseMode: 'creativeNuga', subArea: 'auto', shortName: '자율누가', fullName: '자율·자치 누가기록', maxBytes: 1500 },
  { key: 'creativeNuga_club', baseMode: 'creativeNuga', subArea: 'club', shortName: '동아리누가', fullName: '동아리 누가기록', maxBytes: 1500 },
  { key: 'creativeNuga_career', baseMode: 'creativeNuga', subArea: 'career', shortName: '진로누가', fullName: '진로 누가기록', maxBytes: 1500 },
  { key: 'behaviorNuga', baseMode: 'behaviorNuga', subArea: '', shortName: '행동누가', fullName: '행동특성 누가기록', maxBytes: 900 },
  { key: 'attendance', baseMode: 'attendance', subArea: '', shortName: '출결특기', fullName: '출결 특기사항', maxBytes: 1500 },
];

function normalizeDatasetsForAudit(datasets = {}) {
  const norm = { ...datasets };
  // 구버전/단일키 creative, creativeNuga 호환
  if (Array.isArray(norm.creative) && norm.creative.length > 0 && (!Array.isArray(norm.creative_auto) || norm.creative_auto.length === 0)) {
    norm.creative_auto = norm.creative;
  }
  if (Array.isArray(norm.creativeNuga) && norm.creativeNuga.length > 0 && (!Array.isArray(norm.creativeNuga_auto) || norm.creativeNuga_auto.length === 0)) {
    norm.creativeNuga_auto = norm.creativeNuga;
  }
  // 다중 부서/반 분리 키(예: creative_club::밴드부(기초), setuk::1)가 존재하면 구버전 단일 키(creative_club, setuk)의 중복 데이터 제외!
  const scopedBases = new Set();
  for (const [k, arr] of Object.entries(norm)) {
    if (k.includes('::') && Array.isArray(arr) && arr.length > 0) {
      scopedBases.add(k.slice(0, k.indexOf('::')));
    }
  }
  for (const baseKey of scopedBases) {
    norm[baseKey] = [];
  }
  return norm;
}

function runCrossAuditDatasets(rawDatasets = {}, { creativeSubArea = 'auto', scopeMode = 'all' } = {}) {
  const datasets = normalizeDatasetsForAudit(rawDatasets);
  const baseDefByKey = new Map(AUDIT_DOMAIN_DEFS.map((d) => [d.key, d]));
  const allDomains = [...AUDIT_DOMAIN_DEFS];
  // 동아리 부서별 / 세특 반별 분리 저장 키(예: creative_club::밴드부(심화), setuk::1반) 자동 포함!
  for (const dsKey of Object.keys(datasets)) {
    if (!dsKey.includes('::')) continue;
    const sepIdx = dsKey.indexOf('::');
    const baseKey = dsKey.slice(0, sepIdx);
    const groupLabel = dsKey.slice(sepIdx + 2).trim();
    const baseDef = baseDefByKey.get(baseKey);
    if (!baseDef || !groupLabel) continue;
    const shortGrp = groupLabel.length > 7 ? `${groupLabel.slice(0, 7)}…` : groupLabel;
    allDomains.push({
      key: dsKey,
      baseKey,
      groupLabel,
      baseMode: baseDef.baseMode,
      subArea: baseDef.subArea,
      shortName: `${baseDef.shortName.replace(/^창체·/, '')}·${shortGrp}`,
      fullName: `${baseDef.fullName} (${groupLabel})`,
      maxBytes: baseDef.maxBytes,
    });
  }

  const targetDomains = scopeMode === 'all'
    ? allDomains
    : allDomains.filter((d) => d.key === scopeMode
      || d.baseKey === scopeMode
      || (scopeMode === 'creative' && d.baseMode === 'creative')
      || (scopeMode === 'creativeNuga' && d.baseMode === 'creativeNuga'));
  const targetModeIds = targetDomains.map((d) => d.key);

  // 1) 전체 학급 학생 성명 목록 수집 (타인 실명 혼입 교차 검사용)
  const classNamesSet = new Set();
  for (const dom of allDomains) {
    const rows = Array.isArray(datasets[dom.key]) ? datasets[dom.key] : [];
    for (const r of rows) {
      const nm = String((r && r.name) || '').trim();
      if (nm.length >= 2 && /^[가-힣]{2,5}$/.test(nm)) {
        classNamesSet.add(nm);
      }
    }
  }
  const allClassNames = Array.from(classNamesSet);

  // 2) 비교 대상 엔트리 준비
  const allEntries = [];
  for (const dom of allDomains) {
    const rows = Array.isArray(datasets[dom.key]) ? datasets[dom.key] : [];
    const maxBytes = dom.maxBytes || getModeMaxBytes(dom.baseMode, dom.subArea || creativeSubArea);
    rows.forEach((st, idx) => {
      const idParts = parseStudentIdParts((st && st.no) || '', (st && st.grade) || '', (st && st.classNo) || '');
      const grade = idParts.grade;
      const classNo = idParts.classNo;
      const no = idParts.no || String((st && st.no) || '').trim();
      const name = String((st && st.name) || '').trim();
      const status = String((st && st.status) || '').trim();
      const text = String((st && st.text) || '');
      allEntries.push({
        key: `${dom.key}:${idx}`,
        modeId: dom.key,
        baseMode: dom.baseMode,
        subArea: dom.subArea,
        groupLabel: dom.groupLabel || '',
        modeName: dom.shortName,
        modeFullName: dom.fullName,
        rowIdx: idx,
        grade,
        classNo,
        no,
        name,
        status,
        text,
        compareText: stripCommonEventHeaders(text),
        maxBytes,
        sentences: splitSentencesForCompare(text),
        bigrams: text.trim().length >= 36 ? buildBigrams(text) : new Set(),
      });
    });
  }

  // 학생별 타 영역 맵 (영역 간 교차 중복 검사용)
  const byStudentName = new Map();
  for (const ent of allEntries) {
    if (!ent.name || !ent.text.trim()) continue;
    if (!byStudentName.has(ent.name)) byStudentName.set(ent.name, []);
    byStudentName.get(ent.name).push(ent);
  }

  const allResults = [];
  const targetModeSet = new Set(targetModeIds);
  const allDomainIds = allDomains.map((d) => d.key);

  for (const mId of allDomainIds) {
    const modeEntries = allEntries.filter((e) => e.modeId === mId);

    // 같은 영역 내 중복 번호/성명 검출용 카운트 (동아리 등 혼합 학급은 학년-반-번호 복합 키 기준!)
    const noCounts = new Map();
    const nameCounts = new Map();
    const getNoKey = (e) => (e.grade || e.classNo ? `${e.grade || ''}-${e.classNo || ''}-${e.no || ''}` : e.no);
    const getNameKey = (e) => (e.grade || e.classNo ? `${e.grade || ''}-${e.classNo || ''}:${e.name || ''}` : e.name);
    for (const e of modeEntries) {
      const nk = getNoKey(e);
      const nmk = getNameKey(e);
      if (e.no && nk) noCounts.set(nk, (noCounts.get(nk) || 0) + 1);
      if (e.name && nmk) nameCounts.set(nmk, (nameCounts.get(nmk) || 0) + 1);
    }

    for (const ent of modeEntries) {
      const issues = [];
      const trimmed = ent.text.trim();
      const entNoKey = getNoKey(ent);
      const entNoDisp = formatStudentNo(ent);
      const entNameKey = getNameKey(ent);

      // A) 명렬 번호/성명 중복 체크
      if (ent.no && noCounts.get(entNoKey) > 1) {
        issues.push({
          type: 'cross',
          category: '번호 중복',
          severity: 'warn',
          match: `${entNoDisp} 중복`,
          tip: `같은 영역(${ent.modeName})에 ${entNoDisp} 학생이 2명 이상 있습니다. 학년·반·번호를 확인해 주세요.`,
        });
      }
      if (ent.name && nameCounts.get(entNameKey) > 1) {
        issues.push({
          type: 'cross',
          category: '성명 중복',
          severity: 'warn',
          match: `${ent.name} 중복`,
          tip: `같은 영역(${ent.modeName})에 '${ent.name}' 학생 행이 2개 이상 있습니다.`,
        });
      }

      // B) 기본 기재요령·바이트·본인실명·종결어미 점검
      const base = auditNeisEntry(ent.text, {
        maxBytes: ent.maxBytes,
        studentName: ent.name,
        mode: ent.modeId,
      });
      for (const iss of base.issues) {
        const mappedType = iss.category === '바이트 초과'
          ? 'byte'
          : iss.category === '종결어미 권장'
            ? 'style'
            : iss.category === '학생 실명 기재'
              ? 'cross'
              : 'prohibited';
        issues.push({
          type: mappedType,
          category: iss.category,
          severity: iss.severity,
          match: iss.match,
          highlight: iss.category === '학생 실명 기재' ? ent.name : String(iss.match || '').split(',')[0].trim(),
          tip: iss.tip,
        });
      }

      // C) 오타·맞춤법·괄호·문체 점검
      const typoIssues = auditNeisTypos(ent.text, { mode: ent.modeId });
      for (const ti of typoIssues) {
        issues.push(ti);
      }

      if (trimmed) {
        // D) 타인 실명 혼입 교차 점검 (한글 어절 경계 적용 → '안전한' 속 '전한' 같은 오탐 차단!)
        const otherMatches = [];
        for (const otherName of allClassNames) {
          if (!otherName || otherName === ent.name) continue;
          if (ent.name && ent.name.includes(otherName)) continue;
          if (containsPersonName(ent.text, otherName)) {
            otherMatches.push(otherName);
          }
        }
        if (otherMatches.length > 0) {
          issues.push({
            type: 'cross',
            category: '타인 실명 혼입',
            severity: 'error',
            match: otherMatches.slice(0, 4).join(', '),
            highlight: otherMatches[0],
            tip: `다른 학생 성명(${otherMatches.join(', ')})이 본문에 포함되어 있습니다! 복사·붙여넣기 오기 여부를 반드시 확인하세요.`,
          });
        }

        // E) 같은 영역 내 학생 간 복붙/중복 문장 교차 점검 (학교 공통행사명·수행평가 도입부·문장 경계 오탐 제외)
        if (ent.modeId !== 'attendance' && ent.compareText.length >= 50) {
          let bestPeer = null;
          let bestSim = 0;
          let sharedSentence = '';

          // 같은 기본 영역(예: 세특 1~8반 전체)에서 4명 이상이 공통으로 쓰는 수행평가 과제명·상투 도입부는 자동 제외
          const sameBaseEntries = allEntries.filter((x) => x.baseMode === ent.baseMode && x.subArea === ent.subArea && x.compareText.length >= 20);
          const nonEmptyCount = sameBaseEntries.length;
          const commonThreshold = Math.max(4, Math.ceil(Math.min(nonEmptyCount, 30) * 0.25));
          const isClassWideCommonPhrase = (clause) => {
            if (!clause || clause.length > 75 || nonEmptyCount < 5) return false;
            const probeStr = clause.length > 22 ? clause.slice(0, 22) : clause;
            let hitStudents = 0;
            for (const x of sameBaseEntries) {
              if (x.compareText.includes(clause) || (clause.length <= 45 && x.compareText.includes(probeStr))) hitStudents++;
              if (hitStudents >= commonThreshold) return true;
            }
            return false;
          };

          for (const peer of modeEntries) {
            if (peer.key === ent.key || peer.compareText.length < 50) continue;
            const simPct = (ent.bigrams.size > 0 && peer.bigrams.size > 0)
              ? Math.round(jaccardSimilarity(ent.bigrams, peer.bigrams) * 100)
              : 0;

            // 1) 문장 경계(.)를 넘지 않는 단일 문장 내부 비교만 허용!
            //    ('...태도가 돋보임. 개러지밴드 학급 로고송 제작에서...'처럼 앞문장 끝+공통 과제명 시작이 합쳐지는 오탐 원천 차단)
            let clause = '';
            if (ent.sentences.length > 0 && peer.sentences.length > 0) {
              for (const s1 of ent.sentences) {
                if (s1.length >= 48 && peer.sentences.includes(s1) && !isClassWideCommonPhrase(s1)) {
                  clause = s1;
                  break;
                }
              }
              if (!clause) {
                for (const s1 of ent.sentences) {
                  if (s1.length < 50) continue;
                  for (const s2 of peer.sentences) {
                    if (s2.length < 50) continue;
                    const cand = findSharedClause(s1, s2, 50);
                    if (cand && !isClassWideCommonPhrase(cand)) {
                      if (cand.length > clause.length) clause = cand;
                    }
                  }
                }
              }
            }

            if (simPct >= 72) {
              if (simPct > bestSim || (!bestPeer && clause)) {
                bestSim = simPct;
                bestPeer = peer;
                if (clause) sharedSentence = clause;
              }
            } else if (clause) {
              if (!bestPeer || clause.length > sharedSentence.length || (clause.length === sharedSentence.length && simPct > bestSim)) {
                sharedSentence = clause;
                bestPeer = peer;
                bestSim = Math.max(bestSim, simPct);
              }
            }
          }

          if (bestPeer) {
            const peerLabel = formatStudentLabel(bestPeer);
            const isHighSim = bestSim >= 72;
            const matchBadge = isHighSim
              ? `${peerLabel} (${bestSim}% 유사)`
              : `${peerLabel} (동일 문장 ${sharedSentence.length}자)`;
            issues.push({
              type: 'cross',
              category: '학생 간 중복·복붙 의심',
              severity: bestSim >= 85 ? 'error' : 'warn',
              match: matchBadge,
              highlight: sharedSentence ? sharedSentence.slice(0, 28) : '',
              tip: sharedSentence
                ? `'${peerLabel}' 학생과 개별 서술 문구("${sharedSentence.slice(0, 36)}…")가 중복됩니다. (학교 공통행사·과제명 제외 기준)`
                : `'${peerLabel}' 학생과 개별 서술 유사도가 ${bestSim}%로 높습니다. 복붙 중복 여부를 확인해 주세요.`,
            });
          }
        }

        // F) 동일 학생의 다른 영역 간 교차 중복 점검 (세특 ↔ 행특 ↔ 창체 ↔ 누가)
        if (ent.modeId !== 'attendance' && ent.name && ent.compareText.length >= 40) {
          const sameStudentEntries = (byStudentName.get(ent.name) || []).filter((o) => {
            if (o.modeId === ent.modeId || o.modeId === 'attendance') return false;
            if (ent.grade && o.grade && ent.grade !== o.grade) return false;
            if (ent.classNo && o.classNo && ent.classNo !== o.classNo) return false;
            return true;
          });
          for (const otherArea of sameStudentEntries) {
            let areaShared = '';
            for (const s of ent.sentences) {
              if (otherArea.sentences.includes(s)) {
                areaShared = s;
                break;
              }
            }
            if (!areaShared) {
              areaShared = findSharedClause(ent.compareText, otherArea.compareText, 40);
            }
            const areaSim = (ent.bigrams.size > 0 && otherArea.bigrams.size > 0)
              ? Math.round(jaccardSimilarity(ent.bigrams, otherArea.bigrams) * 100)
              : 0;
            if (areaShared || areaSim >= 60) {
              issues.push({
                type: 'cross',
                category: '타 영역 교차 중복',
                severity: 'warn',
                match: areaSim >= 60
                  ? `${otherArea.modeName} 영역 (${areaSim}% 중복)`
                  : `${otherArea.modeName} 영역 (동일 서술 ${areaShared.length}자)`,
                highlight: areaShared ? areaShared.slice(0, 28) : '',
                tip: `같은 학생의 [${otherArea.modeFullName}] 내용과 중복됩니다. 영역을 잘못 붙여넣지 않았는지 확인하세요.`,
              });
              break;
            }
          }
        }
      }

      const errorCount = issues.filter((i) => i.severity === 'error').length;
      const warnCount = issues.filter((i) => i.severity === 'warn').length;

      allResults.push({
        key: ent.key,
        modeId: ent.modeId,
        baseMode: ent.baseMode || ent.modeId,
        subArea: ent.subArea || '',
        groupLabel: ent.groupLabel || '',
        modeName: ent.modeName,
        modeFullName: ent.modeFullName,
        rowIdx: ent.rowIdx,
        grade: ent.grade || '',
        classNo: ent.classNo || '',
        no: ent.no,
        name: ent.name,
        status: ent.status || '',
        text: ent.text,
        bytes: base.bytes,
        maxBytes: ent.maxBytes,
        isEmpty: !trimmed,
        errorCount,
        warnCount,
        issues,
      });
    }
  }

  // 영역별 전체 오류/주의 요약 (단일 영역 탭을 보고 있을 때도 모든 영역 탭의 오류 배지 실시간 표시!)
  const areaStats = {
    all: { total: 0, err: 0, warn: 0 },
    setuk: { total: 0, err: 0, warn: 0 },
    behavior: { total: 0, err: 0, warn: 0 },
    creative_auto: { total: 0, err: 0, warn: 0 },
    creative_club: { total: 0, err: 0, warn: 0 },
    creative_career: { total: 0, err: 0, warn: 0 },
    attendance: { total: 0, err: 0, warn: 0 },
  };
  for (const r of allResults) {
    const areaKey = r.baseMode === 'creative'
      ? `creative_${r.subArea || 'auto'}`
      : r.baseMode;
    const isErr = r.errorCount > 0;
    const isWarn = !isErr && r.warnCount > 0;
    if (areaStats[areaKey]) {
      areaStats[areaKey].total++;
      if (isErr) areaStats[areaKey].err++;
      else if (isWarn) areaStats[areaKey].warn++;
      areaStats.all.total++;
      if (isErr) areaStats.all.err++;
      else if (isWarn) areaStats.all.warn++;
    }
  }

  const results = allResults.filter((r) => targetModeSet.has(r.modeId));
  let crossCount = 0;
  let typoCount = 0;
  let prohibitedCount = 0;
  let byteOverCount = 0;
  let styleCount = 0;
  for (const r of results) {
    for (const i of r.issues) {
      if (i.type === 'cross') crossCount++;
      else if (i.type === 'typo') typoCount++;
      else if (i.type === 'prohibited') prohibitedCount++;
      else if (i.type === 'byte') byteOverCount++;
      else if (i.type === 'style') styleCount++;
    }
  }

  // 심각(error) → 주의(warn) → 일반(통과·미입력은 학년-반-번호순 유지!)
  results.sort((a, b) => {
    const rank = (x) => (x.errorCount > 0 ? 0 : x.warnCount > 0 ? 1 : 2);
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    const idDiff = compareStudentId(a, b);
    if (idDiff !== 0) return idDiff;
    return a.rowIdx - b.rowIdx;
  });

  const nonEmpty = results.filter((r) => !r.isEmpty);
  return {
    summary: {
      total: results.length,
      checked: nonEmpty.length,
      emptyCount: results.length - nonEmpty.length,
      errorEntries: results.filter((r) => r.errorCount > 0).length,
      warnEntries: results.filter((r) => r.errorCount === 0 && r.warnCount > 0).length,
      passEntries: nonEmpty.filter((r) => r.errorCount === 0 && r.warnCount === 0).length,
      crossCount,
      typoCount,
      prohibitedCount,
      byteOverCount,
      styleCount,
      areaStats,
    },
    items: results,
  };
}

/**
 * API 키 없이도 동작하는 오프라인 키워드 → 생기부 문구 초안 조합기
 */
function buildOfflineNeisDraft({ mode = 'setuk', subArea = 'auto', subject = '', keywords = '', existing = '', nugaLogs = [] } = {}) {
  const kwList = String(keywords || '')
    .split(/[,/\n;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const validLogs = Array.isArray(nugaLogs)
    ? nugaLogs.filter((l) => l && String(l.text || '').trim())
    : [];

  if (kwList.length === 0 && validLogs.length === 0) return existing || '';

  if (mode === 'attendance') {
    return kwList.join(', ');
  }

  // 누가기록이 연결되어 있으면 날짜·활동명과 핵심 문장을 자연스럽게 통합
  if ((mode === 'creative' || mode === 'behavior') && validLogs.length > 0 && kwList.length === 0) {
    const pieces = validLogs.slice(0, 6).map((l) => {
      const t = String(l.text || '').trim().replace(/\.$/, '');
      const sched = String(l.schedule || '').replace(/^\[[^\]]+\]\s*/, '').trim();
      const dt = String(l.date || '').trim();
      if (mode === 'creative' && sched && dt && !t.includes(dt.slice(0, 7))) {
        return `${sched}(${dt})에서 ${t}.`;
      }
      return `${t}.`;
    });
    return pieces.join(' ');
  }

  const subjPrefix = subject ? `${subject} ` : '';
  const sentences = [];

  if (mode === 'setuk') {
    sentences.push(`${subjPrefix}수업에 성실히 참여하며 '${kwList[0]}'과(와) 관련된 핵심 개념을 깊이 있게 탐구함.`);
    if (kwList[1]) {
      sentences.push(`특히 ${kwList[1]} 활동 과정에서 자기주도적으로 자료를 분석하고 자신의 생각을 논리적으로 정리하여 표현하는 역량이 돋보임.`);
    }
    if (kwList.length > 2) {
      sentences.push(`또한 ${kwList.slice(2).join(', ')} 등을 통해 교과 지식을 실생활 및 진로 관심 분야와 연계하여 확장하는 발전 가능성을 보임.`);
    }
  } else if (mode === 'behavior') {
    sentences.push(`평소 ${kwList[0]}의 면모를 보이며 학교생활 전반에 성실하고 바른 태도로 임함.`);
    if (kwList[1]) {
      sentences.push(`학급 및 공동체 활동에서 ${kwList[1]}을(를) 실천하며 주변 친구들에게 긍정적인 영향을 미침.`);
    }
    if (kwList.length > 2) {
      sentences.push(`${kwList.slice(2).join(', ')} 등의 강점을 바탕으로 지속적인 성장이 기대되는 학생임.`);
    }
  } else if (mode === 'creative' || mode === 'creativeNuga') {
    const areaLabel = subArea === 'club' ? '동아리 활동' : subArea === 'career' ? '진로 탐색 활동' : '자율·자치 활동';
    sentences.push(`${areaLabel}에 주도적으로 참여하여 ${kwList[0]}을(를) 성실히 수행함.`);
    if (kwList.length > 1) {
      sentences.push(`이 과정에서 ${kwList.slice(1).join(', ')} 역량을 발휘하며 공동체 의식과 자기주도적 성장 태도를 보여줌.`);
    }
  } else if (mode === 'behaviorNuga') {
    sentences.push(`평소 학급 생활에서 ${kwList[0]} 모습을 보이며 성실한 태도로 활동에 임함.`);
    if (kwList.length > 1) {
      sentences.push(`${kwList.slice(1).join(', ')} 등 긍정적인 행동 특성이 관찰됨.`);
    }
  } else {
    sentences.push(`${kwList.join(', ')} 활동에 적극 참여하며 성실한 태도를 보임.`);
  }

  return sentences.join(' ');
}

const SAMPLE_STUDENTS = [
  { no: '1', name: '김민준', keywords: '수업 집중력 우수, 미적분 실생활 탐구 발표, 모둠 토론 주도', text: '', date: '' },
  { no: '2', name: '이서연', keywords: '자료 조사 꼼꼼함, 보고서 논리적 작성, 친구 질문 친절히 설명', text: '', date: '' },
  { no: '3', name: '박도윤', keywords: '실험 설계 창의적, 오차 원인 분석 우수, 성실한 과제 수행', text: '', date: '' },
  { no: '4', name: '최지우', keywords: '질문이 날카로움, 교과 개념 연결 능력, 꾸준한 자기주도 학습', text: '', date: '' },
];

const DEFAULT_NEIS_AUTO_STATE = {
  activeMode: 'setuk',
  creativeSubArea: 'auto',
  subjectName: '',
  fillStrategy: 'overwrite', // 'overwrite' | 'empty-only' | 'append'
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
  // 영역별·일자별 누적 누가기록 아카이브 (창체 자율/동아리/진로 · 행동특성)
  nugaArchive: {
    'creative:auto': [],
    'creative:club': [],
    'creative:career': [],
    behavior: [],
  },
  // 나이스 상단 부서명(동아리)·반/과목(세특) 다중 선택 목록 및 현재 선택 상태
  neisGroups: {},
};

function mergeNugaArchiveRecords(existing = [], incoming = []) {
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
  (Array.isArray(existing) ? existing : []).forEach(push);
  (Array.isArray(incoming) ? incoming : []).forEach(push);

  return Array.from(map.values()).sort((a, b) => {
    const da = a.date.replace(/[^0-9]/g, '') || '99999999';
    const db = b.date.replace(/[^0-9]/g, '') || '99999999';
    if (da !== db) return da.localeCompare(db);
    return (parseInt(a.no, 10) || 0) - (parseInt(b.no, 10) || 0);
  });
}

module.exports = {
  NEIS_MODES,
  QUICK_COMMON_PHRASES,
  PROHIBITED_RULES,
  TYPO_RULES,
  DEFAULT_NEIS_AUTO_STATE,
  SAMPLE_STUDENTS,
  calcNeisBytes,
  parseStudentIdParts,
  formatStudentNo,
  formatStudentLabel,
  compareStudentId,
  auditNeisEntry,
  auditNeisTypos,
  autoFixNeisTypos,
  runCrossAuditDatasets,
  buildOfflineNeisDraft,
  mergeNugaArchiveRecords,
};
