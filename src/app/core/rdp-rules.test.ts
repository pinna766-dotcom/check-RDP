import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFICIAL_DISCLAIMER,
  buildControl2FromAccreditationMatrix,
  buildControl5FromLoqChecks,
  convertLoqToLimitUnit,
  detectDocumentRole,
  evaluateAccreditationMatch,
  evaluateDateChronology,
  evaluateLoqRule,
  evaluateSamplingDocsRule,
  evaluateValueAgainstLimit,
  filterAccreditationRows,
  filterControlSections,
  filterHistoryReports,
  filterLoqRows,
  formatOfficialReportText,
  mergeContinuationParameters,
  parseLessThanResultValue,
  parseNumericLoqFromText,
  parseNumericRangeFromText,
  reconcileAllRdpParameters,
  reconcileLoqChecksForAllParameters,
  sortAccreditationRows,
  sortLoqRows,
  validatePdfQueue,
} from './rdp-rules';
import {EUROLAB_SCOPE_METADATA} from './accredia-eurolab-data';
import {
  buildDemoEmissionsCompliantReport,
  buildDemoWastewaterAnomalyReport,
} from './demo-cases';
import {RdpVerificationReport} from './rdp-types';

test('Control 5 (LOQ): returns CONFORME when LOQ <= limit / 10 including exact boundary', () => {
  const exact = evaluateLoqRule(0.2, 2.0);
  assert.equal(exact.outcome, 'CONFORME');
  assert.equal(exact.threshold, 0.2);
  assert.equal(exact.ratioPercent, 10);

  const wellBelow = evaluateLoqRule(0.05, 5.0);
  assert.equal(wellBelow.outcome, 'CONFORME');
  assert.equal(wellBelow.ratioPercent, 1);
});

test('Control 5 (LOQ): returns ANOMALIA when LOQ > limit / 10', () => {
  const fail = evaluateLoqRule(0.05, 0.2);
  assert.equal(fail.outcome, 'ANOMALIA');
  assert.equal(fail.threshold, 0.02);
  assert.equal(fail.ratioPercent, 25);
});

test('Control 5 (LOQ): returns NON VERIFICABILE when legal limit is absent', () => {
  const missingLimit = evaluateLoqRule(0.1, null);
  assert.equal(missingLimit.outcome, 'NON VERIFICABILE');
  assert.equal(missingLimit.threshold, null);
});

test('Control 2 (Accreditation): handles all 5 ISO/IEC 17025 verdict branches', () => {
  const accreditedOk = evaluateAccreditationMatch({
    inScope: true,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: false,
  });
  assert.equal(accreditedOk.outcome, 'CONFORME');
  assert.equal(accreditedOk.classification, 'CONFORME_ACCREDITATO');

  const underDeclared = evaluateAccreditationMatch({
    inScope: true,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: true,
  });
  assert.equal(underDeclared.outcome, 'ANOMALIA');
  assert.equal(underDeclared.severity, 'MEDIA');
  assert.equal(underDeclared.classification, 'SOTTODICHIARAZIONE');

  const overDeclared = evaluateAccreditationMatch({
    inScope: false,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: false,
  });
  assert.equal(overDeclared.outcome, 'ANOMALIA');
  assert.equal(overDeclared.severity, 'GRAVE');
  assert.equal(overDeclared.classification, 'SOVRADICHIARAZIONE');

  const suspendedOverDeclared = evaluateAccreditationMatch({
    inScope: true,
    suspendedInScope: true,
    ambiguousMatch: false,
    markedAsNonAccredited: false,
  });
  assert.equal(suspendedOverDeclared.outcome, 'ANOMALIA');
  assert.equal(suspendedOverDeclared.severity, 'GRAVE');

  const properlyNonAccredited = evaluateAccreditationMatch({
    inScope: false,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: true,
  });
  assert.equal(properlyNonAccredited.outcome, 'CONFORME');

  const ambiguous = evaluateAccreditationMatch({
    inScope: false,
    suspendedInScope: false,
    ambiguousMatch: true,
    markedAsNonAccredited: false,
    ambiguityReason: 'Anno norma illeggibile',
  });
  assert.equal(ambiguous.outcome, 'NON VERIFICABILE');
});

