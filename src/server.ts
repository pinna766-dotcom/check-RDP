import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import {GoogleGenAI, Type} from '@google/genai';
import express from 'express';
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  EUROLAB_SCOPE_METADATA,
} from './app/core/accredia-eurolab-data';
import {
  ClientValidationError,
  executeWithGeminiResilience,
  formatGeminiApiError,
} from './app/core/gemini-resilience';
import {
  MAX_DOCUMENTS_PER_REQUEST,
  MAX_PDF_SIZE_BYTES,
  OFFICIAL_DISCLAIMER,
  SIGNATURE_TECHNICAL_LIMIT,
  buildControl5FromLoqChecks,
  formatOfficialReportText,
  getDocumentRoleLabel,
  reconcileLoqChecksForAllParameters,
} from './app/core/rdp-rules';
import {
  AccrediaScopeMetadata,
  AccreditationCheckRow,
  ControlFinding,
  ControlOutcome,
  ControlSectionResult,
  DateTimelineEntry,
  DocumentRole,
  LoqCheckRow,
  RdpVerificationReport,
  SamplingResponsibility,
  VerifyRdpRequestPayload,
} from './app/core/rdp-types';

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
const angularApp = new AngularNodeAppEngine();

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'Chiave GEMINI_API_KEY non configurata sul server. Configurala nel pannello Settings > Secrets.',
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function validateBase64Pdf(base64Data: string, filename: string): Buffer {
  if (typeof base64Data !== 'string' || base64Data.trim().length === 0) {
    throw new ClientValidationError(`Contenuto PDF mancante per il file "${filename}".`);
  }
  const cleanBase64 = base64Data.includes(',')
    ? base64Data.slice(base64Data.indexOf(',') + 1)
    : base64Data;
  const buf = Buffer.from(cleanBase64, 'base64');
  if (buf.length === 0) {
    throw new ClientValidationError(`Il file "${filename}" risulta vuoto.`);
  }
  if (buf.length > MAX_PDF_SIZE_BYTES) {
    throw new ClientValidationError(
      `Il file "${filename}" supera il limite massimo di 15 MB.`,
    );
  }
  // Verify PDF magic header (%PDF-)
  const header = buf.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    throw new ClientValidationError(
      `Il file "${filename}" non è un documento PDF valido (intestazione %PDF- assente).`,
    );
  }
  return buf;
}

function loadDefaultBundledScopePdf(): string {
  const candidates = [
    resolve(process.cwd(), 'public/assets/aistudio/prove_accredia_eurolab_28b9a566.pdf'),
    join(browserDistFolder, 'assets/aistudio/prove_accredia_eurolab_28b9a566.pdf'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return readFileSync(candidate).toString('base64');
    }
  }
  throw new Error(
    'Impossibile trovare lo scope Accredia predefinito sul server. Caricare manualmente il PDF dello scope.',
  );
}

