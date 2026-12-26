/**
 * 零新增依赖的轻量级 OOXML (.xlsx) 编解码器
 * 基于项目已内置的 jszip，兼容 Excel / WPS / Apple Numbers / Python openpyxl
 */

export function colLettersToIndex(letters: string): number {
  const clean = letters.toUpperCase().replace(/[^A-Z]/g, '');
  let index = 0;
  for (let i = 0; i < clean.length; i += 1) {
    index = index * 26 + (clean.charCodeAt(i) - 64);
  }
  return Math.max(0, index - 1);
}

export function indexToColLetters(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let result = '';
  do {
    result = String.fromCharCode((n % 26) + 65) + result;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return result;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getXmlAttr(tag: string, attrName: string): string | undefined {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`\\b${escaped}\\s*=\\s*["']([^"']*)["']`, 'i');
  const match = tag.match(regex);
  return match ? decodeXmlEntities(match[1]) : undefined;
}

function normalizeZipTargetPath(target: string): string {
  const clean = target.replace(/\\/g, '/').trim();
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '');
  if (clean.startsWith('xl/')) return clean;
  const parts = `xl/${clean}`.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function extractTagText(xml: string, localTagName: string): string {
  const regex = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${localTagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-zA-Z0-9_-]+:)?${localTagName}>`,
    'gi'
  );
  const parts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(match[1]));
  }
  return parts.join('');
}

function parseSharedStrings(xml: string): string[] {
  const result: string[] = [];
  const siRegex = /<(?:[a-zA-Z0-9_-]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?si>/gi;
  let match: RegExpExecArray | null;
  while ((match = siRegex.exec(xml)) !== null) {
    result.push(extractTagText(match[1], 't'));
  }
  return result;
}

/**
 * 解析 .xlsx ArrayBuffer 的首个工作表为二维字符串数组
 * - 精准识别旧版二进制 .xls 与非 zip 损坏文件
 * - 按单元格坐标 r="B3" 映射稀疏列索引，彻底防止空单元格错位
 */
export async function parseXlsxToRows(
  buffer: ArrayBuffer
): Promise<{ sheetName: string; rows: string[][] }> {
  const bytes = new Uint8Array(buffer);
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0
  ) {
    throw new Error('检测到旧版二进制 .xls 文件，暂不支持直接解析；请在 Excel / WPS 中另存为 .xlsx 或 .csv 后上传。');
  }
  if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('文件不是有效的 .xlsx 工作簿，请确认文件未损坏。');
  }

  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(buffer);

  // 1. 定位首个工作表名称与路径
  let sheetName = 'Sheet1';
  let firstSheetRid: string | undefined;

  const workbookEntry = zip.file(/^xl\/workbook\.xml$/i)[0];
  if (workbookEntry) {
    const workbookXml = await workbookEntry.async('string');
    const sheetMatch = workbookXml.match(/<(?:[a-zA-Z0-9_-]+:)?sheet\b[^>]*\/?>/i);
    if (sheetMatch) {
      const tag = sheetMatch[0];
      sheetName = getXmlAttr(tag, 'name') || sheetName;
      firstSheetRid = getXmlAttr(tag, 'r:id') || getXmlAttr(tag, 'id');
    }
  }

  let sheetPath: string | undefined;
  if (firstSheetRid) {
    const relsEntry = zip.file(/^xl\/_rels\/workbook\.xml\.rels$/i)[0];
    if (relsEntry) {
      const relsXml = await relsEntry.async('string');
      const relTags = relsXml.match(/<(?:[a-zA-Z0-9_-]+:)?Relationship\b[^>]*\/?>/gi) ?? [];
      for (const relTag of relTags) {
        if (getXmlAttr(relTag, 'Id') === firstSheetRid) {
          const target = getXmlAttr(relTag, 'Target');
          if (target) {
            sheetPath = normalizeZipTargetPath(target);
            break;
          }
        }
      }
    }
  }

  let sheetEntry = sheetPath ? zip.file(sheetPath) ?? zip.file(new RegExp(`^${escapeRegex(sheetPath)}$`, 'i'))[0] : null;
  if (!sheetEntry) {
    sheetEntry = zip.file(/^xl\/worksheets\/sheet1\.xml$/i)[0] ?? zip.file(/^xl\/worksheets\/sheet[^/]*\.xml$/i)[0] ?? null;
  }
  if (!sheetEntry) {
    throw new Error('未在 .xlsx 工作簿中找到可读取的工作表。');
  }

  // 2. 读取共享字符串表（若存在）
  let sharedStrings: string[] = [];
  const ssEntry = zip.file(/^xl\/sharedStrings\.xml$/i)[0];
  if (ssEntry) {
    const ssXml = await ssEntry.async('string');
    sharedStrings = parseSharedStrings(ssXml);
  }

  // 3. 解析工作表行与单元格（同时支持自闭合 <c .../> 与非自闭合 <c ...>...</c>）
  const sheetXml = await sheetEntry.async('string');
  const rows: string[][] = [];
  const rowRegex = /<(?:[a-zA-Z0-9_-]+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?row>)/gi;
  const cellRegex = /<(?:[a-zA-Z0-9_-]+:)?c\b([^>]*?)(\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?c>)/gi;

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowBody = rowMatch[1] ?? '';
    if (!rowBody) continue;

    const rowValues: string[] = [];
    let nextFallbackCol = 0;

    cellRegex.lastIndex = 0;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const isSelfClosing = cellMatch[2] === '/>';
      const inner = isSelfClosing ? '' : cellMatch[3] ?? '';

      const ref = getXmlAttr(attrs, 'r');
      const colMatch = ref?.match(/^([A-Za-z]+)\d+$/);
      const colIdx = colMatch ? colLettersToIndex(colMatch[1]) : nextFallbackCol;
      nextFallbackCol = colIdx + 1;

      if (isSelfClosing || !inner) {
        if (rowValues[colIdx] === undefined) rowValues[colIdx] = '';
        continue;
      }

      const cellType = getXmlAttr(attrs, 't') ?? '';
      let value = '';

      if (cellType === 's') {
        const rawIdx = extractTagText(inner, 'v').trim();
        const ssIdx = Number(rawIdx);
        value = Number.isInteger(ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.length ? sharedStrings[ssIdx] : '';
      } else if (cellType === 'inlineStr') {
        const isMatch = inner.match(/<(?:[a-zA-Z0-9_-]+:)?is(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?is>/i);
        value = extractTagText(isMatch ? isMatch[1] : inner, 't');
      } else if (cellType === 'str') {
        value = extractTagText(inner, 'v');
      } else if (cellType === 'b') {
        value = extractTagText(inner, 'v').trim() === '1' ? 'TRUE' : 'FALSE';
      } else if (cellType === 'e') {
        value = '';
      } else {
        value = extractTagText(inner, 'v');
      }

      rowValues[colIdx] = value.trim();
    }

    // 补齐空洞并过滤全空行
    let hasContent = false;
    const normalizedRow: string[] = [];
    for (let i = 0; i < rowValues.length; i += 1) {
      const cell = rowValues[i] ?? '';
      if (cell.trim()) hasContent = true;
      normalizedRow.push(cell);
    }
    if (hasContent) {
      rows.push(normalizedRow);
    }
  }

  return { sheetName, rows };
}

/**
 * 构建标准 OOXML (.xlsx) 二进制 Buffer（采用 inlineStr 编码，无需 styles/sharedStrings，体积小且兼容性极佳）
 */
export async function buildSimpleXlsxBuffer(sheetName: string, rows: string[][]): Promise<ArrayBuffer> {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();

  const safeSheetName = (sheetName.trim() || 'Sheet1').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31);

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const sheetRowsXml = rows
    .map((row, rowIdx) => {
      const rNum = rowIdx + 1;
      const cellsXml = row
        .map((val, colIdx) => {
          const text = String(val ?? '');
          const cellRef = `${indexToColLetters(colIdx)}${rNum}`;
          if (!text) return '';
          const preserve = /^\s|\s$/.test(text) ? ' xml:space="preserve"' : '';
          return `<c r="${cellRef}" t="inlineStr"><is><t${preserve}>${escapeXml(text)}</t></is></c>`;
        })
        .filter(Boolean)
        .join('');
      return `<row r="${rNum}">${cellsXml}</row>`;
    })
    .join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('xl/workbook.xml', workbookXml);
  zip.file('xl/_rels/workbook.xml.rels', workbookRelsXml);
  zip.file('xl/worksheets/sheet1.xml', sheetXml);

  return zip.generateAsync({
    type: 'arraybuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
