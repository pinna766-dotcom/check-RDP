import {
  AccrediaScopeEntry,
  AccrediaScopeMetadata,
  ControlOutcome,
  ControlSectionResult,
  DateTimelineEntry,
  DocumentRole,
  RdpVerificationReport,
  SamplingResponsibility,
} from './rdp-types';
import {
  SIGNATURE_TECHNICAL_LIMIT,
  UnifiedParameterCheckInput,
  evaluateSamplingDocsRule,
  mergeContinuationParameters,
} from './rdp-rules';

export interface ValidatedAttachment {
  name: string;
  role: DocumentRole;
  base64Data: string;
}

export interface PartitionedAttachments {
  rdpDocs: ValidatedAttachment[];
  legendDocs: ValidatedAttachment[];
  samplingDocs: ValidatedAttachment[];
  hasPiano: boolean;
  hasVerbale: boolean;
  hasSeparateSamplingDocs: boolean;
  hasMultipleRdps: boolean;
  parallelStreamCount: number;
}

export interface RawControlPayload {
  controlNumber: number;
  title: string;
  outcome: string;
  summary: string;
  findings?: {
    location: string;
    description: string;
    expected: string;
    found: string;
    severity: string;
  }[];
}

export interface RawRdpPassResult {
  rdpReference?: string;
  sampleDescription?: string;
  samplingResponsibility?: string;
  nonAccreditedLegendSymbol?: string;
  totalParametersInRdp?: number;
  scopeMetadata?: Partial<AccrediaScopeMetadata>;
  controls?: RawControlPayload[];
  dateTimeline?: DateTimelineEntry[];
  parameterChecks?: UnifiedParameterCheckInput[];
}

export interface RawSamplingDocsResult {
  pianoDetected: boolean;
  verbaleDetected: boolean;
  samplingDateIso: string | null;
  samplingDateDisplay: string;
  samplingSource: string;
  samplerName: string | null;
  signatureFieldStatus: 'compilato' | 'vuoto' | 'non_applicabile';
  signatureSummary: string;
  typosFindings: {
    location: string;
    description: string;
    expected: string;
    found: string;
    severity: string;
  }[];
}

/**
 * Serializes a parsed Accredia Scope (bundled or custom) into a compact,
 * unambiguous text table. Avoids re-sending large multi-page binary Scope PDFs
 * to the multimodal model on every run and continuation pass.
 */
export function formatScopeAsCompactTable(
  metadata: AccrediaScopeMetadata,
  entries: AccrediaScopeEntry[],
): string {
  const headerLines = [
    `ELENCO PROVE ACCREDITATE ACCREDIA — FONTE DI VERITÀ UNICA`,
    `Laboratorio: ${metadata.laboratoryName}${metadata.site ? ` (${metadata.site})` : ''}`,
    `Indirizzo: ${metadata.address || 'N/D'}`,
    `Norma: ${metadata.standard}`,
    `Certificato n.: ${metadata.certificateNumber} | Revisione: ${metadata.revision} | Data: ${metadata.date} | Pagine: ${metadata.totalPages}`,
    `Legenda scope: (1) = matrice non prevista dal metodo ma assimilabile (regolare); (*) = prova sospesa.`,
    `--- RIGHE ACCREDITATE (${entries.length}) ---`,
  ];

  const rows = entries.map((e, idx) => {
    const matricesStr = e.matrices.join('; ');
    const statusFlag = e.suspended ? 'SOSPESA (*)' : 'ATTIVA';
    const noteFlag = e.hasAssimilableMatrixNote ? ' [contiene nota (1)]' : '';
    const comboFlag = e.isCombinedMethod ? ' [COMBINAZIONE OBBLIGATORIA]' : '';
    return `${idx + 1}. [Pag.${e.page} | ${e.category} | ${statusFlag}] Matrici: ${matricesStr}${noteFlag} | Parametri: ${e.parameters} | Metodo: ${e.method}${comboFlag} | Tecnica: ${e.technique}`;
  });

  return [...headerLines, ...rows].join('\n');
}

/**
 * Partitions uploaded attachments by documentary role to enable parallel
 * server-side analysis across RDP files and sampling documentation.
 */
