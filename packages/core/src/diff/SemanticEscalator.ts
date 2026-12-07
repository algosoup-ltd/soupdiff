import type { FindingCategory, FindingSeverity } from "../types/index.js";

export interface SemanticClassification {
  category: FindingCategory;
  severity: FindingSeverity;
  headline: string;
}

const MODAL_OR_NEGATION_RE =
  /\b(shall\s+not|shall|must\s+not|must|may\s+not|may\s+elect|may|should\s+not|should|not\s+be\s+required|not\s+be\s+repayable|repayable|including|excluding|liable|not\s+liable|unconditional|subject\s+to|exclusive|non-exclusive|irrevocable|revocable)\b/i;

const NEGATION_TOKEN_RE = /\b(not|no|never|without|excluding|unless|except)\b/i;

const NUMERIC_OR_VALUE_RE =
  /(?:[£$€¥]\s?\d[\d,.]*[kmbKMB]?|\(\s*[£$€¥]?\d[\d,.]*[kmbKMB%]?\s*\)|\b\d+(?:[.,]\d+)?\s?(?:%|bps|pp|x|days?|months?|years?|hrs?|hours?|ms|s|v|mv|c|°c|db|mb|gb|kg|units?)\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\b|\b20\d{2}-\d{2}-\d{2}\b|(?:\+\/-|±)\s*\d+(?:\.\d+)?%?|-?\d+(?:[.,]\d+)?\s*(?:%|C|V|ms|M|K|B|x)\b)/i;

const DRAFT_COUNTER_RE = /^(?:draft)\s+\d+$/i;

const BARE_NUMBER_RE = /-?\d[\d,.]*/;

function trimForTitle(text: string, maxLen = 48): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

/**
 * T3 Semantic Escalator: deterministically promotes high-stakes legal/financial/engineering
 * changes (modal/negation flips, currency, %, durations, tolerances, dates) to HIGH severity.
 */
export function classifyEdit(
  beforeText: string,
  afterText: string,
  contextBefore: string,
  contextAfter: string,
  defaultCategory: FindingCategory = "TEXT_EDIT",
): SemanticClassification {
  const pairRaw = `${beforeText} ${afterText}`;
  const pairCtx = `${contextBefore} ${contextAfter}`;

  // 1. Modal / obligation / negation polarity flip (highest legal risk).
  const hasNegFlip = NEGATION_TOKEN_RE.test(contextBefore) !== NEGATION_TOKEN_RE.test(contextAfter);
  const hasModalChange =
    MODAL_OR_NEGATION_RE.test(pairRaw) ||
    (hasNegFlip && MODAL_OR_NEGATION_RE.test(pairCtx));

  if (hasModalChange && contextBefore.toLowerCase() !== contextAfter.toLowerCase()) {
    const label = hasNegFlip ? "Obligation negated" : "Obligation modal changed";
    return {
      category: "MODAL_NEGATION",
      severity: "HIGH",
      headline: `${label}: "${trimForTitle(contextBefore || beforeText)}" → "${trimForTitle(contextAfter || afterText)}"`,
    };
  }

  // 2. Numeric, monetary, percentage, tolerance, duration, or date edit
  //    (excluding benign draft counter labels like "DRAFT 1 -> DRAFT 2").
  const isBenignDraftCounter =
    DRAFT_COUNTER_RE.test(contextBefore.trim()) && DRAFT_COUNTER_RE.test(contextAfter.trim());
  const numericChanged =
    !isBenignDraftCounter &&
    (NUMERIC_OR_VALUE_RE.test(pairCtx) ||
      (BARE_NUMBER_RE.test(beforeText) && BARE_NUMBER_RE.test(afterText) && beforeText !== afterText));

  if (numericChanged) {
    const left = trimForTitle(contextBefore || beforeText);
    const right = trimForTitle(contextAfter || afterText);
    const title =
      left && right
        ? `Value changed: ${left} → ${right}`
        : right
          ? `Value added: ${right}`
          : `Value removed: ${left}`;
    return {
      category: "NUMERIC_EDIT",
      severity: "HIGH",
      headline: title,
    };
  }

  // 3. Standard substantive text or table cell edit.
  const left = trimForTitle(beforeText);
  const right = trimForTitle(afterText);
  const headline =
    left && right
      ? `Text edited: "${left}" → "${right}"`
      : right
        ? `Added: "${right}"`
        : `Removed: "${left}"`;

  return {
    category: defaultCategory,
    severity: "MEDIUM",
    headline,
  };
}