test('Control 3 (Dates): detects receipt before sampling, analysis before receipt, and emission before end', () => {
  const valid = evaluateDateChronology({
    samplingDateIso: '2026-02-10',
    receiptDateIso: '2026-02-11',
    analysisStartDatesIso: [{parameter: 'pH', dateIso: '2026-02-11'}],
    analysisEndDatesIso: [{parameter: 'pH', dateIso: '2026-02-13'}],
    emissionDateIso: '2026-02-14',
  });
  assert.equal(valid.outcome, 'CONFORME');
  assert.equal(valid.anomalies.length, 0);

  const inverted = evaluateDateChronology({
    samplingDateIso: '2026-02-12',
    receiptDateIso: '2026-02-11',
    analysisStartDatesIso: [{parameter: 'Piombo', dateIso: '2026-02-10'}],
    analysisEndDatesIso: [{parameter: 'Piombo', dateIso: '2026-02-15'}],
    emissionDateIso: '2026-02-14',
  });
  assert.equal(inverted.outcome, 'ANOMALIA');
  assert.equal(inverted.anomalies.length, 3);
});

test('Control 6 (Sampling docs): customer sampling without plan/verbale is CONFORME; lab sampling requires both', () => {
  const customer = evaluateSamplingDocsRule('cliente', false, false);
  assert.equal(customer.outcome, 'CONFORME');

  const labMissingBoth = evaluateSamplingDocsRule('laboratorio', false, false);
  assert.equal(labMissingBoth.outcome, 'ANOMALIA');
  assert.deepEqual(labMissingBoth.missingDocs, [
    'Piano di campionamento',
    'Verbale di campionamento',
  ]);

  const labComplete = evaluateSamplingDocsRule('laboratorio', true, true);
  assert.equal(labComplete.outcome, 'CONFORME');
});

test('Document role detection and upload validation enforce PDF & RDP rules', () => {
  assert.equal(detectDocumentRole('RDP_2026_0142.pdf'), 'rdp');
  assert.equal(detectDocumentRole('Piano_Campionamento_2026.pdf'), 'piano_campionamento');
  assert.equal(detectDocumentRole('Verbale_prelievo_04.pdf'), 'verbale_campionamento');

  assert.ok(validatePdfQueue([]) !== null);
  assert.ok(
    validatePdfQueue([
      {name: 'verbale.pdf', sizeBytes: 1200, role: 'verbale_campionamento'},
    ]) !== null,
  );
  assert.equal(
    validatePdfQueue([{name: 'RDP_01.pdf', sizeBytes: 24000, role: 'rdp'}]),
    null,
  );
});

test('Official Italian report text opens with Accredia metadata, prints single-line Conforme, and ends verbatim', () => {
  const base: Omit<RdpVerificationReport, 'officialReportText'> = {
    id: 'test-1',
    createdAtIso: '2026-02-20T10:00:00.000Z',
    isDemo: true,
    rdpReference: 'RDP 2026/001',
    sampleDescription: 'Acque di scarico',
    samplingResponsibility: 'cliente',
    nonAccreditedLegendSymbol: '*',
    uploadedDocumentNames: [{name: 'RDP_2026_001.pdf', role: 'rdp'}],
    scopeMetadata: EUROLAB_SCOPE_METADATA,
    controls: [
      {
        controlNumber: 1,
        title: 'Refusi ed errori di battitura',
        outcome: 'CONFORME',
        summary: 'Nessun refuso rilevato.',
        findings: [],
      },
    ],
    accreditationMatrix: [],
    dateTimeline: [],
    loqChecks: [],
    disclaimer: OFFICIAL_DISCLAIMER,
  };

  const text = formatOfficialReportText(base);
  assert.ok(text.includes(EUROLAB_SCOPE_METADATA.certificateNumber));
  assert.ok(text.includes(`Revisione elenco prove: ${EUROLAB_SCOPE_METADATA.revision}`));
  assert.ok(text.includes(`Data revisione scope: ${EUROLAB_SCOPE_METADATA.date}`));
  assert.ok(text.includes('   Conforme'));
  assert.ok(text.endsWith(OFFICIAL_DISCLAIMER));
});

