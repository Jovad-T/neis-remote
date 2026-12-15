/**
 * 공문/품의 메이커 기본 프리셋, 행정 서식 포맷터, 한글 금액 변환 유틸
 */

const DOC_TYPES = [
  { id: 'internal', name: '내부기안 · 일반공문', shortName: '내부기안', icon: '📄', desc: '관련·본문·붙임·끝. 행정서식 자동 정리' },
  { id: 'pumui', name: '지출품의서', shortName: '지출품의', icon: '💰', desc: '품목·수량·단가 자동 계산 + 한글 금액 변환' },
  { id: 'plan', name: '계획서 · 결과보고서', shortName: '계획/결과', icon: '📋', desc: '행사·체험학습·동아리 추진 계획 및 결과보고' },
  { id: 'external', name: '대외 공문 (협조/위촉)', shortName: '대외공문', icon: '📮', desc: '강사 위촉·기관 협조 요청·회신 공문' },
];

const BUILTIN_PRESETS = {
  internal: [
    {
      id: 'preset-int-event',
      name: '교내 행사·교육활동 운영 기안',
      title: '2026학년도 교내 진로·진학 체험의 날 운영 계획(안)',
      receiver: '내부결재',
      related: '2026학년도 학교교육과정 운영 계획',
      body: [
        '1. 관련: 2026학년도 학교교육과정 운영 계획',
        '2. 학생들의 자기주도적 진로 탐색 역량을 함양하고자 「2026학년도 교내 진로·진학 체험의 날」을 다음과 같이 운영하고자 합니다.',
        '  가. 일시: 2026. 12. 18.(금) 13:20 ~ 16:10',
        '  나. 장소: 본교 강당 및 각 학급 교실',
        '  다. 대상: 전교생 및 교직원',
        '  라. 주요 내용: 전문 직업인 특강, 계열별 진로 부스 체험 및 소감문 작성',
        '  마. 소요 예산: 금500,000원(학교회계 진로교육 운영비)',
      ].join('\n'),
      attachments: '2026학년도 교내 진로·진학 체험의 날 운영 계획서 1부.',
    },
    {
      id: 'preset-int-purchase',
      name: '교구·소모품 구입 내부기안',
      title: '2026학년도 2학기 교과 수업용 소모품 및 교구 구입',
      receiver: '내부결재',
      related: '2026학년도 교과별 교육과정 운영 계획',
      body: [
        '1. 관련: 2026학년도 교과별 교육과정 운영 계획',
        '2. 원활한 교과 수업 및 학생 참여형 활동 지원을 위하여 다음과 같이 수업용 소모품 및 교구를 구입하고자 합니다.',
        '  가. 구입 품목: A4 복사용지 외 4종(세부 내역 붙임 참조)',
        '  나. 소요 금액: 금385,000원(부가가치세 포함)',
        '  다. 예산 과목: 교수학습활동지원 > 일반교과운영 > 교과수업재료비',
        '  라. 구입 방법: 학교장터(S2B) 및 지정 업체 견적 비교 후 구매',
      ].join('\n'),
      attachments: '물품 구입 산출내역서 1부.\n견적서 1부.',
    },
    {
      id: 'preset-int-fieldtrip',
      name: '현장체험학습 실시 내부기안',
      title: '2026학년도 2학년 학급별 현장체험학습 실시 계획(안)',
      receiver: '내부결재',
      related: '부산광역시교육청 현장체험학습 운영 매뉴얼',
      body: [
        '1. 관련: 부산광역시교육청 현장체험학습 운영 매뉴얼',
        '2. 학생들의 공동체 의식 함양 및 체험 중심 교육 실현을 위하여 2학년 현장체험학습을 다음과 같이 실시하고자 합니다.',
        '  가. 일시: 2026. 12. 22.(화) 09:00 ~ 16:00',
        '  나. 장소: 부산현대미술관 및 을숙도 생태공원 일원',
        '  다. 대상: 2학년 재학생 전체(인솔교사 8명 포함)',
        '  라. 안전 대책: 사전 안전교육 실시, 차량 안전 점검 및 응급처치 물품 지참',
      ].join('\n'),
      attachments: '현장체험학습 운영 계획서 1부.\n사전 안전교육 자료 1부.',
    },
    {
      id: 'preset-int-notice',
      name: '가정통신문 발송 내부기안',
      title: '2026학년도 겨울방학 생활 안내 가정통신문 발송',
      receiver: '내부결재',
      related: '2026학년도 학사일정 운영 계획',
      body: [
        '1. 관련: 2026학년도 학사일정 운영 계획',
        '2. 학생들의 안전하고 의미 있는 겨울방학 생활을 안내하고자 붙임과 같이 가정통신문을 발송하고자 합니다.',
        '  가. 발송 대상: 전교생 학부모',
        '  나. 발송 방법: 학교알리미(모바일 가정통신문) 및 학교 홈페이지 게시',
        '  다. 주요 내용: 방학 기간, 개학일 안내, 생활안전 및 건강관리 수칙',
      ].join('\n'),
      attachments: '2026학년도 겨울방학 생활 안내 가정통신문 1부.',
    },
  ],
  pumui: [
    {
      id: 'preset-pumui-supplies',
      name: '수업용 소모품·교구 구입 품의',
      title: '2026학년도 2학기 교과 수업용 소모품 구입 품의',
      budgetCode: '교수학습활동지원 > 일반교과운영 > 교과수업재료비',
      reason: '2학기 학생 참여형 교과 수업 및 수행평가 활동 지원을 위한 필수 소모품 구입',
      dueDate: '2026-12-18',
      vatIncluded: true,
      items: [
        { name: 'A4 복사용지(80g)', spec: '2500매/박스', unit: '박스', qty: 5, unitPrice: 28000, note: '수업 유인물용' },
        { name: '보드마카(검정·파랑·빨강)', spec: '12입/통', unit: '통', qty: 4, unitPrice: 12000, note: '교실 판서용' },
        { name: '포스트잇(대형)', spec: '12패드/팩', unit: '팩', qty: 6, unitPrice: 14500, note: '모둠 토의용' },
        { name: '색도화지(8절)', spec: '100매/권', unit: '권', qty: 5, unitPrice: 9000, note: '수행평가 제작' },
      ],
      note: '학교장터(S2B) 비교견적 후 최저가 업체 계약 및 검수 완료 후 대금 지급',
    },
    {
      id: 'preset-pumui-lecturer',
      name: '외부 강사 수당 지급 품의',
      title: '2026학년도 진로·인성 특강 외부 강사 수당 지급 품의',
      budgetCode: '교수학습활동지원 > 창의적체험활동 > 진로교육운영',
      reason: '학생 진로 탐색 역량 강화를 위한 전문 직업인 초청 특강 강사 수당 지급',
      dueDate: '2026-12-20',
      vatIncluded: true,
      items: [
        { name: '외부강사 기본수당(최초 1시간)', spec: '교육청 강사수당 지급기준', unit: '시간', qty: 2, unitPrice: 120000, note: '2명 각 1시간' },
        { name: '외부강사 초과수당(초과 시간)', spec: '교육청 강사수당 지급기준', unit: '시간', qty: 2, unitPrice: 70000, note: '2명 각 1시간' },
      ],
      note: '강의 확인서 및 원천징수 영수증(기타소득세 공제) 확인 후 계좌이체 지급',
    },
    {
      id: 'preset-pumui-snack',
      name: '행사 다과·간식 구입 품의',
      title: '2026학년도 학생자치회 리더십 캠프 간식 및 음료 구입 품의',
      budgetCode: '학생복지·교육격차해소 > 학생자치활동지원 > 학생회운영비',
      reason: '학생자치회 임원 리더십 캠프 참가 학생 간식 및 음료 지원',
      dueDate: '2026-12-19',
      vatIncluded: true,
      items: [
        { name: '학생용 간식 세트(샌드위치+과일컵)', spec: '1인분', unit: '개', qty: 40, unitPrice: 6500, note: '참가 학생 40명' },
        { name: '생수(500ml)', spec: '20병/박스', unit: '박스', qty: 3, unitPrice: 9000, note: '행사장 비치용' },
      ],
      note: '위생·유통기한 확인 후 검수 완료하여 당일 배부',
    },
  ],
  plan: [
    {
      id: 'preset-plan-trip',
      name: '교내 행사·체험활동 계획서',
      subMode: 'plan',
      title: '2026학년도 2학기 교내 독서·토론 한마당 운영 계획서',
      purpose: '학생들의 인문학적 소양을 기르고 비판적 사고력과 의사소통 역량을 함양함',
      period: '2026. 12. 17.(목) 13:30 ~ 16:20',
      place: '본교 도서관 및 다목적 강당',
      target: '1·2학년 희망 학생 80명 및 지도교사 4명',
      schedule: [
        { time: '13:30 ~ 13:50', content: '개회식 및 안전·진행 안내', owner: '담당교사' },
        { time: '13:50 ~ 15:10', content: '주제 도서 모둠별 독서 토론 활동', owner: '지도교사 4명' },
        { time: '15:10 ~ 16:00', content: '모둠별 발표 및 질의응답', owner: '진행위원' },
        { time: '16:00 ~ 16:20', content: '소감문 작성, 설문 및 폐회', owner: '담당교사' },
      ],
      budgetSummary: '금320,000원 (도서 구입 200,000원, 다과 및 소모품 120,000원)',
      effectOrResult: '학생 주도의 독서 문화를 확산하고 논리적 표현력 및 협업 태도를 신장함.',
      nextSteps: '행사 종료 후 만족도 설문 결과를 반영하여 차년도 독서 프로그램에 환류 예정.',
    },
    {
      id: 'preset-plan-report',
      name: '교육활동·동아리 결과보고서',
      subMode: 'report',
      title: '2026학년도 2학기 SW·AI 융합 동아리 운영 결과보고서',
      purpose: '실생활 문제 해결 중심의 SW·AI 프로젝트 활동을 통한 디지털 역량 강화 결과 보고',
      period: '2026. 09. 01.(화) ~ 2026. 12. 10.(목) (총 14차시)',
      place: '본교 컴퓨터실 및 메이커스페이스',
      target: '동아리 부원 22명 (지도교사 1명)',
      schedule: [
        { time: '1~4차시', content: '파이썬 기초 및 데이터 시각화 실습', owner: '지도교사' },
        { time: '5~10차시', content: '학교생활 불편 해소 미니 앱 팀 프로젝트 제작', owner: '팀별 멘토' },
        { time: '11~14차시', content: '결과물 시연회, 상호 피드백 및 포트폴리오 정리', owner: '전체 부원' },
      ],
      budgetSummary: '집행액 금448,000원 / 배정액 금450,000원 (집행률 99.6%, 잔액 2,000원 반납)',
      effectOrResult: '참여 학생 만족도 96% 달성, 교내 창의융합 발표회 5팀 전원 출품 및 우수작 2팀 선정.',
      nextSteps: '차년도에는 학년 간 멘토링 시간을 확대하고 실습 장비 사전 점검 체계를 보완하고자 함.',
    },
  ],
  external: [
    {
      id: 'preset-ext-lecturer',
      name: '외부 강사 위촉·출강 협조 공문',
      title: '2026학년도 진로 특강 강사 출강 협조 요청',
      receiver: '수신처 기관장 귀하',
      via: '',
      related: '2026학년도 본교 진로교육 운영 계획',
      body: [
        '1. 귀 기관의 무궁한 발전을 기원합니다.',
        '2. 본교 학생들의 진로 탐색 및 직업 세계 이해를 돕고자 「2026학년도 전문 직업인 초청 특강」을 실시함에 있어, 귀 기관 소속 전문가를 강사로 초빙하고자 하오니 출강을 협조하여 주시기 바랍니다.',
        '  가. 강사명: ○○○ (직위: ○○팀장)',
        '  나. 강의 일시: 2026. 12. 18.(금) 13:20 ~ 15:10 (2시간)',
        '  다. 강의 장소: 본교 시청각실',
        '  라. 강의 주제: 미래 유망 산업과 진로 설계',
        '  마. 강사료: 본교 강사 수당 지급 기준에 의거 지급',
      ].join('\n'),
      attachments: '진로 특강 운영 계획서 1부.\n개인정보 수집·이용 동의서 1부.',
    },
    {
      id: 'preset-ext-coop',
      name: '유관기관 행사·시설 협조 요청 공문',
      title: '2026학년도 학생 현장체험학습 안전 및 시설 이용 협조 요청',
      receiver: '기관장 귀하',
      via: '',
      related: '2026학년도 학사일정 운영 계획',
      body: [
        '1. 평소 학교 교육 발전을 위하여 적극 협조해 주시는 귀 기관에 깊이 감사드립니다.',
        '2. 본교 학생들의 건전한 체험학습 운영을 위하여 귀 기관 시설 이용 및 안전 협조를 다음과 같이 요청드리오니 적극 지원하여 주시기 바랍니다.',
        '  가. 일시: 2026. 12. 22.(화) 10:00 ~ 15:00',
        '  나. 참여 인원: 학생 180명, 인솔교사 8명 (총 188명)',
        '  다. 협조 요청 사항: 단체 관람 예약, 대형버스 주차 공간 안내 및 안전 동선 협조',
      ].join('\n'),
      attachments: '현장체험학습 일정표 1부.',
    },
  ],
};

