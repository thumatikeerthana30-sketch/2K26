import mammoth from 'mammoth';
import type { ParsedExamQuestion } from '../types';

const LETTER_TO_INDEX: Record<string, number> = {
  a: 0,
  b: 1,
  c: 2,
  d: 3,
  e: 4,
  f: 5,
  '1': 0,
  '2': 1,
  '3': 2,
  '4': 3,
  'అ': 0,
  'ఆ': 1,
  'ఇ': 2,
  'ఈ': 3,
};

function normalizeAnswerToken(raw: string): number {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[().:,\-\s]+/g, '');
  if (cleaned in LETTER_TO_INDEX) {
    return LETTER_TO_INDEX[cleaned];
  }
  const first = cleaned.charAt(0);
  if (first in LETTER_TO_INDEX) {
    return LETTER_TO_INDEX[first];
  }
  return -1;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function parseAnswerKeyText(text: string): Record<string, number> {
  const answers: Record<string, number> = {};
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip headers like "Questions 51–100" or "No. Answer Bible Reference"
    if (/^(?:Questions|ANSWER\s*KEY|No\.\s+)/i.test(line)) continue;

    // 1. Tab-separated or structured row: "103	D*	ఆదికాండము 9:24"
    const rowMatch = line.match(/^(\d{1,3})[\t\s]+([A-Ea-e1-4అఆఇఈ])\*?(?:[\t\s]+.*)?$/);
    if (rowMatch) {
      const qNum = Number(rowMatch[1]);
      const ansIdx = normalizeAnswerToken(rowMatch[2]);
      if (qNum >= 1 && qNum <= 500 && ansIdx >= 0) {
        answers[String(qNum)] = ansIdx;
        continue;
      }
    }

    // 2. Multiple entries on one line, e.g. "1. A  2. C  3. D  4. B"
    const matches = line.matchAll(
      /(?:^|[\s,;|\t])(\d{1,3})\s*[\.\)\-:–—]?\s*(?:ans(?:wer)?|జవాబు|సమాధానం)?\s*[\-=:]?\s*\(?\s*([A-Ea-e1-4అఆఇఈ])\*?\s*\)?(?=$|[\s,;|\t])/g,
    );
    for (const m of matches) {
      const qNum = Number(m[1]);
      const ansIdx = normalizeAnswerToken(m[2]);
      if (qNum >= 1 && qNum <= 500 && ansIdx >= 0) {
        answers[String(qNum)] = ansIdx;
      }
    }
  }
  return answers;
}

export async function parseDocxToQuestions(
  file: File,
  separateAnswerKeyText?: string,
): Promise<{
  questions: ParsedExamQuestion[];
  warnings: string[];
  detectedAnswerCount: number;
}> {
  const arrayBuffer = await file.arrayBuffer();
  const [rawResult, htmlResult] = await Promise.all([
    mammoth.extractRawText({ arrayBuffer }),
    mammoth.convertToHtml({ arrayBuffer }),
  ]);

  const rawText = rawResult.value || '';
  const htmlText = htmlResult.value || '';

  return parseQuestionsFromTextAndHtml(rawText, htmlText, separateAnswerKeyText);
}