test('Filtering: isolates severe anomalies, search queries, accreditation rows, LOQ rows, and history reports', () => {
  const anomalyReport = buildDemoWastewaterAnomalyReport();
  const compliantReport = buildDemoEmissionsCompliantReport();

  const severeControls = filterControlSections(anomalyReport.controls, 'severe');
  assert.equal(severeControls.length, 2);
  assert.deepEqual(
    severeControls.map((c) => c.controlNumber),
    [2, 3],
  );
  assert.ok(
    severeControls.every((c) => c.findings.every((f) => f.severity === 'GRAVE')),
  );

  const codMatches = filterControlSections(anomalyReport.controls, 'all', 'COD');
  assert.ok(codMatches.length >= 2);
  assert.ok(codMatches.some((c) => c.controlNumber === 2));

  const severeMatrix = filterAccreditationRows(anomalyReport.accreditationMatrix, 'severe');
  assert.equal(severeMatrix.length, 1);
  assert.equal(severeMatrix[0].parameter, 'COD');

  const anomalousLoq = filterLoqRows(anomalyReport.loqChecks, 'anomalies');
  assert.equal(anomalousLoq.length, 2);
  assert.ok(anomalousLoq.some((r) => r.parameter === 'Cromo totale'));
  assert.ok(anomalousLoq.some((r) => r.parameter === 'Rame totale'));

  const searchedLoq = filterLoqRows(anomalyReport.loqChecks, 'all', 'Rame totale');
  assert.equal(searchedLoq.length, 1);
  assert.equal(searchedLoq[0].parameter, 'Rame totale');

  const history = [anomalyReport, compliantReport];
  assert.equal(filterHistoryReports(history, 'severe').length, 1);
  assert.equal(filterHistoryReports(history, 'compliant').length, 1);
  assert.equal(filterHistoryReports(history, 'all', 'Emissioni').length, 1);
});

test('Sorting: orders accreditation matrix and LOQ rows deterministically with nulls last', () => {
  const report = buildDemoWastewaterAnomalyReport();

  const byOutcome = sortAccreditationRows(report.accreditationMatrix, 'outcome', 'asc');
  assert.equal(byOutcome[0].severity, 'GRAVE');

  const byRatioDesc = sortLoqRows(report.loqChecks, 'ratioPercent', 'desc');
  assert.equal(byRatioDesc[0].parameter, 'Rame totale');
  assert.equal(byRatioDesc[0].ratioPercent, 50);
  assert.equal(byRatioDesc[byRatioDesc.length - 1].ratioPercent, null);
});

test('Control 5 (LDQ): extracts < value LDQ and reconciles 100% of parameters from accreditationMatrix', () => {
  assert.equal(parseNumericLoqFromText('< 0,05 mg/L', true), 0.05);
  assert.equal(parseNumericLoqFromText('4,8 mg/L', true), null);
  assert.equal(parseNumericLoqFromText('5,5 - 9,5 unità pH', false), null);
  assert.equal(parseNumericLoqFromText('0,25 mg/L', false), 0.25);

  const reconciled = reconcileLoqChecksForAllParameters(
    [
      {
        parameter: 'Rame totale',
        valueDisplay: '< 0,05',
        unit: 'mg/L',
        loqValue: null,
        loqDisplay: '',
        legalLimitValue: 0.1,
        legalLimitDisplay: '0,1 mg/L',
        page: 'Pag. 1',
      },
      {
        parameter: 'Azoto ammoniacale',
        valueDisplay: '4,8',
        unit: 'mg/L',
        loqValue: 0.5,
        loqDisplay: '0,5 mg/L',
        legalLimitValue: 15,
        legalLimitDisplay: '15 mg/L',
        page: 'Pag. 1',
      },
    ],
    [
      {parameter: 'Rame totale', page: 'Pag. 1'},
      {parameter: 'Azoto ammoniacale', page: 'Pag. 1'},
      {parameter: 'Solfati', page: 'Pag. 2'},
    ],
  );

  // All 3 parameters must be covered (including omitted "Solfati")
  assert.equal(reconciled.length, 3);
  assert.equal(reconciled[0].loqValue, 0.05);
  assert.equal(reconciled[0].outcome, 'ANOMALIA');
  assert.equal(reconciled[0].ratioPercent, 50);
  assert.equal(reconciled[1].outcome, 'CONFORME');
  assert.equal(reconciled[2].parameter, 'Solfati');
  assert.equal(reconciled[2].outcome, 'NON VERIFICABILE');

  const ctrl5 = buildControl5FromLoqChecks(reconciled);
  assert.equal(ctrl5.outcome, 'ANOMALIA');
  assert.equal(ctrl5.findings.length, 1);
  assert.match(ctrl5.summary, /tutti i 3 parametri/i);
});

