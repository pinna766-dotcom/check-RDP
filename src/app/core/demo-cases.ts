import {EUROLAB_SCOPE_METADATA} from './accredia-eurolab-data';
import {
  OFFICIAL_DISCLAIMER,
  SIGNATURE_TECHNICAL_LIMIT,
  buildControl5FromLoqChecks,
  evaluateAccreditationMatch,
  evaluateDateChronology,
  formatOfficialReportText,
  reconcileLoqChecksForAllParameters,
} from './rdp-rules';
import {RdpVerificationReport} from './rdp-types';

export function buildDemoWastewaterAnomalyReport(): RdpVerificationReport {
  const phCheck = evaluateAccreditationMatch({
    inScope: true,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: false,
  });
  const cromoCheck = evaluateAccreditationMatch({
    inScope: true,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: false,
  });
  const codOverDeclared = evaluateAccreditationMatch({
    inScope: false,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: false,
  });
  const nh4UnderDeclared = evaluateAccreditationMatch({
    inScope: true,
    suspendedInScope: false,
    ambiguousMatch: false,
    markedAsNonAccredited: true,
  });
  const rameAmbiguous = evaluateAccreditationMatch({
    inScope: false,
    suspendedInScope: false,
    ambiguousMatch: true,
    markedAsNonAccredited: false,
    ambiguityReason:
      'L\'RDP cita solo "UNI EN ISO 11885:2009" senza specificare se è applicata la digestione UNI EN ISO 15587-2:2002 richiesta per metalli totali o la frazione disciolta.',
  });

  const dateEval = evaluateDateChronology({
    samplingDateIso: '2026-02-10',
    receiptDateIso: '2026-02-10',
    analysisStartDatesIso: [
      {parameter: 'pH', dateIso: '2026-02-10'},
      {parameter: 'Cromo totale', dateIso: '2026-02-11'},
      {parameter: 'COD', dateIso: '2026-02-12'},
    ],
    analysisEndDatesIso: [
      {parameter: 'pH', dateIso: '2026-02-10'},
      {parameter: 'Cromo totale', dateIso: '2026-02-16'},
      {parameter: 'COD', dateIso: '2026-02-14'},
    ],
    emissionDateIso: '2026-02-15',
  });

  const wastewaterLoqChecks = reconcileLoqChecksForAllParameters(
    [
      {
        parameter: 'pH',
        valueDisplay: '7,4',
        unit: 'unità pH',
        loqValue: null,
        loqDisplay: 'Non applicabile (scala pH)',
        legalLimitValue: null,
        legalLimitDisplay: '5,5 - 9,5 unità pH (intervallo)',
        page: 'Pag. 1',
      },
      {
        parameter: 'Cromo totale',
        valueDisplay: '0,42',
        unit: 'mg/L',
        loqValue: 0.25,
        loqDisplay: '0,25 mg/L',
        legalLimitValue: 2.0,
        legalLimitDisplay: '2,0 mg/L',
        page: 'Pag. 1',
      },
      {
        parameter: 'COD',
        valueDisplay: '184',
        unit: 'mg/L',
        loqValue: 10,
        loqDisplay: '10 mg/L',
        legalLimitValue: 160,
        legalLimitDisplay: '160 mg/L',
        page: 'Pag. 1',
      },
      {
        parameter: 'Azoto ammoniacale',
        valueDisplay: '4,8',
        unit: 'mg/L',
        loqValue: 0.5,
        loqDisplay: '0,5 mg/L',
        legalLimitValue: 15.0,
        legalLimitDisplay: '15,0 mg/L',
        page: 'Pag. 1',
      },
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
        parameter: 'Cloruri',
        valueDisplay: '215',
        unit: 'mg/L',
        loqValue: 1.0,
        loqDisplay: '1,0 mg/L',
        legalLimitValue: null,
        legalLimitDisplay: 'Non dichiarato nel PDF',
        page: 'Pag. 1',
      },
    ],
    [],
  );
  const wastewaterControl5 = buildControl5FromLoqChecks(wastewaterLoqChecks);

  const reportWithoutText: Omit<RdpVerificationReport, 'officialReportText'> = {
    id: 'demo-scarico-2026-0148',
    createdAtIso: new Date().toISOString(),
    isDemo: true,
    rdpReference: 'RDP n. 2026/0148-A (Demo)',
    sampleDescription: 'Acque di scarico industriale — Po. 02 Scarico finale',
    samplingResponsibility: 'laboratorio',
    nonAccreditedLegendSymbol: '* (Prova non accreditata da ACCREDIA)',
    uploadedDocumentNames: [
      {name: 'RDP_2026_0148_Acque_Scarico.pdf', role: 'rdp'},
      {name: 'Verbale_Campionamento_2026_0148.pdf', role: 'verbale_campionamento'},
    ],
    scopeMetadata: EUROLAB_SCOPE_METADATA,
    controls: [
      {
        controlNumber: 1,
        title: 'Refusi ed errori di battitura',
        outcome: 'ANOMALIA',
        summary: 'Rilevati 2 refusi formali nelle unità di misura e nelle note di pagina 2.',
        findings: [
          {
            id: 'c1-1',
            location: 'Pag. 1 — Parametro "Azoto ammoniacale"',
            description: 'Unità di misura riportata con refuso tipografico non standard.',
            expected: 'mg/L (o mg NH4/L)',
            found: 'mg/lL',
            severity: 'MEDIA',
          },
          {
            id: 'c1-2',
            location: 'Pag. 2 — Intestazione cliente',
            description: 'Denominazione comune del punto di prelievo troncata in intestazione.',
            expected: 'Selargius (CA)',
            found: 'Selargui (CA)',
            severity: 'INFORMATIVA',
          },
        ],
      },
      {
        controlNumber: 2,
        title: 'Marcatura metodi accreditati (cross-check con scope Accredia)',
        outcome: 'ANOMALIA',
        summary:
          'Rilevata 1 ANOMALIA GRAVE (sovra-dichiarazione), 1 sotto-dichiarazione e 1 parametro non verificabile.',
        findings: [
          {
            id: 'c2-1',
            location: 'Pag. 1 — Parametro "COD" (Acque di scarico)',
            description:
              'Sovra-dichiarazione di accreditamento: il metodo ISO 15705:2002 per COD non compare nello scope Accredia Rev. 20, ma il risultato è riportato privo del simbolo "*" di non accreditamento.',
            expected: 'Marcatura "*" (prova non accreditata) conforme a legenda RDP',
            found: 'Nessuna marcatura (risultato presentato come accreditato)',
            severity: 'GRAVE',
          },
          {
            id: 'c2-2',
            location: 'Pag. 1 — Parametro "Azoto ammoniacale" (Acque di scarico)',
            description:
              'Sotto-dichiarazione: il metodo UNI ISO 23695:2023 su Acque di scarico è regolarmente accreditato (pag. 1 scope Rev. 20), ma nell\'RDP reca il simbolo "*".',
            expected: 'Nessuna marcatura di non accreditamento',
            found: 'Marcato con "*"',
            severity: 'MEDIA',
          },
          {
            id: 'c2-3',
            location: 'Pag. 1 — Parametro "Rame totale" (Acque di scarico)',
            description:
              'Non verificabile: per Rame su Acque di scarico lo scope prevede sia UNI EN ISO 11885:2009 sia la combinazione UNI EN ISO 15587-2:2002, UNI EN ISO 11885:2009; l\'RDP indica "Rame totale" citando la sola UNI EN ISO 11885:2009 senza chiarire la fase di mineralizzazione.',
            expected:
              'Citazione coerente della combinazione UNI EN ISO 15587-2:2002, UNI EN ISO 11885:2009 per metallo totale',
            found: 'UNI EN ISO 11885:2009 (norma singola)',
            severity: 'INFORMATIVA',
          },
        ],
      },
      {
        controlNumber: 3,
        title: 'Coerenza date',
        outcome: dateEval.outcome,
        summary:
          'La data di emissione dell\'RDP (15/02/2026) è antecedente alla data di fine analisi del parametro Cromo totale (16/02/2026).',
        findings: dateEval.anomalies.map((a, idx) => ({
          id: `c3-${idx + 1}`,
          ...a,
        })),
      },
      {
        controlNumber: 4,
        title: 'Valori analitici',
        outcome: 'ANOMALIA',
        summary:
          'Rilevato un valore superiore al limite di legge dichiarato non contrassegnato secondo la convenzione del documento.',
        findings: [
          {
            id: 'c4-1',
            location: 'Pag. 1 — Parametro "COD"',
            description:
              'Il valore analitico (184 mg/L) supera il limite di legge esplicitato nell\'RDP (160 mg/L, Tab. 3 All. 5 D.Lgs 152/06) ma non è evidenziato in grassetto/sottolineato come previsto dalla nota a piè di pagina.',
            expected: 'Evidenziazione fuori limite secondo convenzione RDP (grassetto + "(FL)")',
            found: '184 mg/L senza segnalazione fuori limite',
            severity: 'MEDIA',
          },
        ],
      },
      {
        controlNumber: 5,
        title: 'Regola LDQ / LOQ (LDQ <= limite di legge / 10 — tutti i parametri)',
        outcome: wastewaterControl5.outcome,
        summary: wastewaterControl5.summary,
        findings: wastewaterControl5.findings,
      },
      {
        controlNumber: 6,
        title: 'Presenza piano e verbale di campionamento',
        outcome: 'ANOMALIA',
        summary:
          'Campionamento dichiarato a cura del laboratorio: presente il Verbale di campionamento, ma manca il Piano di campionamento nel set documentale.',
        findings: [
          {
            id: 'c6-1',
            location: 'Set documentale allegato',
            description:
              'L\'RDP dichiara campionamento a cura del laboratorio, ma il Piano di campionamento non è presente tra i PDF caricati.',
            expected: 'Presenza congiunta di Piano di campionamento e Verbale di campionamento',
            found: 'Presente solo Verbale_Campionamento_2026_0148.pdf',
            severity: 'MEDIA',
          },
        ],
      },
      {
        controlNumber: 7,
        title: 'Firma del campionatore nel verbale',
        outcome: 'ANOMALIA',
        summary:
          'Il campo "Firma del tecnico campionatore" nel testo estratto del verbale risulta vuoto.',
        findings: [
          {
            id: 'c7-1',
            location: 'Verbale_Campionamento_2026_0148.pdf — Sezione finale firme',
            description:
              'Presente il nominativo del campionatore ("M. Serra") nell\'intestazione, ma lo spazio dedicato alla firma in calce risulta non compilato nel testo estratto.',
            expected: 'Nominativo e indicazione di firma compilati in calce',
            found: 'Campo "Firma campionatore:" vuoto',
            severity: 'MEDIA',
          },
        ],
        technicalLimitNote: SIGNATURE_TECHNICAL_LIMIT,
      },
    ],
    accreditationMatrix: [
      {
        parameter: 'pH',
        rdpMatrix: 'Acque di scarico',
        rdpMethod: 'APAT CNR IRSA 2060 Man 29 2003',
        markedAsNonAccredited: false,
        markerDetected: 'Nessuno',
        matchedScopeMatrix: 'Acque di scarico',
        matchedScopeMethod: 'APAT CNR IRSA 2060 Man 29 2003',
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: phCheck.outcome,
        severity: phCheck.severity,
        note: phCheck.note,
        page: 'Pag. 1',
      },
      {
        parameter: 'Cromo totale',
        rdpMatrix: 'Acque di scarico',
        rdpMethod: 'UNI EN ISO 15587-2:2002, UNI EN ISO 11885:2009',
        markedAsNonAccredited: false,
        markerDetected: 'Nessuno',
        matchedScopeMatrix: 'Acque di scarico',
        matchedScopeMethod: 'UNI EN ISO 15587-2:2002, UNI EN ISO 11885:2009',
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: cromoCheck.outcome,
        severity: cromoCheck.severity,
        note: cromoCheck.note,
        page: 'Pag. 1',
      },
      {
        parameter: 'COD',
        rdpMatrix: 'Acque di scarico',
        rdpMethod: 'ISO 15705:2002',
        markedAsNonAccredited: false,
        markerDetected: 'Nessuno',
        matchedScopeMatrix: null,
        matchedScopeMethod: null,
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: codOverDeclared.outcome,
        severity: codOverDeclared.severity,
        note: codOverDeclared.note,
        page: 'Pag. 1',
      },
      {
        parameter: 'Azoto ammoniacale',
        rdpMatrix: 'Acque di scarico',
        rdpMethod: 'UNI ISO 23695:2023',
        markedAsNonAccredited: true,
        markerDetected: '*',
        matchedScopeMatrix: 'Acque di scarico',
        matchedScopeMethod: 'UNI ISO 23695:2023',
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: nh4UnderDeclared.outcome,
        severity: nh4UnderDeclared.severity,
        note: nh4UnderDeclared.note,
        page: 'Pag. 1',
      },
      {
        parameter: 'Rame totale',
        rdpMatrix: 'Acque di scarico',
        rdpMethod: 'UNI EN ISO 11885:2009',
        markedAsNonAccredited: false,
        markerDetected: 'Nessuno',
        matchedScopeMatrix: 'Acque di scarico',
        matchedScopeMethod: 'UNI EN ISO 15587-2:2002, UNI EN ISO 11885:2009',
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: rameAmbiguous.outcome,
        severity: rameAmbiguous.severity,
        note: rameAmbiguous.note,
        page: 'Pag. 1',
      },
    ],
    dateTimeline: [
      {
        label: 'Prelievo campione',
        dateIso: '2026-02-10',
        displayValue: '10/02/2026 09:30',
        source: 'Verbale di campionamento',
        status: 'ok',
      },
      {
        label: 'Ingresso campione in laboratorio',
        dateIso: '2026-02-10',
        displayValue: '10/02/2026 14:15',
        source: 'Intestazione RDP',
        status: 'ok',
      },
      {
        label: 'Inizio analisi (prima prova)',
        dateIso: '2026-02-10',
        displayValue: '10/02/2026',
        source: 'Parametro pH',
        status: 'ok',
      },
      {
        label: 'Fine analisi (ultima prova)',
        dateIso: '2026-02-16',
        displayValue: '16/02/2026',
        source: 'Parametro Cromo totale',
        status: 'anomalia',
        note: 'Posteriore alla data di emissione dell\'RDP.',
      },
      {
        label: 'Data emissione RDP',
        dateIso: '2026-02-15',
        displayValue: '15/02/2026',
        source: 'Intestazione RDP',
        status: 'anomalia',
        note: 'Deve essere >= 16/02/2026.',
      },
    ],
    loqChecks: wastewaterLoqChecks,
    disclaimer: OFFICIAL_DISCLAIMER,
  };

  return {
    ...reportWithoutText,
    officialReportText: formatOfficialReportText(reportWithoutText),
  };
}

