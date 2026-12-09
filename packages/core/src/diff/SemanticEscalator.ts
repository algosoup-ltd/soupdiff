import type {
  ComparisonPolicy,
  FindingCategory,
  FindingClassification,
  FindingLocation,
  FindingOperation,
  FindingSeverity,
  NumericDelta,
} from "../types/index.js";

export interface SemanticClassification {
  category: FindingCategory;
  classification: FindingClassification;
  severity: FindingSeverity;
  headline: string;
  ruleId: string;
  ruleRationale: string;
  numericDelta?: NumericDelta;
}

const MODAL_OR_NEGATION_RE =
  /\b(shall\s+not|shall|must\s+not|must|may\s+not|may\s+elect|may|should\s+not|should|not\s+be\s+required|not\s+be\s+repayable|repayable|including|excluding|liable|not\s+liable|unconditional|subject\s+to|exclusive|non-exclusive|irrevocable|revocable)\b/i;

const NEGATION_TOKEN_RE = /\b(not|no|never|without|excluding|unless|except)\b/i;

const CURRENCY_CODE_RE = /\b(USD|GBP|EUR|JPY|CHF|CAD|AUD|SGD|HKD|CNY)\b/;

const DATE_RE =
  /(?:\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b)/i;

const NUMERIC_OR_VALUE_RE =
  /(?:[£$€¥]\s?\d[\d,.]*[kmbKMB]?|\(\s*[£$€¥]?\d[\d,.]*[kmbKMB%]?\s*\)|\b\d+(?:[.,]\d+)?\s?(?:%|bps|pp|x|days?|months?|years?|hrs?|hours?|ms|s|v|mv|c|°c|db|mb|gb|kg|units?)\b|\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\b|\b(?:19|20)\d{2}-\d{2}-\d{2}\b|(?:\+\/-|±)\s*\d+(?:\.\d+)?%?|-?\d+(?:[.,]\d+)?\s*(?:%|C|V|ms|M|K|B|x)\b)/i;

const WHOLE_BLOCK_FINANCIAL_RE =
  /(?:[£$€¥]\s?\d[\d,.]*[kmbKMB]?|\b\d[\d,.]*\s?(?:million|billion|thousand|USD|GBP|EUR|%|bps|pp)\b|\(\s*[£$€¥]\s?\d[\d,.]*[kmbKMB]?\s*\))/i;

const WHOLE_BLOCK_LEGAL_OBLIGATION_RE =
  /\b(indemnif(?:y|ies|ication)|liabilit(?:y|ies)|shall\s+not|must\s+not|shall\s+pay|must\s+pay|liquidated\s+damages|termination\s+for\s+convenience|change\s+of\s+control|governing\s+law|exclusive\s+jurisdiction|irrevocable|unconditional|guarantee|cap\s+on\s+liability|warrant(?:s|y|ies))\b/i;

const DRAFT_COUNTER_RE = /^(?:draft)\s+\d+$/i;

const BARE_NUMBER_RE = /-?\d[\d,.]*/;

function trimForTitle(text: string, maxLen = 48): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

/** Parses first numeric quantity and optional currency/unit from a text snippet. */
function extractSingleNumeric(text: string): { value: number; unit?: string } | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  const parenNeg = /^\(\s*([£$€¥]?)\s*([\d,.]+)\s*([kmbKMB%]?)\s*\)$/.exec(trimmed);
  if (parenNeg) {
    const raw = Number(parenNeg[2]!.replace(/,/g, ""));
    if (!Number.isFinite(raw)) return undefined;
    const mult = multiplierFromSuffix(parenNeg[3]);
    const unit = symbolToUnit(parenNeg[1]) ?? (parenNeg[3] === "%" ? "%" : undefined);
    return { value: -raw * mult, unit };
  }

  const m =
    /([£$€¥])?\s*(-?\d[\d,]*(?:\.\d+)?)\s*([kmbKMB](?![a-z])|%|bps|pp|x|days?|months?|years?|hrs?|hours?|ms|USD|GBP|EUR|JPY|CHF)?/i.exec(
      trimmed,
    );
  if (!m) return undefined;
  const raw = Number(m[2]!.replace(/,/g, ""));
  if (!Number.isFinite(raw)) return undefined;
  const suffix = m[3];
  const mult =
    suffix && /^[kmb]$/i.test(suffix) ? multiplierFromSuffix(suffix) : 1;
  const unit =
    symbolToUnit(m[1]) ??
    (suffix && !/^[kmb]$/i.test(suffix) ? suffix : undefined);
  return { value: raw * mult, unit };
}

function multiplierFromSuffix(suffix?: string): number {
  if (!suffix) return 1;
  const s = suffix.toLowerCase();
  if (s === "k") return 1_000;
  if (s === "m") return 1_000_000;
  if (s === "b") return 1_000_000_000;
  return 1;
}

function symbolToUnit(sym?: string): string | undefined {
  if (sym === "$") return "USD";
  if (sym === "£") return "GBP";
  if (sym === "€") return "EUR";
  if (sym === "¥") return "JPY";
  return undefined;
}

