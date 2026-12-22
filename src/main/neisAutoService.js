/**
 * 나이스자동입력기 백엔드 서비스
 * 1) 무의존성 .xlsx (OOXML Spreadsheet) 및 .csv/.tsv 파서 + Excel UTF-8 BOM CSV 내보내기
 * 2) Gemini API 학생별 세특·행특·창체·누가기록·출결 문구 생성 / 바이트 맞춤 축약 / 금지어 순화
 */
const fs = require('fs');
const path = require('path');
const { readZipEntries } = require('./noticeTemplateService');
const { listGeminiModels, extractJsonObject } = require('./docMakerService');
const { calcNeisBytes, parseStudentIdParts, formatStudentNo } = require('../data/neisAutoDefaults');

function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function colLettersToIndex(letters) {
  let idx = 0;
  const up = String(letters || '').toUpperCase();
  for (let i = 0; i < up.length; i++) {
    idx = idx * 26 + (up.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

/**
 * 무의존성 .xlsx 파일 → 2차원 문자열 행 배열 파싱
 */
function parseXlsxRows(fileBuf) {
  const entries = readZipEntries(fileBuf);
  const byName = new Map(entries.map((e) => [e.name.toLowerCase(), e.data]));

  // 1) Shared Strings 테이블 로드
  const sharedStrings = [];
  const ssBuf = byName.get('xl/sharedstrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    const siMatches = ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi);
    for (const m of siMatches) {
      const texts = [];
      for (const tm of m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)) {
        texts.push(decodeXmlEntities(tm[1]));
      }
      sharedStrings.push(texts.join(''));
    }
  }

  // 2) 첫 번째 워크시트 로드
  let sheetBuf = byName.get('xl/worksheets/sheet1.xml');
  if (!sheetBuf) {
    for (const [k, v] of byName.entries()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/.test(k)) {
        sheetBuf = v;
        break;
      }
    }
  }
  if (!sheetBuf) throw new Error('엑셀(.xlsx) 시트 데이터를 찾지 못했습니다.');

  const sheetXml = sheetBuf.toString('utf8');
  const rows = [];
  const rowMatches = sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi);

  for (const rm of rowMatches) {
    const rowArr = [];
    const cellMatches = rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi);
    for (const cm of cellMatches) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const refM = attrs.match(/\br="([A-Z]+)\d+"/i);
      const typeM = attrs.match(/\bt="([^"]+)"/i);
      const colIdx = refM ? colLettersToIndex(refM[1]) : rowArr.length;
      const cellType = typeM ? typeM[1] : '';

      let val = '';
      if (cellType === 's') {
        const vm = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
        const sIdx = vm ? parseInt(vm[1].trim(), 10) : -1;
        val = sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : '';
      } else if (cellType === 'inlineStr') {
        const ts = [];
        for (const tm of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)) {
          ts.push(decodeXmlEntities(tm[1]));
        }
        val = ts.join('');
      } else {
        const vm = inner.match(/<v[^>]*>([\s\S]*?)<\/v>/i);
        val = vm ? decodeXmlEntities(vm[1]) : '';
      }
      rowArr[colIdx] = String(val ?? '').trim();
    }
    if (rowArr.some((c) => c && c.trim().length > 0)) {
      rows.push(rowArr.map((c) => (c === undefined ? '' : c)));
    }
  }

  return rows;
}

/**
 * RFC-4180 호환 CSV / TSV 텍스트 파서 (따옴표 내 줄바꿈·쉼표 지원)
 */
function parseDelimitedText(rawText, forceDelimiter = null) {
  const text = String(rawText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!text.trim()) return [];

  // 탭이 많으면 TSV(엑셀 복사 붙여넣기), 아니면 CSV
  const firstLine = text.split('\n')[0] || '';
  const delim = forceDelimiter || ((firstLine.match(/\t/g) || []).length >= (firstLine.match(/,/g) || []).length && firstLine.includes('\t') ? '\t' : ',');

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);

  return rows;
}

/**
 * 2차원 행 배열 → 학생 명렬 객체 [{ grade, classNo, no, name, keywords, text, date }] 스마트 매핑
 * - 동아리/혼합 학급용 [학년 | 반 | 번호 | 성명 ...] 및 결합 학번(1-3-4, 1학년 3반 4번, 10304) 자동 파싱 지원
 */
