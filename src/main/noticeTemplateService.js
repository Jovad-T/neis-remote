/**
 * 학교 고유 가정통신문 양식 관리 서비스 (무의존성)
 * - .hwpx (한컴오피스) / .docx (MS Word) ZIP 파싱 → 학교명·슬로건·연락처·교표/배너 이미지 자동 추출
 * - {{제목}}, {{본문}} 등 치환 태그가 포함된 .hwpx / .docx 원본 양식에 내용 직접 채우기
 * - PNG / JPEG 이미지 원본 해상도(px) 읽기 및 userData 내 영구 보관
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { createZipBuffer, escXml } = require('./docMakerService');

// ==================== 무의존성 ZIP 파서 (.hwpx / .docx 공용) ====================
function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('유효한 ZIP 기반 문서(.hwpx/.docx)가 아닙니다.');
  }

  // End of Central Directory (0x06054b50) 뒤에서 탐색
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('ZIP 중앙 디렉터리를 찾지 못했습니다.');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const entries = [];
  let cursor = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > buf.length || buf.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.slice(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    let data = Buffer.alloc(0);
    if (localHeaderOffset + 30 <= buf.length && buf.readUInt32LE(localHeaderOffset) === 0x04034b50) {
      const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const slice = buf.slice(dataStart, dataStart + compSize);
      if (method === 0) {
        data = Buffer.from(slice);
      } else if (method === 8) {
        data = zlib.inflateRawSync(slice);
      }
    }

    entries.push({ name, data });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

// ==================== PNG / JPEG 이미지 크기 파서 (DOCX <w:drawing>용) ====================
function getImageDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return { width: 600, height: 150, ext: 'png', mime: 'image/png' };

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return {
      width: buf.readUInt32BE(16) || 600,
      height: buf.readUInt32BE(20) || 150,
      ext: 'png',
      mime: 'image/png',
    };
  }

  // JPEG signature: FF D8
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = buf.readUInt16BE(i + 5) || 150;
        const width = buf.readUInt16BE(i + 7) || 600;
        return { width, height, ext: 'jpeg', mime: 'image/jpeg' };
      }
      const segLen = buf.readUInt16BE(i + 2);
      if (!segLen || segLen < 2) break;
      i += 2 + segLen;
    }
    return { width: 600, height: 150, ext: 'jpeg', mime: 'image/jpeg' };
  }

  return { width: 600, height: 150, ext: 'png', mime: 'image/png' };
}

function fileToDataUrl(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return '';
    const buf = fs.readFileSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
        ? 'image/webp'
        : ext === '.gif'
          ? 'image/gif'
          : 'image/png';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  }
}

function ensureTemplateDir(userDataPath) {
  const dir = path.join(userDataPath, 'notice-templates');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function stripXmlTags(xml) {
  return String(xml || '')
    .replace(/<\/(?:w:p|hp:p|p)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\r/g, '');
}

/**
 * 첨부한 학교 고유 양식(.hwpx / .docx / .hwp / 이미지)을 userData에 보관하고 메타·이미지 자동 분석
 */