test('Unified reconciliation extends Control 2 (Methods) and Control 5 (LDQ) across 100% of parameters with unit conversion & continuation merge', () => {
  // Scientific notation, Italian thousands, and SI mass-prefix unit conversion
  assert.equal(parseNumericLoqFromText('< 1,0e-3 mg/L', true), 0.001);
  assert.equal(parseNumericLoqFromText('<= 1.200 mg/L', false), 1200);
  assert.equal(parseNumericLoqFromText('max 0,50 mg/L', false), 0.5);

  const conv = convertLoqToLimitUnit(5, '5 µg/L', '0,1 mg/L');
  assert.equal(conv.converted, true);
  assert.equal(conv.convertedLoq, 0.005);

  const pass1 = [
    {
      parameter: 'Piombo',
      page: 'Pag. 1',
      rdpMatrix: 'Acque sotterranee',
      rdpMethod: 'UNI EN ISO 11885:2009',
      markedAsNonAccredited: false,
      markerDetected: 'Nessuno',
      inScope: true,
      matchedScopeMatrix: 'Acque sotterranee',
      matchedScopeMethod: 'UNI EN ISO 11885:2009',
      assimilableNoteUsed: false,
      scopeSuspended: false,
      ambiguousMatch: false,
      valueDisplay: '< 0,5',
      unit: 'µg/L',
      loqValue: null,
      loqDisplay: '',
      legalLimitValue: 0.01,
      legalLimitDisplay: '0,01 mg/L',
    },
    {
      parameter: 'COD',
      page: 'Pag. 1',
      rdpMatrix: 'Acque di scarico',
      rdpMethod: 'ISO 15705:2002',
      markedAsNonAccredited: false,
      markerDetected: 'Nessuno',
      inScope: false,
      matchedScopeMatrix: null,
      matchedScopeMethod: null,
      assimilableNoteUsed: false,
      scopeSuspended: false,
      ambiguousMatch: false,
      valueDisplay: '120',
      unit: 'mg/L',
      loqValue: 20,
      loqDisplay: '20 mg/L',
      legalLimitValue: 160,
      legalLimitDisplay: '160 mg/L',
    },
  ];

  // Pass 2 repeats Piombo Pag. 1 (must dedupe) and adds Piombo Pag. 2 (different page, must preserve!) + Mercurio Pag. 2
  const pass2 = [
    {...pass1[0]},
    {
      ...pass1[0],
      page: 'Pag. 2',
      valueDisplay: '< 2,0',
      loqValue: null,
      loqDisplay: '',
    },
    {
      parameter: 'Mercurio',
      page: 'Pag. 2',
      rdpMatrix: 'Acque sotterranee',
      rdpMethod: 'EPA 7470A',
      markedAsNonAccredited: true,
      markerDetected: '*',
      inScope: false,
      matchedScopeMatrix: null,
      matchedScopeMethod: null,
      assimilableNoteUsed: false,
      scopeSuspended: false,
      ambiguousMatch: false,
      valueDisplay: '< 0,0001',
      unit: 'mg/L',
      loqValue: null,
      loqDisplay: '',
      legalLimitValue: null,
      legalLimitDisplay: 'Non dichiarato nel PDF',
    },
  ];

  const merged = mergeContinuationParameters(pass1, pass2);
  assert.equal(merged.length, 4);

  const {accreditationMatrix, loqChecks} = reconcileAllRdpParameters(merged);
  assert.equal(accreditationMatrix.length, 4);
  assert.equal(loqChecks.length, 4);

  // Piombo Pag. 1: 0.5 µg/L = 0.0005 mg/L vs 0.01 mg/L -> 5% -> CONFORME
  assert.equal(loqChecks[0].outcome, 'CONFORME');
  assert.equal(loqChecks[0].ratioPercent, 5);
  assert.equal(loqChecks[0].rdpMethod, 'UNI EN ISO 11885:2009');

  // COD: 20 mg/L vs 160 mg/L -> 12.5% -> ANOMALIA; Method unmarked out-of-scope -> GRAVE
  assert.equal(accreditationMatrix[1].outcome, 'ANOMALIA');
  assert.equal(accreditationMatrix[1].severity, 'GRAVE');
  assert.equal(loqChecks[1].outcome, 'ANOMALIA');

  // Piombo Pag. 2: 2.0 µg/L = 0.002 mg/L vs 0.01 mg/L -> 20% -> ANOMALIA
  assert.equal(loqChecks[2].outcome, 'ANOMALIA');
  assert.equal(loqChecks[2].ratioPercent, 20);

  // Mercurio Pag. 2: non-accredited properly marked -> CONFORME method; no limit -> NON VERIFICABILE LDQ
  assert.equal(accreditationMatrix[3].outcome, 'CONFORME');
  assert.equal(loqChecks[3].outcome, 'NON VERIFICABILE');

  const ctrl2 = buildControl2FromAccreditationMatrix(accreditationMatrix);
  assert.equal(ctrl2.outcome, 'ANOMALIA');
  assert.equal(ctrl2.findings.length, 1);
  assert.equal(ctrl2.findings[0].severity, 'GRAVE');
  assert.match(ctrl2.summary, /tutti i 4 parametri/i);

  const ctrl5 = buildControl5FromLoqChecks(loqChecks);
  assert.equal(ctrl5.outcome, 'ANOMALIA');
  assert.equal(ctrl5.findings.length, 2);
  assert.match(ctrl5.summary, /tutti i 4 parametri/i);

  // Verify demo reports maintain exact 1-to-1 parameter parity (6/6 and 4/4)
  const demoWaste = buildDemoWastewaterAnomalyReport();
  assert.equal(demoWaste.accreditationMatrix.length, 6);
  assert.equal(demoWaste.loqChecks.length, 6);
  assert.equal(demoWaste.totalParametersDetected, 6);

  const demoEmiss = buildDemoEmissionsCompliantReport();
  assert.equal(demoEmiss.accreditationMatrix.length, 4);
  assert.equal(demoEmiss.loqChecks.length, 4);
  assert.equal(demoEmiss.totalParametersDetected, 4);

  // Verify LDQ search also matches analytical method name
  const methodSearch = filterLoqRows(demoWaste.loqChecks, 'all', '10304-1');
  assert.equal(methodSearch.length, 1);
  assert.equal(methodSearch[0].parameter, 'Cloruri');
});