export function parseNumericDelta(beforeText: string, afterText: string): NumericDelta | undefined {
  const a = extractSingleNumeric(beforeText);
  const b = extractSingleNumeric(afterText);
  if (!a && !b) return undefined;
  const unit = b?.unit ?? a?.unit;
  if (a && b) {
    const absDelta = Number((b.value - a.value).toPrecision(12));
    const pctDelta =
      a.value !== 0 ? Number((((b.value - a.value) / Math.abs(a.value)) * 100).toFixed(4)) : undefined;
    return { beforeValue: a.value, afterValue: b.value, unit, absDelta, pctDelta };
  }
  return {
    beforeValue: a?.value,
    afterValue: b?.value,
    unit,
  };
}

function matchPolicyHighTerm(text: string, policy?: ComparisonPolicy): string | undefined {
  if (!policy?.highRiskTerms?.length) return undefined;
  const low = text.toLowerCase();
  for (const term of policy.highRiskTerms) {
    const clean = term.trim().toLowerCase();
    if (clean && low.includes(clean)) return term;
  }
  return undefined;
}

/**
 * T3 Semantic Escalator: deterministically promotes high-stakes legal/financial/engineering
 * changes (modal/negation flips, currency, %, durations, tolerances, dates, policy terms) to HIGH severity.
 */
export function classifyEdit(
  beforeText: string,
  afterText: string,
  contextBefore: string,
  contextAfter: string,
  defaultCategory: FindingCategory = "TEXT_EDIT",
  policy?: ComparisonPolicy,
): SemanticClassification {
  const pairRaw = `${beforeText} ${afterText}`;
  const pairCtx = `${contextBefore} ${contextAfter}`;

  // 0. Custom deterministic policy HIGH-risk terms.
  const policyTerm = matchPolicyHighTerm(pairCtx, policy);
  if (policyTerm) {
    const left = trimForTitle(contextBefore || beforeText);
    const right = trimForTitle(contextAfter || afterText);
    return {
      category: defaultCategory === "TABLE_CELL" ? "TABLE_CELL" : "MODAL_NEGATION",
      classification: "MODAL_NEGATION",
      severity: "HIGH",
      headline: `Policy term changed ("${policyTerm}"): "${left}" → "${right}"`,
      ruleId: "POLICY_HIGH_TERM",
      ruleRationale: `Matched configured highRiskTerms entry "${policyTerm}".`,
    };
  }

  // 1. Modal / obligation / negation polarity flip (highest legal risk).
  const hasNegFlip = NEGATION_TOKEN_RE.test(contextBefore) !== NEGATION_TOKEN_RE.test(contextAfter);
  const hasModalChange =
    MODAL_OR_NEGATION_RE.test(pairRaw) ||
    (hasNegFlip && MODAL_OR_NEGATION_RE.test(pairCtx));

  if (hasModalChange && contextBefore.toLowerCase() !== contextAfter.toLowerCase()) {
    const label = hasNegFlip ? "Obligation negated" : "Obligation modal changed";
    return {
      category: "MODAL_NEGATION",
      classification: "MODAL_NEGATION",
      severity: "HIGH",
      headline: `${label}: "${trimForTitle(contextBefore || beforeText)}" → "${trimForTitle(contextAfter || afterText)}"`,
      ruleId: hasNegFlip ? "CORE_NEGATION_FLIP" : "CORE_MODAL_FLIP",
      ruleRationale: hasNegFlip
        ? "Polarity/negation token changed on an obligation clause."
        : "Contractual obligation modal verb changed (e.g. shall/must/may).",
    };
  }

  // 1b. Currency-code change in headers or units (e.g. "USD" -> "EUR", "GBP" -> "USD").
  const curA = CURRENCY_CODE_RE.exec(contextBefore)?.[1];
  const curB = CURRENCY_CODE_RE.exec(contextAfter)?.[1];
  if ((curA || curB) && curA !== curB) {
    return {
      category: "NUMERIC_EDIT",
      classification: "NUMERIC",
      severity: "HIGH",
      headline: `Currency changed: ${trimForTitle(contextBefore || beforeText)} → ${trimForTitle(contextAfter || afterText)}`,
      ruleId: "CORE_CURRENCY_CHANGE",
      ruleRationale: `Currency denominator changed (${curA ?? "none"} → ${curB ?? "none"}).`,
    };
  }

  // 2. Date edit.
  const isDateChange =
    (DATE_RE.test(contextBefore) || DATE_RE.test(contextAfter)) &&
    contextBefore.toLowerCase() !== contextAfter.toLowerCase();
  if (isDateChange) {
    const left = trimForTitle(contextBefore || beforeText);
    const right = trimForTitle(contextAfter || afterText);
    return {
      category: "NUMERIC_EDIT",
      classification: "DATE",
      severity: "HIGH",
      headline: `Date changed: ${left} → ${right}`,
      ruleId: "CORE_DATE_CHANGE",
      ruleRationale: "Contractual or filing date modified.",
    };
  }

  // 3. Numeric, monetary, percentage, tolerance, or duration edit
  //    (excluding benign draft counter labels like "DRAFT 1 -> DRAFT 2").
  const isBenignDraftCounter =
    DRAFT_COUNTER_RE.test(contextBefore.trim()) && DRAFT_COUNTER_RE.test(contextAfter.trim());
  const numericChanged =
    !isBenignDraftCounter &&
    (NUMERIC_OR_VALUE_RE.test(pairCtx) ||
      (BARE_NUMBER_RE.test(beforeText) && BARE_NUMBER_RE.test(afterText) && beforeText !== afterText));

  if (numericChanged) {
    const numericDelta = parseNumericDelta(contextBefore || beforeText, contextAfter || afterText);
    const minPct = policy?.numericThresholds?.minPctDelta ?? 0;
    const minAbs = policy?.numericThresholds?.minAbsDelta ?? 0;
    const belowPctThreshold =
      minPct > 0 && numericDelta?.pctDelta !== undefined && Math.abs(numericDelta.pctDelta) < minPct;
    const belowAbsThreshold =
      minAbs > 0 && numericDelta?.absDelta !== undefined && Math.abs(numericDelta.absDelta) < minAbs;
    const severity: FindingSeverity = belowPctThreshold || belowAbsThreshold ? "MEDIUM" : "HIGH";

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
      classification: "NUMERIC",
      severity,
      headline: title,
      ruleId: severity === "HIGH" ? "CORE_NUMERIC_DELTA" : "POLICY_NUMERIC_BELOW_THRESHOLD",
      ruleRationale:
        severity === "HIGH"
          ? "Monetary, percentage, unit, or numeric value changed."
          : "Numeric value changed below configured policy escalation threshold.",
      numericDelta,
    };
  }

  // 4. Standard substantive text or table cell edit.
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
    classification: "TEXT",
    severity: "MEDIUM",
    headline,
    ruleId: defaultCategory === "TABLE_CELL" ? "CORE_TABLE_CELL_TEXT" : "CORE_SUBSTANTIVE_TEXT",
    ruleRationale: "Substantive text difference detected.",
  };
}

