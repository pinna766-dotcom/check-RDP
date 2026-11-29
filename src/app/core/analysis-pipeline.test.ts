import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VerificationResultCache,
  applyParallelSamplingAnalysis,
  formatScopeAsCompactTable,
  mergeMultipleRdpPasses,
  partitionAttachmentsByRole,
  runWithConcurrency,
} from './analysis-pipeline';
import {EUROLAB_SCOPE_ENTRIES, EUROLAB_SCOPE_METADATA} from './accredia-eurolab-data';
import {buildDemoWastewaterAnomalyReport} from './demo-cases';
import {ControlSectionResult, DateTimelineEntry} from './rdp-types';

test('formatScopeAsCompactTable serializes metadata and all 32 EUROLAB entries concisely', () => {
  const table = formatScopeAsCompactTable(EUROLAB_SCOPE_METADATA, EUROLAB_SCOPE_ENTRIES);
  assert.ok(table.includes(EUROLAB_SCOPE_METADATA.certificateNumber));
  assert.ok(table.includes(`Revisione: ${EUROLAB_SCOPE_METADATA.revision}`));
  assert.ok(table.includes(`--- RIGHE ACCREDITATE (${EUROLAB_SCOPE_ENTRIES.length}) ---`));
  assert.ok(table.includes('APAT CNR IRSA 2060 Man 29 2003'));
  assert.ok(table.includes('[COMBINAZIONE OBBLIGATORIA]'));
});

test('partitionAttachmentsByRole splits RDPs, legends, and sampling docs for parallel execution', () => {
  const partitioned = partitionAttachmentsByRole([
    {name: 'RDP_Parte1.pdf', role: 'rdp', base64Data: 'a'},
    {name: 'RDP_Parte2.pdf', role: 'rdp', base64Data: 'b'},
    {name: 'Piano_campionamento.pdf', role: 'piano_campionamento', base64Data: 'c'},
    {name: 'Verbale_prelievo.pdf', role: 'verbale_campionamento', base64Data: 'd'},
    {name: 'Legenda.pdf', role: 'legenda_allegato', base64Data: 'e'},
  ]);

  assert.equal(partitioned.rdpDocs.length, 2);
  assert.equal(partitioned.legendDocs.length, 1);
  assert.equal(partitioned.samplingDocs.length, 2);
  assert.equal(partitioned.hasPiano, true);
  assert.equal(partitioned.hasVerbale, true);
  assert.equal(partitioned.hasSeparateSamplingDocs, true);
  assert.equal(partitioned.hasMultipleRdps, true);
  assert.equal(partitioned.parallelStreamCount, 3);
});

test('runWithConcurrency preserves order and enforces concurrency ceiling', async () => {
  let active = 0;
  let maxActive = 0;
  const items = [10, 20, 30, 40, 50, 60];

  const results = await runWithConcurrency(items, 2, async (item) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return item * 2;
  });

  assert.deepEqual(results, [20, 40, 60, 80, 100, 120]);
  assert.equal(maxActive, 2);
});

test('mergeMultipleRdpPasses consolidates parameters, references, controls, and timelines across 2 RDPs', () => {
  const merged = mergeMultipleRdpPasses(
    [
      {
        rdpReference: 'RDP 2026/101',
        sampleDescription: 'Acqua ingresso',
        samplingResponsibility: 'laboratorio',
        nonAccreditedLegendSymbol: '*',
        totalParametersInRdp: 1,
        controls: [
          {
            controlNumber: 1,
            title: 'Refusi',
            outcome: 'CONFORME',
            summary: 'Nessun refuso',
            findings: [],
          },
        ],
        dateTimeline: [
          {
            label: 'Ingresso campione',
            dateIso: '2026-02-10',
            displayValue: '10/02/2026',
            source: 'RDP',
            status: 'ok',
          },
        ],
        parameterChecks: [
          {
            parameter: 'pH',
            page: 'Pag. 1',
            rdpMatrix: 'Acque di scarico',
            rdpMethod: 'APAT CNR IRSA 2060 Man 29 2003',
            markedAsNonAccredited: false,
            markerDetected: 'Nessuno',
            inScope: true,
            matchedScopeMatrix: 'Acque di scarico',
            matchedScopeMethod: 'APAT CNR IRSA 2060 Man 29 2003',
            assimilableNoteUsed: false,
            scopeSuspended: false,
            ambiguousMatch: false,
            valueDisplay: '7,2',
            unit: 'unità pH',
            loqValue: null,
            loqDisplay: 'N/A',
            legalLimitValue: null,
            legalLimitDisplay: '5,5 - 9,5 unità pH',
          },
        ],
      },
      {
        rdpReference: 'RDP 2026/102',
        sampleDescription: 'Acqua uscita',
        samplingResponsibility: 'cliente',
        nonAccreditedLegendSymbol: '*',
        totalParametersInRdp: 1,
        controls: [
          {
            controlNumber: 1,
            title: 'Refusi',
            outcome: 'ANOMALIA',
            summary: '1 refuso',
            findings: [
              {
                location: 'Pag. 1',
                description: 'Unità errata',
                expected: 'mg/L',
                found: 'mg/lL',
                severity: 'MEDIA',
              },
            ],
          },
        ],
        dateTimeline: [],
        parameterChecks: [
          {
            parameter: 'pH',
            page: 'Pag. 1',
            rdpMatrix: 'Acque di scarico',
            rdpMethod: 'APAT CNR IRSA 2060 Man 29 2003',
            markedAsNonAccredited: false,
            markerDetected: 'Nessuno',
            inScope: true,
            matchedScopeMatrix: 'Acque di scarico',
            matchedScopeMethod: 'APAT CNR IRSA 2060 Man 29 2003',
            assimilableNoteUsed: false,
            scopeSuspended: false,
            ambiguousMatch: false,
            valueDisplay: '7,5',
            unit: 'unità pH',
            loqValue: null,
            loqDisplay: 'N/A',
            legalLimitValue: null,
            legalLimitDisplay: '5,5 - 9,5 unità pH',
          },
        ],
      },
    ],
    ['RDP_101.pdf', 'RDP_102.pdf'],
  );

  assert.equal(merged.rdpReference, 'RDP 2026/101 + RDP 2026/102');
  assert.equal(merged.samplingResponsibility, 'laboratorio');
  // Same parameter on Pag. 1 across two separate RDP files must NOT collide
  assert.equal(merged.parameterChecks?.length, 2);
  assert.ok(merged.parameterChecks?.[0].page.includes('RDP_101.pdf'));
  assert.ok(merged.parameterChecks?.[1].page.includes('RDP_102.pdf'));

  const c1 = merged.controls?.find((c) => c.controlNumber === 1);
  assert.equal(c1?.outcome, 'ANOMALIA');
  assert.equal(c1?.findings?.length, 1);
});