test('Out-of-limit value detection: handles upper-bound, min-max ranges, < LDQ values, SI units, and out_of_limit filter', () => {
  // Range parser
  assert.deepEqual(parseNumericRangeFromText('5,5 - 9,5 unità pH'), {min: 5.5, max: 9.5});
  assert.equal(parseNumericRangeFromText('160 mg/L'), null);

  // Upper bound exceeded (COD 184 vs 160 mg/L)
  const codExceed = evaluateValueAgainstLimit('184', 'mg/L', 160, '160 mg/L');
  assert.equal(codExceed.exceeds, true);
  assert.match(codExceed.note ?? '', /\+15%/);

  // Within upper bound
  const okVal = evaluateValueAgainstLimit('4,8', 'mg/L', 15, '15 mg/L');
  assert.equal(okVal.exceeds, false);

  // Below-LDQ result is never flagged as out-of-limit
  const belowLoq = evaluateValueAgainstLimit('< 0,05', 'mg/L', 0.01, '0,01 mg/L');
  assert.equal(belowLoq.exceeds, false);

  // Min-max range (pH inside vs outside)
  assert.equal(evaluateValueAgainstLimit('7,4', 'unità pH', null, '5,5 - 9,5 unità pH').exceeds, false);
  const lowPh = evaluateValueAgainstLimit('4,8', 'unità pH', null, '5,5 - 9,5 unità pH');
  assert.equal(lowPh.exceeds, true);
  assert.match(lowPh.note ?? '', /intervallo/i);

  // SI prefix conversion: 150 µg/L = 0.15 mg/L > 0.1 mg/L
  const siExceed = evaluateValueAgainstLimit('150', 'µg/L', 0.1, '0,1 mg/L');
  assert.equal(siExceed.exceeds, true);

  // Wastewater demo automatically flags COD (184 > 160 mg/L) and filterLoqRows('out_of_limit') isolates it
  const demoWaste = buildDemoWastewaterAnomalyReport();
  const outOfLimitRows = filterLoqRows(demoWaste.loqChecks, 'out_of_limit');
  assert.equal(outOfLimitRows.length, 1);
  assert.equal(outOfLimitRows[0].parameter, 'COD');
  assert.equal(outOfLimitRows[0].exceedsLegalLimit, true);

  // Sorting by outcome surfaces out-of-limit rows first above LDQ anomalies
  const sortedByOutcome = sortLoqRows(demoWaste.loqChecks, 'outcome', 'asc');
  assert.equal(sortedByOutcome[0].parameter, 'COD');
  assert.equal(sortedByOutcome[1].outcome, 'ANOMALIA');

  // Compliant emissions demo has 0 out-of-limit rows
  const demoEmiss = buildDemoEmissionsCompliantReport();
  assert.equal(filterLoqRows(demoEmiss.loqChecks, 'out_of_limit').length, 0);
});