export function parseQuestionsFromTextAndHtml(
  rawText: string,
  htmlText = '',
  separateAnswerKeyText = '',
): {
  questions: ParsedExamQuestion[];
  warnings: string[];
  detectedAnswerCount: number;
} {
  const warnings: string[] = [];

  // Detect bold/underlined/highlighted option lines from HTML (common in Word exam docs)
  const boldLineHints = new Map<string, boolean>();
  if (htmlText) {
    const blocks = htmlText.match(/<(p|li)[^>]*>[\s\S]*?<\/\1>/gi) || [];
    for (const block of blocks) {
      const hasEmphasis = /<(strong|b|u|mark)\b/i.test(block);
      if (hasEmphasis) {
        const plain = stripHtmlTags(block).replace(/\s+/g, ' ').trim();
        if (plain) boldLineHints.set(plain.slice(0, 48), true);
      }
    }
  }

  // Split off a trailing Answer Key section if present
  const keySectionRegex =
    /\n\s*(?:ANSWER\s*KEY|ANSWERS|KEY\s*SHEET|KEY|సమాధానాలు|జవాబులు|జవాబు\s*పత్రం)\s*[:\-–—]?\s*\n/i;
  let bodyText = rawText;
  let trailingKeyText = '';

  const keySplit = rawText.match(keySectionRegex);
  if (keySplit && keySplit.index !== undefined) {
    bodyText = rawText.slice(0, keySplit.index);
    trailingKeyText = rawText.slice(keySplit.index + keySplit[0].length);
  }

  const trailingAnswers = trailingKeyText ? parseAnswerKeyText(trailingKeyText) : {};
  const externalAnswers = separateAnswerKeyText
    ? parseAnswerKeyText(separateAnswerKeyText)
    : {};

  // Parse question blocks
  const lines = bodyText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const questions: ParsedExamQuestion[] = [];
  let current: ParsedExamQuestion | null = null;
  let currentOptionIndex = -1;

  const questionStartRe = /^(?:Q(?:uestion)?\s*|ప్రశ్న\s*)?(\d{1,3})\s*[\.\)\-:–—]\s*(.+)$/i;
  const answerInlineRe =
    /^(?:Ans(?:wer)?|Correct(?:\s+Answer)?|Key|జవాబు|సమాధానం|సరైన\s+సమాధానం|సరైన\s+జవాబు)\s*[:\-–—]?\s*\(?\s*([A-Ea-e1-4అఆఇఈ])\*?\s*\)?/i;
  const optionLineRe = /^\(?\s*([A-Da-dఅఆఇఈ])\s*[\.\)\-:–—]\s*(.+)$/;
  const inlineMultiOptRe =
    /(?:^|\s)\(?([A-Da-d])\)?[\.\):]\s+([^\(\n]+?)(?=\s+\(?[A-Da-d]\)?[\.\):]\s+|$)/g;

  const pushCurrent = () => {
    if (!current) return;
    const qKey = String(current.number);
    if (current.correctIndex < 0 && externalAnswers[qKey] !== undefined) {
      current.correctIndex = externalAnswers[qKey];
    }
    if (current.correctIndex < 0 && trailingAnswers[qKey] !== undefined) {
      current.correctIndex = trailingAnswers[qKey];
    }
    if (current.options.length > 0) {
      questions.push(current);
    }
    current = null;
    currentOptionIndex = -1;
  };

  for (const line of lines) {
    // Skip horizontal dividers and Telugu/English section headings
    if (/^[_\-–—=*]{3,}$/.test(line)) continue;
    if (/^విభాగం\s+\d+/i.test(line)) continue;
    if (/^Section\s+\d+/i.test(line)) continue;
    if (/^Questions\s+\d+\s*[–\-—]\s*\d+/i.test(line)) continue;

    // Check inline answer line first
    const ansMatch = line.match(answerInlineRe);
    if (ansMatch && current) {
      const idx = normalizeAnswerToken(ansMatch[1]);
      if (idx >= 0) current.correctIndex = idx;
      continue;
    }

    // Check new question start
    const qMatch = line.match(questionStartRe);
    if (qMatch) {
      const candidateNum = Number(qMatch[1]);
      // Avoid confusing numbered sub-options (1..4) inside an active question with a new question
      const looksLikeSubOption =
        current !== null &&
        current.options.length < 4 &&
        candidateNum >= 1 &&
        candidateNum <= 4 &&
        candidateNum === current.options.length + 1 &&
        current.number >= 5;

      if (!looksLikeSubOption && candidateNum >= 1 && candidateNum <= 500) {
        pushCurrent();
        current = {
          number: candidateNum,
          text: qMatch[2].trim(),
          options: [],
          correctIndex: -1,
        };
        currentOptionIndex = -1;
        continue;
      }
    }

    if (!current) continue;

    // Check if multiple options appear on a single line like: A) ... B) ... C) ... D) ...
    const multiMatches = Array.from(line.matchAll(inlineMultiOptRe));
    if (multiMatches.length >= 2) {
      for (const mm of multiMatches) {
        let optText = mm[2].trim();
        if (optText.endsWith('*')) {
          optText = optText.slice(0, -1).trim();
          current.correctIndex = current.options.length;
        }
        current.options.push(optText);
      }
      currentOptionIndex = current.options.length - 1;
      continue;
    }

    // Single option line
    const optMatch = line.match(optionLineRe);
    if (optMatch) {
      let optText = optMatch[2].trim();
      const idx = current.options.length;
      if (
        optText.endsWith('*') ||
        /^\*/.test(optMatch[0]) ||
        boldLineHints.has(line.replace(/\s+/g, ' ').trim().slice(0, 48))
      ) {
        optText = optText.replace(/\*+$/g, '').trim();
        if (current.correctIndex < 0) current.correctIndex = idx;
      }
      current.options.push(optText);
      currentOptionIndex = idx;
      continue;
    }

    // Numeric option line inside question (e.g., 1) ... 2) ...)
    const numOptMatch = line.match(/^\(?\s*([1-4])\s*[\.\)\-:]\s*(.+)$/);
    if (numOptMatch && current.options.length < 4) {
      let optText = numOptMatch[2].trim();
      if (optText.endsWith('*')) {
        optText = optText.slice(0, -1).trim();
        if (current.correctIndex < 0) current.correctIndex = current.options.length;
      }
      current.options.push(optText);
      currentOptionIndex = current.options.length - 1;
      continue;
    }

    // Continuation line for question text or last option
    if (currentOptionIndex >= 0 && current.options[currentOptionIndex] !== undefined) {
      current.options[currentOptionIndex] += ' ' + line;
    } else {
      current.text += ' ' + line;
    }
  }

  pushCurrent();

  // Apply external/trailing answer key override if provided
  let detectedAnswerCount = 0;
  questions.forEach((q, idx) => {
    const qKey = String(q.number);
    if (externalAnswers[qKey] !== undefined) {
      q.correctIndex = externalAnswers[qKey];
    }
    if (q.correctIndex >= 0 && q.correctIndex < q.options.length) {
      detectedAnswerCount++;
    } else {
      q.correctIndex = -1;
    }
    // Ensure consecutive numbering display matches sorted question index if duplicates appear
    if (questions.filter((x) => x.number === q.number).length > 1) {
      q.number = idx + 1;
    }
  });

  if (questions.length === 0) {
    warnings.push(
      'No objective questions were detected. Use format: "1. Question text", followed by "A) Option 1", "B) Option 2", "C) Option 3", "D) Option 4", and "Answer: A".',
    );
  } else {
    const missingAns = questions.length - detectedAnswerCount;
    if (missingAns > 0) {
      warnings.push(
        `${missingAns} question(s) do not have a detected answer key yet. You can select them below or paste an Answer Key.`,
      );
    }
  }

  return { questions, warnings, detectedAnswerCount };
}

