/**
 * 전국 17개 시·도교육청 업무포털·나이스·K-에듀파인·EVPN 기본 주소
 * (Jovad-T/neis-remote 의 offices.js 기준 · neisjuso.co.kr 검증 주소)
 *
 * 기본 규칙
 *   업무포털   https://{code}.eduptl.kr
 *   나이스     https://{code}.neis.go.kr
 *   K-에듀파인 https://klef.{code}.go.kr
 *   EVPN       https://evpn.{code}.go.kr
 * 예외는 아래 urls 에 적고, 설정 화면에서 교육청별로 직접 덮어쓸 수도 있습니다.
 */
const OFFICE_LIST = [
  { code: 'sen', name: '서울특별시교육청', shortName: '서울' },
  { code: 'pen', name: '부산광역시교육청', shortName: '부산' },
  { code: 'dge', name: '대구광역시교육청', shortName: '대구' },
  { code: 'ice', name: '인천광역시교육청', shortName: '인천' },
  { code: 'gen', name: '광주광역시교육청', shortName: '광주' },
  { code: 'dje', name: '대전광역시교육청', shortName: '대전' },
  { code: 'use', name: '울산광역시교육청', shortName: '울산' },
  { code: 'sje', name: '세종특별자치시교육청', shortName: '세종' },
  { code: 'goe', name: '경기도교육청', shortName: '경기' },
  {
    code: 'gwe',
    name: '강원특별자치도교육청',
    shortName: '강원',
    urls: { edufineUrl: 'https://klef.gwe.go.kr/keris_ui/login.do' },
  },
  { code: 'cbe', name: '충청북도교육청', shortName: '충북' },
  { code: 'cne', name: '충청남도교육청', shortName: '충남' },
  { code: 'jbe', name: '전북특별자치도교육청', shortName: '전북' },
  { code: 'jne', name: '전라남도교육청', shortName: '전남' },
  {
    code: 'gbe',
    name: '경상북도교육청',
    shortName: '경북',
    urls: { evpnUrl: 'https://evpn.gbe.kr' },
  },
  { code: 'gne', name: '경상남도교육청', shortName: '경남' },
  { code: 'jje', name: '제주특별자치도교육청', shortName: '제주' },
];

const EDUCATION_OFFICES = OFFICE_LIST.map((o) => {
  const special = o.urls || {};
  return {
    code: o.code,
    name: o.name,
    shortName: o.shortName,
    portalUrl: special.portalUrl || `https://${o.code}.eduptl.kr`,
    neisUrl: special.neisUrl || `https://${o.code}.neis.go.kr`,
    edufineUrl: special.edufineUrl || `https://klef.${o.code}.go.kr`,
    evpnUrl: special.evpnUrl || `https://evpn.${o.code}.go.kr`,
  };
});

function getOfficeByCode(code) {
  const normalized = code === 'kwe' ? 'gwe' : code;
  return EDUCATION_OFFICES.find((o) => o.code === normalized) || null;
}

module.exports = {
  EDUCATION_OFFICES,
  getOfficeByCode,
};