function mapRowsToStudents(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const first = rows[0].map((c) => String(c || '').replace(/\s+/g, '').toLowerCase());
  const looksLikeHeader = first.some((h) => /^(?:학년|반|학급|반명|번호|번|순번|학번|성명|이름|학생명|키워드|메모|내용|세특|특기사항|행동특성|누가기록|일자|날짜)/.test(h));

  let gradeIdx = -1;
  let classIdx = -1;
  let gradeClassIdx = -1;
  let noIdx = -1;
  let nameIdx = -1;
  let kwIdx = -1;
  let textIdx = -1;
  let dateIdx = -1;
  let startRow = 0;

  if (looksLikeHeader) {
    startRow = 1;
    first.forEach((h, idx) => {
      if (gradeIdx === -1 && /^(?:학생)?학년$/.test(h)) gradeIdx = idx;
      else if (classIdx === -1 && /^(?:반|학급|반명|학급명|소속반)$/.test(h)) classIdx = idx;
      else if (gradeClassIdx === -1 && /^학년[/·-]?반$/.test(h)) gradeClassIdx = idx;
      else if (noIdx === -1 && /번호|순번|학번|^번$/.test(h)) noIdx = idx;
      else if (nameIdx === -1 && /성명|이름|학생명/.test(h)) nameIdx = idx;
      else if (kwIdx === -1 && /키워드|메모|관찰|요약/.test(h)) kwIdx = idx;
      else if (dateIdx === -1 && /일자|날짜|일시/.test(h)) dateIdx = idx;
      else if (textIdx === -1 && /내용|세특|특기|행동|종합|창체|누가|기록|문구/.test(h)) textIdx = idx;
    });
  } else {
    // 헤더가 없을 때 열 개수·패턴 자동 추정
    const sample = rows.slice(0, 10);
    const colCount = Math.max(...sample.map((r) => r.length));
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

    // [학년, 반, 번호, 성명, ...] 패턴 우선 감지 (동아리 엑셀 복붙)
    const looksLikeGradeClassNoName = colCount >= 4
      && sample.filter((r) => isGradeVal(r[0]) && isClassVal(r[1]) && isNoVal(r[2]) && isKoNameVal(r[3])).length >= threshold;

    if (looksLikeGradeClassNoName) {
      gradeIdx = 0;
      classIdx = 1;
      noIdx = 2;
      nameIdx = 3;
      if (colCount >= 6) {
        kwIdx = 4;
        textIdx = 5;
      } else if (colCount === 5) {
        textIdx = 4;
      }
    } else {
      const col0MostlyId = sample.filter((r) => isCombinedIdVal(r[0])).length >= threshold;
      if (col0MostlyId) {
        noIdx = 0;
        if (colCount >= 4) {
          nameIdx = 1;
          kwIdx = 2;
          textIdx = 3;
        } else if (colCount === 3) {
          nameIdx = 1;
          textIdx = 2;
        } else if (colCount === 2) {
          nameIdx = 1;
        }
      } else if (colCount >= 3) {
        nameIdx = 0;
        kwIdx = 1;
        textIdx = 2;
      } else if (colCount === 2) {
        nameIdx = 0;
        textIdx = 1;
      } else {
        textIdx = 0;
      }
    }
  }

  const out = [];
  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    const rawGrade = gradeIdx >= 0 ? String(r[gradeIdx] || '').trim() : '';
    const rawClass = gradeClassIdx >= 0
      ? String(r[gradeClassIdx] || '').trim()
      : (classIdx >= 0 ? String(r[classIdx] || '').trim() : '');
    const rawNo = noIdx >= 0 ? String(r[noIdx] || '').trim() : '';
    const idParts = parseStudentIdParts(rawNo, rawGrade, rawClass);
    const name = nameIdx >= 0 ? String(r[nameIdx] || '').trim() : '';
    const keywords = kwIdx >= 0 ? String(r[kwIdx] || '').trim() : '';
    const text = textIdx >= 0 ? String(r[textIdx] || '').trim() : '';
    const date = dateIdx >= 0 ? String(r[dateIdx] || '').trim() : '';
    if (!name && !keywords && !text) continue;
    out.push({
      grade: idParts.grade,
      classNo: idParts.classNo,
      no: idParts.no || String(out.length + 1),
      name,
      keywords,
      text,
      date,
    });
  }
  return out;
}

function importStudentsFromFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  let rows = [];

  if (ext === '.xlsx') {
    rows = parseXlsxRows(buf);
  } else {
    // UTF-8 시도 후 깨진 문자() 많으면 EUC-KR(Windows 한글 Excel CSV)로 디코딩
    let txt = buf.toString('utf8');
    const replacementCount = (txt.match(/\uFFFD/g) || []).length;
    if (replacementCount > 2) {
      try {
        txt = new TextDecoder('euc-kr').decode(buf);
      } catch {
        // fallback to utf8
      }
    }
    rows = parseDelimitedText(txt);
  }

  const students = mapRowsToStudents(rows);
  return { students, rawRowCount: rows.length, fileName: path.basename(filePath) };
}

