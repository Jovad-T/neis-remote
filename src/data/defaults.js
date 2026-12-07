/**
 * 기본 버튼 구성, 그룹, 색상 프리셋, 테마 및 설정 기본값
 */

const COLOR_PRESETS = [
  { id: 'sky', name: '스카이 블루', bg: '#93c5fd', darkBg: '#1d4ed8', text: '#0f172a', darkText: '#eff6ff', dot: '#3b82f6' },
  { id: 'mint', name: '민트', bg: '#99f6e4', darkBg: '#0f766e', text: '#0f172a', darkText: '#f0fdfa', dot: '#14b8a6' },
  { id: 'lavender', name: '라벤더', bg: '#a5b4fc', darkBg: '#4338ca', text: '#0f172a', darkText: '#eef2ff', dot: '#6366f1' },
  { id: 'cyan', name: '아쿠아', bg: '#67e8f9', darkBg: '#0e7490', text: '#0f172a', darkText: '#ecfeff', dot: '#06b6d4' },
  { id: 'cobalt', name: '코발트', bg: '#60a5fa', darkBg: '#2563eb', text: '#0f172a', darkText: '#eff6ff', dot: '#2563eb' },
  { id: 'amber', name: '앰버', bg: '#fde047', darkBg: '#b45309', text: '#0f172a', darkText: '#fffbeb', dot: '#f59e0b' },
  { id: 'rose', name: '로즈', bg: '#fda4af', darkBg: '#be123c', text: '#0f172a', darkText: '#fff1f2', dot: '#f43f5e' },
  { id: 'emerald', name: '에메랄드', bg: '#86efac', darkBg: '#15803d', text: '#0f172a', darkText: '#f0fdf4', dot: '#22c55e' },
  { id: 'peach', name: '피치', bg: '#fed7aa', darkBg: '#c2410c', text: '#0f172a', darkText: '#fff7ed', dot: '#f97316' },
  { id: 'slate', name: '슬레이트', bg: '#e2e8f0', darkBg: '#334155', text: '#0f172a', darkText: '#f8fafc', dot: '#64748b' },
];

const THEMES = [
  {
    id: 'cartoon',
    name: '카툰 파스텔',
    description: '둥근 테두리와 선명한 파스텔 버튼 (참고 이미지 스타일)',
  },
  {
    id: 'modern',
    name: '모던 플랫',
    description: '깔끔하고 정돈된 Windows 11 / 노션 느낌',
  },
  {
    id: 'dark',
    name: '다크 프로',
    description: '눈이 편안한 어두운 슬레이트 테마',
  },
  {
    id: 'slim',
    name: '초슬림 미니멀',
    description: '화면 공간을 최소한으로 차지하는 얇은 바',
  },
];

/**
 * 기본 리모컨 버튼 프리셋 — Jovad-T/neis-remote 의 remotePresets.js · defaults.js 기준
 *  - 나이스 9개 · K-에듀파인 7개: 로그인된 화면에서 키워드 순서대로(앞일수록 우선) 메뉴를 찾아 클릭
 *  - 메뉴가 안 보이면 나이스/에듀파인 메뉴 검색창에 첫 번째 키워드를 입력
 *  - 버튼마다 url 을 적으면(type: 'web-inapp') 주소로 바로 열립니다. Shift+클릭 = 기본 브라우저
 */
const DEFAULT_GROUPS = [
  { id: 'grp-neis', name: '나이스 바로가기', dotColor: '#60a5fa' },
  { id: 'grp-edufine', name: 'K-에듀파인 바로가기', dotColor: '#c084fc' },
  { id: 'grp-tools', name: '업무 자동화 메이커', dotColor: '#facc15' },
  { id: 'grp-custom', name: '자주 가는 사이트', dotColor: '#34d399' },
];

function neisBtn(id, label, color, keywords, extra = {}) {
  return {
    id,
    groupId: 'grp-neis',
    label,
    icon: '',
    color,
    type: 'neis-menu',
    menuId: '',
    menuPath: [],
    keywords,
    autoClickSearch: false,
    url: '',
    enabled: true,
    ...extra,
  };
}

function edufineBtn(id, label, keywords, extra = {}) {
  return {
    id,
    groupId: 'grp-edufine',
    label,
    icon: '',
    color: '#9fa6ff',
    type: 'edufine-menu',
    menuId: '',
    menuPath: [],
    keywords,
    autoClickSearch: false,
    url: '',
    enabled: true,
    ...extra,
  };
}

function toolBtn(id, label, icon, color, toolId) {
  return {
    id,
    groupId: 'grp-tools',
    label,
    icon,
    color,
    type: 'tool-placeholder',
    toolId,
    url: '',
    localPath: '',
    enabled: true,
  };
}

function siteBtn(id, label, icon, color, url, type = 'web-inapp', extra = {}) {
  return {
    id,
    groupId: 'grp-custom',
    label,
    icon,
    color,
    type,
    url,
    enabled: true,
    ...extra,
  };
}

