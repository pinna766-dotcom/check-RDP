import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFICIAL_DISCLAIMER,
  buildControl5FromLoqChecks,
  detectDocumentRole,
  evaluateAccreditationMatch,
  evaluateDateChronology,
  evaluateLoqRule,
  evaluateSamplingDocsRule,
  filterAccreditationRows,
  filterControlSections,
  filterHistoryReports,
  filterLoqRows,
  formatOfficialReportText,
  parseNumericLoqFromText,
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

