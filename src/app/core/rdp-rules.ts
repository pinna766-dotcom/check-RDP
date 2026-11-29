import {
  AccreditationCheckRow,
  AnomalySeverity,
  ControlFinding,
  ControlOutcome,
  ControlSectionResult,
  DocumentRole,
  LoqCheckRow,
  RdpVerificationReport,
  SamplingResponsibility,
} from './rdp-types';

export const OFFICIAL_DISCLAIMER =
  'NOTA: questo controllo è un supporto automatico alla revisione documentale e non sostituisce la validazione tecnica di un responsabile qualità. Non verifica l\'autenticità delle firme, non recupera limiti di legge non esplicitati nel documento, e non costituisce validazione ai fini dell\'accreditamento ISO/IEC 17025.';

export const SIGNATURE_TECHNICAL_LIMIT =
  'Limite tecnico: l\'estrazione testuale da PDF non consente di verificare l\'autenticità grafica di una firma manoscritta o la sua validità legale; il controllo rileva esclusivamente se il campo testuale nella sezione dedicata risulta compilato o vuoto.';

export const MAX_PDF_SIZE_BYTES = 15 * 1024 * 1024;
export const MAX_DOCUMENTS_PER_REQUEST = 10;

export interface LoqEvaluationResult {
  outcome: ControlOutcome;
  threshold: number | null;
  ratioPercent: number | null;
  note: string;
}

/**
 * Control 5: Regola LDQ / LOQ — applicata e verificata per tutti i parametri dell'RDP.
 * Verifica LDQ/LOQ <= (limite di legge / 10) quando il limite di legge è esplicitamente riportato nel PDF.
 */
export function evaluateLoqRule(
  loqValue: number | null | undefined,
  legalLimitValue: number | null | undefined,
): LoqEvaluationResult {
  if (
    legalLimitValue === null ||
    legalLimitValue === undefined ||
    !Number.isFinite(legalLimitValue) ||
    legalLimitValue <= 0
  ) {
    return {
      outcome: 'NON VERIFICABILE',
      threshold: null,
      ratioPercent: null,
      note: 'Limite di legge non esplicitamente riportato nel documento per questo parametro.',
    };
  }

  if (
    loqValue === null ||
    loqValue === undefined ||
    !Number.isFinite(loqValue) ||
    loqValue < 0
  ) {
    return {
      outcome: 'NON VERIFICABILE',
      threshold: Number((legalLimitValue / 10).toPrecision(6)),
      ratioPercent: null,
      note: 'LDQ / LOQ non esplicitato numericamente nel documento a fronte del limite dichiarato.',
    };
  }

  const threshold = Number((legalLimitValue / 10).toPrecision(6));
  const ratioPercent = Number(((loqValue / legalLimitValue) * 100).toFixed(2));

  // Floating-point safe comparison (1e-12 epsilon)
  if (loqValue <= legalLimitValue / 10 + 1e-12) {
    return {
      outcome: 'CONFORME',
      threshold,
      ratioPercent,
      note: `LDQ/LOQ pari al ${ratioPercent}% del limite (soglia <= 10%).`,
    };
  }

  return {
    outcome: 'ANOMALIA',
    threshold,
    ratioPercent,
    note: `LDQ/LOQ (${loqValue}) supera 1/10 del limite dichiarato (${threshold}); rapporto LDQ/Limite = ${ratioPercent}%.`,
  };
}

/**
 * Parses an Italian/English numeric token handling decimal commas ("0,05"),
 * thousands separators ("1.200" or "1.200,5"), and scientific notation ("1,0e-3").
 */
function parseLocalizedNumber(token: string): number | null {
  let cleaned = token.trim().replace(/\s+/g, '');
  if (!cleaned) return null;

  // Italian thousands + decimal comma: e.g. "1.200,5" -> "1200.5"
  if (/^\d{1,3}(?:\.\d{3})+,\d+(?:[eE][+-]?\d+)?$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(?:\.\d{3})+$/.test(cleaned)) {
    // Pure thousands grouping like "1.000" or "1.200"
    cleaned = cleaned.replace(/\./g, '');
  } else {
    cleaned = cleaned.replace(',', '.');
  }

  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface ParsedLessThanResult {
  value: number;
  symbol: string;
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+',
};

function normalizeSuperscripts(raw: string): string {
  return raw.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]/g, (ch) => SUPERSCRIPT_MAP[ch] ?? ch);
}

/**
 * Parses analytical results expressed as a "less than" bound rather than an exact value:
 * "< 0,05", "<0.05 mg/L", "≤ 0,02", "<= 0.1", "‹ 0,05", "＜ 0,05", "&lt; 0,05",
 * "< LDQ (0,05)", "< LOQ: 0,05", "< di 0,05", "inferiore a 0,05", "inf. a 0,05",
 * "minore di 0,05", "< 1,5 x 10^-3", "< 1,0e-3", "< 0,05*".
 * Returns null for exact numeric values ("4,8"), ranges ("5,5 - 9,5"), or non-numeric strings.
 */
