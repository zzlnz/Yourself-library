import type { Stage, TopicKey } from '../types/lexiscope';

export interface ReadabilityEstimateResult {
  wordCount: number;
  sentenceCount: number;
  avgSentenceLength: number;
  fkGrade: number;
  lexile: number | null;
  lexileLabel: string;
  isTextSufficient: boolean;
}

const GENERIC_FOLDER_NAMES = new Set([
  'desktop',
  'downloads',
  'download',
  'documents',
  'books',
  'ebooks',
  'ebook',
  'pdf',
  'pdfs',
  'epub',
  'epubs',
  'reading',
  'english',
  'temp',
  'tmp',
  'new folder',
  '桌面',
  '下载',
  '文稿',
  '电子书',
  '书单',
  '新建文件夹',
]);

const SERIES_PATTERNS: Array<{ regex: RegExp; series: string; stageHint?: Stage }> = [
  { regex: /\bnational geographic kids(?:\s+readers)?\b|\bng\s*kids\b/i, series: 'NG Kids Readers' },
  { regex: /\bdk\s+readers\s*(?:l|level\s*)?1\b/i, series: 'DK Readers Level 1', stageHint: 0 },
  { regex: /\bdk\s+readers\b/i, series: 'DK Readers' },
  { regex: /\bdk\s*find\s*out!?\b/i, series: 'DK findout!' },
  { regex: /\bdk\s+eyewitness\b/i, series: 'DK Eyewitness', stageHint: 3 },
  { regex: /\bi\s+survived\b/i, series: 'I Survived', stageHint: 1 },
  { regex: /\bmagic\s+tree\s+house\s+fact\s+tracker\b/i, series: 'Fact Tracker', stageHint: 1 },
  { regex: /\bmagic\s+tree\s+house\b/i, series: 'Magic Tree House', stageHint: 1 },
  { regex: /\bmagic\s+school\s+bus\b/i, series: 'Magic School Bus', stageHint: 1 },
  { regex: /\bwho\s+(?:was|is|were)\b/i, series: 'Who Was', stageHint: 2 },
  { regex: /\bwhat\s+(?:was|is)\b/i, series: 'Who Was', stageHint: 2 },
  { regex: /\bhorrible\s+science\b/i, series: 'Horrible Science', stageHint: 2 },
  { regex: /\bdog\s+man\b/i, series: 'Dog Man', stageHint: 0 },
  { regex: /\bcat\s+kid\s+comic\s+club\b/i, series: 'Cat Kid Comic Club', stageHint: 0 },
];

const TOPIC_KEYWORD_RULES: Array<{ topic: TopicKey; regex: RegExp }> = [
  {
    topic: 'space',
    regex: /\b(space|planet|planets|mars|martian|moon|sun|star|stars|galaxy|universe|astronaut|rocket|solar|cosmos|black hole|asteroid|comet|nasa|orbit|jupiter|saturn|earth in space)\b/i,
  },
  {
    topic: 'ocean',
    regex: /\b(shark|sharks|ocean|oceans|whale|whales|dolphin|dolphins|sea|coral|reef|tide|otter|otters|turtle|turtles|fish|penguin|seal|octopus|squid|deep sea|marine|underwater|titanic)\b/i,
  },
  {
    topic: 'disaster',
    regex: /\b(volcano|volcanoes|storm|storms|hurricane|tornado|earthquake|tsunami|blizzard|flood|wildfire|fire|avalanche|weather|disaster|eruption|lightning|thunder|cyclone|drought|pompeii|survived)\b/i,
  },
  {
    topic: 'engineering',
    regex: /\b(machine|machines|train|trains|truck|trucks|plane|planes|robot|robots|rocket|engine|bridge|car|cars|ship|submarine|firefighter|engineering|invention|inventor|inventor|computer|coding|electric|technology|aviation|building|skyscraper|mega)\b/i,
  },
  {
    topic: 'ancient',
    regex: /\b(pyramid|pyramids|egypt|egyptian|mummy|mummies|dinosaur|dinosaurs|fossil|fossils|t\.?\s*rex|ancient|roman|rome|greek|greece|viking|vikings|medieval|castle|archaeology|prehistoric|ice age|stone age|mayans|aztec|pharaoh|civilization)\b/i,
  },
  {
    topic: 'comic',
    regex: /\b(comic|comics|graphic novel|manga|dog man|captain underpants|cat kid|diary of a wimpy kid|big nate)\b/i,
  },
  {
    topic: 'science',
    regex: /\b(science|nature|animal|animals|insect|insects|bug|bugs|spider|spiders|ant|ants|bee|bees|bird|birds|owl|owls|frog|frogs|bear|bears|lion|lions|panda|pandas|meerkat|koala|giraffe|hedgehog|llama|butterfly|caterpillar|plant|plants|seed|tree|body|human|brain|cell|atom|physics|chemistry|biology|earth|rock|rocks|mineral|gem|energy|evolution|ecology|predator|armor|safari|jane goodall)\b/i,
  },
];