function buildCsvBuffer(students = []) {
  const esc = (v) => {
    const s = String(v ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const hasGradeClass = students.some((st) => st && (st.grade || st.classNo));
  const lines = [hasGradeClass ? '학년,반,번호,성명,키워드,입력내용,바이트,날짜' : '번호,성명,키워드,입력내용,바이트,날짜'];
  for (const st of students) {
    const cols = hasGradeClass
      ? [esc(st.grade || ''), esc(st.classNo || ''), esc(st.no || '')]
      : [esc(st.no || '')];
    lines.push([
      ...cols,
      esc(st.name || ''),
      esc(st.keywords || ''),
      esc(st.text || ''),
      esc(calcNeisBytes(st.text || '')),
      esc(st.date || ''),
    ].join(','));
  }
  // Excel 한글 깨짐 방지 UTF-8 BOM 포함
  return Buffer.from(`\uFEFF${lines.join('\r\n')}`, 'utf8');
}

function buildAuditReportCsvBuffer(auditItems = []) {
  const esc = (v) => {
    const s = String(v ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = ['영역,번호,성명,판정,바이트,최대바이트,검출항목,상세안내,입력내용'];
  for (const it of auditItems) {
    const status = it.isEmpty
      ? '미입력'
      : it.errorCount > 0
        ? `심각(${it.errorCount})`
        : it.warnCount > 0
          ? `주의(${it.warnCount})`
          : '통과';
    const cats = (it.issues || []).map((x) => `[${x.category}] ${x.match || ''}`).join(' / ');
    const tips = (it.issues || []).map((x) => x.tip || '').join(' / ');
    lines.push([
      esc(it.modeFullName || it.modeName || ''),
      esc(formatStudentNo(it)),
      esc(it.name || ''),
      esc(status),
      esc(it.bytes || 0),
      esc(it.maxBytes || 0),
      esc(cats || '이상 없음'),
      esc(tips),
      esc(it.text || ''),
    ].join(','));
  }
  return Buffer.from(`\uFEFF${lines.join('\r\n')}`, 'utf8');
}

// ==================== Gemini AI 생기부 문구 생성 · 바이트 축약 · 금지어 순화 ====================
function buildNeisAiPrompt({ action = 'generate', mode = 'setuk', subArea = 'auto', subject = '', maxBytes = 1500, student = {}, extraInstruction = '', nugaLogs = [] } = {}) {
  const areaNames = {
    setuk: `과목별 세부능력 및 특기사항${subject ? ` (${subject})` : ''}`,
    behavior: '행동특성 및 종합의견',
    creative: `창의적 체험활동 특기사항 (${subArea === 'club' ? '동아리활동' : subArea === 'career' ? '진로활동' : '자율·자치활동'})`,
    creativeNuga: `창의적 체험활동 누가기록 (${subArea === 'club' ? '동아리활동' : subArea === 'career' ? '진로활동' : '자율·자치활동'})`,
    behaviorNuga: '행동특성 및 종합의견 누가기록',
    attendance: '출결 특기사항',
  };
  const areaLabel = areaNames[mode] || areaNames.setuk;
  const targetMaxBytes = Math.max(180, Math.floor(maxBytes * 0.92));
  const targetChars = Math.floor(targetMaxBytes / 3);

  const commonRules = [
    '대한민국 교육부 학교생활기록부 기재요령을 철저히 준수하세요:',
    '1. 반드시 명사형 종결어미(~함., ~임., ~보임., ~드러남., ~기대됨.)로 끝맺으세요. ("~합니다", "~했다" 절대 금지)',
    '2. 학생의 실명(이름)을 본문에 절대 쓰지 말고 주어를 생략하세요.',
    '3. 기재금지 항목 절대 불가: 특정 대학·과기원·교대명, 공인어학/인증시험(TOEIC·SAT·한능검 등), 교외 수상·대회·캠프·장학금·어학연수·논문(R&E)·특허·모의고사 성적, 방과후학교·자율동아리 활동, 부모·친인척 직업/지위, 질병·장애·가정환경 민감정보, 학교폭력 임의 서술, 사교육(학원·과외·인강), 기업·플랫폼·AI·문제집 상호명, URL·외부 강사 실명.',
    '4. 단점이나 보완점을 적을 때는 단정·낙인 표현을 피하고 반드시 변화 가능성과 개선 노력을 함께 서술하세요. 은어·줄임말·이모티콘 금지.',
    `5. 4세대 나이스 3바이트 기준(한글 3B, 영문/공백 1B, 줄바꿈 2B) 최대 ${maxBytes} Byte를 절대 넘지 않도록 작성하세요 (목표 약 ${targetChars}자 / ${targetMaxBytes} Byte 이내).`,
    '6. 반드시 아래 순수 JSON 객체 하나만 반환하세요 (마크다운 코드펜스 금지): {"text":"완성된 생기부 문구"}',
  ];

  if (action === 'trim') {
    return [
      `당신은 대한민국 학교생활기록부(${areaLabel}) 전문 편집가입니다.`,
      ...commonRules,
      `[작업] 아래 초안의 핵심 역량과 구체적 사례는 살리되, 4세대 나이스 기준 ${targetMaxBytes} Byte(한글 약 ${targetChars}자) 이내로 자연스럽게 축약하세요.`,
      `[원본 텍스트 (${calcNeisBytes(student.text || '')} Byte)]\n${student.text || ''}`,
    ].join('\n');
  }

  if (action === 'proofread') {
    return [
      `당신은 대한민국 학교생활기록부(${areaLabel}) 최종 교차·맞춤법·기재요령 정밀 검수관입니다.`,
      '아래 학생 생기부 문구에서 다음 항목을 철저히 점검하고 완벽하게 교정한 결과를 반환하세요:',
      '1. 한국어 맞춤법·오타·띄어쓰기·조사 오류·비문·중복 표현 교정',
      '2. 학생 본인 실명 또는 다른 학생 성명 혼입 여부 확인 및 제거 (주어 생략)',
      '3. 교육부 기재금지 사항(특정 대학·과기원·교대명, 공인어학·인증시험, 교외수상·캠프·장학금·소논문(R&E)·특허·모의고사, 방과후학교·자율동아리, 기업/플랫폼/교재 상호명, 부모·친인척 직업, 질병·장애·가정환경 민감정보, 학교폭력 임의서술, 사교육, URL·외부강사 실명, 은어·단정 표현)을 자연스러운 일반 표현으로 순화',
      '4. 생기부 표준 명사형 종결어미(~함., ~임., ~보임., ~드러남.) 통일 및 마침표 점검',
      `5. 4세대 나이스 3바이트 기준 최대 ${maxBytes} Byte(한글 약 ${Math.floor(maxBytes / 3)}자) 이내 준수`,
      '6. 반드시 아래 순수 JSON 객체 하나만 반환하세요 (마크다운 코드펜스 금지):',
      '{"text":"교정 완료된 최종 생기부 문구","findings":["수정한 오타·문맥·기재요령 항목 요약 1","요약 2"]}',
      student.name ? `[대상 학생 성명 (본문 기재 금지)]: ${student.name}` : '',
      extraInstruction ? `[사전 탐지된 의심 항목]: ${extraInstruction}` : '',
      `[점검 대상 원문]\n${student.text || ''}`,
    ].filter(Boolean).join('\n');
  }

  if (action === 'polish') {
    return [
      `당신은 대한민국 학교생활기록부(${areaLabel}) 기재요령 검수 전문가입니다.`,
      ...commonRules,
      '[작업] 아래 텍스트에서 기재금지어(대학명·상호·교외수상·실명 등)를 자연스러운 일반 표현으로 순화하고, 모든 문장을 품격 있는 생기부 명사형 종결어미(~함., ~보임.)로 다듬어 주세요.',
      student.name ? `[본문에서 제거해야 할 학생 실명]: ${student.name}` : '',
      `[원본 텍스트]\n${student.text || ''}`,
    ].filter(Boolean).join('\n');
  }

  const validNuga = Array.isArray(nugaLogs)
    ? nugaLogs.filter((l) => l && String(l.text || '').trim())
    : [];
  const nugaBlock = validNuga.length > 0
    ? [
      '[학생의 실제 일자별 누가기록 (반드시 사실에 근거해 종합 반영)]',
      ...validNuga.map((l) => {
        const meta = [l.date, l.schedule].filter(Boolean).join(' · ');
        return `- ${meta ? `[${meta}] ` : ''}${String(l.text || '').trim()}`;
      }),
    ].join('\n')
    : '';

  if (action === 'synthesize') {
    const synthGuide = mode === 'behavior'
      ? `위 일자별 행동특성 관찰 누가기록과 교사 메모를 종합하여, 학생의 인성·학습태도·대인관계·공동체 의식·성장 가능성을 입체적으로 드러내는 "행동특성 및 종합의견"(최대 ${maxBytes} Byte 이내)으로 완성해 주세요. 단순 날짜 나열이 아닌 종합적·교육적 평가 문장으로 매끄럽게 엮어 주세요.`
      : '위 일자별 창의적 체험활동 누가기록과 교사 메모를 종합하여, 주요 활동명과 일자(예: 활동명(2026.05.08.))가 자연스럽게 드러나면서 학생의 구체적 역할·참여 과정·배우고 느낀 점·성장이 돋보이는 "창의적 체험활동 특기사항"으로 완성해 주세요. 중복 표현은 정리하고 자연스럽게 연결하세요.';
    return [
      `당신은 대한민국 초·중·고등학교 담임교사의 학교생활기록부(${areaLabel}) 종합의견 작성을 돕는 교육 전문가입니다.`,
      ...commonRules,
      extraInstruction ? `[교사 추가 요청]: ${extraInstruction}` : '',
      nugaBlock,
      student.keywords ? `[교사 추가 관찰 키워드/메모]\n${student.keywords}` : '',
      student.text ? `[참고 기존 작성 본문]\n${student.text}` : '',
      synthGuide,
    ].filter(Boolean).join('\n');
  }

  return [
    `당신은 대한민국 초·중·고등학교 교사의 학교생활기록부(${areaLabel}) 작성을 돕는 교육 전문가입니다.`,
    ...commonRules,
    extraInstruction ? `[교사 추가 요청]: ${extraInstruction}` : '',
    nugaBlock,
    `[학생 관찰 키워드/활동 메모]\n${student.keywords || student.text || ''}`,
    student.text && student.keywords ? `[참고 기존 초안]\n${student.text}` : '',
    validNuga.length > 0
      ? '위 일자별 누가기록과 관찰 키워드를 자연스럽게 종합하여 학생의 구체적인 활동 과정, 태도, 성장과 발전 가능성이 생생하게 드러나는 생기부 문구를 작성해 주세요.'
      : '위 관찰 키워드를 바탕으로 학생의 구체적인 탐구 과정, 태도, 성장과 발전 가능성이 생생하게 드러나는 생기부 문구를 작성해 주세요.',
  ].filter(Boolean).join('\n');
}

async function generateNeisEntryAi({ aiConfig = null, apiKey = '', model = 'auto', action = 'generate', mode = 'setuk', subArea = 'auto', subject = '', maxBytes = 1500, student = {}, extraInstruction = '', nugaLogs = [] }) {
  const { callAiWithFallback, stripThinkingTags } = require('./aiClient');
  const fullPrompt = buildNeisAiPrompt({ action, mode, subArea, subject, maxBytes, student, extraInstruction, nugaLogs });
  const res = await callAiWithFallback({
    aiConfig,
    apiKey,
    model,
    prompt: fullPrompt,
    temperature: action === 'generate' ? 0.55 : 0.25,
    expectJson: true,
    timeoutMs: 28000,
  });

  if (!res.ok) return { ok: false, error: res.error };

  let finalText = '';
  let findings = [];
  try {
    const parsed = extractJsonObject(res.text);
    finalText = String((parsed && parsed.text) || '').trim();
    findings = Array.isArray(parsed && parsed.findings)
      ? parsed.findings.map((f) => String(f || '').trim()).filter(Boolean)
      : [];
  } catch {
    // 일부 무료 모델이 JSON 감싸기 없이 순수 한국어 문장만 반환한 경우 자연스럽게 폴백 수용
    const plain = stripThinkingTags(res.text).replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
    if (plain && !plain.startsWith('{') && /[가-힣]/.test(plain)) {
      finalText = plain;
    }
  }

  if (!finalText) {
    return { ok: false, error: `AI(${res.model}) 응답에서 생성된 문구를 찾지 못했습니다.` };
  }
  return {
    ok: true,
    model: res.model,
    provider: res.provider,
    switchedFrom: res.switchedFrom || '',
    text: finalText,
    bytes: calcNeisBytes(finalText),
    findings,
  };
}

module.exports = {
  parseXlsxRows,
  parseDelimitedText,
  mapRowsToStudents,
  importStudentsFromFile,
  buildCsvBuffer,
  buildAuditReportCsvBuffer,
  generateNeisEntryAi,
};