export function parseLessThanResultValue(
  displayText: string | null | undefined,
): ParsedLessThanResult | null {
  if (!displayText) return null;
  const cleaned = normalizeSuperscripts(
    displayText
      .replace(/\u00A0|\u2009|\u202F/g, ' ')
      .replace(/&lt;/gi, '<')
      .replace(/&le;/gi, '≤')
      .trim(),
  );
  if (!cleaned) return null;

  // Ignore min-max ranges like "5,5 - 9,5" (still allow negative exponents like "1,0e-3" or "10^-3")
  if (/(?<![eE^])\d\s*[-–]\s*\d/.test(cleaned) && !/\b10\s*\^?\s*[-–]\s*\d/.test(cleaned)) {
    return null;
  }

  const prefixPattern =
    '^(<=|≤|≦|<|‹|＜|inferiore\\s+al?\\b|inf\\.?\\s*al?\\b|minore\\s+di\\b|min\\.?\\s*di\\b|al\\s+di\\s+sotto\\s+di\\b)';
  const prefixMatch = cleaned.match(new RegExp(prefixPattern, 'i'));
  if (!prefixMatch) return null;

  const rawSymbol = prefixMatch[1].trim();
  const remainder = cleaned.slice(prefixMatch[0].length).trim();

  // Strip optional connector/label such as "di", "LDQ", "LOQ", "L.Q.", "LOD", parentheses, ":", "="
  const afterLabel = remainder
    .replace(
      /^(?:di\b\s*)?(?:(?:(?:al\s+)?(?:l\.?\s*d\.?\s*q\.?|l\.?\s*o\.?\s*q\.?|l\.?\s*q\.?|l\.?\s*o\.?\s*d\.?|l\.?\s*r\.?|limite\s+di\s+(?:quantificazione|rilevabilit[àa])))\s*[:=\-–]?\s*)?\(?\s*/i,
      '',
    )
    .trim();

  const numToken = '(\\d+(?:\\.\\d{3})*(?:[.,]\\d+)?(?:[eE][+-]?\\d+)?)';
  const sciTenMatch = afterLabel.match(
    new RegExp(`^${numToken}\\s*(?:[x×*]\\s*10\\s*\\^?\\s*([+-]?\\d+))?`, 'i'),
  );
  if (!sciTenMatch) return null;

  const baseVal = parseLocalizedNumber(sciTenMatch[1]);
  if (baseVal === null || baseVal <= 0) return null;

  const exponent = sciTenMatch[2] !== undefined ? Number(sciTenMatch[2]) : null;
  const finalValue =
    exponent !== null && Number.isFinite(exponent)
      ? Number((baseVal * Math.pow(10, exponent)).toPrecision(12))
      : baseVal;
  if (!Number.isFinite(finalValue) || finalValue <= 0) return null;

  let symbol = rawSymbol;
  if (rawSymbol === '‹' || rawSymbol === '＜') symbol = '<';
  else if (rawSymbol === '≦') symbol = '≤';
  else if (/^inf/i.test(rawSymbol)) symbol = 'inferiore a';
  else if (/^min/i.test(rawSymbol)) symbol = 'minore di';
  else if (/^al\s+di\s+sotto/i.test(rawSymbol)) symbol = 'al di sotto di';

  return {value: finalValue, symbol};
}

/**
 * Extracts a numeric LDQ/LOQ or legal limit value from Italian/English display strings
 * such as "< 0,05 mg/L", "0.25", "<= 1.200 mg/L", "< 1,0e-3 mg/L", "max 160 mg/L".
 * When requireLessThanPrefix is true (used on measured values), extracts only
 * values prefixed by "<", "≤", "<=", "‹", "inferiore a", etc. (indicating a below-LDQ result).
 */
export function parseNumericLoqFromText(
  displayText: string | null | undefined,
  requireLessThanPrefix = false,
): number | null {
  if (!displayText) return null;
  const lessThan = parseLessThanResultValue(displayText);
  if (lessThan !== null) {
    return lessThan.value;
  }
  if (requireLessThanPrefix) {
    return null;
  }

  const trimmed = displayText.replace(/\u00A0|\u2009|\u202F/g, ' ').trim();
  if (!trimmed) return null;

  // Ignore ranges like "5,5 - 9,5" or "6.5-8.5" (but allow negative exponents like "1,0e-3")
  if (/(?<![eE])\d\s*[-–]\s*\d/.test(trimmed)) {
    return null;
  }

  const numToken = '(\\d+(?:\\.\\d{3})*(?:[.,]\\d+)?(?:[eE][+-]?\\d+)?)';
  const pattern = new RegExp(`^(?:max\\.?|fino\\s+a|limite\\s*[:=]?\\s*)?\\s*${numToken}`, 'i');

  const match = trimmed.match(pattern);
  if (!match) return null;

  return parseLocalizedNumber(match[1]);
}

/**
 * Parses a min-max numeric range from strings like "5,5 - 9,5 unità pH" or "6.5–8.5".
 */
export function parseNumericRangeFromText(
  displayText: string | null | undefined,
): {min: number; max: number} | null {
  if (!displayText) return null;
  const trimmed = displayText.trim();
  if (!trimmed) return null;

  const numToken = '(\\d+(?:\\.\\d{3})*(?:[.,]\\d+)?)';
  const match = new RegExp(`${numToken}\\s*[-–]\\s*${numToken}`).exec(trimmed);
  if (!match) return null;

  const min = parseLocalizedNumber(match[1]);
  const max = parseLocalizedNumber(match[2]);
  if (min === null || max === null || min > max) return null;
  return {min, max};
}

/**
 * Deterministically evaluates whether a measured analytical result exceeds an explicitly
 * declared legal limit (either upper-bound or min-max range) from the RDP PDF.
 * Results expressed as "< X" / "≤ X" are below quantification and never exceed the limit.
 */
export function evaluateValueAgainstLimit(
  valueDisplay: string | null | undefined,
  unit: string | null | undefined,
  legalLimitValue: number | null | undefined,
  legalLimitDisplay: string | null | undefined,
): {exceeds: boolean; note?: string} {
  const trimmedVal = (valueDisplay || '').trim();
  if (!trimmedVal || trimmedVal === '—') {
    return {exceeds: false};
  }

  // Below-LDQ results ("< 0,05", "≤ 0,1", "< LDQ (0,05)", "inferiore a ...") do not exceed a positive limit
  if (parseLessThanResultValue(trimmedVal) !== null) {
    return {exceeds: false};
  }

  const measuredRaw = parseNumericLoqFromText(trimmedVal, false);
  if (measuredRaw === null) {
    return {exceeds: false};
  }

  // 1. Check min-max range limit (e.g. pH "5,5 - 9,5")
  const range = parseNumericRangeFromText(legalLimitDisplay);
  if (range) {
    if (measuredRaw < range.min - 1e-12 || measuredRaw > range.max + 1e-12) {
      return {
        exceeds: true,
        note: `Valore fuori intervallo (${trimmedVal} rispetto a ${range.min}–${range.max}).`,
      };
    }
    return {exceeds: false};
  }

  // 2. Check upper-bound legal limit
  const resolvedLimit =
    typeof legalLimitValue === 'number' && Number.isFinite(legalLimitValue) && legalLimitValue > 0
      ? legalLimitValue
      : parseNumericLoqFromText(legalLimitDisplay, false);

  if (resolvedLimit === null || resolvedLimit <= 0) {
    return {exceeds: false};
  }

  const cleanUnit = (unit || '').trim();
  const valueUnitHint = /(ng|µg|μg|ug|mg|g)\s*\//i.test(trimmedVal)
    ? trimmedVal
    : `${trimmedVal} ${cleanUnit}`;
  const limitUnitHint =
    legalLimitDisplay && /(ng|µg|μg|ug|mg|g)\s*\//i.test(legalLimitDisplay)
      ? legalLimitDisplay
      : cleanUnit;

  const {convertedLoq: comparableValue} = convertLoqToLimitUnit(
    measuredRaw,
    valueUnitHint,
    limitUnitHint,
  );

  if (comparableValue !== null && comparableValue > resolvedLimit + 1e-12) {
    const excessPercent = Number(
      (((comparableValue - resolvedLimit) / resolvedLimit) * 100).toFixed(1),
    );
    return {
      exceeds: true,
      note: `Fuori limite (+${excessPercent}% rispetto a ${legalLimitDisplay || resolvedLimit}).`,
    };
  }

  return {exceeds: false};
}

interface ParsedMassUnit {
  prefixFactorToMg: number;
  base: string;
}

function extractMassConcentrationUnit(text: string | null | undefined): ParsedMassUnit | null {
  if (!text) return null;
  const normalized = text
    .replace(/μ/g, 'µ')
    .replace(/\s+/g, ' ')
    .trim();

  const match = /(ng|µg|ug|mg|g)\s*\/\s*(l|ml|kg(?:\s*s\.?\s*s\.?)?|nm3|nm³|m3|m³)/i.exec(
    normalized,
  );
  if (!match) return null;

  const prefix = match[1].toLowerCase();
  const rawBase = match[2]
    .toLowerCase()
    .replace('³', '3')
    .replace(/\s+/g, '');

  const base = rawBase.startsWith('kg') ? 'kg' : rawBase;
  let prefixFactorToMg = 1;
  if (prefix === 'g') prefixFactorToMg = 1000;
  else if (prefix === 'mg') prefixFactorToMg = 1;
  else if (prefix === 'µg' || prefix === 'ug') prefixFactorToMg = 1e-3;
  else if (prefix === 'ng') prefixFactorToMg = 1e-6;

  return {prefixFactorToMg, base};
}

/**
 * Converts a numeric LDQ into the legal limit's unit when both share the same
 * physical denominator (e.g. µg/L vs mg/L) so LDQ <= Limit/10 is never skewed by SI prefixes.
 */
export function convertLoqToLimitUnit(
  loqValue: number | null,
  loqUnitHint: string,
  limitUnitHint: string,
): {convertedLoq: number | null; converted: boolean; limitUnitLabel: string | null} {
  if (loqValue === null || !Number.isFinite(loqValue)) {
    return {convertedLoq: loqValue, converted: false, limitUnitLabel: null};
  }
  const loqUnit = extractMassConcentrationUnit(loqUnitHint);
  const limitUnit = extractMassConcentrationUnit(limitUnitHint);
  if (!loqUnit || !limitUnit || loqUnit.base !== limitUnit.base) {
    return {convertedLoq: loqValue, converted: false, limitUnitLabel: null};
  }
  if (loqUnit.prefixFactorToMg === limitUnit.prefixFactorToMg) {
    return {convertedLoq: loqValue, converted: false, limitUnitLabel: null};
  }
  const scale = loqUnit.prefixFactorToMg / limitUnit.prefixFactorToMg;
  const convertedLoq = Number((loqValue * scale).toPrecision(8));
  const limitMatch = /(ng|µg|ug|mg|g)\s*\/\s*(?:l|ml|kg(?:\s*s\.?\s*s\.?)?|nm3|nm³|m3|m³)/i.exec(
    limitUnitHint.replace(/μ/g, 'µ'),
  );
  return {
    convertedLoq,
    converted: true,
    limitUnitLabel: limitMatch ? limitMatch[0].replace(/\s+/g, '') : null,
  };
}

export interface RawLoqCheckInput {
  parameter: string;
  rdpMethod?: string;
  valueDisplay: string;
  unit: string;
  loqValue: number | null;
  loqDisplay: string;
  legalLimitValue: number | null;
  legalLimitDisplay: string;
  page: string;
}

export interface UnifiedParameterCheckInput {
  parameter: string;
  page: string;
  rdpMatrix: string;
  rdpMethod: string;
  markedAsNonAccredited: boolean;
  markerDetected: string;
  inScope: boolean;
  matchedScopeMatrix: string | null;
  matchedScopeMethod: string | null;
  assimilableNoteUsed: boolean;
  scopeSuspended: boolean;
  ambiguousMatch: boolean;
  ambiguityReason?: string | null;
  accreditationNote?: string | null;
  valueDisplay: string;
  unit: string;
  loqValue: number | null;
  loqDisplay: string;
  legalLimitValue: number | null;
  legalLimitDisplay: string;
}

function normalizeParameterKey(name: string, page = ''): string {
  const normName = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const normPage = page
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .trim();
  return normPage ? `${normName}::${normPage}` : normName;
}

function buildSingleLoqCheckRow(row: RawLoqCheckInput): LoqCheckRow {
  const paramName = (row.parameter || '—').trim();
  const unit = (row.unit || '').trim();

  // Explicit positive LOQ/LDQ from dedicated column (ignore 0/negative noise)
  const explicitLoqRaw =
    typeof row.loqValue === 'number' && Number.isFinite(row.loqValue) && row.loqValue > 0
      ? row.loqValue
      : parseNumericLoqFromText(row.loqDisplay, false);
  const explicitLoq = explicitLoqRaw !== null && explicitLoqRaw > 0 ? explicitLoqRaw : null;

  // Check if result is an "inferiore a" ("< X", "≤ X", etc.) instead of an exact value
  const lessThanResult = parseLessThanResultValue(row.valueDisplay);

  const resolvedLimitRaw =
    typeof row.legalLimitValue === 'number' &&
    Number.isFinite(row.legalLimitValue) &&
    row.legalLimitValue > 0
      ? row.legalLimitValue
      : parseNumericLoqFromText(row.legalLimitDisplay, false);
  const resolvedLimit =
    resolvedLimitRaw !== null && resolvedLimitRaw > 0 ? resolvedLimitRaw : null;

  const limitUnitHint =
    row.legalLimitDisplay && /(ng|µg|μg|ug|mg|g)\s*\//i.test(row.legalLimitDisplay)
      ? row.legalLimitDisplay
      : unit;

  const explicitLoqUnitHint =
    row.loqDisplay && /(ng|µg|μg|ug|mg|g)\s*\//i.test(row.loqDisplay)
      ? row.loqDisplay
      : `${row.valueDisplay || ''} ${unit}`;
  const valueUnitHint = /(ng|µg|μg|ug|mg|g)\s*\//i.test(row.valueDisplay || '')
    ? row.valueDisplay
    : `${row.valueDisplay || ''} ${unit}`;

  const explicitConv = convertLoqToLimitUnit(
    explicitLoq,
    explicitLoqUnitHint,
    limitUnitHint,
  );
  const lessThanConv = convertLoqToLimitUnit(
    lessThanResult?.value ?? null,
    valueUnitHint,
    limitUnitHint,
  );

  // When a result is reported as "< X" (no exact value), that "< X" bound MUST satisfy
  // X <= Limit / 10 (even if no LOQ column exists OR if a diluted "< X" exceeds nominal LOQ).
  let resolvedLoq = explicitLoq;
  let convertedLoq = explicitConv.convertedLoq;
  let converted = explicitConv.converted;
  let limitUnitLabel = explicitConv.limitUnitLabel;
  let derivedFromLessThan = false;

  if (lessThanResult !== null) {
    const lessThanExceedsExplicit =
      explicitConv.convertedLoq === null ||
      (lessThanConv.convertedLoq !== null &&
        lessThanConv.convertedLoq > explicitConv.convertedLoq + 1e-12);
    if (lessThanExceedsExplicit) {
      resolvedLoq = lessThanResult.value;
      convertedLoq = lessThanConv.convertedLoq;
      converted = lessThanConv.converted;
      limitUnitLabel = lessThanConv.limitUnitLabel;
      derivedFromLessThan = true;
    }
  }

  const evalRes = evaluateLoqRule(convertedLoq, resolvedLimit);
  const displayUnit = limitUnitLabel || unit;
  const formattedValLabel = `${row.valueDisplay || '—'}${unit && !(row.valueDisplay || '').toLowerCase().includes(unit.toLowerCase()) ? ' ' + unit : ''}`;

  const loqDisplay = derivedFromLessThan
    ? `${resolvedLoq}${unit ? ' ' + unit : ''} (da risultato "${lessThanResult?.symbol ?? '<'}")`
    : row.loqDisplay || (resolvedLoq !== null ? `${resolvedLoq}${unit ? ' ' + unit : ''}` : 'Non indicato');

  let note = evalRes.note;
  if (derivedFromLessThan && convertedLoq !== null) {
    if (resolvedLimit === null) {
      note = `Risultato "${formattedValLabel}" rilevato: limite di legge non esplicitato nel PDF per verificare che sia almeno 10 volte inferiore al limite.`;
    } else if (evalRes.outcome === 'ANOMALIA') {
      note = `Risultato "${formattedValLabel}" non rispetta la regola del 1/10: il valore inferiore (${convertedLoq}) non è almeno 10 volte inferiore al limite di legge dichiarato (soglia max ${evalRes.threshold}); rapporto = ${evalRes.ratioPercent}%.`;
    } else if (evalRes.outcome === 'CONFORME') {
      note = `Risultato "${formattedValLabel}" conforme alla regola del 1/10: il valore inferiore (${convertedLoq}) è almeno 10 volte inferiore al limite di legge dichiarato (soglia max ${evalRes.threshold}); rapporto = ${evalRes.ratioPercent}%.`;
    }
  }

  if (converted && convertedLoq !== null) {
    note = `${note} (convertito a ${convertedLoq}${limitUnitLabel ? ' ' + limitUnitLabel : ''} per confronto omogeneo).`;
  }

  const limitCheck = evaluateValueAgainstLimit(
    row.valueDisplay,
    unit,
    resolvedLimit,
    row.legalLimitDisplay,
  );

  return {
    parameter: paramName,
    ...(row.rdpMethod ? {rdpMethod: row.rdpMethod} : {}),
    valueDisplay: row.valueDisplay || '—',
    unit,
    loqValue: convertedLoq,
    loqDisplay,
    legalLimitValue: resolvedLimit,
    legalLimitDisplay: row.legalLimitDisplay || 'Non dichiarato nel PDF',
    thresholdDisplay:
      evalRes.threshold !== null ? `${evalRes.threshold}${displayUnit ? ' ' + displayUnit : ''}` : '—',
    ratioPercent: evalRes.ratioPercent,
    outcome: evalRes.outcome,
    note,
    page: row.page || 'N/D',
    ...(derivedFromLessThan || lessThanResult !== null
      ? {loqDerivedFromLessThanResult: true}
      : {}),
    exceedsLegalLimit: limitCheck.exceeds,
    ...(limitCheck.note ? {exceedsLimitNote: limitCheck.note} : {}),
  };
}

/**
 * Deterministically evaluates BOTH Control 2 (Methods & Accreditation) AND Control 5 (LDQ/LOQ)
 * across 100% of unified extracted parameters from the RDP, guaranteeing exact 1-to-1 coverage.
 */
export function reconcileAllRdpParameters(
  rawParameters: UnifiedParameterCheckInput[],
): {
  accreditationMatrix: AccreditationCheckRow[];
  loqChecks: LoqCheckRow[];
} {
  const accreditationMatrix: AccreditationCheckRow[] = [];
  const loqChecks: LoqCheckRow[] = [];

  for (const item of rawParameters) {
    const paramName = (item.parameter || '—').trim();
    const page = (item.page || 'Pag. 1').trim();
    const rdpMethod = (item.rdpMethod || 'Non indicato').trim();
    const rdpMatrix = (item.rdpMatrix || '—').trim();

    const decision = evaluateAccreditationMatch({
      inScope: Boolean(item.inScope),
      suspendedInScope: Boolean(item.scopeSuspended),
      ambiguousMatch: Boolean(item.ambiguousMatch),
      markedAsNonAccredited: Boolean(item.markedAsNonAccredited),
      ambiguityReason: item.ambiguityReason || undefined,
    });

    const extraNote = (item.accreditationNote || '').trim();
    const combinedNote =
      extraNote && !extraNote.toLowerCase().includes(decision.note.slice(0, 24).toLowerCase())
        ? `${decision.note} ${extraNote}`
        : extraNote || decision.note;

    accreditationMatrix.push({
      parameter: paramName,
      rdpMatrix,
      rdpMethod,
      markedAsNonAccredited: Boolean(item.markedAsNonAccredited),
      markerDetected:
        item.markerDetected || (item.markedAsNonAccredited ? 'Marcato' : 'Nessuno'),
      matchedScopeMatrix: item.matchedScopeMatrix ?? null,
      matchedScopeMethod: item.matchedScopeMethod ?? null,
      assimilableNoteUsed: Boolean(item.assimilableNoteUsed),
      scopeSuspended: Boolean(item.scopeSuspended),
      outcome: decision.outcome,
      severity: decision.severity,
      note: combinedNote,
      page,
    });

    loqChecks.push(
      buildSingleLoqCheckRow({
        parameter: paramName,
        rdpMethod,
        valueDisplay: item.valueDisplay,
        unit: item.unit,
        loqValue: item.loqValue,
        loqDisplay: item.loqDisplay,
        legalLimitValue: item.legalLimitValue,
        legalLimitDisplay: item.legalLimitDisplay,
        page,
      }),
    );
  }

  return {accreditationMatrix, loqChecks};
}

/**
 * Merges parameter checks returned from a continuation pass into the existing list,
 * deduplicating identical (parameter, page, method, matrix) entries while preserving
 * legitimately repeated parameters on different pages or matrices.
 */
export function mergeContinuationParameters(
  existing: UnifiedParameterCheckInput[],
  incoming: UnifiedParameterCheckInput[],
): UnifiedParameterCheckInput[] {
  const result = [...existing];
  const seen = new Set<string>();

  const buildRowKey = (item: UnifiedParameterCheckInput): string =>
    [
      normalizeParameterKey(item.parameter || '', item.page || ''),
      normalizeParameterKey(item.rdpMethod || ''),
      normalizeParameterKey(item.rdpMatrix || ''),
    ].join('|');

  for (const item of existing) {
    seen.add(buildRowKey(item));
  }

  for (const item of incoming) {
    const paramName = (item.parameter || '').trim();
    if (!paramName || paramName === '—') continue;
    const key = buildRowKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }

  return result;
}

/**
 * Builds deterministic Control 2 outcome, full-coverage summary, and anomaly findings
 * from the complete per-parameter accreditation matrix.
 */
export function buildControl2FromAccreditationMatrix(
  accreditationMatrix: AccreditationCheckRow[],
): {
  outcome: ControlOutcome;
  summary: string;
  findings: ControlFinding[];
} {
  const total = accreditationMatrix.length;
  if (total === 0) {
    return {
      outcome: 'NON VERIFICABILE',
      summary:
        'Nessun parametro analitico estratto per il cross-check dei metodi con lo scope Accredia.',
      findings: [],
    };
  }

  const severeRows = accreditationMatrix.filter(
    (r) => r.outcome === 'ANOMALIA' && r.severity === 'GRAVE',
  );
  const mediumRows = accreditationMatrix.filter(
    (r) => r.outcome === 'ANOMALIA' && r.severity !== 'GRAVE',
  );
  const unverifiableRows = accreditationMatrix.filter(
    (r) => r.outcome === 'NON VERIFICABILE',
  );
  const compliantRows = accreditationMatrix.filter((r) => r.outcome === 'CONFORME');

  const findings: ControlFinding[] = [];
  let idx = 1;

  for (const row of [...severeRows, ...mediumRows, ...unverifiableRows]) {
    const isSevere = row.severity === 'GRAVE';
    const isUnverifiable = row.outcome === 'NON VERIFICABILE';

    let expected = 'Coerenza tra metodo RDP, marcatura e scope Accredia attivo';
    let found = `${row.rdpMethod} — ${row.markedAsNonAccredited ? `marcato (${row.markerDetected})` : 'nessuna marcatura di non accreditamento'}`;

    if (isSevere) {
      expected = row.scopeSuspended
        ? 'Marcatura di non accreditamento (prova sospesa (*) nello scope)'
        : 'Marcatura di non accreditamento conforme a legenda RDP (prova assente dallo scope)';
      found = `${row.rdpMethod} senza marcatura di non accreditamento`;
    } else if (!isUnverifiable) {
      expected = `Nessuna marcatura di non accreditamento (accreditato: ${row.matchedScopeMethod ?? 'presente nello scope'})`;
      found = `${row.rdpMethod} marcato come non accreditato (${row.markerDetected})`;
    } else if (row.matchedScopeMethod) {
      expected = `Citazione univoca coerente con scope: ${row.matchedScopeMethod}`;
      found = `${row.rdpMethod}`;
    }

    findings.push({
      id: `c2-det-${idx++}`,
      location: `${row.page} — Parametro "${row.parameter}" (${row.rdpMatrix})`,
      description: row.note,
      expected,
      found,
      severity: isSevere ? 'GRAVE' : isUnverifiable ? 'INFORMATIVA' : 'MEDIA',
    });
  }

  const totalAnomalies = severeRows.length + mediumRows.length;

  if (totalAnomalies > 0) {
    const parts: string[] = [];
    if (severeRows.length > 0) parts.push(`${severeRows.length} anomalia/e GRAVE/I`);
    if (mediumRows.length > 0) parts.push(`${mediumRows.length} sotto-dichiarazione/i`);
    parts.push(`${compliantRows.length} conformi`);
    if (unverifiableRows.length > 0) {
      parts.push(`${unverifiableRows.length} non verificabili`);
    }

    return {
      outcome: 'ANOMALIA',
      summary: `Controllo metodi e marcatura eseguito su tutti i ${total} parametri dell'RDP: ${parts.join(', ')}.`,
      findings,
    };
  }

  if (unverifiableRows.length > 0 && compliantRows.length === 0) {
    return {
      outcome: 'NON VERIFICABILE',
      summary: `Controllo metodi eseguito su tutti i ${total} parametri dell'RDP: nessuno verificabile univocamente rispetto allo scope allegato.`,
      findings,
    };
  }

  const summary =
    unverifiableRows.length > 0
      ? `Controllo metodi e marcatura eseguito su tutti i ${total} parametri dell'RDP: ${compliantRows.length} conformi e ${unverifiableRows.length} non verificabili.`
      : `Tutti i ${total} parametri dell'RDP (metodi e marcature di accreditamento) risultano coerenti con lo scope Accredia allegato.`;

  return {
    outcome: 'CONFORME',
    summary,
    findings,
  };
}

/**
 * Deterministically evaluates LDQ/LOQ for every extracted row AND ensures 100%
 * coverage across all parameters listed in the RDP accreditationMatrix (so no
 * parameter is ever silently skipped from Control 5).
 */
export function reconcileLoqChecksForAllParameters(
  rawChecks: RawLoqCheckInput[],
  accreditationMatrix: Pick<AccreditationCheckRow, 'parameter' | 'page' | 'rdpMethod'>[],
): LoqCheckRow[] {
  const verified: LoqCheckRow[] = [];
  const seenWithPage = new Set<string>();
  const seenByName = new Set<string>();
  const methodByKey = new Map<string, string>();

  for (const acc of accreditationMatrix) {
    const paramName = (acc.parameter || '').trim();
    if (!paramName || paramName === '—') continue;
    const withPage = normalizeParameterKey(paramName, acc.page);
    const byName = normalizeParameterKey(paramName);
    if (acc.rdpMethod) {
      methodByKey.set(withPage, acc.rdpMethod);
      if (!methodByKey.has(byName)) methodByKey.set(byName, acc.rdpMethod);
    }
  }

  for (const row of rawChecks) {
    const paramName = (row.parameter || '—').trim();
    const keyWithPage = normalizeParameterKey(paramName, row.page);
    const keyByName = normalizeParameterKey(paramName);
    if (keyWithPage) seenWithPage.add(keyWithPage);
    if (keyByName) seenByName.add(keyByName);

    const rdpMethod =
      row.rdpMethod || methodByKey.get(keyWithPage) || methodByKey.get(keyByName);

    verified.push(buildSingleLoqCheckRow({...row, rdpMethod}));
  }

  for (const acc of accreditationMatrix) {
    const paramName = (acc.parameter || '').trim();
    if (!paramName || paramName === '—') continue;
    const keyWithPage = normalizeParameterKey(paramName, acc.page);
    const keyByName = normalizeParameterKey(paramName);
    if (seenWithPage.has(keyWithPage) || seenByName.has(keyByName)) continue;

    seenWithPage.add(keyWithPage);
    seenByName.add(keyByName);
    verified.push({
      parameter: paramName,
      ...(acc.rdpMethod ? {rdpMethod: acc.rdpMethod} : {}),
      valueDisplay: '—',
      unit: '',
      loqValue: null,
      loqDisplay: 'Non indicato',
      legalLimitValue: null,
      legalLimitDisplay: 'Non dichiarato nel PDF',
      thresholdDisplay: '—',
      ratioPercent: null,
      outcome: 'NON VERIFICABILE',
      note: 'Parametro presente nell\'RDP ma privo di LDQ/LOQ o limite di legge esplicitato nel PDF.',
      page: acc.page || 'N/D',
    });
  }

  return verified;
}

/**
 * Builds deterministic Control 5 outcome, full-coverage summary, and anomaly findings
 * from the reconciled per-parameter LDQ/LOQ check list.
 */
export function buildControl5FromLoqChecks(verifiedLoqChecks: LoqCheckRow[]): {
  outcome: ControlOutcome;
  summary: string;
  findings: ControlFinding[];
} {
  const total = verifiedLoqChecks.length;
  if (total === 0) {
    return {
      outcome: 'NON VERIFICABILE',
      summary: 'Nessun parametro analitico estratto per la verifica della regola LDQ/LOQ.',
      findings: [],
    };
  }

  const anomalies = verifiedLoqChecks.filter((r) => r.outcome === 'ANOMALIA');
  const compliant = verifiedLoqChecks.filter((r) => r.outcome === 'CONFORME');
  const unverifiable = verifiedLoqChecks.filter((r) => r.outcome === 'NON VERIFICABILE');

  if (anomalies.length > 0) {
    const findings: ControlFinding[] = anomalies.map((r, i) => ({
      id: `c5-det-${i + 1}`,
      location: `${r.page} — Parametro "${r.parameter}"`,
      description: r.note,
      expected: r.loqDerivedFromLessThanResult
        ? `Valore "<" / LDQ <= ${r.thresholdDisplay} (almeno 10 volte inferiore al limite ${r.legalLimitDisplay})`
        : `LDQ/LOQ <= ${r.thresholdDisplay} (1/10 del limite ${r.legalLimitDisplay})`,
      found: r.loqDerivedFromLessThanResult
        ? `Risultato "${r.valueDisplay}${r.unit ? ' ' + r.unit : ''}" -> soglia ${r.loqDisplay} (rapporto ${r.ratioPercent}%)`
        : `LDQ/LOQ = ${r.loqDisplay} (rapporto LDQ/Limite = ${r.ratioPercent}%)`,
      severity: 'MEDIA',
    }));

    return {
      outcome: 'ANOMALIA',
      summary: `Regola LDQ/LOQ verificata su tutti i ${total} parametri dell'RDP: ${anomalies.length} anomalia/e, ${compliant.length} conformi, ${unverifiable.length} non verificabili.`,
      findings,
    };
  }

  if (compliant.length === 0) {
    return {
      outcome: 'NON VERIFICABILE',
      summary: `Regola LDQ/LOQ verificata su tutti i ${total} parametri dell'RDP: nessuno verificabile (limite di legge o LDQ/LOQ non esplicitati nel PDF).`,
      findings: [],
    };
  }

  const summary =
    unverifiable.length > 0
      ? `Regola LDQ/LOQ verificata su tutti i ${total} parametri dell'RDP: ${compliant.length} conformi e ${unverifiable.length} non verificabili (limite di legge o LDQ non esplicitato nel PDF).`
      : `Tutti i ${total} parametri dell'RDP rispettano la regola LDQ/LOQ <= Limite/10.`;

  return {
    outcome: 'CONFORME',
    summary,
    findings: [],
  };
}

export interface AccreditationDecisionInput {
  inScope: boolean;
  suspendedInScope: boolean;
  ambiguousMatch: boolean;
  markedAsNonAccredited: boolean;
  ambiguityReason?: string;
}

export interface AccreditationDecisionResult {
  outcome: ControlOutcome;
  severity: AnomalySeverity | null;
  classification:
    | 'CONFORME_ACCREDITATO'
    | 'CONFORME_NON_ACCREDITATO'
    | 'SOTTODICHIARAZIONE'
    | 'SOVRADICHIARAZIONE'
    | 'NON_VERIFICABILE';
  note: string;
}

/**
 * Control 2: Deterministic decision matrix for ISO/IEC 17025 accreditation marking.
 */
export function evaluateAccreditationMatch(
  input: AccreditationDecisionInput,
): AccreditationDecisionResult {
  if (input.ambiguousMatch) {
    return {
      outcome: 'NON VERIFICABILE',
      severity: 'INFORMATIVA',
      classification: 'NON_VERIFICABILE',
      note:
        input.ambiguityReason ||
        'Corrispondenza matrice/metodo non univoca rispetto allo scope Accredia.',
    };
  }

  const effectivelyAccredited = input.inScope && !input.suspendedInScope;

  if (effectivelyAccredited && !input.markedAsNonAccredited) {
    return {
      outcome: 'CONFORME',
      severity: null,
      classification: 'CONFORME_ACCREDITATO',
      note: 'Prova accreditata nello scope attivo e correttamente priva di marcatura di non accreditamento.',
    };
  }

  if (effectivelyAccredited && input.markedAsNonAccredited) {
    return {
      outcome: 'ANOMALIA',
      severity: 'MEDIA',
      classification: 'SOTTODICHIARAZIONE',
      note: 'Sotto-dichiarazione: prova presente nello scope attivo ma marcata come non accreditata nell\'RDP.',
    };
  }

  if (!effectivelyAccredited && !input.markedAsNonAccredited) {
    const reason = input.suspendedInScope
      ? 'prova presente nello scope con sospensione attiva (*) e priva di marcatura di non accreditamento'
      : 'prova assente dallo scope Accredia allegato e priva di marcatura di non accreditamento';
    return {
      outcome: 'ANOMALIA',
      severity: 'GRAVE',
      classification: 'SOVRADICHIARAZIONE',
      note: `ANOMALIA GRAVE (sovra-dichiarazione): ${reason}.`,
    };
  }

  return {
    outcome: 'CONFORME',
    severity: null,
    classification: 'CONFORME_NON_ACCREDITATO',
    note: 'Prova non coperta dallo scope attivo e correttamente marcata come non accreditata.',
  };
}

export interface DateChronologyInput {
  samplingDateIso?: string | null;
  receiptDateIso?: string | null;
  analysisStartDatesIso: {parameter: string; dateIso: string}[];
  analysisEndDatesIso: {parameter: string; dateIso: string}[];
  emissionDateIso?: string | null;
}

export interface DateChronologyAnomaly {
  location: string;
  description: string;
  expected: string;
  found: string;
  severity: AnomalySeverity;
}

function parseIsoDay(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const ts = Date.UTC(year, month, day);
  return Number.isNaN(ts) ? null : ts;
}

/**
 * Control 3: Deterministic chronological verification of RDP & sampling dates.
 */
export function evaluateDateChronology(input: DateChronologyInput): {
  outcome: ControlOutcome;
  anomalies: DateChronologyAnomaly[];
} {
  const anomalies: DateChronologyAnomaly[] = [];
  const samplingTs = parseIsoDay(input.samplingDateIso);
  const receiptTs = parseIsoDay(input.receiptDateIso);
  const emissionTs = parseIsoDay(input.emissionDateIso);

  const hasAnyComparableDate =
    receiptTs !== null ||
    emissionTs !== null ||
    input.analysisStartDatesIso.length > 0 ||
    input.analysisEndDatesIso.length > 0;

  if (!hasAnyComparableDate) {
    return {outcome: 'NON VERIFICABILE', anomalies: []};
  }

  // 1. Prelievo <= Ingresso campione
  if (samplingTs !== null && receiptTs !== null) {
    if (samplingTs > receiptTs) {
      anomalies.push({
        location: 'Verbale di campionamento / Intestazione RDP',
        description:
          'La data di ingresso campione in laboratorio precede la data di prelievo.',
        expected: `Data ingresso >= ${input.samplingDateIso}`,
        found: `Prelievo ${input.samplingDateIso}, Ingresso ${input.receiptDateIso}`,
        severity: 'GRAVE',
      });
    } else {
      const diffDays = Math.round((receiptTs - samplingTs) / (1000 * 60 * 60 * 24));
      if (diffDays > 14) {
        anomalies.push({
          location: 'Verbale di campionamento / Intestazione RDP',
          description: `Intervallo di trasporto insolitamente lungo (${diffDays} giorni) tra prelievo e ingresso campione.`,
          expected: 'Intervallo trasporto plausibile (<= 14 giorni)',
          found: `Prelievo ${input.samplingDateIso}, Ingresso ${input.receiptDateIso} (${diffDays} giorni)`,
          severity: 'MEDIA',
        });
      }
    }
  }

  // 2. Ingresso campione <= Inizio analisi per ciascun parametro
  if (receiptTs !== null) {
    for (const item of input.analysisStartDatesIso) {
      const startTs = parseIsoDay(item.dateIso);
      if (startTs !== null && receiptTs > startTs) {
        anomalies.push({
          location: `Parametro: ${item.parameter}`,
          description:
            'Data di inizio analisi precedente alla data di ingresso del campione in laboratorio.',
          expected: `Inizio analisi >= ${input.receiptDateIso}`,
          found: `Inizio analisi ${item.dateIso} (ingresso ${input.receiptDateIso})`,
          severity: 'GRAVE',
        });
      }
    }
  }

  // 3. Data emissione RDP >= data fine analisi più recente
  if (emissionTs !== null) {
    for (const item of input.analysisEndDatesIso) {
      const endTs = parseIsoDay(item.dateIso);
      if (endTs !== null && emissionTs < endTs) {
        anomalies.push({
          location: `Parametro: ${item.parameter} / Intestazione RDP`,
          description:
            'La data di emissione dell\'RDP è precedente alla data di fine analisi.',
          expected: `Data emissione >= ${item.dateIso}`,
          found: `Emissione ${input.emissionDateIso} (fine analisi ${item.dateIso})`,
          severity: 'GRAVE',
        });
      }
    }
  }

  // 4. Fine analisi >= Inizio analisi per stesso parametro
  const startMap = new Map<string, string>();
  for (const item of input.analysisStartDatesIso) {
    startMap.set(item.parameter, item.dateIso);
  }
  for (const item of input.analysisEndDatesIso) {
    const startIso = startMap.get(item.parameter);
    const startTs = parseIsoDay(startIso);
    const endTs = parseIsoDay(item.dateIso);
    if (startTs !== null && endTs !== null && endTs < startTs) {
      anomalies.push({
        location: `Parametro: ${item.parameter}`,
        description: 'La data di fine analisi precede la data di inizio analisi.',
        expected: `Fine analisi >= ${startIso}`,
        found: `Inizio ${startIso}, Fine ${item.dateIso}`,
        severity: 'GRAVE',
      });
    }
  }

  return {
    outcome: anomalies.length > 0 ? 'ANOMALIA' : 'CONFORME',
    anomalies,
  };
}

/**
 * Control 6: Presenza piano e verbale di campionamento.
 */
export function evaluateSamplingDocsRule(
  responsibility: SamplingResponsibility,
  hasPlan: boolean,
  hasReport: boolean,
): {outcome: ControlOutcome; missingDocs: string[]; summary: string} {
  if (responsibility === 'cliente') {
    return {
      outcome: 'CONFORME',
      missingDocs: [],
      summary:
        'Campionamento dichiarato a cura del cliente: l\'assenza di piano e verbale non costituisce anomalia.',
    };
  }

  if (responsibility === 'non_dichiarato') {
    return {
      outcome: 'NON VERIFICABILE',
      missingDocs: [],
      summary:
        'Responsabilità del campionamento non esplicitamente dichiarata nel documento.',
    };
  }

  const missingDocs: string[] = [];
  if (!hasPlan) missingDocs.push('Piano di campionamento');
  if (!hasReport) missingDocs.push('Verbale di campionamento');

  if (missingDocs.length === 0) {
    return {
      outcome: 'CONFORME',
      missingDocs: [],
      summary:
        'Campionamento a cura del laboratorio: piano e verbale di campionamento risultano entrambi allegati.',
    };
  }

  return {
    outcome: 'ANOMALIA',
    missingDocs,
    summary: `Campionamento a cura del laboratorio ma documenti mancanti: ${missingDocs.join(', ')}.`,
  };
}

/**
 * Auto-detects document role from uploaded PDF filename.
 */
export function detectDocumentRole(filename: string): DocumentRole {
  const lower = filename.toLowerCase();
  if (lower.includes('piano') || lower.includes('sampling_plan') || lower.includes('pdc')) {
    return 'piano_campionamento';
  }
  if (lower.includes('verbale') || lower.includes('vdc') || lower.includes('prelievo')) {
    return 'verbale_campionamento';
  }
  if (lower.includes('legenda') || lower.includes('allegato') || lower.includes('note')) {
    return 'legenda_allegato';
  }
  return 'rdp';
}

export function getDocumentRoleLabel(role: DocumentRole): string {
  switch (role) {
    case 'rdp':
      return 'Rapporto di Prova (RDP)';
    case 'piano_campionamento':
      return 'Piano di campionamento';
    case 'verbale_campionamento':
      return 'Verbale di campionamento';
    case 'legenda_allegato':
      return 'Legenda / Allegato';
  }
}

export function validatePdfQueue(
  files: {name: string; sizeBytes: number; role: DocumentRole}[],
): string | null {
  if (files.length === 0) {
    return 'Caricare almeno un file PDF contenente il Rapporto di Prova (RDP) prima di avviare la verifica.';
  }
  if (files.length > MAX_DOCUMENTS_PER_REQUEST) {
    return `È possibile allegare al massimo ${MAX_DOCUMENTS_PER_REQUEST} documenti PDF per singola verifica.`;
  }
  const hasRdp = files.some((f) => f.role === 'rdp');
  if (!hasRdp) {
    return 'Selezionare almeno un documento con ruolo "Rapporto di Prova (RDP)".';
  }
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      return `Il file "${file.name}" non è in formato PDF.`;
    }
    if (file.sizeBytes <= 0) {
      return `Il file "${file.name}" risulta vuoto.`;
    }
    if (file.sizeBytes > MAX_PDF_SIZE_BYTES) {
      return `Il file "${file.name}" supera la dimensione massima consentita di 15 MB.`;
    }
  }
  return null;
}