const ISO_17025_SYSTEM_INSTRUCTION = `Agisci come un tecnico di controllo qualità senior di un laboratorio ambientale accreditato UNI CEI EN ISO/IEC 17025:2018, specializzato nella revisione formale e documentale di Rapporti di Prova (RDP) prima dell'emissione al cliente.
Il tuo compito è un controllo DOCUMENTALE e FORMALE, non una validazione tecnico-analitica dei risultati.

REGOLA CRITICA SULLA FONTE DI VERITÀ:
Usa ESCLUSIVAMENTE l'Elenco Prove Accreditate Accredia allegato in QUESTA richiesta. Non usare mai conoscenza pregressa su cosa sia o non sia accreditato per questo o altri laboratori. Estrai sempre con esattezza: numero di certificato, numero di revisione e data dello scope Accredia utilizzato.

ESEGUI TUTTI E 7 I CONTROLLI CON ESITO "CONFORME", "ANOMALIA" o "NON VERIFICABILE":
1. Refusi ed errori di battitura: intestazioni, nomi parametri, unità di misura, note, dati anagrafici, incongruenze di formattazione.
2. Marcatura metodi accreditati (cross-check con scope Accredia):
   - Per ogni risultato dell'RDP: parametro, matrice dichiarata, metodo citato, presenza/assenza marcatura di non accreditamento secondo la legenda dell'RDP.
   - Confronta con la STESSA matrice nello scope Accredia (interpretazione semantica cauta, es. "Acqua potabile" ≈ "Acque destinate al consumo umano").
   - Se lo scope richiede una COMBINAZIONE di norme (es. "+" o virgola), verifica che l'RDP riporti l'intera combinazione.
   - Il simbolo (1) nello scope indica matrice assimilabile: NON è anomalia.
   - Presente nello scope (non sospeso) senza marcatura non-accr -> CONFORME.
   - Presente nello scope (non sospeso) CON marcatura non-accr -> ANOMALIA (severity: MEDIA, sotto-dichiarazione).
   - Assente dallo scope (o con sospensione (*) attiva nello scope) e SENZA marcatura non-accr -> ANOMALIA (severity: GRAVE, sovra-dichiarazione).
   - Assente dallo scope CON marcatura non-accr -> CONFORME.
   - Match matrice/metodo ambiguo o troncato -> NON VERIFICABILE (non forzare match approssimativi).
3. Coerenza date:
   - Data ingresso campione <= data inizio analisi per ciascun parametro.
   - Data emissione RDP >= data fine analisi più recente.
   - Se presente verbale: data/ora prelievo <= data ingresso campione con intervallo di trasporto plausibile.
4. Valori analitici:
   - Ogni valore deve avere unità di misura associata ed essere numericamente plausibile (es. no valori negativi privi di senso fisico/chimico).
   - Valori fuori limite: SOLO se nel PDF è esplicitamente riportato un limite di legge, verifica che i superamenti siano marcati secondo la convenzione dichiarata nel documento.
5. Regola LDQ / LOQ (APPLICATA E VERIFICATA PER TUTTI I PARAMETRI DELL'RDP):
   - Estrai OGNI SINGOLO parametro analitico presente nell'RDP dentro lo array loqChecks (nessun parametro escluso).
   - Riconosci tutte le diciture usate nei rapporti di prova per il limite di quantificazione: LDQ, LdQ, LOQ, L.Q., Limite di Quantificazione, oppure risultati riportati come "< X" (es. "< 0,05 mg/L" implica LDQ = 0,05).
   - Per OGNI parametro in cui il limite di legge è esplicitamente riportato nel PDF (colonna limite, intestazione o nota esplicita nel PDF), verifica LDQ <= (limite di legge / 10). Se violata -> ANOMALIA indicando parametro, LDQ dichiarato, limite dichiarato e rapporto percentuale.
   - Se per un parametro il limite di legge o l'LDQ NON è esplicitamente presente nel PDF -> includi comunque il parametro in loqChecks con legalLimitValue: null (o loqValue: null) e classificalo come NON VERIFICABILE. Non recuperare mai limiti di legge da fonti esterne.
6. Presenza piano e verbale di campionamento:
   - Se campionamento a cura del cliente -> assenza di piano/verbale NON è anomalia (CONFORME).
   - Se campionamento a cura del laboratorio -> verifica presenza di entrambi nel set PDF; se uno o entrambi mancano -> ANOMALIA.
7. Firma del campionatore nel verbale:
   - Verifica se nel testo del verbale risultano compilati nominativo e indicazione di firma nella sezione dedicata. Specifica sempre che il controllo testuale non verifica l'autenticità grafica o la validità legale della firma.

Rispondi ESCLUSIVAMENTE con JSON valido conforme allo schema richiesto, in lingua italiana precisa e professionale.`;