export function partitionAttachmentsByRole(
  docs: ValidatedAttachment[],
): PartitionedAttachments {
  const rdpDocs = docs.filter((d) => d.role === 'rdp');
  const legendDocs = docs.filter((d) => d.role === 'legenda_allegato');
  const samplingDocs = docs.filter(
    (d) => d.role === 'piano_campionamento' || d.role === 'verbale_campionamento',
  );

  // If user tagged nothing as 'rdp' (defensive fallback), treat first doc as RDP
  const effectiveRdpDocs = rdpDocs.length > 0 ? rdpDocs : docs.slice(0, 1);
  const hasPiano = samplingDocs.some((d) => d.role === 'piano_campionamento');
  const hasVerbale = samplingDocs.some((d) => d.role === 'verbale_campionamento');
  const hasSeparateSamplingDocs = samplingDocs.length > 0;
  const hasMultipleRdps = effectiveRdpDocs.length > 1;
  const parallelStreamCount =
    effectiveRdpDocs.length + (hasSeparateSamplingDocs ? 1 : 0);

  return {
    rdpDocs: effectiveRdpDocs,
    legendDocs,
    samplingDocs,
    hasPiano,
    hasVerbale,
    hasSeparateSamplingDocs,
    hasMultipleRdps,
    parallelStreamCount,
  };
}

/**
 * Runs async workers over an array with bounded concurrency while preserving
 * input order in the returned results array.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runNext(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex++;
      results[current] = await worker(items[current], current);
    }
  }

  await Promise.all(Array.from({length: limit}, () => runNext()));
  return results;
}

function normalizeIsoTimestamp(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const trimmed = iso.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Merges multiple parallel RDP analysis passes (when 2+ RDP PDFs are attached)
 * into a single consolidated RawRdpPassResult.
 */
export function mergeMultipleRdpPasses(
  passes: RawRdpPassResult[],
  docNames: string[],
): RawRdpPassResult {
  if (passes.length === 0) {
    return {controls: [], dateTimeline: [], parameterChecks: []};
  }
  if (passes.length === 1) {
    return passes[0];
  }

  const references = passes
    .map((p, i) => p.rdpReference?.trim() || docNames[i] || `RDP ${i + 1}`)
    .filter((v, idx, arr) => v && arr.indexOf(v) === idx);

  const descriptions = passes
    .map((p) => p.sampleDescription?.trim())
    .filter((v): v is string => Boolean(v && v !== 'Non specificato'))
    .filter((v, idx, arr) => arr.indexOf(v) === idx);

  // Merge parameter checks with document prefix when multiple RDPs exist so page labels stay unambiguous
  let mergedParams: UnifiedParameterCheckInput[] = [];
  let declaredTotal = 0;
  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    const docTag = passes.length > 1 ? `[${docNames[i] || `RDP ${i + 1}`}] ` : '';
    const passParams = (pass.parameterChecks ?? []).map((p) => ({
      ...p,
      page: p.page?.startsWith('[') ? p.page : `${docTag}${p.page || 'Pag. 1'}`,
    }));
    mergedParams = mergeContinuationParameters(mergedParams, passParams);
    declaredTotal +=
      typeof pass.totalParametersInRdp === 'number' && pass.totalParametersInRdp > 0
        ? Math.round(pass.totalParametersInRdp)
        : passParams.length;
  }

  // Merge controls 1..7 across passes
  const mergedControls: RawControlPayload[] = ([1, 2, 3, 4, 5, 6, 7] as const).map(
    (num) => {
      const matching = passes
        .map((p, idx) => ({
          docName: docNames[idx] || `RDP ${idx + 1}`,
          ctrl: p.controls?.find((c) => c.controlNumber === num),
        }))
        .filter((x): x is {docName: string; ctrl: RawControlPayload} => Boolean(x.ctrl));

      const findings = matching.flatMap(({docName, ctrl}) =>
        (ctrl.findings ?? []).map((f) => ({
          ...f,
          location: f.location.includes(docName)
            ? f.location
            : `${docName} — ${f.location}`,
        })),
      );

      const outcomes = matching.map((m) => m.ctrl.outcome.toUpperCase());
      let outcome: ControlOutcome = 'CONFORME';
      if (outcomes.some((o) => o.includes('ANOMALIA')) || findings.some((f) => f.severity !== 'INFORMATIVA')) {
        outcome = 'ANOMALIA';
      } else if (outcomes.length > 0 && outcomes.every((o) => o.includes('NON VERIFICABILE'))) {
        outcome = 'NON VERIFICABILE';
      }

      const summaries = matching
        .map((m) => m.ctrl.summary?.trim())
        .filter((s): s is string => Boolean(s));

      return {
        controlNumber: num,
        title: matching[0]?.ctrl.title || `Controllo ${num}`,
        outcome,
        summary:
          outcome === 'CONFORME' && findings.length === 0
            ? `Conforme su tutti i ${passes.length} RDP allegati.`
            : summaries.join(' | ') || 'Verifica consolidata su più RDP.',
        findings,
      };
    },
  );

  // Merge date timelines tagging each RDP source
  const dateTimeline: DateTimelineEntry[] = passes.flatMap((p, idx) => {
    const docTag = docNames[idx] || `RDP ${idx + 1}`;
    return (p.dateTimeline ?? []).map((d) => ({
      ...d,
      source: d.source.includes(docTag) ? d.source : `${docTag} · ${d.source}`,
    }));
  });

  // Prefer 'laboratorio' if any RDP declares lab sampling
  const responsibilities = passes.map((p) => (p.samplingResponsibility ?? '').toLowerCase());
  const samplingResponsibility = responsibilities.some((r) => r.includes('laboratorio'))
    ? 'laboratorio'
    : responsibilities.some((r) => r.includes('cliente'))
      ? 'cliente'
      : 'non_dichiarato';

  return {
    rdpReference: references.join(' + '),
    sampleDescription: descriptions.join(' · ') || 'Verifica multi-allegato',
    samplingResponsibility,
    nonAccreditedLegendSymbol:
      passes.find((p) => p.nonAccreditedLegendSymbol)?.nonAccreditedLegendSymbol ||
      'Non rilevato nella legenda',
    totalParametersInRdp: Math.max(declaredTotal, mergedParams.length),
    scopeMetadata: passes[0].scopeMetadata,
    controls: mergedControls,
    dateTimeline,
    parameterChecks: mergedParams,
  };
}