/**
 * Formats the complete official Italian documentary report following the exact required layout.
 */
export function formatOfficialReportText(
  report: Omit<RdpVerificationReport, 'officialReportText'>,
): string {
  const lines: string[] = [];
  const meta = report.scopeMetadata;

  lines.push('REPORT DI VERIFICA DOCUMENTALE E FORMALE — RAPPORTO DI PROVA (RDP)');
  lines.push('===================================================================');
  lines.push(`Documento verificato: ${report.rdpReference}`);
  if (report.sampleDescription) {
    lines.push(`Campione / Matrice: ${report.sampleDescription}`);
  }
  lines.push('');
  lines.push('FONTE DI VERITÀ — ELENCO PROVE ACCREDITATE ACCREDIA');
  lines.push(`- Laboratorio: ${meta.laboratoryName}${meta.site ? ` (${meta.site})` : ''}`);
  lines.push(`- Certificato di accreditamento: n. ${meta.certificateNumber}`);
  lines.push(`- Revisione elenco prove: ${meta.revision}`);
  lines.push(`- Data revisione scope: ${meta.date}`);
  lines.push('');

  for (const ctrl of report.controls) {
    lines.push(`${ctrl.controlNumber}. ${ctrl.title}`);
    if (ctrl.outcome === 'CONFORME' && ctrl.findings.length === 0) {
      lines.push('   Conforme');
    } else {
      lines.push(`   Esito: ${ctrl.outcome}`);
      if (ctrl.findings.length === 0) {
        lines.push(`   - ${ctrl.summary}`);
      } else {
        for (const f of ctrl.findings) {
          const sevPrefix = f.severity === 'GRAVE' ? '[ANOMALIA GRAVE] ' : '';
          lines.push(`   - ${sevPrefix}${f.location}: ${f.description}`);
          lines.push(`     Atteso: ${f.expected} | Trovato: ${f.found}`);
        }
      }
    }
    if (ctrl.technicalLimitNote) {
      lines.push(`   (${ctrl.technicalLimitNote})`);
    }
    lines.push('');
  }

  lines.push(OFFICIAL_DISCLAIMER);
  return lines.join('\n');
}

