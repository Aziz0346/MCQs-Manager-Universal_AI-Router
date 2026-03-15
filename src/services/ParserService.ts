import type {
  Question,
  ParseResult,
  ParseIssue,
  Difficulty,
} from "@/lib/types";
import { v4 as uuid } from "uuid";

export const PARSER_VERSION = "1.1.0";
export const VALIDATION_VERSION = "1.0.0";

function tryParseDifficulty(val: string | undefined): Difficulty {
  if (!val) return "medium";
  const lower = val.toLowerCase().trim();
  if (lower === "easy" || lower === "medium" || lower === "hard") return lower;
  return "medium";
}

function buildPartialQuestion(
  data: Partial<Question>,
  datasetId: string,
  rawBlock: string,
  lineStart: number,
  lineEnd: number,
): Partial<Question> {
  return {
    id: uuid(),
    dataset_id: datasetId,
    question: data.question?.trim() || "",
    option_a: data.option_a?.trim() || "",
    option_b: data.option_b?.trim() || "",
    option_c: data.option_c?.trim() || "",
    option_d: data.option_d?.trim() || "",
    correct_option: data.correct_option?.trim().toUpperCase() || "",
    explanation: data.explanation?.trim() || "",
    subject: data.subject?.trim() || "",
    topic: data.topic?.trim() || "",
    topics: Array.isArray(data.topics) ? data.topics : [],
    category: data.category?.trim() || "",
    paper_info: data.paper_info?.trim() || "",
    source_subject: data.source_subject?.trim() || data.subject?.trim() || "",
    difficulty: tryParseDifficulty(data.difficulty),
    tags: Array.isArray(data.tags) ? data.tags : [],
    status: "incomplete",
    integrity_score: 0,
    raw_block_text: rawBlock,
    source_line_start: lineStart,
    source_line_end: lineEnd,
    parser_version: PARSER_VERSION,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

/** Pre-normalize raw content: CRLF → LF, NBSP → space */
function preNormalize(content: string): string {
  return content
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\u00A0/g, " ");
}

/** Helper to create a parse issue with category */
function parseIssue(
  lineStart: number,
  lineEnd: number,
  message: string,
  severity: ParseIssue["severity"],
): ParseIssue {
  return { lineStart, lineEnd, message, severity, category: "parse" };
}

/** Strict question-start pattern: **Q1. or **Q1) */
const Q_START = /^\*\*Q\d+[.)]/;

/** Option line pattern: optional bullet, then A-D (case-insensitive) followed by ) */
const OPTION_RE = /^\s*[-*]?\s*([A-Da-d])\)/;

/** Correct answer line */
const ANSWER_RE = /^\*\*Correct\s+Answer:\*\*\s*(.*)/i;

/** Explanation line */
const EXPLANATION_RE = /^\*\*Explanation:\*\*\s*(.*)/i;

