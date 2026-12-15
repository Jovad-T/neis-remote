/**
 * 공문/품의 메이커 백엔드 서비스
 * 1) 무의존성 표준 OOXML(.docx) 문서 생성기 (MS Word + 한컴오피스 한글 완벽 호환)
 * 2) Gemini API 공문/품의 초안 생성 및 공문체 다듬기 브리지
 */
const zlib = require('zlib');

// ==================== CRC32 & 표준 ZIP 패키저 (.docx용) ====================
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    // Local file header (30 bytes)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localChunks.push(lh, nameBuf, compBuf);

    // Central directory header (46 bytes)
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);

    centralChunks.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, centralDir, eocd]);
}

function escXml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function makePara(text, opts = {}) {
  const {
    bold = false,
    size = 21, // half-points (21 = 10.5pt)
    align = 'left',
    spaceBefore = 40,
    spaceAfter = 60,
    indentLeft = 0,
    color = '0F172A',
    bottomBorder = false,
  } = opts;

  const pPrParts = [
    `<w:jc w:val="${align}"/>`,
    `<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}" w:line="320" w:lineRule="auto"/>`,
  ];
  if (indentLeft > 0) pPrParts.push(`<w:ind w:left="${indentLeft}"/>`);
  if (bottomBorder) {
    pPrParts.push('<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="1E293B"/></w:pBdr>');
  }

  const rPrParts = [
    '<w:rFonts w:ascii="맑은 고딕" w:hAnsi="맑은 고딕" w:eastAsia="맑은 고딕" w:cs="맑은 고딕"/>',
    `<w:sz w:val="${size}"/>`,
    `<w:szCs w:val="${size}"/>`,
    `<w:color w:val="${color}"/>`,
  ];
  if (bold) rPrParts.push('<w:b/>');

  return `<w:p><w:pPr>${pPrParts.join('')}</w:pPr><w:r><w:rPr>${rPrParts.join('')}</w:rPr><w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p>`;
}