export function buildSampleTeluguQuestions(): ParsedExamQuestion[] {
  return [
    {
      number: 1,
      text: 'పరిశుద్ధ గ్రంథమైన బైబిలులో మొదటి పుస్తకం ఏది?',
      options: ['ఆదికాండము', 'నిర్గమకాండము', 'లేవీయకాండము', 'సంఖ్యాకాండము'],
      correctIndex: 0,
    },
    {
      number: 2,
      text: 'యేసుక్రీస్తు జన్మించిన పట్టణం ఏది?',
      options: ['నజరేతు', 'బేత్లెహేము', 'యెరూషలేము', 'కపెర్నహూము'],
      correctIndex: 1,
    },
    {
      number: 3,
      text: 'కీర్తనల గ్రంథంలో మొత్తం ఎన్ని కీర్తనలు ఉన్నాయి?',
      options: ['100', '120', '150', '180'],
      correctIndex: 2,
    },
    {
      number: 4,
      text: 'మోషే పది ఆజ్ఞలను ఏ పర్వతం మీద పొందుకున్నాడు?',
      options: ['కర్మెలు పర్వతం', 'ఒలీవ కొండ', 'సీనాయి పర్వతం', 'మోరియా పర్వతం'],
      correctIndex: 2,
    },
    {
      number: 5,
      text: 'యేసుక్రీస్తు యొక్క మొదటి అద్భుతం ఎక్కడ జరిగింది?',
      options: ['కానా వివాహ విందు', 'గలిలయ సముద్రం', 'యెరికో పట్టణం', 'బేతనియ'],
      correctIndex: 0,
    },
  ];
}