const VERIFY_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    rdpReference: {type: Type.STRING},
    sampleDescription: {type: Type.STRING},
    samplingResponsibility: {
      type: Type.STRING,
      description: 'Uno tra: laboratorio, cliente, non_dichiarato',
    },
    nonAccreditedLegendSymbol: {type: Type.STRING},
    scopeMetadata: {
      type: Type.OBJECT,
      properties: {
        laboratoryName: {type: Type.STRING},
        address: {type: Type.STRING},
        site: {type: Type.STRING},
        standard: {type: Type.STRING},
        certificateNumber: {type: Type.STRING},
        revision: {type: Type.STRING},
        date: {type: Type.STRING},
        totalPages: {type: Type.INTEGER},
      },
      required: ['laboratoryName', 'certificateNumber', 'revision', 'date'],
    },
    controls: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          controlNumber: {type: Type.INTEGER},
          title: {type: Type.STRING},
          outcome: {
            type: Type.STRING,
            description: 'Uno tra: CONFORME, ANOMALIA, NON VERIFICABILE',
          },
          summary: {type: Type.STRING},
          findings: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                location: {type: Type.STRING},
                description: {type: Type.STRING},
                expected: {type: Type.STRING},
                found: {type: Type.STRING},
                severity: {
                  type: Type.STRING,
                  description: 'Uno tra: GRAVE, MEDIA, INFORMATIVA',
                },
              },
              required: ['location', 'description', 'expected', 'found', 'severity'],
            },
          },
        },
        required: ['controlNumber', 'title', 'outcome', 'summary', 'findings'],
      },
    },
    accreditationMatrix: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          parameter: {type: Type.STRING},
          rdpMatrix: {type: Type.STRING},
          rdpMethod: {type: Type.STRING},
          markedAsNonAccredited: {type: Type.BOOLEAN},
          markerDetected: {type: Type.STRING},
          matchedScopeMatrix: {type: Type.STRING, nullable: true},
          matchedScopeMethod: {type: Type.STRING, nullable: true},
          assimilableNoteUsed: {type: Type.BOOLEAN},
          scopeSuspended: {type: Type.BOOLEAN},
          outcome: {type: Type.STRING},
          severity: {type: Type.STRING, nullable: true},
          note: {type: Type.STRING},
          page: {type: Type.STRING},
        },
        required: [
          'parameter',
          'rdpMatrix',
          'rdpMethod',
          'markedAsNonAccredited',
          'markerDetected',
          'outcome',
          'note',
          'page',
        ],
      },
    },
    dateTimeline: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: {type: Type.STRING},
          dateIso: {type: Type.STRING, nullable: true},
          displayValue: {type: Type.STRING},
          source: {type: Type.STRING},
          status: {type: Type.STRING},
          note: {type: Type.STRING, nullable: true},
        },
        required: ['label', 'displayValue', 'source', 'status'],
      },
    },
    loqChecks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          parameter: {type: Type.STRING},
          valueDisplay: {type: Type.STRING},
          unit: {type: Type.STRING},
          loqValue: {type: Type.NUMBER, nullable: true},
          loqDisplay: {type: Type.STRING},
          legalLimitValue: {type: Type.NUMBER, nullable: true},
          legalLimitDisplay: {type: Type.STRING},
          page: {type: Type.STRING},
        },
        required: [
          'parameter',
          'valueDisplay',
          'unit',
          'loqDisplay',
          'legalLimitDisplay',
          'page',
        ],
      },
    },
  },
  required: [
    'rdpReference',
    'sampleDescription',
    'samplingResponsibility',
    'nonAccreditedLegendSymbol',
    'scopeMetadata',
    'controls',
    'accreditationMatrix',
    'dateTimeline',
    'loqChecks',
  ],
};

function normalizeOutcome(raw: string | undefined): ControlOutcome {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper.includes('NON VERIFICABILE')) return 'NON VERIFICABILE';
  if (upper.includes('ANOMALIA')) return 'ANOMALIA';
  return 'CONFORME';
}

function normalizeSeverity(raw: string | null | undefined): 'GRAVE' | 'MEDIA' | 'INFORMATIVA' {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'GRAVE') return 'GRAVE';
  if (upper === 'INFORMATIVA') return 'INFORMATIVA';
  return 'MEDIA';
}

function normalizeResponsibility(raw: string | undefined): SamplingResponsibility {
  const lower = (raw ?? '').trim().toLowerCase();
  if (lower.includes('laboratorio')) return 'laboratorio';
  if (lower.includes('cliente')) return 'cliente';
  return 'non_dichiarato';
}

app.use('/api', express.json({limit: '45mb'}));