/**
 * Classifies an entire newly inserted or deleted paragraph/clause/table row so material
 * additions or removals (e.g. a new "$5,000,000" payment clause, a "£9.4M" liability row,
 * or a deleted indemnity) escalate to HIGH rather than hiding at MEDIUM under `--fail-on-high`.
 */
export function classifyWholeBlockPayload(
  text: string,
  operation: Extract<FindingOperation, "INSERT" | "DELETE">,
  location: FindingLocation,
  policy?: ComparisonPolicy,
): {
  severity: FindingSeverity;
  classification: FindingClassification;
  ruleId: string;
  ruleRationale: string;
  numericDelta?: NumericDelta;
} {
  const policyTerm = matchPolicyHighTerm(text, policy);
  if (policyTerm) {
    return {
      severity: "HIGH",
      classification: "MODAL_NEGATION",
      ruleId: "POLICY_HIGH_TERM_BLOCK",
      ruleRationale: `${operation === "INSERT" ? "Inserted" : "Deleted"} block contains policy high-risk term "${policyTerm}".`,
    };
  }

  if (WHOLE_BLOCK_FINANCIAL_RE.test(text)) {
    const parsed = extractSingleNumeric(WHOLE_BLOCK_FINANCIAL_RE.exec(text)?.[0] ?? text);
    return {
      severity: "HIGH",
      classification: "NUMERIC",
      ruleId:
        operation === "INSERT"
          ? "CORE_INSERTED_FINANCIAL_PAYLOAD"
          : "CORE_DELETED_FINANCIAL_PAYLOAD",
      ruleRationale: `${operation === "INSERT" ? "Inserted" : "Deleted"} ${location.toLowerCase()} carries monetary or percentage value.`,
      numericDelta: parsed
        ? operation === "INSERT"
          ? { afterValue: parsed.value, unit: parsed.unit }
          : { beforeValue: parsed.value, unit: parsed.unit }
        : undefined,
    };
  }

  if (WHOLE_BLOCK_LEGAL_OBLIGATION_RE.test(text)) {
    return {
      severity: "HIGH",
      classification: "MODAL_NEGATION",
      ruleId:
        operation === "INSERT"
          ? "CORE_INSERTED_OBLIGATION_BLOCK"
          : "CORE_DELETED_OBLIGATION_BLOCK",
      ruleRationale: `${operation === "INSERT" ? "Inserted" : "Deleted"} ${location.toLowerCase()} introduces or removes a binding legal obligation.`,
    };
  }

  return {
    severity: "MEDIUM",
    classification: "TEXT",
    ruleId:
      location === "TABLE_ROW" || location === "TABLE_WHOLE"
        ? operation === "INSERT"
          ? "CORE_TABLE_ROW_INSERTED"
          : "CORE_TABLE_ROW_DELETED"
        : operation === "INSERT"
          ? "CORE_BLOCK_INSERTED"
          : "CORE_BLOCK_DELETED",
    ruleRationale: `Whole ${location.toLowerCase()} ${operation === "INSERT" ? "inserted" : "deleted"}.`,
  };
}