export type ControlFilterMode =
  | 'all'
  | 'anomalies'
  | 'severe'
  | 'compliant'
  | 'unverifiable';

export type LoqFilterMode =
  | 'all'
  | 'out_of_limit'
  | 'anomalies'
  | 'compliant'
  | 'unverifiable';

export type HistoryFilterMode = 'all' | 'severe' | 'anomalies' | 'compliant';

/**
 * Filters the 7 documentary control sections by outcome/severity and optional text query.
 * When mode === 'severe', narrows each matching control's findings strictly to GRAVE items.
 */
export function filterControlSections(
  controls: ControlSectionResult[],
  mode: ControlFilterMode,
  query = '',
): ControlSectionResult[] {
  const q = query.trim().toLowerCase();

  return controls
    .map((ctrl) => {
      const hasSevere = ctrl.findings.some((f) => f.severity === 'GRAVE');

      if (mode === 'compliant' && ctrl.outcome !== 'CONFORME') return null;
      if (mode === 'anomalies' && ctrl.outcome !== 'ANOMALIA') return null;
      if (mode === 'unverifiable' && ctrl.outcome !== 'NON VERIFICABILE') return null;
      if (mode === 'severe' && !hasSevere) return null;

      const findings =
        mode === 'severe'
          ? ctrl.findings.filter((f) => f.severity === 'GRAVE')
          : ctrl.findings;

      if (!q) {
        return findings === ctrl.findings ? ctrl : {...ctrl, findings};
      }

      const sectionHaystack = `${ctrl.title} ${ctrl.summary} ${ctrl.outcome}`.toLowerCase();
      const matchingFindings = findings.filter((f) =>
        `${f.location} ${f.description} ${f.expected} ${f.found} ${f.severity}`
          .toLowerCase()
          .includes(q),
      );

      if (matchingFindings.length > 0) {
        return {...ctrl, findings: matchingFindings};
      }

      if (sectionHaystack.includes(q)) {
        return {...ctrl, findings};
      }

      return null;
    })
    .filter((item): item is ControlSectionResult => item !== null);
}