app.post('/api/verify-rdp', async (req, res) => {
  try {
    const payload = req.body as VerifyRdpRequestPayload;
    if (!payload || !Array.isArray(payload.documents) || payload.documents.length === 0) {
      res.status(400).json({
        error: 'Caricare almeno un file PDF contenente il Rapporto di Prova (RDP).',
      });
      return;
    }

    if (payload.documents.length > MAX_DOCUMENTS_PER_REQUEST) {
      res.status(400).json({
        error: `Numero massimo di documenti superato (max ${MAX_DOCUMENTS_PER_REQUEST}).`,
      });
      return;
    }

    const validatedDocs: {name: string; role: DocumentRole; base64Data: string}[] = [];
    for (const doc of payload.documents) {
      const safeName = String(doc.name || 'documento.pdf').slice(0, 180);
      const validRoles: DocumentRole[] = [
        'rdp',
        'piano_campionamento',
        'verbale_campionamento',
        'legenda_allegato',
      ];
      const role: DocumentRole = validRoles.includes(doc.role) ? doc.role : 'rdp';
      const buf = validateBase64Pdf(doc.base64Data, safeName);
      validatedDocs.push({
        name: safeName,
        role,
        base64Data: buf.toString('base64'),
      });
    }

    let scopeBase64: string;
    let scopeFilename: string;
    let isDefaultBundled = true;

    if (payload.useDefaultScope) {
      scopeBase64 = loadDefaultBundledScopePdf();
      scopeFilename = EUROLAB_SCOPE_METADATA.sourceFilename;
      isDefaultBundled = true;
    } else if (payload.customScopePdf) {
      scopeFilename = String(payload.customScopePdf.name || 'scope_accredia.pdf').slice(0, 180);
      const scopeBuf = validateBase64Pdf(payload.customScopePdf.base64Data, scopeFilename);
      scopeBase64 = scopeBuf.toString('base64');
      isDefaultBundled = false;
    } else {
      res.status(400).json({
        error: 'Nessuno scope Accredia selezionato o allegato.',
      });
      return;
    }

    const ai = getGeminiClient();

    const parts: (
      | {text: string}
      | {inlineData: {mimeType: string; data: string}}
    )[] = [
      {
        text: `DOCUMENTO FONTE DI VERITÀ — ELENCO PROVE ACCREDITATE ACCREDIA (${scopeFilename}):`,
      },
      {
        inlineData: {
          mimeType: 'application/pdf',
          data: scopeBase64,
        },
      },
    ];

    for (const doc of validatedDocs) {
      parts.push({
        text: `DOCUMENTO PRATICA DA VERIFICARE — Ruolo dichiarato: ${getDocumentRoleLabel(doc.role)} | File: ${doc.name}`,
      });
      parts.push({
        inlineData: {
          mimeType: 'application/pdf',
          data: doc.base64Data,
        },
      });
    }

    const overrideNotes: string[] = [];
    if (payload.nonAccreditedSymbolOverride?.trim()) {
      overrideNotes.push(
        `Simbolo di non accreditamento indicato dall'operatore: "${payload.nonAccreditedSymbolOverride.trim()}" (verifica comunque la legenda nell'RDP).`,
      );
    }
    if (
      payload.samplingResponsibilityOverride &&
      payload.samplingResponsibilityOverride !== 'auto'
    ) {
      overrideNotes.push(
        `Responsabilità campionamento indicata dall'operatore: "${payload.samplingResponsibilityOverride}".`,
      );
    }

    parts.push({
      text: `Esegui tutti e 7 i controlli documentali ISO/IEC 17025:2018 sui documenti della pratica utilizzando ESCLUSIVAMENTE lo scope Accredia allegato sopra.
${overrideNotes.join('\n')}
Restituisci tutti i 7 controlli numerati da 1 a 7 in ordine, la matrice completa di cross-check del Controllo 2 (accreditationMatrix), la sequenza delle date (dateTimeline) e l'elenco COMPLETO delle verifiche LDQ/LOQ (loqChecks) includendo TUTTI i parametri analitici presenti nel Rapporto di Prova (nessuno escluso, estraendo LDQ/LdQ/LOQ anche da valori espressi come "< X", con loqValue e legalLimitValue come numeri puliti oppure null se assenti nel PDF).`,
    });

    const {result: response} = await executeWithGeminiResilience(
      (model) =>
        ai.models.generateContent({
          model,
          contents: {parts},
          config: {
            systemInstruction: ISO_17025_SYSTEM_INSTRUCTION,
            responseMimeType: 'application/json',
            responseSchema: VERIFY_RESPONSE_SCHEMA,
          },
        }),
      {
        onRetry: ({model, attempt, nextModel, delayMs}) => {
          console.warn(
            `[verify-rdp] Transient Gemini error on ${model} (attempt ${attempt}). Retrying with ${nextModel} in ${delayMs}ms...`,
          );
        },
      },
    );

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      throw new Error('Il servizio di analisi ha restituito una risposta vuota.');
    }

    const parsed = JSON.parse(rawText) as {
      rdpReference?: string;
      sampleDescription?: string;
      samplingResponsibility?: string;
      nonAccreditedLegendSymbol?: string;
      scopeMetadata?: Partial<AccrediaScopeMetadata>;
      controls?: {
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
      }[];
      accreditationMatrix?: AccreditationCheckRow[];
      dateTimeline?: DateTimelineEntry[];
      loqChecks?: {
        parameter: string;
        valueDisplay: string;
        unit: string;
        loqValue: number | null;
        loqDisplay: string;
        legalLimitValue: number | null;
        legalLimitDisplay: string;
        page: string;
      }[];
    };

    const scopeMetadata: AccrediaScopeMetadata = {
      laboratoryName:
        parsed.scopeMetadata?.laboratoryName ||
        (isDefaultBundled ? EUROLAB_SCOPE_METADATA.laboratoryName : 'Non rilevato'),
      address:
        parsed.scopeMetadata?.address ||
        (isDefaultBundled ? EUROLAB_SCOPE_METADATA.address : ''),
      site:
        parsed.scopeMetadata?.site ||
        (isDefaultBundled ? EUROLAB_SCOPE_METADATA.site : ''),
      standard:
        parsed.scopeMetadata?.standard || 'UNI CEI EN ISO/IEC 17025:2018',
      certificateNumber:
        parsed.scopeMetadata?.certificateNumber ||
        (isDefaultBundled ? EUROLAB_SCOPE_METADATA.certificateNumber : 'Non rilevato'),
      revision:
        parsed.scopeMetadata?.revision ||
        (isDefaultBundled ? EUROLAB_SCOPE_METADATA.revision : 'Non rilevata'),
      date:
        parsed.scopeMetadata?.date ||
        (isDefaultBundled ? EUROLAB_SCOPE_METADATA.date : 'Non rilevata'),
      totalPages:
        parsed.scopeMetadata?.totalPages ||
        (isDefaultBundled ? EUROLAB_SCOPE_METADATA.totalPages : 1),
      sourceFilename: scopeFilename,
      isDefaultBundled,
    };

    const accreditationMatrix: AccreditationCheckRow[] = (
      parsed.accreditationMatrix ?? []
    ).map((row) => ({
      parameter: row.parameter || '—',
      rdpMatrix: row.rdpMatrix || '—',
      rdpMethod: row.rdpMethod || '—',
      markedAsNonAccredited: Boolean(row.markedAsNonAccredited),
      markerDetected: row.markerDetected || (row.markedAsNonAccredited ? 'Marcato' : 'Nessuno'),
      matchedScopeMatrix: row.matchedScopeMatrix ?? null,
      matchedScopeMethod: row.matchedScopeMethod ?? null,
      assimilableNoteUsed: Boolean(row.assimilableNoteUsed),
      scopeSuspended: Boolean(row.scopeSuspended),
      outcome: normalizeOutcome(row.outcome),
      severity: row.severity ? normalizeSeverity(row.severity) : null,
      note: row.note || '',
      page: row.page || 'Pag. 1',
    }));

    // Deterministic LDQ/LOQ post-check across 100% of parameters in the RDP
    const verifiedLoqChecks: LoqCheckRow[] = reconcileLoqChecksForAllParameters(
      parsed.loqChecks ?? [],
      accreditationMatrix,
    );
    const control5Computed = buildControl5FromLoqChecks(verifiedLoqChecks);

    const defaultControlTitles: Record<1 | 2 | 3 | 4 | 5 | 6 | 7, string> = {
      1: 'Refusi ed errori di battitura',
      2: 'Marcatura metodi accreditati (cross-check con scope Accredia)',
      3: 'Coerenza date',
      4: 'Valori analitici',
      5: 'Regola LDQ / LOQ (LDQ <= limite di legge / 10 — tutti i parametri)',
      6: 'Presenza piano e verbale di campionamento',
      7: 'Firma del campionatore nel verbale',
    };

    const rawControlsMap = new Map(
      (parsed.controls ?? []).map((c) => [c.controlNumber, c]),
    );

    const normalizedControls: ControlSectionResult[] = ([1, 2, 3, 4, 5, 6, 7] as const).map(
      (num) => {
        const raw = rawControlsMap.get(num);
        const findings: ControlFinding[] = (raw?.findings ?? []).map((f, idx) => ({
          id: `c${num}-${idx + 1}`,
          location: f.location || 'Documento',
          description: f.description || '',
          expected: f.expected || '—',
          found: f.found || '—',
          severity: normalizeSeverity(f.severity),
        }));

        let outcome = normalizeOutcome(raw?.outcome);
        let summary = raw?.summary || (outcome === 'CONFORME' ? 'Conforme' : '');

        // Reconcile Control 5 deterministically across all extracted parameters
        if (num === 5 && verifiedLoqChecks.length > 0) {
          outcome = control5Computed.outcome;
          summary = control5Computed.summary;
          findings.splice(0, findings.length, ...control5Computed.findings);
        }

        return {
          controlNumber: num,
          title: num === 5 ? defaultControlTitles[5] : raw?.title || defaultControlTitles[num],
          outcome,
          summary,
          findings,
          ...(num === 7 ? {technicalLimitNote: SIGNATURE_TECHNICAL_LIMIT} : {}),
        };
      },
    );

    const dateTimeline: DateTimelineEntry[] = (parsed.dateTimeline ?? []).map((entry) => ({
      label: entry.label || 'Data',
      dateIso: entry.dateIso ?? null,
      displayValue: entry.displayValue || 'N/D',
      source: entry.source || 'RDP',
      status:
        entry.status === 'anomalia' || entry.status === 'non_verificabile'
          ? entry.status
          : 'ok',
      note: entry.note || undefined,
    }));

    const reportWithoutText: Omit<RdpVerificationReport, 'officialReportText'> = {
      id: `rdp-${Date.now()}`,
      createdAtIso: new Date().toISOString(),
      isDemo: false,
      rdpReference: parsed.rdpReference || validatedDocs[0].name,
      sampleDescription: parsed.sampleDescription || 'Non specificato',
      samplingResponsibility: normalizeResponsibility(parsed.samplingResponsibility),
      nonAccreditedLegendSymbol:
        parsed.nonAccreditedLegendSymbol || 'Non rilevato nella legenda',
      uploadedDocumentNames: validatedDocs.map((d) => ({
        name: d.name,
        role: d.role,
      })),
      scopeMetadata,
      controls: normalizedControls,
      accreditationMatrix,
      dateTimeline,
      loqChecks: verifiedLoqChecks,
      disclaimer: OFFICIAL_DISCLAIMER,
    };

    const fullReport: RdpVerificationReport = {
      ...reportWithoutText,
      officialReportText: formatOfficialReportText(reportWithoutText),
    };

    res.json(fullReport);
  } catch (err: unknown) {
    const formatted = formatGeminiApiError(
      err,
      'Errore imprevisto durante la verifica del Rapporto di Prova.',
    );
    console.error('[verify-rdp] Error:', formatted.code, err instanceof Error ? err.message : err);
    res.status(formatted.httpStatus).json({
      error: formatted.message,
      retryable: formatted.retryable,
      code: formatted.code,
    });
  }
});