test('Control 5 ("< X" 1/10 rule): parses all less-than symbols/phrasings and enforces X <= Limit/10', () => {
  // Symbol & phrasing variants
  assert.deepEqual(parseLessThanResultValue('< 0,05'), {value: 0.05, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('≤ 0,02 mg/L'), {value: 0.02, symbol: '≤'});
  assert.deepEqual(parseLessThanResultValue('<= 0.1'), {value: 0.1, symbol: '<='});
  assert.deepEqual(parseLessThanResultValue('‹ 0,05'), {value: 0.05, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('＜ 0,05'), {value: 0.05, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('&lt; 0,05'), {value: 0.05, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('< LDQ (0,05)'), {value: 0.05, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('< LOQ: 0,05 mg/L'), {value: 0.05, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('inferiore a 0,05 mg/L'), {
    value: 0.05,
    symbol: 'inferiore a',
  });
  assert.deepEqual(parseLessThanResultValue('inf. a 0,05'), {
    value: 0.05,
    symbol: 'inferiore a',
  });
  assert.deepEqual(parseLessThanResultValue('minore di 0,05'), {
    value: 0.05,
    symbol: 'minore di',
  });
  assert.deepEqual(parseLessThanResultValue('< di 0,05'), {value: 0.05, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('< 1,5 x 10^-3 mg/L'), {value: 0.0015, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('< 1,5 × 10⁻³'), {value: 0.0015, symbol: '<'});
  assert.deepEqual(parseLessThanResultValue('< 0,05*'), {value: 0.05, symbol: '<'});

  // Exact numbers and ranges must return null
  assert.equal(parseLessThanResultValue('4,8'), null);
  assert.equal(parseLessThanResultValue('5,5 - 9,5'), null);
  assert.equal(parseLessThanResultValue('—'), null);

  // Full reconciliation test across all "< X" edge cases
  const rows = reconcileLoqChecksForAllParameters(
    [
      // 1. "< 0,05" with loqValue: 0 (LLM noise) vs limit 0,1 -> ANOMALIA (50%), derived from "<"
      {
        parameter: 'Cadmio',
        valueDisplay: '< 0,05',
        unit: 'mg/L',
        loqValue: 0,
        loqDisplay: '',
        legalLimitValue: 0.1,
        legalLimitDisplay: '0,1 mg/L',
        page: 'Pag. 1',
      },
      // 2. Exact 1/10 boundary: "≤ 0,01" vs limit 0,1 -> CONFORME (10%)
      {
        parameter: 'Nichel',
        valueDisplay: '≤ 0,01',
        unit: 'mg/L',
        loqValue: null,
        loqDisplay: '',
        legalLimitValue: 0.1,
        legalLimitDisplay: '0,1 mg/L',
        page: 'Pag. 1',
      },
      // 3. SI conversion: "< 5" µg/L (= 0,005 mg/L) vs limit 0,1 mg/L -> CONFORME (5%)
      {
        parameter: 'Arsenico',
        valueDisplay: '< 5',
        unit: 'µg/L',
        loqValue: null,
        loqDisplay: '',
        legalLimitValue: 0.1,
        legalLimitDisplay: '0,1 mg/L',
        page: 'Pag. 1',
      },
      // 4. "< 0,05" with NO legal limit declared -> NON VERIFICABILE (never invent limits)
      {
        parameter: 'Boro',
        valueDisplay: '< 0,05',
        unit: 'mg/L',
        loqValue: null,
        loqDisplay: '',
        legalLimitValue: null,
        legalLimitDisplay: 'Non dichiarato nel PDF',
        page: 'Pag. 1',
      },
      // 5. Diluted sample: reported "< 0,5 mg/L" exceeds nominal LOQ 0,05 mg/L vs limit 1,0 mg/L -> ANOMALIA (50%)
      {
        parameter: 'Zinco',
        valueDisplay: '< 0,5',
        unit: 'mg/L',
        loqValue: 0.05,
        loqDisplay: '0,05 mg/L',
        legalLimitValue: 1.0,
        legalLimitDisplay: '1,0 mg/L',
        page: 'Pag. 2',
      },
    ],
    [],
  );

  assert.equal(rows.length, 5);

  // Cadmio: 0 ignored, "< 0,05" used -> ANOMALIA 50%
  assert.equal(rows[0].outcome, 'ANOMALIA');
  assert.equal(rows[0].loqValue, 0.05);
  assert.equal(rows[0].ratioPercent, 50);
  assert.equal(rows[0].loqDerivedFromLessThanResult, true);
  assert.equal(rows[0].exceedsLegalLimit, false);

  // Nichel: exact 1/10 boundary -> CONFORME 10%
  assert.equal(rows[1].outcome, 'CONFORME');
  assert.equal(rows[1].ratioPercent, 10);
  assert.equal(rows[1].loqDerivedFromLessThanResult, true);

  // Arsenico: 5 µg/L = 0,005 mg/L vs 0,1 mg/L -> CONFORME 5%
  assert.equal(rows[2].outcome, 'CONFORME');
  assert.equal(rows[2].ratioPercent, 5);
  assert.equal(rows[2].loqDerivedFromLessThanResult, true);

  // Boro: no legal limit -> NON VERIFICABILE
  assert.equal(rows[3].outcome, 'NON VERIFICABILE');
  assert.equal(rows[3].ratioPercent, null);
  assert.equal(rows[3].loqDerivedFromLessThanResult, true);

  // Zinco (diluted): "< 0,5" overrides nominal LOQ 0,05 -> ANOMALIA 50%
  assert.equal(rows[4].outcome, 'ANOMALIA');
  assert.equal(rows[4].loqValue, 0.5);
  assert.equal(rows[4].ratioPercent, 50);
  assert.equal(rows[4].loqDerivedFromLessThanResult, true);

  // Control 5 findings explicitly cite the "<" result and 10x rule
  const ctrl5 = buildControl5FromLoqChecks(rows);
  assert.equal(ctrl5.outcome, 'ANOMALIA');
  assert.equal(ctrl5.findings.length, 2);
  assert.match(ctrl5.findings[0].description, /10 volte inferiore/i);
  assert.match(ctrl5.findings[1].description, /< 0,5/);
});