test('applyParallelSamplingAnalysis flags inverted sampling date, missing Piano, and empty signature', () => {
  const baseControls: ControlSectionResult[] = ([1, 2, 3, 4, 5, 6, 7] as const).map((n) => ({
    controlNumber: n,
    title: `Controllo ${n}`,
    outcome: 'CONFORME',
    summary: 'Conforme',
    findings: [],
  }));
  const baseTimeline: DateTimelineEntry[] = [
    {
      label: 'Ingresso campione in laboratorio',
      dateIso: '2026-02-10T10:00:00',
      displayValue: '10/02/2026 10:00',
      source: 'RDP',
      status: 'ok',
    },
  ];

  const {controls, dateTimeline} = applyParallelSamplingAnalysis(
    baseControls,
    baseTimeline,
    'laboratorio',
    false, // missing Piano
    true, // Verbale uploaded
    {
      pianoDetected: false,
      verbaleDetected: true,
      samplingDateIso: '2026-02-12T09:00:00', // AFTER receipt!
      samplingDateDisplay: '12/02/2026 09:00',
      samplingSource: 'Verbale_01.pdf',
      samplerName: 'Dott. Bianchi',
      signatureFieldStatus: 'vuoto',
      signatureSummary: 'Campo firma vuoto nel verbale.',
      typosFindings: [
        {
          location: 'Verbale_01.pdf — Intestazione',
          description: 'Refuso nel comune',
          expected: 'Cagliari',
          found: 'Cagliar',
          severity: 'INFORMATIVA',
        },
      ],
    },
  );

  // Control 1 gets verbale typo
  assert.equal(controls[0].outcome, 'ANOMALIA');
  assert.equal(controls[0].findings.length, 1);

  // Control 3 detects inverted sampling date > receipt date
  assert.equal(controls[2].outcome, 'ANOMALIA');
  assert.equal(controls[2].findings[0].severity, 'GRAVE');
  assert.equal(dateTimeline[0].status, 'anomalia');

  // Control 6 detects missing Piano di campionamento
  assert.equal(controls[5].outcome, 'ANOMALIA');
  assert.match(controls[5].findings[0].found, /Piano di campionamento/i);

  // Control 7 detects empty sampler signature and preserves technical limit note
  assert.equal(controls[6].outcome, 'ANOMALIA');
  assert.ok(controls[6].technicalLimitNote?.includes('autenticità grafica'));
});

test('VerificationResultCache handles hits, LRU eviction, and TTL expiry', () => {
  const cache = new VerificationResultCache(2, 1000);
  const report = buildDemoWastewaterAnomalyReport();

  cache.set('k1', report, 100);
  cache.set('k2', report, 200);
  assert.ok(cache.get('k1', 300) !== null); // refreshes k1 as MRU
  cache.set('k3', report, 400); // evicts k2 (LRU)

  assert.equal(cache.get('k2', 450), null);
  assert.ok(cache.get('k1', 450) !== null);
  assert.ok(cache.get('k3', 450) !== null);

  // TTL expiry
  assert.equal(cache.get('k1', 1500), null);
});