function importSchoolTemplateFile(sourcePath, userDataPath) {
  const ext = path.extname(sourcePath).toLowerCase();
  const origName = path.basename(sourcePath);
  const dir = ensureTemplateDir(userDataPath);
  const savedName = `school-template${ext || '.bin'}`;
  const destPath = path.join(dir, savedName);

  fs.copyFileSync(sourcePath, destPath);

  const result = {
    attachedFilePath: destPath,
    attachedFileName: origName,
    attachedFileExt: ext,
    hasPlaceholders: false,
    foundPlaceholders: [],
    extractedHints: {
      schoolName: '',
      motto: '',
      phone: '',
      address: '',
      noticeNoSample: '',
    },
    extractedLogoPath: '',
    extractedBannerPath: '',
  };

  // .hwpx 또는 .docx는 ZIP 내부 XML과 이미지 자동 분석!
  if (ext === '.hwpx' || ext === '.docx') {
    try {
      const buf = fs.readFileSync(destPath);
      const entries = readZipEntries(buf);

      const xmlTexts = [];
      const imageCandidates = [];

      for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        if (
          (ext === '.docx' && /^word\/(document|header\d+|footer\d+)\.xml$/.test(lower))
          || (ext === '.hwpx' && /^contents\/section\d+\.xml$/.test(lower))
        ) {
          xmlTexts.push(entry.data.toString('utf8'));
        }
        if (
          ((ext === '.docx' && lower.startsWith('word/media/')) || (ext === '.hwpx' && lower.startsWith('bindata/')))
          && /\.(png|jpe?g)$/.test(lower)
          && entry.data.length > 500
          && entry.data.length < 4 * 1024 * 1024
        ) {
          const dim = getImageDimensions(entry.data);
          imageCandidates.push({
            name: entry.name,
            data: entry.data,
            dim,
            ratio: dim.width / Math.max(1, dim.height),
          });
        }
      }

      const fullRawXml = xmlTexts.join('\n');
      const plainText = xmlTexts.map(stripXmlTags).join('\n');
      const lines = plainText.split('\n').map((l) => l.trim()).filter(Boolean);

      // 치환 태그 감지 ({{제목}}, {{본문}} 등)
      const phMatches = new Set();
      for (const m of (fullRawXml + '\n' + plainText).matchAll(/\{\{\s*([가-힣a-zA-Z0-9_]+)\s*\}\}/g)) {
        phMatches.add(m[1]);
      }
      result.foundPlaceholders = Array.from(phMatches);
      result.hasPlaceholders = result.foundPlaceholders.length > 0;

      // 학교명 추출
      const schoolMatch = plainText.match(/([가-힣]{2,14}(?:초등학교|중학교|고등학교|유치원|특수학교))/);
      if (schoolMatch) result.extractedHints.schoolName = schoolMatch[1];

      // 전화번호 추출
      const phoneMatch = plainText.match(/(?:0\d{1,2}[-.)\s]+\d{3,4}[-\s]+\d{4})/);
      if (phoneMatch) result.extractedHints.phone = phoneMatch[0].replace(/\s+/g, '');

      // 발행번호 형식 추출
      const noMatch = plainText.match(/(제\s*\d{4}\s*[-–]\s*\d*\s*호)/);
      if (noMatch) result.extractedHints.noticeNoSample = noMatch[1];

      // 상단 슬로건/교훈 후보 (첫 5줄 중 학교명·가정통신문 아닌 짧은 문구)
      const mottoLine = lines.slice(0, 6).find((l) =>
        l.length >= 6 && l.length <= 28
        && !/가\s*정\s*통\s*신|발행|전화|팩스|수신|제목|제\s*\d{4}/.test(l)
        && (!result.extractedHints.schoolName || !l.includes(result.extractedHints.schoolName)),
      );
      if (mottoLine) result.extractedHints.motto = mottoLine;

      // 주소 후보
      const addrLine = lines.find((l) => /(?:특별시|광역시|특별자치|도)\s+[가-힣]+[시군구]/.test(l) && l.length <= 70);
      if (addrLine) result.extractedHints.address = addrLine;

      // 이미지 후보 분류: 정사각형에 가까운 것은 교표(로고), 가로로 긴 것(비율 >= 2.8)은 상단 배너!
      if (imageCandidates.length > 0) {
        const bannerCand = imageCandidates.find((c) => c.ratio >= 2.8 && c.dim.width >= 300);
        const logoCand = imageCandidates.find((c) => c.ratio >= 0.65 && c.ratio <= 1.65);

        if (bannerCand) {
          const bExt = bannerCand.dim.ext === 'jpeg' ? '.jpg' : '.png';
          const bPath = path.join(dir, `extracted-banner${bExt}`);
          fs.writeFileSync(bPath, bannerCand.data);
          result.extractedBannerPath = bPath;
        }
        if (logoCand) {
          const lExt = logoCand.dim.ext === 'jpeg' ? '.jpg' : '.png';
          const lPath = path.join(dir, `extracted-logo${lExt}`);
          fs.writeFileSync(lPath, logoCand.data);
          result.extractedLogoPath = lPath;
        }
      }
    } catch (err) {
      result.parseWarning = err.message;
    }
  }

  return result;
}