const DEFAULT_BUTTONS = [
  // ==================== 나이스 (9개) ====================
  neisBtn('btn-neis-attendance', '출결', '#9bb8ff',
    ['출결관리', '학급별출결관리', '일일출결관리', '출결']),
  neisBtn('btn-neis-record', '출결·누가', '#9bb8ff',
    ['출결·누가기록', '출결누가기록', '출결특기사항', '출결·누가', '누가기록'],
    { icon: '📅' }),
  neisBtn('btn-neis-leave', '복무', '#9ef5ea',
    ['개인근무상황관리', '개인근무상황신청', '개인근무상황', '근무상황', '복무'],
    { menuPath: ['기본 메뉴', '복무', '개인근무상황관리', '신청'] }),
  neisBtn('btn-neis-daily', '일일', '#9ef5ea',
    ['일일근무상황조회', '일일근무상황', '일일출결관리', '일일출결', '일일']),
  neisBtn('btn-neis-trip', '출장', '#9ef5ea',
    ['개인출장관리', '개인출장신청', '출장신청', '출장관리', '출장']),
  neisBtn('btn-neis-pay', '급여', '#98aeff',
    ['급여', '나의급여', '급여명세서', '월별급여조회', '개인급여조회'],
    { menuPath: ['급여'] }),
  neisBtn('btn-neis-creative', '창체', '#9ad0ff',
    ['창의적체험활동', '창의적 체험활동', '창체누가기록', '자율활동', '창체'],
    { menuPath: ['학급담임', '학생생활', '창의적체험활동'] }),
  neisBtn('btn-neis-subject', '교과', '#9ad0ff',
    ['교과학습발달상황', '과목별세부능력', '세부능력및특기사항', '교과평가', '교과']),
  neisBtn('btn-neis-behavior', '행동', '#9ad0ff',
    ['행동특성및종합의견', '행동특성 및 종합의견', '행동특성', '행동'],
    { menuPath: ['학급담임', '학생생활', '행동특성및종합의견'] }),

  // ==================== K-에듀파인 (9개) ====================
  edufineBtn('btn-edu-draft', '기안', ['기안작성', '문서작성', '기안하기', '새기안', '기안']),
  edufineBtn('btn-edu-official', '공문', ['문서접수', '접수대기', '접수함', '접수문서', '공문']),
  edufineBtn('btn-edu-gongram', '공람', ['공람게시', '공람문서', '공람함', '공람']),
  edufineBtn('btn-edu-approve', '결재', ['결재대기', '결재대기함', '결재할문서', '결재']),
  edufineBtn('btn-edu-form', '공용서식', ['공용서식', '문서서식', '공용서식함', '서식']),
  edufineBtn('btn-edu-pumui', '품의', ['품의작성', '품의목록', '지출품의', '학교회계품의', '품의']),
  edufineBtn('btn-edu-progress', '진행', ['결재진행', '결재진행함', '진행문서', '진행']),
  edufineBtn('btn-edu-drafted', '기안한문서', ['기안한문서', '기안문서', '기안함', '기안']),
  edufineBtn('btn-edu-ledger', '대장', ['문서등록대장', '문서접수대장', '등록대장', '문서대장', '대장']),

  // ==================== 업무 자동화 메이커 (3개 · 추후 내장 도구 연결용) ====================
  toolBtn('btn-tool-neis-auto', '나이스자동입력기', '🖥️', '#6d8cff', 'neis-auto'),
  toolBtn('btn-tool-doc-maker', '공문/품의 메이커', '📝', '#6ad6ff', 'doc-maker'),
  toolBtn('btn-tool-notice-maker', '가정통신문 메이커', '🧩', '#6ad6ff', 'notice-maker'),

  // ==================== 자주 가는 사이트 (자유 편집) ====================
  siteBtn('btn-site-schoolinfo', '학교알리미', '🏫', '#bfdbfe', 'https://www.schoolinfo.go.kr'),
  siteBtn('btn-site-edunet', '에듀넷', '📚', '#a7f3d0', 'https://www.edunet.net'),
  siteBtn('btn-site-gdrive', 'Google 드라이브', '☁️', '#fde68a', 'https://drive.google.com', 'web-external'),
  siteBtn('btn-site-moe', '교육부', '🏛️', '#c7d2fe', 'https://www.moe.go.kr'),
  siteBtn('btn-custom-notepad', '메모장', '📋', 'amber', '', 'local-app', { localPath: 'notepad.exe', enabled: false }),
];

const DEFAULT_CONFIG = {
  version: 5,
  officeCode: '', // 아직 미선택 시 온보딩 카드 안내
  useEvpn: false,
  theme: 'cartoon', // 'cartoon' | 'modern' | 'dark' | 'slim'
  buttonSize: 'normal', // 'compact' | 'normal' | 'large'
  toolbarLayout: 'two-row', // 'two-row' | 'single-row'
  alwaysOnTop: true,
  startMode: 'expanded', // 'expanded' | 'mini'
  minimizeToTray: true,
  keepAlive: {
    enabled: true,
    thresholdMinutes: 15, // 남은 시간이 15분 이하일 때 연장
    fallbackIntervalMinutes: 20, // 남은 시간 텍스트를 못 읽을 때 주기적 연장
    autoConfirmDialog: true, // 연장 확인창 / 2차인증 연장창 자동 클릭
  },
  learnedUrls: {
    // officeCode: { portalUrl, neisUrl, edufineUrl }
  },
  groups: DEFAULT_GROUPS,
  buttons: DEFAULT_BUTTONS,
  discoveredMenus: {
    neis: [],
    edufine: [],
  },
  windowBounds: {
    expanded: { width: 1320, height: 860 },
    mini: { x: null, y: 12, width: 1180 },
    fold: { x: null, y: 8 },
  },
};

module.exports = {
  COLOR_PRESETS,
  THEMES,
  DEFAULT_GROUPS,
  DEFAULT_BUTTONS,
  DEFAULT_CONFIG,
};