export function buildDemoEmissionsCompliantReport(): RdpVerificationReport {
  const emissionsLoqChecks = reconcileLoqChecksForAllParameters(
    [
      {
        parameter: 'Cloruri gassosi (espressi come HCl)',
        valueDisplay: '2,4',
        unit: 'mg/Nm3',
        loqValue: 0.5,
        loqDisplay: '0,5 mg/Nm3',
        legalLimitValue: 30,
        legalLimitDisplay: '30 mg/Nm3',
        page: 'Pag. 1',
      },
      {
        parameter: 'Polveri basse concentrazioni',
        valueDisplay: '1,8',
        unit: 'mg/Nm3',
        loqValue: 0.3,
        loqDisplay: '0,3 mg/Nm3',
        legalLimitValue: 10,
        legalLimitDisplay: '10 mg/Nm3',
        page: 'Pag. 1',
      },
      {
        parameter: 'Diossido di azoto (NO2)',
        valueDisplay: '42',
        unit: 'mg/Nm3',
        loqValue: 5.0,
        loqDisplay: '5,0 mg/Nm3',
        legalLimitValue: 200,
        legalLimitDisplay: '200 mg/Nm3',
        page: 'Pag. 1',
      },
      {
        parameter: 'Formaldeide',
        valueDisplay: '< 0,5',
        unit: 'mg/Nm3',
        loqValue: null,
        loqDisplay: '',
        legalLimitValue: 20,
        legalLimitDisplay: '20 mg/Nm3',
        page: 'Pag. 2',
      },
    ],
    [],
  );
  const emissionsControl5 = buildControl5FromLoqChecks(emissionsLoqChecks);

  const reportWithoutText: Omit<RdpVerificationReport, 'officialReportText'> = {
    id: 'demo-emissioni-2026-0211',
    createdAtIso: new Date().toISOString(),
    isDemo: true,
    rdpReference: 'RDP n. 2026/0211-E (Demo)',
    sampleDescription: 'Emissioni da sorgente fissa — Camino E1 Forno fusorio',
    samplingResponsibility: 'cliente',
    nonAccreditedLegendSymbol: '* (Prova non accreditata da ACCREDIA)',
    uploadedDocumentNames: [
      {name: 'RDP_2026_0211_Emissioni_E1.pdf', role: 'rdp'},
    ],
    scopeMetadata: EUROLAB_SCOPE_METADATA,
    controls: [
      {
        controlNumber: 1,
        title: 'Refusi ed errori di battitura',
        outcome: 'CONFORME',
        summary: 'Nessun refuso o incoerenza formale rilevata.',
        findings: [],
      },
      {
        controlNumber: 2,
        title: 'Marcatura metodi accreditati (cross-check con scope Accredia)',
        outcome: 'CONFORME',
        summary:
          'Tutte le 4 prove verificate (incluse norme combinate e prova non accreditata marcata con "*") risultano coerenti con lo scope Rev. 20.',
        findings: [],
      },
      {
        controlNumber: 3,
        title: 'Coerenza date',
        outcome: 'CONFORME',
        summary: 'Sequenza ingresso -> inizio analisi -> fine analisi -> emissione coerente.',
        findings: [],
      },
      {
        controlNumber: 4,
        title: 'Valori analitici',
        outcome: 'CONFORME',
        summary: 'Tutti i parametri riportano unità coerenti e valori plausibili entro i limiti indicati.',
        findings: [],
      },
      {
        controlNumber: 5,
        title: 'Regola LDQ / LOQ (LDQ <= limite di legge / 10 — tutti i parametri)',
        outcome: emissionsControl5.outcome,
        summary: emissionsControl5.summary,
        findings: emissionsControl5.findings,
      },
      {
        controlNumber: 6,
        title: 'Presenza piano e verbale di campionamento',
        outcome: 'CONFORME',
        summary:
          'Campionamento dichiarato a cura del cliente: l\'assenza di piano e verbale non costituisce anomalia.',
        findings: [],
      },
      {
        controlNumber: 7,
        title: 'Firma del campionatore nel verbale',
        outcome: 'NON VERIFICABILE',
        summary:
          'Verbale di campionamento non presente (campionamento a cura del cliente).',
        findings: [],
        technicalLimitNote: SIGNATURE_TECHNICAL_LIMIT,
      },
    ],
    accreditationMatrix: [
      {
        parameter: 'Cloruri gassosi (espressi come HCl)',
        rdpMatrix: 'Emissioni da sorgente fissa',
        rdpMethod: 'UNI EN 1911:2010 + UNI EN ISO 10304-1:2009',
        markedAsNonAccredited: false,
        markerDetected: 'Nessuno',
        matchedScopeMatrix: 'Emissioni da sorgente fissa',
        matchedScopeMethod: 'UNI EN 1911:2010 + UNI EN ISO 10304-1:2009',
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: 'CONFORME',
        severity: null,
        note: 'Combinazione di norme conforme allo scope Categoria 0 (pag. 1).',
        page: 'Pag. 1',
      },
      {
        parameter: 'Polveri basse concentrazioni',
        rdpMatrix: 'Emissioni da sorgente fissa',
        rdpMethod: 'UNI EN 13284-1:2017',
        markedAsNonAccredited: false,
        markerDetected: 'Nessuno',
        matchedScopeMatrix: 'Emissioni da sorgente fissa',
        matchedScopeMethod: 'UNI EN 13284-1:2017',
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: 'CONFORME',
        severity: null,
        note: 'Prova accreditata nello scope Categoria 0 (pag. 1).',
        page: 'Pag. 1',
      },
      {
        parameter: 'Diossido di azoto (NO2)',
        rdpMatrix: 'Emissioni da sorgente fissa',
        rdpMethod: 'UNI EN 14792:2017',
        markedAsNonAccredited: false,
        markerDetected: 'Nessuno',
        matchedScopeMatrix: 'Emissioni da sorgente fissa',
        matchedScopeMethod: 'UNI EN 14792:2017',
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: 'CONFORME',
        severity: null,
        note: 'Prova accreditata nello scope Categoria III (pag. 3).',
        page: 'Pag. 1',
      },
      {
        parameter: 'Formaldeide',
        rdpMatrix: 'Emissioni da sorgente fissa',
        rdpMethod: 'EPA TO-11A 1999',
        markedAsNonAccredited: true,
        markerDetected: '*',
        matchedScopeMatrix: null,
        matchedScopeMethod: null,
        assimilableNoteUsed: false,
        scopeSuspended: false,
        outcome: 'CONFORME',
        severity: null,
        note: 'Prova assente dallo scope attivo e correttamente marcata con "*".',
        page: 'Pag. 2',
      },
    ],
    dateTimeline: [
      {
        label: 'Ingresso campione in laboratorio',
        dateIso: '2026-02-18',
        displayValue: '18/02/2026',
        source: 'Intestazione RDP',
        status: 'ok',
      },
      {
        label: 'Inizio analisi',
        dateIso: '2026-02-19',
        displayValue: '19/02/2026',
        source: 'Sezione prove',
        status: 'ok',
      },
      {
        label: 'Fine analisi',
        dateIso: '2026-02-21',
        displayValue: '21/02/2026',
        source: 'Sezione prove',
        status: 'ok',
      },
      {
        label: 'Data emissione RDP',
        dateIso: '2026-02-23',
        displayValue: '23/02/2026',
        source: 'Intestazione RDP',
        status: 'ok',
      },
    ],
    loqChecks: emissionsLoqChecks,
    disclaimer: OFFICIAL_DISCLAIMER,
  };

  return {
    ...reportWithoutText,
    officialReportText: formatOfficialReportText(reportWithoutText),
  };
}