function makeTable(headers, rows, colWidths, alignments = []) {
  const borderXml = '<w:tblBorders>'
    + '<w:top w:val="single" w:sz="6" w:space="0" w:color="64748B"/>'
    + '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="64748B"/>'
    + '<w:left w:val="single" w:sz="6" w:space="0" w:color="64748B"/>'
    + '<w:right w:val="single" w:sz="6" w:space="0" w:color="64748B"/>'
    + '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
    + '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
    + '</w:tblBorders>';

  const gridXml = `<w:tblGrid>${colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;

  const makeRow = (cells, isHeader = false, isTotal = false) => {
    const bg = isHeader ? 'EFF6FF' : (isTotal ? 'F8FAFC' : '');
    const tcXml = cells.map((val, idx) => {
      const align = isHeader ? 'center' : (alignments[idx] || 'left');
      const shd = bg ? `<w:shd w:val="clear" w:color="auto" w:fill="${bg}"/>` : '';
      return `<w:tc><w:tcPr><w:tcW w:w="${colWidths[idx] || 1500}" w:type="dxa"/>${shd}<w:vAlign w:val="center"/></w:tcPr>`
        + makePara(String(val ?? ''), {
          bold: isHeader || isTotal,
          size: isHeader ? 19 : 18,
          align,
          spaceBefore: 30,
          spaceAfter: 30,
        })
        + '</w:tc>';
    }).join('');
    return `<w:tr>${tcXml}</w:tr>`;
  };

  const trs = [];
  if (headers && headers.length > 0) trs.push(makeRow(headers, true, false));
  for (const r of rows) {
    if (r && r.__total) trs.push(makeRow(r.cells, false, true));
    else trs.push(makeRow(Array.isArray(r) ? r : [], false, false));
  }

  return `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/>${borderXml}`
    + '<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar>'
    + `</w:tblPr>${gridXml}${trs.join('')}</w:tbl>`;
}

/**
 * 공문/품의 데이터를 MS Word & 한컴오피스 한글 호환 .docx Buffer로 빌드
 */
function buildDocxBuffer(payload = {}) {
  const {
    schoolName = '',
    title = '공문서',
    docType = 'internal',
    metaRows = [],
    bodyLines = [],
    table = null,
    footerLines = [],
  } = payload;

  const blocks = [];

  // 상단 기관명 + 문서 유형 배너
  if (schoolName) {
    blocks.push(makePara(schoolName, { bold: true, size: 28, align: 'center', spaceBefore: 0, spaceAfter: 80, color: '1E3A8A' }));
  }

  // 메타 정보표 (수신, 제목, 기안자 등)
  if (Array.isArray(metaRows) && metaRows.length > 0) {
    blocks.push(makeTable(null, metaRows, [1800, 7560], ['center', 'left']));
    blocks.push(makePara('', { size: 12, spaceBefore: 40, spaceAfter: 40 }));
  } else {
    blocks.push(makePara(title, { bold: true, size: 26, align: 'center', spaceBefore: 40, spaceAfter: 140, bottomBorder: true }));
  }

  // 본문 줄
  for (const line of bodyLines) {
    const raw = String(line || '');
    const leadSpaces = (raw.match(/^ +/) || [''])[0].length;
    const isHeading = /^(?:[1-9]\.|■|□|【)/.test(raw.trim());
    blocks.push(makePara(raw.trimEnd(), {
      bold: isHeading && docType === 'plan',
      size: 21,
      indentLeft: leadSpaces * 110,
      spaceBefore: isHeading ? 80 : 30,
      spaceAfter: 45,
    }));
  }

  // 표 (지출품의 품목표 / 계획서 일정표)
  if (table && Array.isArray(table.headers) && Array.isArray(table.rows) && table.rows.length > 0) {
    blocks.push(makePara('', { size: 10, spaceBefore: 30, spaceAfter: 30 }));
    blocks.push(makeTable(table.headers, table.rows, table.colWidths, table.alignments));
    blocks.push(makePara('', { size: 10, spaceBefore: 30, spaceAfter: 30 }));
  }

  // 하단 (붙임, 발신명의, 담당자 연락처 등)
  for (const fl of footerLines) {
    if (typeof fl === 'object' && fl !== null) {
      blocks.push(makePara(fl.text || '', fl));
    } else {
      blocks.push(makePara(String(fl || ''), { size: 20, spaceBefore: 40, spaceAfter: 40 }));
    }
  }

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:body>'
    + blocks.join('')
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1270" w:bottom="1134" w:left="1270"/></w:sectPr>'
    + '</w:body></w:document>';

  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '</Types>';

  const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>';

  return createZipBuffer([
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: 'word/document.xml', data: documentXml },
  ]);
}

// ==================== Gemini API 공문/품의 초안 생성 & 다듬기 ====================
function buildAiPrompt({ docType, prompt, profile, currentData, mode }) {
  const schoolInfo = `학교명: ${(profile && profile.schoolName) || '○○고등학교'}, 부서: ${(profile && profile.department) || '교무기획부'}`;

  if (mode === 'chat') {
    if (docType === 'pumui') {
      return [
        '당신은 대한민국 학교 교직원의 K-에듀파인 학교회계 지출품의서를 대화로 수정해 주는 행정 전문가입니다.',
        `[${schoolInfo}]`,
        '현재 지출품의 JSON 데이터를 바탕으로 사용자의 수정 요청을 정확히 반영하세요.',
        '- qty, unitPrice는 반드시 숫자(Number)로 유지하세요.',
        '- dueDate는 YYYY-MM-DD 형식(비어 있으면 빈 문자열)으로 유지하세요.',
        '- 반드시 아래 순수 JSON 객체만 출력하세요 (코드펜스 금지):',
        '{"title":"지출품의 제목","budgetCode":"예산과목","reason":"지출 사유","dueDate":"YYYY-MM-DD","vatIncluded":true,"items":[{"name":"품목명","spec":"규격","unit":"개","qty":1,"unitPrice":10000,"note":"비고"}],"note":"비고","reply":"사용자에게 보여줄 1줄 수정 완료 안내"}',
        '',
        `[현재 지출품의 JSON]\n${JSON.stringify(currentData || {}, null, 2)}`,
        '',
        `[사용자 수정 요청]\n${String(prompt || '')}`,
      ].join('\n');
    }

    if (docType === 'plan') {
      return [
        '당신은 대한민국 학교 교직원의 행사·교육활동 계획서 및 결과보고서를 대화로 수정해 주는 행정 전문가입니다.',
        `[${schoolInfo}]`,
        '현재 계획서/결과보고서 JSON 데이터를 바탕으로 사용자의 수정 요청을 정확히 반영하세요.',
        '- 날짜 표기는 "2026. 12. 18.(금)" 형식을 지키세요.',
        '- schedule은 [{"time":"시간/차시","content":"세부 내용","owner":"담당"}] 배열 구조를 유지하세요.',
        '- 반드시 아래 순수 JSON 객체만 출력하세요 (코드펜스 금지):',
        '{"subMode":"plan 또는 report","title":"제목","purpose":"추진 목적","period":"일시/기간","place":"장소","target":"대상","schedule":[{"time":"시간/차시","content":"세부 내용","owner":"담당"}],"budgetSummary":"예산 요약","effectOrResult":"기대효과 또는 추진 결과","nextSteps":"향후 계획 또는 개선점","reply":"사용자에게 보여줄 1줄 수정 완료 안내"}',
        '',
        `[현재 계획서/결과보고서 JSON]\n${JSON.stringify(currentData || {}, null, 2)}`,
        '',
        `[사용자 수정 요청]\n${String(prompt || '')}`,
      ].join('\n');
    }

    return [
      '당신은 대한민국 학교 교직원의 K-에듀파인 공문/품의 문서를 대화로 수정해 주는 행정 전문가입니다.',
      `[${schoolInfo}]`,
      '행정업무운영편람 공문 작성 규정을 반드시 지키면서 사용자의 수정 요청을 정확히 반영하세요:',
      '- 관련 공문은 "1. 관련: 기관명-번호(YYYY. M. D.)호." 형식, 1번과 2번 사이 빈 줄 없음',
      '- 항목 계층 들여쓰기: 1. (0칸) → 가. (2칸) → 1) (4칸) → 가) (6칸)',
      '- 붙임 1개: "붙임  파일명 1부.  끝." / 2개 이상: "붙임  1. ... 1부.\\n      2. ... 1부.  끝." / 붙임 없음: 본문 마지막 줄 뒤에 "  끝."',
      '- 반드시 아래 순수 JSON 객체만 출력하세요 (코드펜스 금지):',
      '{"title":"수정된 제목","body":"수정된 전체 본문(붙임 및 끝. 포함)","reply":"사용자에게 보여줄 1줄 수정 완료 안내"}',
      '',
      `[현재 공문 제목]\n${(currentData && currentData.title) || ''}`,
      `[현재 공문 본문]\n${(currentData && currentData.body) || ''}`,
      '',
      `[사용자 수정 요청]\n${String(prompt || '')}`,
    ].join('\n');
  }

  if (mode === 'polish') {
    return [
      '당신은 대한민국 초·중·고등학교 행정업무(K-에듀파인 공문/지출품의) 전문 작성 도우미입니다.',
      '아래 초안을 한국 행정업무운영편람(공문서 작성법)에 맞는 간결하고 품격 있는 공문체로 다듬어 주세요.',
      '- 계층 번호(1. / 가. / 1) / 가))와 날짜 표기(2026. 12. 18.(금))를 정확히 정리하세요.',
      '- 마지막 "끝." 표기는 시스템이 자동 부착하므로 본문 끝에 "끝."을 중복으로 넣지 마세요.',
      '- 마크다운 코드블록 없이 다듬어진 순수 본문 텍스트만 반환하세요.',
      '',
      `[${schoolInfo}]`,
      '[원본 텍스트]',
      String(prompt || ''),
    ].join('\n');
  }

  const schemas = {
    internal: '{"title":"공문 제목","receiver":"내부결재","related":"관련 공문 또는 근거(없으면 빈 문자열)","body":"1. 관련: ...\\n2. ...\\n  가. 일시: ...\\n  나. 장소: ...","attachments":"붙임 파일 목록(줄바꿈 구분, 없으면 빈 문자열)"}',
    pumui: '{"title":"지출품의 제목","budgetCode":"예산과목(예: 교수학습활동지원 > 일반교과운영 > 교과수업재료비)","reason":"지출 사유","dueDate":"YYYY-MM-DD","vatIncluded":true,"items":[{"name":"품목명","spec":"규격","unit":"개","qty":1,"unitPrice":10000,"note":"비고"}],"note":"검수·계약 등 비고"}',
    plan: '{"subMode":"plan 또는 report","title":"계획서 또는 결과보고서 제목","purpose":"추진 목적","period":"기간/일시","place":"장소","target":"대상","schedule":[{"time":"시간/차시","content":"세부 내용","owner":"담당"}],"budgetSummary":"소요/집행 예산 요약","effectOrResult":"기대효과 또는 추진 결과","nextSteps":"향후 계획 또는 개선점"}',
    external: '{"title":"대외 공문 제목","receiver":"수신처 기관장 귀하","via":"경유(없으면 빈 문자열)","related":"관련 근거(없으면 빈 문자열)","body":"1. 귀 기관의 무궁한 발전을 기원합니다.\\n2. ...\\n  가. ...","attachments":"붙임 파일 목록(줄바꿈 구분)"}',
  };

  return [
    '당신은 대한민국 학교 교직원의 K-에듀파인 공문·지출품의 작성을 돕는 행정 전문가입니다.',
    `[${schoolInfo}]`,
    `문서 유형: ${docType}`,
    '사용자의 메모를 바탕으로 실제 K-에듀파인에 바로 올릴 수 있는 완성도 높은 한국 학교 공문/품의 초안을 작성해 주세요.',
    '규칙:',
    '1. 반드시 아래 JSON 스키마에 맞는 순수 JSON 객체 하나만 출력하세요. (설명 문장이나 ```json 코드펜스 금지)',
    '2. 공문 본문은 행정업무운영편람 계층(1. → 가. → 1))과 날짜 표기(2026. 12. 18.(금))를 준수하세요.',
    '3. 지출품의(pumui)의 qty, unitPrice는 반드시 숫자(Number)로 작성하세요.',
    `JSON 스키마: ${schemas[docType] || schemas.internal}`,
    currentData && currentData.title ? `참고 기존 제목: ${currentData.title}` : '',
    '',
    '[사용자 요청 메모]',
    String(prompt || ''),
  ].filter(Boolean).join('\n');
}