/**
 * Filters Control 2 accreditation cross-check rows by outcome/severity and search text.
 */
export function filterAccreditationRows(
  rows: AccreditationCheckRow[],
  mode: ControlFilterMode,
  query = '',
): AccreditationCheckRow[] {
  const q = query.trim().toLowerCase();

  return rows.filter((row) => {
    if (mode === 'severe' && row.severity !== 'GRAVE') return false;
    if (mode === 'anomalies' && row.outcome !== 'ANOMALIA') return false;
    if (mode === 'compliant' && row.outcome !== 'CONFORME') return false;
    if (mode === 'unverifiable' && row.outcome !== 'NON VERIFICABILE') return false;

    if (!q) return true;
    const haystack = [
      row.parameter,
      row.rdpMatrix,
      row.rdpMethod,
      row.matchedScopeMatrix ?? '',
      row.matchedScopeMethod ?? '',
      row.note,
      row.page,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Filters Control 5 LDQ/LOQ verification rows by outcome and optional search query.
 */
export function filterLoqRows(
  rows: LoqCheckRow[],
  mode: LoqFilterMode,
  query = '',
): LoqCheckRow[] {
  const q = query.trim().toLowerCase();

  return rows.filter((r) => {
    if (mode === 'out_of_limit' && !r.exceedsLegalLimit) return false;
    if (mode === 'anomalies' && r.outcome !== 'ANOMALIA') return false;
    if (mode === 'compliant' && r.outcome !== 'CONFORME') return false;
    if (mode === 'unverifiable' && r.outcome !== 'NON VERIFICABILE') return false;

    if (!q) return true;
    const haystack = [
      r.parameter,
      r.rdpMethod ?? '',
      r.page,
      r.valueDisplay,
      r.loqDisplay,
      r.legalLimitDisplay,
      r.note,
      r.exceedsLimitNote ?? '',
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Filters archived RDP verification reports in HistoryPanel by aggregate outcome and search text.
 */
export function filterHistoryReports(
  reports: RdpVerificationReport[],
  mode: HistoryFilterMode,
  query = '',
): RdpVerificationReport[] {
  const q = query.trim().toLowerCase();

  return reports.filter((report) => {
    const severeCount = report.controls.reduce(
      (acc, c) => acc + c.findings.filter((f) => f.severity === 'GRAVE').length,
      0,
    );
    const anomalyCount = report.controls.filter(
      (c) => c.outcome === 'ANOMALIA',
    ).length;

    if (mode === 'severe' && severeCount === 0) return false;
    if (mode === 'anomalies' && anomalyCount === 0) return false;
    if (mode === 'compliant' && (anomalyCount > 0 || severeCount > 0)) return false;

    if (!q) return true;
    const haystack =
      `${report.rdpReference} ${report.sampleDescription} ${report.scopeMetadata.laboratoryName} ${report.scopeMetadata.certificateNumber}`.toLowerCase();
    return haystack.includes(q);
  });
}

export type SortDirection = 'asc' | 'desc';
export type AccreditationSortKey = 'parameter' | 'rdpMatrix' | 'outcome';
export type LoqSortKey =
  | 'parameter'
  | 'loqValue'
  | 'legalLimitValue'
  | 'ratioPercent'
  | 'outcome';

function outcomeRank(outcome: ControlOutcome, severity?: AnomalySeverity | null): number {
  if (severity === 'GRAVE') return 0;
  if (outcome === 'ANOMALIA') return 1;
  if (outcome === 'NON VERIFICABILE') return 2;
  return 3;
}

export function sortAccreditationRows(
  rows: AccreditationCheckRow[],
  key: AccreditationSortKey,
  direction: SortDirection,
): AccreditationCheckRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === 'outcome') {
      return (outcomeRank(a.outcome, a.severity) - outcomeRank(b.outcome, b.severity)) * factor;
    }
    return a[key].localeCompare(b[key], 'it', {sensitivity: 'base'}) * factor;
  });
}

export function sortLoqRows(
  rows: LoqCheckRow[],
  key: LoqSortKey,
  direction: SortDirection,
): LoqCheckRow[] {
  const factor = direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === 'parameter') {
      return a.parameter.localeCompare(b.parameter, 'it', {sensitivity: 'base'}) * factor;
    }
    if (key === 'outcome') {
      const rankA = outcomeRank(a.outcome, a.exceedsLegalLimit ? 'GRAVE' : null);
      const rankB = outcomeRank(b.outcome, b.exceedsLegalLimit ? 'GRAVE' : null);
      return (rankA - rankB) * factor;
    }
    const av = a[key];
    const bv = b[key];
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return (av - bv) * factor;
  });
}