/**
 * 학교 상단 배너 / 교표 이미지 파일을 userData에 저장
 */
function importSchoolImageFile(sourcePath, kind, userDataPath) {
  const dir = ensureTemplateDir(userDataPath);
  const ext = path.extname(sourcePath).toLowerCase() || '.png';
  const safeKind = kind === 'banner' ? 'custom-banner' : 'custom-logo';
  const destPath = path.join(dir, `${safeKind}${ext}`);
  fs.copyFileSync(sourcePath, destPath);
  return {
    filePath: destPath,
    fileName: path.basename(sourcePath),
    dataUrl: fileToDataUrl(destPath),
  };
}

/**
 * {{제목}}, {{본문}} 등 치환 태그가 들어있는 .hwpx / .docx 학교 고유 양식에 실제 내용 채우기
 * (Word/한컴이 run 태그로 {{ 와 제목 }} 을 쪼개놓은 경우까지 보정해 치환)
 */
function fillAttachedTemplateBuffer(templatePath, replacements = {}) {
  const ext = path.extname(templatePath).toLowerCase();
  if (ext !== '.docx' && ext !== '.hwpx') {
    throw new Error('.hwpx 또는 .docx 양식 파일에서만 직접 채우기 저장을 지원합니다.');
  }

  const rawBuf = fs.readFileSync(templatePath);
  const entries = readZipEntries(rawBuf);

  const map = {
    제목: replacements.title || '',
    발행번호: replacements.noticeNo || '',
    수신: replacements.target || '',
    학교명: replacements.schoolName || '',
    담당: replacements.department || '',
    연락처: replacements.contact || '',
    인사말: replacements.greeting || '',
    도입: replacements.intro || '',
    본문: replacements.body || '',
    맺음말: replacements.closing || '',
    발행일: replacements.issueDate || '',
    발신명의: replacements.senderTitle || '',
    회신서: replacements.slipText || '',
    TITLE: replacements.title || '',
    BODY: replacements.body || '',
  };

  let replacedCount = 0;

  const updatedEntries = entries.map((entry) => {
    const lower = entry.name.toLowerCase();
    const isTargetXml = (ext === '.docx' && /^word\/(document|header\d+|footer\d+)\.xml$/.test(lower))
      || (ext === '.hwpx' && /^contents\/section\d+\.xml$/.test(lower));
    if (!isTargetXml) return entry;

    let xml = entry.data.toString('utf8');

    // Run 경계로 쪼개진 {{ 태그 }} 보정 (예: <w:t>{{</w:t></w:r><w:r><w:t>제목</w:t>...)
    if (ext === '.docx') {
      xml = xml.replace(/\{\{(?:<[^>]+>|\s)*([가-힣a-zA-Z0-9_]+)(?:<[^>]+>|\s)*\}\}/g, (_, k) => `{{${k}}}`);
    } else if (ext === '.hwpx') {
      xml = xml.replace(/\{\{(?:<[^>]+>|\s)*([가-힣a-zA-Z0-9_]+)(?:<[^>]+>|\s)*\}\}/g, (_, k) => `{{${k}}}`);
    }

    for (const [key, val] of Object.entries(map)) {
      const token = `{{${key}}}`;
      if (!xml.includes(token)) continue;
      replacedCount++;
      const strVal = String(val || '');
      if (ext === '.docx' && strVal.includes('\n')) {
        const multiXml = strVal
          .split(/\r?\n/)
          .map((ln) => escXml(ln))
          .join('</w:t><w:br/><w:t xml:space="preserve">');
        xml = xml.split(token).join(multiXml);
      } else {
        xml = xml.split(token).join(escXml(strVal));
      }
    }

    return { name: entry.name, data: Buffer.from(xml, 'utf8') };
  });

  return {
    buffer: createZipBuffer(updatedEntries),
    replacedCount,
  };
}

module.exports = {
  readZipEntries,
  getImageDimensions,
  fileToDataUrl,
  importSchoolTemplateFile,
  importSchoolImageFile,
  fillAttachedTemplateBuffer,
};