const COMMON_PHRASES = [
  '1. 귀 기관의 무궁한 발전을 기원합니다.',
  '1. 평소 학교 교육 발전을 위해 협조해 주시는 귀 기관에 감사드립니다.',
  '2. 위 호와 관련하여 다음과 같이 추진하고자 합니다.',
  '※ 세부 내역은 붙임 파일을 참고하시기 바랍니다.',
  '※ 소요 예산은 2026학년도 학교회계 예산 범위 내에서 집행하고자 합니다.',
  '가. 일시: 2026. 12.   .( ) 00:00 ~ 00:00\n나. 장소: 본교 \n다. 대상: ',
  '붙임  관련 계획서 1부.  끝.',
];

const EDUFINE_STANDARD_FORMS = [
  { id: '', label: '서식 직접 선택 (목록만)' },
  { id: '표준서식(결재4인,협조4인)', label: '표준서식(결재4인,협조4인)' },
  { id: '표준서식(결재5인,협조5인)', label: '표준서식(결재5인,협조5인)' },
  { id: '표준서식(결재5인,협조10인)', label: '표준서식(결재5인,협조10인)' },
  { id: '표준서식(결재5인,협조20인)', label: '표준서식(결재5인,협조20인)' },
  { id: '표준서식(결재8인,협조8인)', label: '표준서식(결재8인,협조8인)' },
  { id: '표준서식(결재8인,협조12인)', label: '표준서식(결재8인,협조12인)' },
  { id: '간이서식(결재4인,협조4인)', label: '간이서식(결재4인,협조4인)' },
  { id: '간이서식(결재5인,협조10인)', label: '간이서식(결재5인,협조10인)' },
];