export const ParserService = {
  parse(content: string, datasetId: string, fileName: string): ParseResult {
    const normalized = preNormalize(content);
    const trimmed = normalized.trim();
    const ext = fileName.split(".").pop()?.toLowerCase() || "";

    if (ext === "json" || trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        return this.parseJSON(arr, datasetId, normalized);
      } catch {
        // Fall through to text
      }
    }

    const lines = trimmed.split("\n");
    // More strict CSV detection: must have commas, shouldn't look like a long sentence, and 2nd line should also have similar comma count
    const hasManyCommas = lines[0].split(",").length >= 3;
    const isSentence = lines[0].length > 100 || lines[0].includes("?");
    const matchesSecondLine =
      lines.length > 1 &&
      lines[1].split(",").length === lines[0].split(",").length;

    if (
      ext === "csv" ||
      (lines.length > 1 &&
        hasManyCommas &&
        !isSentence &&
        !lines[0].match(/^\d+[.)]/) &&
        matchesSecondLine)
    ) {
      return this.parseCSV(normalized, datasetId, {});
    }

    if (ext === "md") {
      return this.parseMarkdown(normalized, datasetId);
    }

    return this.parseNumberedText(normalized, datasetId);
  },

  parseMarkdown(content: string, datasetId: string): ParseResult {
    const lines = content.split("\n");
    const issues: ParseIssue[] = [];
    const questions: Partial<Question>[] = [];

    const blockStarts: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (Q_START.test(lines[i].trim())) {
        blockStarts.push(i);
      }
    }

    if (blockStarts.length === 0) {
      return this._markdownFallback(content, datasetId, lines, issues);
    }

    for (let bi = 0; bi < blockStarts.length; bi++) {
      const startIdx = blockStarts[bi];
      const endIdx =
        bi + 1 < blockStarts.length
          ? blockStarts[bi + 1] - 1
          : lines.length - 1;
      const blockLines = lines.slice(startIdx, endIdx + 1);
      const rawBlock = blockLines.join("\n");

      // Fresh state for each block
      let stem = "";
      const options: Record<string, string> = { A: "", B: "", C: "", D: "" };
      let correctAnswer = "";
      let explanation = "";
      const seenLetters = new Set<string>();

      const firstLine = blockLines[0].trim();
      const stemFromFirst = firstLine
        .replace(/^\*\*Q\d+[.)]\s*/, "")
        .replace(/\*\*/g, "")
        .trim();

      let lineIdx = 1;

      if (stemFromFirst.length > 0) {
        stem = stemFromFirst;
      } else {
        const stemParts: string[] = [];
        while (lineIdx < blockLines.length) {
          const line = blockLines[lineIdx].trim();
          if (!line) {
            lineIdx++;
            continue;
          }
          if (
            OPTION_RE.test(line) ||
            ANSWER_RE.test(line) ||
            EXPLANATION_RE.test(line)
          )
            break;
          if (line === "---") {
            lineIdx++;
            continue;
          }
          stemParts.push(line.replace(/\*\*/g, "").trim());
          lineIdx++;
        }
        stem = stemParts.join(" ");
      }

      let capturingExplanation = false;
      const explanationParts: string[] = [];

      for (let li = lineIdx; li < blockLines.length; li++) {
        const line = blockLines[li].trim();

        if (line === "---" || /^#{1,6}\s/.test(line)) continue;

        const optMatch = line.match(OPTION_RE);
        if (optMatch) {
          capturingExplanation = false;
          const letter = optMatch[1].toUpperCase();
          if (seenLetters.has(letter)) {
            issues.push(
              parseIssue(
                startIdx + li + 1,
                startIdx + li + 1,
                `Duplicate option letter ${letter} detected in block at line ${startIdx + 1}`,
                "warning",
              ),
            );
          }
          seenLetters.add(letter);
          const optText = line.replace(OPTION_RE, "").trim();
          options[letter] = optText;
          continue;
        }

        const ansMatch = line.match(ANSWER_RE);
        if (ansMatch) {
          capturingExplanation = false;
          const ansText = ansMatch[1].replace(/\*\*/g, "").trim();

          if (
            /[,&]|\band\b/i.test(ansText) &&
            /[A-Da-d].*[A-Da-d]/.test(ansText)
          ) {
            issues.push(
              parseIssue(
                startIdx + li + 1,
                startIdx + li + 1,
                `Multiple correct answers detected ("${ansText}") — only single-answer MCQs supported`,
                "error",
              ),
            );
          } else {
            const letterMatch = ansText.match(/[A-Da-d]/);
            correctAnswer = letterMatch ? letterMatch[0].toUpperCase() : "";
          }
          continue;
        }

        const explMatch = line.match(EXPLANATION_RE);
        if (explMatch) {
          capturingExplanation = true;
          if (explMatch[1].trim()) explanationParts.push(explMatch[1].trim());
          continue;
        }

        if (capturingExplanation && line) {
          explanationParts.push(line.replace(/\*\*/g, "").trim());
        }
      }

      explanation = explanationParts.join(" ");

      const q = buildPartialQuestion(
        {
          question: stem,
          option_a: options.A,
          option_b: options.B,
          option_c: options.C,
          option_d: options.D,
          correct_option: correctAnswer,
          explanation,
        },
        datasetId,
        rawBlock,
        startIdx + 1,
        endIdx + 1,
      );

      if (!stem) {
        issues.push(
          parseIssue(
            startIdx + 1,
            endIdx + 1,
            `Block at line ${startIdx + 1}: could not extract question stem`,
            "warning",
          ),
        );
      }
      if (!correctAnswer) {
        issues.push(
          parseIssue(
            startIdx + 1,
            endIdx + 1,
            `Block at line ${startIdx + 1}: missing correct answer`,
            "warning",
          ),
        );
      }

      questions.push(q);
    }

    if (questions.length === 0) {
      return this._markdownFallback(content, datasetId, lines, issues);
    }

    return this._buildResult(questions, issues);
  },

  _markdownFallback(
    content: string,
    datasetId: string,
    lines: string[],
    existingIssues: ParseIssue[],
  ): ParseResult {
    const result = this.parseNumberedText(content, datasetId);
    result.issues = [...existingIssues, ...result.issues];

    if (result.totalDetected === 0 && content.trim().length > 0) {
      result.issues.push(
        parseIssue(
          1,
          lines.length,
          "No MCQ pattern detected. Check file formatting.",
          "error",
        ),
      );

      const questionMarks = (content.match(/\?/g) || []).length;
      if (questionMarks >= 5) {
        result.issues.push(
          parseIssue(
            1,
            lines.length,
            `File contains ${questionMarks} question marks but 0 MCQs detected — formatting may not match expected patterns.`,
            "warning",
          ),
        );
      }
    }

    return result;
  },

  parseJSON(
    arr: Record<string, any>[],
    datasetId: string,
    rawContent: string,
  ): ParseResult {
    const issues: ParseIssue[] = [];
    const questions: Partial<Question>[] = [];

    arr.forEach((item, idx) => {
      if (typeof item !== "object" || item === null) {
        issues.push(
          parseIssue(
            idx,
            idx,
            `Item ${idx + 1} is not a valid object`,
            "error",
          ),
        );
        return;
      }

      const mapped: Partial<Question> = {
        question: item.question || item.stem || item.text || "",
        option_a:
          item.option_a || item.optionA || item.a || item.options?.[0] || "",
        option_b:
          item.option_b || item.optionB || item.b || item.options?.[1] || "",
        option_c:
          item.option_c || item.optionC || item.c || item.options?.[2] || "",
        option_d:
          item.option_d || item.optionD || item.d || item.options?.[3] || "",
        correct_option: "", // Resolved below
        explanation: item.explanation || item.rationale || item.solution || "",
        subject: item.subject || item.category || "",
        topic:
          Array.isArray(item.topics) && item.topics.length > 0
            ? item.topics[0]
            : item.topic || "",
        topics: Array.isArray(item.topics) ? item.topics : [],
        category: item.category || "",
        paper_info: item.paper_info || item.paperInfo || "",
        source_subject: item.subject || "",
        difficulty: item.difficulty || "medium",
        tags: Array.isArray(item.tags) ? item.tags : [],
      };

      // Resolve correct_option letter
      let rawAnswer = (
        item.correct_option ||
        item.correctOption ||
        item.correct_answer ||
        item.correctAnswer ||
        item.answer ||
        item.correct ||
        ""
      )
        .toString()
        .trim();
      if (/^[A-D]$/i.test(rawAnswer)) {
        mapped.correct_option = rawAnswer.toUpperCase();
      } else if (rawAnswer) {
        // Try mapping full text answer to option letters
        const normAns = rawAnswer.toLowerCase();
        const opts = [
          { l: "A", v: mapped.option_a },
          { l: "B", v: mapped.option_b },
          { l: "C", v: mapped.option_c },
          { l: "D", v: mapped.option_d },
        ];
        for (const opt of opts) {
          if (opt.v && opt.v.toString().toLowerCase().trim() === normAns) {
            mapped.correct_option = opt.l;
            break;
          }
        }
        // If still not found, keep raw for visibility (Validation will flag it)
        if (!mapped.correct_option)
          mapped.correct_option = rawAnswer.toUpperCase();
      }

      const q = buildPartialQuestion(
        mapped,
        datasetId,
        JSON.stringify(item),
        idx,
        idx,
      );

      if (!mapped.question) {
        issues.push(
          parseIssue(
            idx,
            idx,
            `Item ${idx + 1}: missing question stem`,
            "warning",
          ),
        );
      }

      questions.push(q);
    });

    return this._buildResult(questions, issues);
  },

  parseNumberedText(content: string, datasetId: string): ParseResult {
    const lines = content.split("\n");
    const issues: ParseIssue[] = [];
    const questions: Partial<Question>[] = [];

    const questionBlocks: { start: number; end: number; text: string }[] = [];
    let blockStart = -1;
    let blockLines: string[] = [];

    // If no numbering is found at all, treat the whole content as one potential block
    let hasNumberedStart = false;
    for (const line of lines) {
      if (/^\s*(?:\d+[.)]|Q\d+[:.)])/i.test(line.trim())) {
        hasNumberedStart = true;
        break;
      }
    }

    if (!hasNumberedStart && content.trim().length > 0) {
      questionBlocks.push({
        start: 0,
        end: lines.length - 1,
        text: content.trim(),
      });
    } else {
      for (let i = 0; i <= lines.length; i++) {
        const line = i < lines.length ? lines[i] : "";
        const trimmedLine = line.trim();

        const isNewQuestion = /^\s*(?:\d+[.)]|Q\d+[:.)])/i.test(trimmedLine);
        const isEnd = i === lines.length;

        if ((isNewQuestion || isEnd) && blockStart >= 0) {
          questionBlocks.push({
            start: blockStart,
            end: i - 1,
            text: blockLines.join("\n"),
          });
          blockLines = [];
          blockStart = -1;
        }

        if (isNewQuestion) {
          blockStart = i;
        }

        if (blockStart >= 0 && i < lines.length) {
          blockLines.push(line);
        }
      }
    }

    for (const block of questionBlocks) {
      const text = block.text;

      // ── 1. Extract stem ─────────────────────────────────────────────────────
      // Match from start until we hit an option label or answer/explanation marker
      const stemMatch = text.match(
        /^\s*(?:\d+[.)])?[\s\S]*?(?=\n\s*(?:[A-Da-d][.):\s]|[-*]\s|Correct\s+Answer|Explanation))/i,
      );
      const stem = stemMatch
        ? stemMatch[0]
            .replace(/^\s*(?:\d+[.)])?\s*/, "")
            .replace(/[\r\n]+/g, " ")
            .trim()
        : text
            .split("\n")[0]
            .replace(/^\s*(?:\d+[.)])?\s*/, "")
            .trim();

      // ── 2. Extract lettered options (A) B. C: formats) ──────────────────────
      // Match label on same line or label followed by newline
      const getOption = (char: string) => {
        const sameLine = text
          .match(
            new RegExp(`^\\s*(?:\\(${char}\\)|${char}[.):])\\s*(.*)`, "mi"),
          )?.[1]
          ?.trim();
        if (sameLine) return sameLine;

        // Multi-line: label on own line
        const ownLine = text
          .match(
            new RegExp(
              `^\\s*(?:\\(${char}\\)|${char}[.):]?)\\s*\\n\\s*([\\s\\S]*?)(?=\\n\\s*(?:\\([A-Da-d]\\)|[A-Da-d][.):]|Correct\\s+Answer|Explanation|\\n|$))`,
              "mi",
            ),
          )?.[1]
          ?.trim();
        return ownLine || "";
      };

      let optA = getOption("A");
      let optB = getOption("B");
      let optC = getOption("C");
      let optD = getOption("D");

      // ── 3. Fallback: inline format or dash/bullet ordered options ────────────
      if (!optA && !optB) {
        // Try inline formats: (A) ... (B) ... (C) ... (D) ...
        const inlineM = text.match(
          /(?:\([Aa]\)|[Aa][.)])\s*([\s\S]*?)\s*(?:\([Bb]\)|[Bb][.)])\s*([\s\S]*?)\s*(?:\([Cc]\)|[Cc][.)])\s*([\s\S]*?)\s*(?:\([Dd]\)|[Dd][.)])\s*([\s\S]*?)(?:\r?\n|$)/i,
        );
        if (inlineM) {
          optA = inlineM[1].trim();
          optB = inlineM[2].trim();
          optC = inlineM[3].trim();
          optD = inlineM[4].trim();
        } else {
          const dashOpts = [...text.matchAll(/^\s*[-*]\s+(.+)/gm)]
            .map((m) => m[1].trim())
            .filter(
              (o) =>
                o !== stem &&
                !/^Correct\s+Answer/i.test(o) &&
                !/^Explanation/i.test(o),
            );
          if (dashOpts.length >= 2) {
            optA = dashOpts[0] || "";
            optB = dashOpts[1] || "";
            optC = dashOpts[2] || "";
            optD = dashOpts[3] || "";
          }
        }
      }

      // ── 4. Strip citation markers for answer/explanation parsing ─────────────
      const cleanText = text
        .replace(/\[cite_start\]/gi, "")
        .replace(/\[cite:[^\]]+\]/gi, "");

      // ── 5. Extract correct answer (multi-format) ─────────────────────────────
      const answerRawMatch =
        cleanText.match(
          /\b(?:(?:correct\s+answer)|answer|ans)\b\s*[:-]?\s*([\s\S]*?)(?=(?:\r?\n\s*Explanation|\r?\n\s*$))/i,
        ) ||
        cleanText.match(
          /\b(?:(?:correct\s+answer)|answer|ans)\b\s*[:-]?\s*([\s\S]*?)(\r?\n|$)/i,
        );
      const answerRaw = answerRawMatch ? answerRawMatch[1].trim() : "";
      let answer = "";
      if (answerRaw) {
        // Direct option_[a-d] reference (e.g. from previous bad exports/imports)
        const optionLabelMatch = answerRaw.match(/^option_([a-d])/i);
        if (optionLabelMatch) {
          answer = optionLabelMatch[1].toUpperCase();
        } else {
          // (B) format
          const parenM = answerRaw.match(/^\(([A-Da-d])\)/i);
          if (parenM) {
            answer = parenM[1].toUpperCase();
          } else {
            // B. or B) or B: format at start
            const letterDotM = answerRaw.match(/^([A-Da-d])[.):\s]/i);
            if (letterDotM) {
              answer = letterDotM[1].toUpperCase();
            } else {
              // Bare single letter
              const bareM = answerRaw.match(/^([A-Da-d])$/i);
              if (bareM) {
                answer = bareM[1].toUpperCase();
              } else {
                // Full-text answer — match against option text
                const ansNorm = answerRaw.toLowerCase().trim();
                const optMap: [string, string][] = [
                  ["A", optA],
                  ["B", optB],
                  ["C", optC],
                  ["D", optD],
                ];
                for (const [letter, optText] of optMap) {
                  if (optText && optText.toLowerCase().trim() === ansNorm) {
                    answer = letter;
                    break;
                  }
                }
                // Partial: option contains answer text
                if (!answer) {
                  for (const [letter, optText] of optMap) {
                    if (optText && optText.toLowerCase().includes(ansNorm)) {
                      answer = letter;
                      break;
                    }
                  }
                }
                // Partial: answer text contains option text
                if (!answer) {
                  for (const [letter, optText] of optMap) {
                    if (
                      optText &&
                      ansNorm.includes(optText.toLowerCase().trim()) &&
                      optText.trim().length > 3
                    ) {
                      answer = letter;
                      break;
                    }
                  }
                }
                // Last resort: grab any stray letter A-D in the raw answer text
                if (!answer) {
                  const stray = answerRaw.match(/\b([A-Da-d])\b/i);
                  if (stray) answer = stray[1].toUpperCase();
                }
              }
            }
          }
        }
      }

      // ── 6. Extract explanation ────────────────────────────────────────────────
      const explMatch = cleanText.match(
        /(?:explanation|rationale|reason)\s*[:-]?\s*([\s\S]*?)$/im,
      );
      const explanation = explMatch
        ? explMatch[1]
            .replace(/\[cite[^\]]*\]/gi, "")
            .replace(/\s+/g, " ")
            .trim()
        : "";

      const q = buildPartialQuestion(
        {
          question: stem,
          option_a: optA,
          option_b: optB,
          option_c: optC,
          option_d: optD,
          correct_option: answer,
          explanation,
        },
        datasetId,
        text,
        block.start + 1,
        block.end + 1,
      );

      if (!stem) {
        issues.push(
          parseIssue(
            block.start + 1,
            block.end + 1,
            `Block at line ${block.start + 1}: could not extract question stem`,
            "warning",
          ),
        );
      }
      if (!answer) {
        issues.push(
          parseIssue(
            block.start + 1,
            block.end + 1,
            `Block at line ${block.start + 1}: missing correct answer`,
            "warning",
          ),
        );
      }

      questions.push(q);
    }

    if (questions.length === 0) {
      issues.push(
        parseIssue(
          1,
          lines.length,
          "No questions detected in text format",
          "error",
        ),
      );
    }

    return this._buildResult(questions, issues);
  },

  parseCSV(
    content: string,
    datasetId: string,
    columnMapping: Record<string, string>,
  ): ParseResult {
    console.log("PARSING AS CSV");
    const lines = content.split("\n").filter((l) => l.trim());
    const issues: ParseIssue[] = [];
    const questions: Partial<Question>[] = [];

    if (lines.length < 2) {
      return {
        questions: [],
        totalDetected: 0,
        completeCount: 0,
        incompleteCount: 0,
        flaggedCount: 0,
        duplicateCount: 0,
        confidenceScore: 0,
        issues: [
          parseIssue(
            1,
            1,
            "CSV must have at least a header and one data row",
            "error",
          ),
        ],
      };
    }

    const headers = this._parseCSVLine(lines[0]).map((h) =>
      h.toLowerCase().trim(),
    );

    const mapping: Record<string, number> = {};
    const fieldMap: Record<string, string[]> = {
      question: ["question", "stem", "text", "q"],
      option_a: ["option_a", "optiona", "a", "option a", "opt_a"],
      option_b: ["option_b", "optionb", "b", "option b", "opt_b"],
      option_c: ["option_c", "optionc", "c", "option c", "opt_c"],
      option_d: ["option_d", "optiond", "d", "option d", "opt_d"],
      correct_option: [
        "correct_option",
        "correctoption",
        "answer",
        "correct",
        "ans",
      ],
      explanation: ["explanation", "rationale", "reason"],
      subject: ["subject", "category"],
      topic: ["topic"],
      difficulty: ["difficulty", "level"],
    };

    for (const [field, aliases] of Object.entries(fieldMap)) {
      const customCol = columnMapping[field];
      if (customCol) {
        const idx = headers.indexOf(customCol.toLowerCase());
        if (idx >= 0) mapping[field] = idx;
      } else {
        for (const alias of aliases) {
          const idx = headers.indexOf(alias);
          if (idx >= 0) {
            mapping[field] = idx;
            break;
          }
        }
      }
    }

    for (let i = 1; i < lines.length; i++) {
      const values = this._parseCSVLine(lines[i]);
      const get = (field: string) =>
        mapping[field] !== undefined ? values[mapping[field]] || "" : "";

      const q = buildPartialQuestion(
        {
          question: get("question"),
          option_a: get("option_a"),
          option_b: get("option_b"),
          option_c: get("option_c"),
          option_d: get("option_d"),
          correct_option: get("correct_option"),
          explanation: get("explanation"),
          subject: get("subject"),
          topic: get("topic"),
          difficulty: get("difficulty") as any,
        },
        datasetId,
        lines[i],
        i + 1,
        i + 1,
      );

      questions.push(q);
    }

    return this._buildResult(questions, issues);
  },

  getCSVHeaders(content: string): string[] {
    const firstLine = content.split("\n")[0];
    return firstLine ? this._parseCSVLine(firstLine) : [];
  },

  _parseCSVLine(line: string): string[] {
    const result: string[] = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (char === "," && !inQuotes) {
        result.push(current.trim());
        current = "";
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  },

  _buildResult(
    questions: Partial<Question>[],
    issues: ParseIssue[],
  ): ParseResult {
    const totalDetected = questions.length;
    const completeCount = questions.filter(
      (q) =>
        q.question &&
        q.correct_option &&
        q.option_a &&
        q.option_b &&
        q.option_c &&
        q.option_d,
    ).length;
    const incompleteCount = totalDetected - completeCount;
    const flaggedCount =
      issues.filter((i) => i.severity !== "info").length + incompleteCount;
    const duplicateCount = 0;
    const confidenceScore =
      totalDetected > 0
        ? Math.round(100 - (flaggedCount / totalDetected) * 100)
        : 0;

    return {
      questions,
      totalDetected,
      completeCount,
      incompleteCount,
      flaggedCount,
      duplicateCount,
      confidenceScore: Math.max(0, confidenceScore),
      issues,
    };
  },
};
