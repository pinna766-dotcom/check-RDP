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
export const MAX_DOCUMENTS_PER_REQUEST = 6;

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
 * Extracts a numeric LDQ/LOQ value from Italian/English display strings
 * such as "< 0,05 mg/L", "0.25", "<= 1,0".
 * When requireLessThanPrefix is true (used on measured values), extracts only
 * values prefixed by "<" or "≤" (indicating a below-LDQ result).
 */
export function parseNumericLoqFromText(
  displayText: string | null | undefined,
  requireLessThanPrefix = false,
): number | null {
  if (!displayText) return null;
  const trimmed = displayText.trim();
  if (!trimmed) return null;

  // Ignore ranges like "5,5 - 9,5" or "6.5-8.5"
  if (/\d\s*[-–]\s*\d/.test(trimmed)) {
    return null;
  }

  const pattern = requireLessThanPrefix
    ? /^(?:<=|≤|<)\s*(\d+(?:[.,]\d+)?)/
    : /^(?:<=|≤|<)?\s*(\d+(?:[.,]\d+)?)/;

  const match = trimmed.match(pattern);
  if (!match) return null;

  const parsed = Number(match[1].replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

export interface RawLoqCheckInput {
  parameter: string;
  valueDisplay: string;
  unit: string;
  loqValue: number | null;
  loqDisplay: string;
  legalLimitValue: number | null;
  legalLimitDisplay: string;
  page: string;
}

function normalizeParameterKey(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Deterministically evaluates LDQ/LOQ for every extracted row AND ensures 100%
 * coverage across all parameters listed in the RDP accreditationMatrix (so no
 * parameter is ever silently skipped from Control 5).
 */
export function reconcileLoqChecksForAllParameters(
  rawChecks: RawLoqCheckInput[],
  accreditationMatrix: Pick<AccreditationCheckRow, 'parameter' | 'page'>[],
): LoqCheckRow[] {
  const verified: LoqCheckRow[] = [];
  const seenKeys = new Set<string>();

  for (const row of rawChecks) {
    const paramName = (row.parameter || '—').trim();
    const key = normalizeParameterKey(paramName);
    if (key) seenKeys.add(key);

    let resolvedLoq =
      typeof row.loqValue === 'number' && Number.isFinite(row.loqValue)
        ? row.loqValue
        : parseNumericLoqFromText(row.loqDisplay, false);

    let inferredFromValue = false;
    if (resolvedLoq === null) {
      const fromLessThan = parseNumericLoqFromText(row.valueDisplay, true);
      if (fromLessThan !== null) {
        resolvedLoq = fromLessThan;
        inferredFromValue = true;
      }
    }

    const resolvedLimit =
      typeof row.legalLimitValue === 'number' && Number.isFinite(row.legalLimitValue)
        ? row.legalLimitValue
        : parseNumericLoqFromText(row.legalLimitDisplay, false);

    const evalRes = evaluateLoqRule(resolvedLoq, resolvedLimit);
    const unit = (row.unit || '').trim();
    const loqDisplay = inferredFromValue
      ? `${resolvedLoq}${unit ? ' ' + unit : ''} (da valore < LDQ)`
      : row.loqDisplay || (resolvedLoq !== null ? `${resolvedLoq}${unit ? ' ' + unit : ''}` : 'Non indicato');

    verified.push({
      parameter: paramName,
      valueDisplay: row.valueDisplay || '—',
      unit,
      loqValue: resolvedLoq,
      loqDisplay,
      legalLimitValue: resolvedLimit,
      legalLimitDisplay: row.legalLimitDisplay || 'Non dichiarato nel PDF',
      thresholdDisplay:
        evalRes.threshold !== null ? `${evalRes.threshold}${unit ? ' ' + unit : ''}` : '—',
      ratioPercent: evalRes.ratioPercent,
      outcome: evalRes.outcome,
      note: evalRes.note,
      page: row.page || 'N/D',
    });
  }

  for (const acc of accreditationMatrix) {
    const paramName = (acc.parameter || '').trim();
    if (!paramName || paramName === '—') continue;
    const key = normalizeParameterKey(paramName);
    if (!key || seenKeys.has(key)) continue;

    seenKeys.add(key);
    verified.push({
      parameter: paramName,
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
      expected: `LDQ/LOQ <= ${r.thresholdDisplay} (1/10 del limite ${r.legalLimitDisplay})`,
      found: `LDQ/LOQ = ${r.loqDisplay} (rapporto LDQ/Limite = ${r.ratioPercent}%)`,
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

export type LoqFilterMode = 'all' | 'anomalies' | 'compliant' | 'unverifiable';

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
    if (mode === 'anomalies' && r.outcome !== 'ANOMALIA') return false;
    if (mode === 'compliant' && r.outcome !== 'CONFORME') return false;
    if (mode === 'unverifiable' && r.outcome !== 'NON VERIFICABILE') return false;

    if (!q) return true;
    const haystack = [
      r.parameter,
      r.page,
      r.valueDisplay,
      r.loqDisplay,
      r.legalLimitDisplay,
      r.note,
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
      return (outcomeRank(a.outcome) - outcomeRank(b.outcome)) * factor;
    }
    const av = a[key];
    const bv = b[key];
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return (av - bv) * factor;
  });
}