const DEFAULT_DOC_MAKER_STATE = {
  profile: {
    schoolName: '○○고등학교',
    department: '교무기획부',
    authorRole: '교사',
    authorName: '',
    phone: '',
    fax: '',
    email: '',
    address: '',
  },
  geminiApiKey: '',
  geminiModel: 'auto',
  edufineFormName: '표준서식(결재4인,협조4인)',
  savedTemplates: [],
  recentDocs: [],
};

/**
 * 숫자를 한국 행정·회계 공문서 표준 한글 금액 문자열로 변환
 * 예: 385000 -> "금삼십팔만오천원정(₩385,000)"
 */
function numberToKoreanCurrency(amount) {
  const num = Math.max(0, Math.round(Number(amount) || 0));
  const formatted = num.toLocaleString('ko-KR');
  if (num === 0) return '금영원정(₩0)';

  const digits = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
  const smallUnits = ['', '십', '백', '천'];
  const bigUnits = ['', '만', '억', '조'];

  const str = String(num);
  const groups = [];
  for (let i = str.length; i > 0; i -= 4) {
    groups.unshift(str.slice(Math.max(0, i - 4), i));
  }

  const parts = [];
  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const grp = groups[gIdx];
    const bigUnit = bigUnits[groups.length - 1 - gIdx] || '';
    let grpStr = '';
    for (let i = 0; i < grp.length; i++) {
      const d = Number(grp[i]);
      if (d === 0) continue;
      const smallUnit = smallUnits[grp.length - 1 - i];
      grpStr += digits[d] + smallUnit;
    }
    if (grpStr) parts.push(grpStr + bigUnit);
  }
  return `금${parts.join('')}원정(₩${formatted})`;
}

module.exports = {
  DOC_TYPES,
  BUILTIN_PRESETS,
  COMMON_PHRASES,
  EDUFINE_STANDARD_FORMS,
  DEFAULT_DOC_MAKER_STATE,
  numberToKoreanCurrency,
};