// MetaMetrics 年级中位数蓝思参考折线表（基于 Flesch-Kincaid Grade Level 做平滑插值）
const FK_TO_LEXILE_POINTS: Array<{ grade: number; lexile: number }> = [
  { grade: 0.5, lexile: 260 },
  { grade: 1.0, lexile: 330 },
  { grade: 2.0, lexile: 480 },
  { grade: 3.0, lexile: 620 },
  { grade: 4.0, lexile: 740 },
  { grade: 5.0, lexile: 840 },
  { grade: 6.0, lexile: 930 },
  { grade: 7.0, lexile: 1010 },
  { grade: 8.0, lexile: 1080 },
  { grade: 10.0, lexile: 1200 },
  { grade: 12.0, lexile: 1320 },
  { grade: 14.0, lexile: 1410 },
  { grade: 16.0, lexile: 1450 },
];

const ENGLISH_WORD_REGEX = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;

/**
 * 清洗英文文本（合并断词连字符、折叠多余空白）
 */
export function normalizeEnglishText(rawText: string): string {
  return rawText
    .replace(/\u00a0/g, ' ')
    .replace(/([A-Za-z])-\s*\r?\n\s*([A-Za-z])/g, '$1$2')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * 精确统计英文词数（忽略纯数字与标点）
 */
export function countEnglishWords(text: string): number {
  const matches = text.match(ENGLISH_WORD_REGEX);
  return matches ? matches.length : 0;
}

/**
 * 经典启发式英文音节统计
 */
export function countSyllables(rawWord: string): number {
  const word = rawWord.toLowerCase().replace(/[^a-z]/g, '');
  if (!word) return 0;
  if (word.length <= 3) return 1;

  let trimmed = word;
  // 移除常见不影响音节的词尾
  if (trimmed.endsWith('es') && !trimmed.endsWith('ies') && !trimmed.endsWith('ses') && !trimmed.endsWith('xes') && !trimmed.endsWith('zes') && !trimmed.endsWith('ches') && !trimmed.endsWith('shes')) {
    trimmed = trimmed.slice(0, -2);
  } else if (trimmed.endsWith('ed') && !trimmed.endsWith('ted') && !trimmed.endsWith('ded')) {
    trimmed = trimmed.slice(0, -2);
  } else if (trimmed.endsWith('e') && !trimmed.endsWith('le') && !trimmed.endsWith('ee')) {
    trimmed = trimmed.slice(0, -1);
  }

  const vowelGroups = trimmed.match(/[aeiouy]+/g);
  const count = vowelGroups ? vowelGroups.length : 1;
  return Math.max(1, count);
}

/**
 * 从长文本中均匀抽取代表性片段（超过 15,000 词时取最多 15 段，总计约 8,000–10,000 词）
 */
function sampleTextForReadability(text: string, totalWords: number): string {
  if (totalWords <= 15000) return text;
  const maxSegments = 15;
  const segmentCharLen = Math.max(2500, Math.min(4000, Math.floor((text.length * 0.6) / maxSegments)));
  const usableStart = Math.floor(text.length * 0.05);
  const usableEnd = Math.floor(text.length * 0.95) - segmentCharLen;
  if (usableEnd <= usableStart) return text.slice(0, 45000);

  const segments: string[] = [];
  for (let i = 0; i < maxSegments; i += 1) {
    const start = Math.floor(usableStart + ((usableEnd - usableStart) * i) / (maxSegments - 1));
    segments.push(text.slice(start, start + segmentCharLen));
  }
  return segments.join(' . ');
}

function interpolateFkGradeToLexile(fkGrade: number): number {
  const clamped = Math.max(0.5, Math.min(16, fkGrade));
  for (let i = 0; i < FK_TO_LEXILE_POINTS.length - 1; i += 1) {
    const left = FK_TO_LEXILE_POINTS[i];
    const right = FK_TO_LEXILE_POINTS[i + 1];
    if (clamped >= left.grade && clamped <= right.grade) {
      const ratio = (clamped - left.grade) / (right.grade - left.grade);
      return left.lexile + ratio * (right.lexile - left.lexile);
    }
  }
  return clamped <= 0.5 ? 260 : 1450;
}

/**
 * 基于 Flesch-Kincaid Grade Level + 多音节词比例估算蓝思值（纯本地离线）
 */
export function estimateLexileFromText(rawText: string): ReadabilityEstimateResult {
  const cleanText = normalizeEnglishText(rawText);
  const wordCount = countEnglishWords(cleanText);

  if (wordCount < 40) {
    return {
      wordCount,
      sentenceCount: 0,
      avgSentenceLength: 0,
      fkGrade: 0,
      lexile: null,
      lexileLabel: '未评级',
      isTextSufficient: false,
    };
  }

  const sample = sampleTextForReadability(cleanText, wordCount);
  const sampleWords = sample.match(ENGLISH_WORD_REGEX) ?? [];
  const sampleWordCount = sampleWords.length;
  if (sampleWordCount < 20) {
    return {
      wordCount,
      sentenceCount: 0,
      avgSentenceLength: 0,
      fkGrade: 0,
      lexile: null,
      lexileLabel: '未评级',
      isTextSufficient: false,
    };
  }

  // 统计有效句数（避免把 Mr. / Dr. / e.g. / 缩写句点过度拆句）
  const sanitizedForSentences = sample
    .replace(/\b(?:Mr|Mrs|Ms|Dr|Prof|St|Jr|Sr|vs|etc|e\.g|i\.e)\./gi, '$&')
    .replace(/([A-Za-z])\.([A-Za-z])\./g, '$1$2');
  const rawSentences = sanitizedForSentences
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => countEnglishWords(s) >= 2);
  const sentenceCount = Math.max(1, rawSentences.length);

  const avgSentenceLength = Math.max(2, Math.min(48, sampleWordCount / sentenceCount));

  let totalSyllables = 0;
  let complexWordCount = 0;
  for (const w of sampleWords) {
    const syl = countSyllables(w);
    totalSyllables += syl;
    if (syl >= 3) complexWordCount += 1;
  }

  const avgSyllablesPerWord = totalSyllables / sampleWordCount;
  const complexWordRatio = complexWordCount / sampleWordCount;

  // Flesch-Kincaid Grade Level，再叠加轻微的多音节词汇复杂度修正
  const rawFk = 0.39 * avgSentenceLength + 11.8 * avgSyllablesPerWord - 15.59;
  const complexityAdjust = Math.max(-0.4, Math.min(1.2, (complexWordRatio - 0.08) * 4));
  const fkGrade = Number(Math.max(0.5, Math.min(16, rawFk + complexityAdjust)).toFixed(2));

  const mappedLexile = interpolateFkGradeToLexile(fkGrade);
  const lexile = Math.max(250, Math.min(1450, Math.round(mappedLexile / 10) * 10));

  return {
    wordCount,
    sentenceCount,
    avgSentenceLength: Number(avgSentenceLength.toFixed(1)),
    fkGrade,
    lexile,
    lexileLabel: `~${lexile}L`,
    isTextSufficient: true,
  };
}