/**
 * Deterministically merges the parallel sampling-documents (Piano/Verbale)
 * extraction into the normalized 7 controls and dateTimeline.
 */
export function applyParallelSamplingAnalysis(
  controls: ControlSectionResult[],
  dateTimeline: DateTimelineEntry[],
  samplingResponsibility: SamplingResponsibility,
  hasPianoUploaded: boolean,
  hasVerbaleUploaded: boolean,
  samplingResult: RawSamplingDocsResult | null,
): {controls: ControlSectionResult[]; dateTimeline: DateTimelineEntry[]} {
  const nextControls = controls.map((c) => ({
    ...c,
    findings: [...c.findings],
  }));
  const nextTimeline = [...dateTimeline];

  // 1. Merge typos detected in Piano/Verbale into Control 1
  if (samplingResult && samplingResult.typosFindings.length > 0) {
    const c1 = nextControls.find((c) => c.controlNumber === 1);
    if (c1) {
      const startIdx = c1.findings.length;
      for (let i = 0; i < samplingResult.typosFindings.length; i++) {
        const f = samplingResult.typosFindings[i];
        c1.findings.push({
          id: `c1-samp-${startIdx + i + 1}`,
          location: f.location || 'Allegati campionamento',
          description: f.description,
          expected: f.expected || '—',
          found: f.found || '—',
          severity:
            f.severity.toUpperCase() === 'GRAVE'
              ? 'GRAVE'
              : f.severity.toUpperCase() === 'INFORMATIVA'
                ? 'INFORMATIVA'
                : 'MEDIA',
        });
      }
      c1.outcome = 'ANOMALIA';
      c1.summary = `Rilevati ${c1.findings.length} refusi/incongruenze formali tra RDP e documenti di campionamento.`;
    }
  }

  // 2. Cross-check sampling date from Verbale against RDP receipt date (Control 3)
  if (samplingResult && samplingResult.samplingDateDisplay) {
    const alreadyHasSampling = nextTimeline.some((e) =>
      e.label.toLowerCase().includes('prelievo') ||
      e.label.toLowerCase().includes('campionamento'),
    );

    const receiptEntry = nextTimeline.find(
      (e) =>
        e.label.toLowerCase().includes('ingresso') ||
        e.label.toLowerCase().includes('accettazione') ||
        e.label.toLowerCase().includes('ricevimento'),
    );

    const sampTs = normalizeIsoTimestamp(samplingResult.samplingDateIso);
    const receiptTs = normalizeIsoTimestamp(receiptEntry?.dateIso);
    const isInverted = sampTs !== null && receiptTs !== null && sampTs > receiptTs;

    if (!alreadyHasSampling) {
      nextTimeline.unshift({
        label: 'Prelievo campione (Verbale)',
        dateIso: samplingResult.samplingDateIso,
        displayValue: samplingResult.samplingDateDisplay,
        source: samplingResult.samplingSource || 'Verbale di campionamento',
        status: isInverted ? 'anomalia' : 'ok',
        note: isInverted
          ? `Data prelievo posteriore all'ingresso campione (${receiptEntry?.displayValue ?? 'N/D'}).`
          : undefined,
      });
    }

    if (isInverted) {
      const c3 = nextControls.find((c) => c.controlNumber === 3);
      if (c3) {
        c3.outcome = 'ANOMALIA';
        c3.findings.push({
          id: `c3-samp-${c3.findings.length + 1}`,
          location: 'Verbale di campionamento vs Ingresso campione RDP',
          description:
            'La data/ora di prelievo nel verbale risulta successiva alla data di ingresso del campione in laboratorio.',
          expected: `Prelievo <= ${receiptEntry?.displayValue ?? 'data ingresso campione'}`,
          found: samplingResult.samplingDateDisplay,
          severity: 'GRAVE',
        });
        c3.summary =
          'Rilevata incoerenza cronologica tra data di prelievo nel verbale e data di ingresso campione nell\'RDP.';
      }
    }
  }

  // 3. Deterministic Control 6 (Presence of Piano & Verbale)
  const hasPiano = hasPianoUploaded || Boolean(samplingResult?.pianoDetected);
  const hasVerbale = hasVerbaleUploaded || Boolean(samplingResult?.verbaleDetected);
  const c6Eval = evaluateSamplingDocsRule(samplingResponsibility, hasPiano, hasVerbale);
  const c6 = nextControls.find((c) => c.controlNumber === 6);
  if (c6) {
    c6.outcome = c6Eval.outcome;
    c6.summary = c6Eval.summary;
    c6.findings =
      c6Eval.missingDocs.length > 0
        ? [
            {
              id: 'c6-det-1',
              location: 'Set documentale pratica',
              description: `Campionamento a cura del laboratorio ma documenti obbligatori assenti: ${c6Eval.missingDocs.join(', ')}.`,
              expected: 'Piano di campionamento e Verbale di campionamento allegati',
              found: `Assenti: ${c6Eval.missingDocs.join(', ')}`,
              severity: 'MEDIA',
            },
          ]
        : [];
  }

  // 4. Control 7 (Sampler signature in Verbale) from parallel Verbale analysis
  const c7 = nextControls.find((c) => c.controlNumber === 7);
  if (c7) {
    c7.technicalLimitNote = SIGNATURE_TECHNICAL_LIMIT;
    if (samplingResult && hasVerbale) {
      if (samplingResult.signatureFieldStatus === 'compilato') {
        c7.outcome = 'CONFORME';
        c7.summary =
          samplingResult.signatureSummary ||
          `Nel verbale risulta compilato il campo nominativo/firma del campionatore (${samplingResult.samplerName || 'nominativo presente'}).`;
        c7.findings = [];
      } else if (samplingResult.signatureFieldStatus === 'vuoto') {
        c7.outcome = 'ANOMALIA';
        c7.summary =
          samplingResult.signatureSummary ||
          'Nella sezione firma del campionatore del verbale non risultano compilati nominativo e/o indicazione di firma.';
        c7.findings = [
          {
            id: 'c7-det-1',
            location: 'Verbale di campionamento — Sezione firma campionatore',
            description:
              'Campo firma e/o nominativo del campionatore vuoto o non rilevabile nel testo estratto del verbale.',
            expected: 'Nominativo del campionatore e campo firma compilati',
            found: samplingResult.samplerName
              ? `Nominativo "${samplingResult.samplerName}" senza indicazione di firma`
              : 'Campo nominativo/firma vuoto',
            severity: 'MEDIA',
          },
        ];
      } else {
        c7.outcome = 'NON VERIFICABILE';
        c7.summary =
          samplingResult.signatureSummary ||
          'Sezione firma del campionatore non individuabile univocamente nel verbale.';
      }
    } else if (!hasVerbale && samplingResponsibility === 'cliente') {
      c7.outcome = 'NON VERIFICABILE';
      c7.summary =
        'Campionamento a cura del cliente: nessun verbale di campionamento allegato (controllo non applicabile).';
      c7.findings = [];
    }
  }

  return {controls: nextControls, dateTimeline: nextTimeline};
}

/**
 * Simple bounded in-memory LRU + TTL cache for repeated identical verifications.
 */
export class VerificationResultCache {
  private readonly store = new Map<
    string,
    {report: RdpVerificationReport; expiresAt: number}
  >();

  constructor(
    private readonly maxEntries = 16,
    private readonly ttlMs = 15 * 60 * 1000,
  ) {}

  get(key: string, now = Date.now()): RdpVerificationReport | null {
    const hit = this.store.get(key);
    if (!hit) return null;
    if (now > hit.expiresAt) {
      this.store.delete(key);
      return null;
    }
    // Refresh LRU position
    this.store.delete(key);
    this.store.set(key, hit);
    return hit.report;
  }

  set(key: string, report: RdpVerificationReport, now = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {report, expiresAt: now + this.ttlMs});
  }

  size(): number {
    return this.store.size;
  }
}
