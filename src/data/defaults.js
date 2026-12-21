/**
 * 기본 버튼 구성, 그룹, 색상 프리셋, 테마 및 설정 기본값
 * - 나이스 9개 · K-에듀파인 9개 · 업무 자동화 메이커 3개 (총 21개, 기본 1줄 표시)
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
    name: '소프트 파스텔',
    description: '세련된 파스텔 필 버튼과 부드러운 입체감의 기본 테마',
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

const DEFAULT_GROUPS = [
  { id: 'grp-neis', name: '나이스 바로가기', dotColor: '#60a5fa' },
  { id: 'grp-edufine', name: 'K-에듀파인 바로가기', dotColor: '#c084fc' },
  { id: 'grp-tools', name: '업무 자동화 메이커', dotColor: '#facc15' },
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

const DEFAULT_BUTTONS = [
  // ==================== 그룹 1: 나이스 바로가기 (9개) ====================
  neisBtn('btn-neis-attendance', '출결(담임)', '#9bb8ff',
    ['출결관리', '학급별출결관리', '일일출결관리', '학생출결관리', '출결'],
    { menuPath: ['학급담임', '출결관리', '출결관리'], autoClickSearch: true }),
  neisBtn('btn-neis-attendance-subject', '출결(교과)', '#9bb8ff',
    ['과목별출결관리', '교과별출결관리'],
    { menuPath: ['교과담임', '출결관리', '과목별출결관리'] }),
  neisBtn('btn-neis-leave', '복무', '#9ef5ea',
    ['개인근무상황관리', '개인근무상황신청', '개인근무상황', '근무상황', '복무'],
    { menuPath: ['복무', '개인근무상황관리', '신청'] }),
  neisBtn('btn-neis-daily', '일일', '#9ef5ea',
    ['일일근무상황조회', '일일근무상황', '근무상황조회', '일일복무'],
    { menuPath: ['복무', '일일근무상황조회'] }),
  neisBtn('btn-neis-overtime', '초과', '#9ef5ea',
    ['개인초과근무관리', '초과근무관리', '초과근무', '초과'],
    { menuPath: ['복무', '개인초과근무관리'] }),
  neisBtn('btn-neis-trip', '출장', '#9ef5ea',
    ['개인출장관리', '개인출장신청', '출장신청', '출장관리', '출장'],
    { menuPath: ['복무', '개인출장관리'] }),
  neisBtn('btn-neis-pay', '급여', '#98aeff',
    ['나의지급명세서', '나이스지급명세서', '급여명세서', '나의급여', '급여'],
    { menuPath: ['급여', '급여', '나의지급명세서'] }),
  neisBtn('btn-neis-creative', '창체', '#9ad0ff',
    ['창의적체험활동', '창의적 체험활동', '창체누가기록', '자율활동', '창체'],
    { menuPath: ['학급담임', '학생생활', '창의적체험활동'] }),
  neisBtn('btn-neis-behavior', '행동', '#9ad0ff',
    ['행동특성및종합의견', '행동특성 및 종합의견', '행동특성', '행동'],
    { menuPath: ['학급담임', '학생생활', '행동특성및종합의견'] }),

  // ==================== 그룹 2: K-에듀파인 바로가기 (7개) ====================
  edufineBtn('btn-edu-approve', '결재',
    ['결재대기', '결재대기함', '결재할문서', '결재'],
    { menuPath: ['문서관리', '결재', '결재대기'] }),
  edufineBtn('btn-edu-progress', '진행',
    ['문서진행', '결재진행', '결재진행함', '진행문서', '진행'],
    { menuPath: ['문서관리', '결재', '문서진행'] }),
  edufineBtn('btn-edu-gongram', '공람',
    ['공람대기', '공람게시', '공람문서', '공람함', '공람'],
    { menuPath: ['문서관리', '공람', '공람대기'] }),
  edufineBtn('btn-edu-draft', '기안',
    ['공용서식', '기안작성', '문서작성', '기안하기', '기안'],
    { menuPath: ['문서관리', '기안', '공용서식'] }),
  edufineBtn('btn-edu-pumui', '품의',
    ['품의등록', '품의/정산', '품의작성', '지출품의', '품의'],
    { menuPath: ['학교회계', '사업관리', '사업담당', '품의/정산', '품의등록'] }),
  edufineBtn('btn-edu-drafted', '기안한문서',
    ['기안한문서', '기안문서', '기안함'],
    { menuPath: ['문서관리', '내문서함', '기안한문서'] }),
  edufineBtn('btn-edu-ledger', '대장',
    ['문서등록대장', '기록물등록대장', '문서접수대장', '등록대장', '대장'],
    { menuPath: ['문서관리', '문서함', '문서등록대장'] }),

  // ==================== 그룹 3: 업무 자동화 메이커 (3개 · 추후 내장 도구 연결용) ====================
  toolBtn('btn-tool-neis-auto', '나이스자동입력기', '🖥️', '#6d8cff', 'neis-auto'),
  toolBtn('btn-tool-doc-maker', '공문/품의 메이커', '📝', '#6ad6ff', 'doc-maker'),
  toolBtn('btn-tool-notice-maker', '가정통신문 메이커', '🧩', '#6ad6ff', 'notice-maker'),
];

const DEFAULT_CONFIG = {
  version: 19,
  officeCode: '', // 아직 미선택 시 온보딩 카드 안내
  useEvpn: false,
  theme: 'cartoon', // 'cartoon' | 'modern' | 'dark' | 'slim'
  buttonSize: 'normal', // 'compact' | 'normal' | 'large'
  toolbarLayout: 'single-row', // 'single-row' | 'two-row'
  alwaysOnTop: true,
  startMode: 'expanded', // 'expanded' | 'mini'
  minimizeToTray: true,
  autoLaunchAtLogin: false,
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
    expanded: { width: 1380, height: 860 },
    mini: { x: null, y: 12, width: 1340 },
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