/**
 * 清洗电子书文件名作为默认书名（去除扩展名、常见下载站标记与下划线）
 */
export function cleanTitleFromFilename(filename: string): string {
  let name = filename.trim();
  // 去掉路径前缀（若存在）
  name = name.replace(/^.*[\\/]/, '');
  // 去掉扩展名
  name = name.replace(/\.(epub|pdf|mobi|azw3)$/i, '');
  // 去掉常见站点标签与格式标记
  name = name.replace(/\s*\([^)]*(?:z-?lib|libgen|zlib|pdf|epub|retail|scan|b-ok|annas?\s*archive|1lib)[^)]*\)/gi, '');
  name = name.replace(/\s*\[[^\]]*(?:z-?lib|libgen|zlib|pdf|epub|retail|scan|b-ok|eng|english)[^\]]*\]/gi, '');
  name = name.replace(/(?:_|\s+)-(?:z-?lib|libgen).*$/i, '');
  // 下划线转为可读空格
  name = name.replace(/_/g, ' ');
  // 把明显用来分隔单词的点号（两侧非单字母缩写）转换为空格
  name = name.replace(/(?<=[a-zA-Z0-9]{2,})\.(?=[a-zA-Z0-9]{2,})/g, ' ');
  // 去掉首尾残留分隔符
  name = name.replace(/\s*[-–—]+\s*$/g, '').replace(/^\s*[-–—]+\s*/g, '');
  return name.replace(/\s{2,}/g, ' ').trim() || 'Untitled Book';
}

/**
 * 根据书名与所在文件夹名推断系列名称
 */
export function inferSeriesFromContext(
  title: string,
  folderName?: string,
  fallbackSeries = '本地电子书导入'
): string {
  for (const rule of SERIES_PATTERNS) {
    if (rule.regex.test(title)) {
      return rule.series;
    }
  }
  const cleanFolder = folderName?.trim();
  if (cleanFolder && !GENERIC_FOLDER_NAMES.has(cleanFolder.toLowerCase())) {
    return cleanFolder;
  }
  return fallbackSeries.trim() || '本地电子书导入';
}

/**
 * 根据书名（及可选主题文本）推断题材分类
 */
export function inferTopicsFromTitle(title: string, fallback: TopicKey = 'science'): TopicKey[] {
  const matched: TopicKey[] = [];
  for (const rule of TOPIC_KEYWORD_RULES) {
    if (rule.regex.test(title)) {
      matched.push(rule.topic);
    }
  }
  if (matched.length === 0) return [fallback];
  return Array.from(new Set(matched)).slice(0, 2);
}

/**
 * 根据蓝思值与书名线索推断阶段
 */
export function inferStageFromBookInfo(lexile: number | null, title: string): Stage {
  if (/\b(?:level\s*1|l1)\b/i.test(title)) return 0;
  for (const rule of SERIES_PATTERNS) {
    if (rule.stageHint !== undefined && rule.regex.test(title)) {
      return rule.stageHint;
    }
  }
  if (lexile === null) return 1;
  if (lexile < 490) return 0;
  if (lexile <= 670) return 1;
  if (lexile <= 840) return 2;
  return 3;
}