function extractJsonObject(text) {
  const cleaned = String(text || '').replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('AI 응답을 JSON으로 해석하지 못했습니다.');
  }
}

// ==================== Gemini API 최신 모델 자동 조회 & 공문 초안/대화 수정 ====================
const modelCache = { keyHash: '', fetchedAt: 0, models: [] };

function parseGeminiVersionScore(id) {
  const m = String(id || '').match(/gemini-(\d+)(?:\.(\d+))?/i);
  const major = m ? parseInt(m[1], 10) : 0;
  const minor = m && m[2] ? parseInt(m[2], 10) : 0;
  const isFlash = /flash/i.test(id) && !/lite/i.test(id);
  const isFlashLite = /flash-lite|lite/i.test(id);
  const isPro = /pro/i.test(id);
  const isPreview = /preview|exp/i.test(id);
  const isLatestAlias = /-latest$/i.test(id);
  let score = major * 10000 + minor * 1000;
  if (isFlash) score += 300;
  else if (isPro) score += 200;
  else if (isFlashLite) score += 120;
  if (isLatestAlias) score += 50;
  if (isPreview) score -= 40;
  return score;
}

async function listGeminiModels(apiKey, { forceRefresh = false } = {}) {
  const key = String(apiKey || '').trim();
  if (!key) return { ok: false, error: 'Gemini API 키를 먼저 입력해 주세요.', models: [] };

  const keyHash = `${key.slice(0, 6)}:${key.length}`;
  if (!forceRefresh && modelCache.keyHash === keyHash && Date.now() - modelCache.fetchedAt < 10 * 60 * 1000 && modelCache.models.length > 0) {
    return { ok: true, models: modelCache.models, recommended: modelCache.models[0].id };
  }

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const resp = await fetch(endpoint, { signal: controller.signal });
    clearTimeout(timer);

    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = (json && json.error && json.error.message) || `HTTP ${resp.status}`;
      return { ok: false, error: `API 키 확인 필요 (${msg})`, models: [] };
    }

    const rawList = Array.isArray(json.models) ? json.models : [];
    const filtered = rawList
      .filter((m) => {
        const id = String(m.name || '').replace(/^models\//, '');
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) return false;
        if (!/^gemini-/i.test(id)) return false;
        if (/embedding|imagen|veo|tts|audio|live|robotics|computer-use|image-generation|gemma|aqa|bisheng/i.test(id)) return false;
        return true;
      })
      .map((m) => {
        const id = String(m.name || '').replace(/^models\//, '');
        return {
          id,
          displayName: m.displayName || id,
          score: parseGeminiVersionScore(id),
        };
      })
      .sort((a, b) => b.score - a.score || b.id.localeCompare(a.id));

    const unique = [];
    const seen = new Set();
    for (const item of filtered) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      unique.push({ id: item.id, displayName: item.displayName });
      if (unique.length >= 12) break;
    }

    if (unique.length === 0) {
      return { ok: false, error: '사용 가능한 Gemini 텍스트 모델을 찾지 못했습니다.', models: [] };
    }

    modelCache.keyHash = keyHash;
    modelCache.fetchedAt = Date.now();
    modelCache.models = unique;
    return { ok: true, models: unique, recommended: unique[0].id };
  } catch (err) {
    return {
      ok: false,
      error: err && err.name === 'AbortError' ? '모델 목록 조회 시간 초과(12초)' : `네트워크 오류: ${err.message}`,
      models: [],
    };
  }
}