app.post('/api/parse-scope', async (req, res) => {
  try {
    const body = req.body as {name?: string; base64Data?: string};
    const safeName = String(body?.name || 'scope_accredia.pdf').slice(0, 180);
    const buf = validateBase64Pdf(body?.base64Data || '', safeName);

    const ai = getGeminiClient();
    const {result: response} = await executeWithGeminiResilience(
      (model) =>
        ai.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: buf.toString('base64'),
                },
              },
              {
                text: 'Estrai i metadati dell\'intestazione (laboratorio, indirizzo, sede, norma, numero certificato di accreditamento, numero revisione, data revisione, pagine totali) e tutte le righe delle prove accreditate (categoria, matrici, presenza nota (1), denominazione prove/parametri, metodo di prova completo, tecnica di prova, colonna O&I, eventuale sospensione (*), numero pagina) da questo Elenco Prove Accreditate Accredia.',
              },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                metadata: {
                  type: Type.OBJECT,
                  properties: {
                    laboratoryName: {type: Type.STRING},
                    address: {type: Type.STRING},
                    site: {type: Type.STRING},
                    standard: {type: Type.STRING},
                    certificateNumber: {type: Type.STRING},
                    revision: {type: Type.STRING},
                    date: {type: Type.STRING},
                    totalPages: {type: Type.INTEGER},
                  },
                  required: ['laboratoryName', 'certificateNumber', 'revision', 'date'],
                },
                entries: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      category: {type: Type.STRING},
                      matrices: {type: Type.ARRAY, items: {type: Type.STRING}},
                      hasAssimilableMatrixNote: {type: Type.BOOLEAN},
                      parameters: {type: Type.STRING},
                      method: {type: Type.STRING},
                      isCombinedMethod: {type: Type.BOOLEAN},
                      technique: {type: Type.STRING},
                      oi: {type: Type.BOOLEAN},
                      suspended: {type: Type.BOOLEAN},
                      page: {type: Type.INTEGER},
                    },
                    required: ['category', 'matrices', 'parameters', 'method', 'technique', 'page'],
                  },
                },
              },
              required: ['metadata', 'entries'],
            },
          },
        }),
      {
        onRetry: ({model, attempt, nextModel, delayMs}) => {
          console.warn(
            `[parse-scope] Transient Gemini error on ${model} (attempt ${attempt}). Retrying with ${nextModel} in ${delayMs}ms...`,
          );
        },
      },
    );

    const rawText = (response.text ?? '').trim();
    const parsed = JSON.parse(rawText) as {
      metadata: Partial<AccrediaScopeMetadata>;
      entries: {
        category: string;
        matrices: string[];
        hasAssimilableMatrixNote?: boolean;
        parameters: string;
        method: string;
        isCombinedMethod?: boolean;
        technique: string;
        oi?: boolean;
        suspended?: boolean;
        page: number;
      }[];
    };

    res.json({
      metadata: {
        laboratoryName: parsed.metadata.laboratoryName || 'Laboratorio',
        address: parsed.metadata.address || '',
        site: parsed.metadata.site || '',
        standard: parsed.metadata.standard || 'UNI CEI EN ISO/IEC 17025:2018',
        certificateNumber: parsed.metadata.certificateNumber || 'N/D',
        revision: parsed.metadata.revision || 'N/D',
        date: parsed.metadata.date || 'N/D',
        totalPages: parsed.metadata.totalPages || 1,
        sourceFilename: safeName,
        isDefaultBundled: false,
      },
      entries: (parsed.entries ?? []).map((e, idx) => ({
        id: `custom-${idx + 1}`,
        category: e.category?.includes('III') ? 'Categoria III' : 'Categoria 0',
        matrices: e.matrices ?? [],
        hasAssimilableMatrixNote: Boolean(e.hasAssimilableMatrixNote),
        parameters: e.parameters,
        method: e.method,
        isCombinedMethod:
          Boolean(e.isCombinedMethod) ||
          e.method.includes('+') ||
          e.method.includes(','),
        technique: e.technique || '—',
        oi: Boolean(e.oi),
        suspended: Boolean(e.suspended),
        page: e.page || 1,
      })),
    });
  } catch (err: unknown) {
    const formatted = formatGeminiApiError(
      err,
      'Errore durante la lettura dello scope Accredia.',
    );
    console.error('[parse-scope] Error:', formatted.code, err instanceof Error ? err.message : err);
    res.status(formatted.httpStatus).json({
      error: formatted.message,
      retryable: formatted.retryable,
      code: formatted.code,
    });
  }
});

/**
 * Serve static files from /browser
 */
app.use(
  express.static(browserDistFolder, {
    maxAge: '1y',
    index: false,
    redirect: false,
  }),
);

/**
 * Handle all other requests by rendering the Angular application.
 */
app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) =>
      response ? writeResponseToNodeResponse(response, res) : next(),
    )
    .catch(next);
});

/**
 * Start the server if this module is the main entry point, or it is ran via PM2.
 */
if (isMainModule(import.meta.url) || process.env['pm_id']) {
  const port = process.env['PORT'] || 4000;
  app.listen(port, (error) => {
    if (error) {
      throw error;
    }

    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

export const reqHandler = createNodeRequestHandler(app);