async function generateAiDraft({ apiKey, model = 'auto', docType = 'internal', prompt = '', profile = {}, currentData = {}, mode = 'draft' }) {
  const key = String(apiKey || '').trim();
  if (!key) {
    return { ok: false, error: 'Gemini API 키가 비어 있습니다. 좌측 하단 [✨ AI]에서 무료 Gemini API 키를 입력해 주세요.' };
  }
  if (!String(prompt || '').trim()) {
    return { ok: false, error: '작성할 내용 메모를 먼저 입력해 주세요.' };
  }

  const fullPrompt = buildAiPrompt({ docType, prompt, profile, currentData, mode });
  let modelsToTry = [];
  if (!model || model === 'auto') {
    const live = await listGeminiModels(key);
    if (live.ok && live.models.length > 0) {
      modelsToTry = live.models.slice(0, 3).map((m) => m.id);
    }
    modelsToTry.push('gemini-2.5-flash', 'gemini-2.0-flash');
  } else {
    modelsToTry = [model, 'gemini-2.5-flash', 'gemini-2.0-flash'];
  }
  modelsToTry = modelsToTry.filter((v, i, a) => v && a.indexOf(v) === i);

  let lastErr = 'AI 호출에 실패했습니다.';
  for (const mdl of modelsToTry) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent?key=${encodeURIComponent(key)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: fullPrompt }] }],
          generationConfig: {
            temperature: mode === 'polish' || mode === 'chat' ? 0.25 : 0.45,
            ...(mode === 'draft' || mode === 'chat' ? { responseMimeType: 'application/json' } : {}),
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = (json && json.error && json.error.message) || `HTTP ${resp.status}`;
        lastErr = `Gemini API 오류 (${mdl}): ${msg}`;
        if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
          return { ok: false, error: `API 키를 확인해 주세요 (${msg})` };
        }
        continue;
      }

      const outText = json
        && json.candidates
        && json.candidates[0]
        && json.candidates[0].content
        && Array.isArray(json.candidates[0].content.parts)
        ? json.candidates[0].content.parts.map((p) => p.text || '').join('\n').trim()
        : '';

      if (!outText) {
        lastErr = 'AI가 빈 응답을 반환했습니다.';
        continue;
      }

      if (mode === 'polish') {
        return { ok: true, model: mdl, text: outText };
      }

      const parsed = extractJsonObject(outText);
      return { ok: true, model: mdl, data: parsed };
    } catch (err) {
      lastErr = err && err.name === 'AbortError'
        ? 'AI 응답 시간이 초과되었습니다(25초). 네트워크 상태를 확인해 주세요.'
        : `네트워크 오류: ${err.message}`;
    }
  }

  return { ok: false, error: lastErr };
}

module.exports = {
  buildDocxBuffer,
  listGeminiModels,
  generateAiDraft,
  createZipBuffer,
  escXml,
  extractJsonObject,
};
