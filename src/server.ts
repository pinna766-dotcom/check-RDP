import {
  AngularNodeAppEngine,
  createNodeRequestHandler,
  isMainModule,
  writeResponseToNodeResponse,
} from '@angular/ssr/node';
import {GoogleGenAI, ThinkingLevel, Type} from '@google/genai';
import express from 'express';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {
  EUROLAB_SCOPE_ENTRIES,
  EUROLAB_SCOPE_METADATA,
} from './app/core/accredia-eurolab-data';
import {
  RawRdpPassResult,
  RawSamplingDocsResult,
  ValidatedAttachment,
  VerificationResultCache,
  applyParallelSamplingAnalysis,
  formatScopeAsCompactTable,
  mergeMultipleRdpPasses,
  partitionAttachmentsByRole,
  runWithConcurrency,
} from './app/core/analysis-pipeline';
import {
  ClientValidationError,
  GEMINI_PRIMARY_MODEL,
  executeWithGeminiResilience,
  formatGeminiApiError,
} from './app/core/gemini-resilience';
import {
  MAX_DOCUMENTS_PER_REQUEST,
  MAX_PDF_SIZE_BYTES,
  OFFICIAL_DISCLAIMER,
  SIGNATURE_TECHNICAL_LIMIT,
  UnifiedParameterCheckInput,
  buildControl2FromAccreditationMatrix,
  buildControl5FromLoqChecks,
  formatOfficialReportText,
  getDocumentRoleLabel,
  mergeContinuationParameters,
  reconcileAllRdpParameters,
} from './app/core/rdp-rules';
import {
  AccrediaScopeMetadata,
  ControlFinding,
  ControlOutcome,
  ControlSectionResult,
  DateTimelineEntry,
  DocumentRole,
  RdpVerificationReport,
  SamplingResponsibility,
  VerificationProgressState,
  VerificationStreamEvent,
  VerifyRdpRequestPayload,
} from './app/core/rdp-types';

const browserDistFolder = join(import.meta.dirname, '../browser');

const app = express();
const angularApp = new AngularNodeAppEngine();

// Pre-computed compact Accredia Scope text table for the bundled EUROLAB Rev. 20 scope
// Eliminates disk reads and multi-page binary PDF vision-tokenization on every verification!
const BUNDLED_EUROLAB_SCOPE_TABLE = formatScopeAsCompactTable(
  EUROLAB_SCOPE_METADATA,
  EUROLAB_SCOPE_ENTRIES,
);

const verificationCache = new VerificationResultCache(16, 15 * 60 * 1000);

type GeminiContentPart =
  | {text: string}
  | {inlineData: {mimeType: string; data: string}};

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

function buildThinkingConfig(model: string, level: ThinkingLevel) {
  // Primary gemini-4-hydrogen supports MEDIUM/LOW cleanly; fallback flash-lite runs fastest at LOW
  const effectiveLevel =
    model === GEMINI_PRIMARY_MODEL ? level : ThinkingLevel.LOW;
  return {thinkingLevel: effectiveLevel};
}

function validateBase64Pdf(base64Data: string, filename: string): Buffer {
  if (typeof base64Data !== 'string' || base64Data.trim().length === 0) {
    throw new ClientValidationError(
      `Contenuto PDF mancante per il file "${filename}".`,
    );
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
  const header = buf.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    throw new ClientValidationError(
      `Il file "${filename}" non è un documento PDF valido (intestazione %PDF- assente).`,
    );
  }
  return buf;
}

function loadDefaultBundledScopePdfFallback(): string {
  const candidates = [
    resolve(
      process.cwd(),
      'public/assets/aistudio/prove_accredia_eurolab_28b9a566.pdf',
    ),
    join(
      browserDistFolder,
      'assets/aistudio/prove_accredia_eurolab_28b9a566.pdf',
    ),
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

function computeRequestCacheKey(
  docs: ValidatedAttachment[],
  scopeKey: string,
  payload: VerifyRdpRequestPayload,
): string {
  const hash = createHash('sha256');
  hash.update('v2-parallel|');
  hash.update(scopeKey);
  hash.update('|');
  hash.update(payload.nonAccreditedSymbolOverride?.trim() ?? '');
  hash.update('|');
  hash.update(payload.samplingResponsibilityOverride ?? 'auto');
  const sortedDocs = [...docs].sort((a, b) =>
    `${a.role}:${a.name}`.localeCompare(`${b.role}:${b.name}`),
  );
  for (const d of sortedDocs) {
    hash.update(`|${d.role}:${d.name}:`);
    hash.update(createHash('sha256').update(d.base64Data).digest('hex'));
  }
  return hash.digest('hex');
}

const ISO_17025_SYSTEM_INSTRUCTION = `Agisci come un tecnico di controllo qualità senior di un laboratorio ambientale accreditato UNI CEI EN ISO/IEC 17025:2018, specializzato nella revisione formale e documentale di Rapporti di Prova (RDP) prima dell'emissione al cliente.
Il tuo compito è un controllo DOCUMENTALE e FORMALE, non una validazione tecnico-analitica dei risultati.

REGOLA CRITICA SULLA FONTE DI VERITÀ:
Usa ESCLUSIVAMENTE l'Elenco Prove Accreditate Accredia fornito in QUESTA richiesta. Non usare mai conoscenza pregressa su cosa sia o non sia accreditato per questo o altri laboratori. Estrai/conferma sempre: numero di certificato, numero di revisione e data dello scope Accredia utilizzato.

REGOLA DI COMPLETEZZA INTEGRALE SU TUTTI I PARAMETRI DELL'RDP (CRITICA):
Scansiona OGNI SINGOLA PAGINA del Rapporto di Prova (da pagina 1 fino all'ultima pagina) e OGNI tabella o sezione analitica (chimico-fisici, metalli, anioni, organici, microbiologici, campo/in situ, eluati, calcolati, subappaltati, non accreditati).
DIVIETO ASSOLUTO di campionare, riassumere, troncare o omettere parametri: OGNI SINGOLA riga di parametro presente nell'RDP DEVE comparire nell'array "parameterChecks" (includendo anche parametri conformi, non accreditati, risultati "< LDQ", parametri privi di metodo o privi di limite di legge).
Indica inoltre in "totalParametersInRdp" il conteggio esatto delle righe di parametri analitici presenti complessivamente nell'RDP.

ESEGUI I CONTROLLI CON ESITO "CONFORME", "ANOMALIA" o "NON VERIFICABILE":
1. Refusi ed errori di battitura: intestazioni, nomi parametri, unità di misura, note, dati anagrafici, incongruenze di formattazione.
2. Marcatura metodi accreditati (cross-check con scope Accredia — ESTESO A TUTTI I PARAMETRI DELL'RDP):
   - Per OGNI singolo parametro dell'RDP (in "parameterChecks"): estrai parametro, pagina, matrice dichiarata, metodo citato (o "Non indicato"), presenza/assenza marcatura di non accreditamento secondo la legenda dell'RDP.
   - Confronta con la STESSA matrice nello scope Accredia fornito (interpretazione semantica cauta, es. "Acqua potabile" ≈ "Acque destinate al consumo umano").
   - Se lo scope richiede una COMBINAZIONE di norme (es. "+" o virgola), verifica che l'RDP riporti l'intera combinazione.
   - Il simbolo (1) nello scope indica matrice assimilabile: NON è anomalia (imposta assimilableNoteUsed: true).
   - Imposta "inScope": true SOLO se parametro + stessa matrice + metodo (o combinazione completa) sono presenti nello scope fornito senza ambiguità; altrimenti false.
   - Imposta "scopeSuspended": true se la riga corrispondente nello scope riporta sospensione attiva (*).
   - Imposta "ambiguousMatch": true SOLO se il matching matrice/metodo è ambiguo o troncato (es. refuso anno norma, norma incompleta) e motiva in "ambiguityReason" senza forzare match approssimativi.
3. Coerenza date:
   - Data ingresso campione <= data inizio analisi per ciascun parametro.
   - Data emissione RDP >= data fine analisi più recente.
   - Se presente data di prelievo: prelievo <= ingresso campione.
4. Valori analitici:
   - Ogni valore deve avere unità di misura associata ed essere numericamente plausibile (es. no valori negativi privi di senso fisico/chimico).
   - Valori fuori limite: SOLO se nel PDF è esplicitamente riportato un limite di legge, verifica che i superamenti siano marcati secondo la convenzione dichiarata nel documento.
5. Regola LDQ / LOQ e risultati "inferiore a" (ESTESA E VERIFICATA SU TUTTI I PARAMETRI DELL'RDP):
   - Per OGNI singolo parametro in "parameterChecks" (nessun parametro escluso): estrai valore ("valueDisplay"), unità ("unit"), LDQ/LOQ ("loqValue" numerico o null, "loqDisplay") e limite di legge esplicitato nel PDF ("legalLimitValue" numerico o null, "legalLimitDisplay").
   - REGOLA CRITICA PER RISULTATI "INFERIORE A": qualora il risultato non sia un valore preciso ma riporti un "inferiore a" con simbolo o dicitura (es. "< 0,05", "≤ 0,02", "<= 0,1", "‹ 0,05", "inferiore a 0,05", "< LDQ (0,05)"), PRESERVA SEMPRE esattamente il simbolo e il numero in "valueDisplay" (es. "< 0,05"): quel valore inferiore verrà verificato contro la regola dei 10 volte inferiore al limite di legge (valore_inferiore <= Limite / 10) qualora il limite di legge sia presente nel PDF.
   - Riconosci tutte le diciture usate per il limite di quantificazione: LDQ, LdQ, LOQ, L.Q., L.d.Q., Limite di Quantificazione.
   - NON recuperare né inventare mai limiti di legge esterni: se il limite di legge non è esplicitamente riportato nel PDF per quel parametro, imposta legalLimitValue: null e mantieni comunque il parametro nell'elenco.
6. Presenza piano e verbale di campionamento: rileva se il campionamento è dichiarato a cura del laboratorio o del cliente.
7. Firma del campionatore nel verbale (se incluso nell'RDP stesso).

Rispondi ESCLUSIVAMENTE con JSON valido conforme allo schema richiesto, in lingua italiana precisa e concisa.`;

const SAMPLING_DOCS_SYSTEM_INSTRUCTION = `Agisci come un tecnico controllo qualità ISO/IEC 17025:2018 specializzato nella verifica formale rapida di Piani di Campionamento e Verbali di Campionamento allegati a un Rapporto di Prova.
Analizza rapidamente i documenti allegati ed estrai:
1) Conferma effettiva presenza di Piano di campionamento e/o Verbale di campionamento.
2) Data e ora di prelievo dal verbale (in formato ISO-8601 quando leggibile, più stringa esatta leggibile).
3) Controllo 7 — Firma del campionatore nel verbale: verifica se nel testo estratto risultano compilati nominativo e indicazione di firma nella sezione dedicata ("compilato", "vuoto", oppure "non_applicabile" se non c'è alcun verbale). Ricorda che il controllo testuale non verifica l'autenticità grafica della firma.
4) Eventuali refusi o errori formali evidenti nei documenti di campionamento (intestazioni, date, dati anagrafici, unità di misura).
Rispondi ESCLUSIVAMENTE con JSON valido conciso in lingua italiana.`;

const PARAMETER_CHECK_ITEM_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    parameter: {type: Type.STRING},
    page: {type: Type.STRING},
    rdpMatrix: {type: Type.STRING},
    rdpMethod: {type: Type.STRING},
    markedAsNonAccredited: {type: Type.BOOLEAN},
    markerDetected: {type: Type.STRING},
    inScope: {
      type: Type.BOOLEAN,
      description:
        'true se parametro + stessa matrice + metodo completo risultano presenti nello scope Accredia fornito',
    },
    matchedScopeMatrix: {type: Type.STRING, nullable: true},
    matchedScopeMethod: {type: Type.STRING, nullable: true},
    assimilableNoteUsed: {type: Type.BOOLEAN},
    scopeSuspended: {type: Type.BOOLEAN},
    ambiguousMatch: {type: Type.BOOLEAN},
    ambiguityReason: {type: Type.STRING, nullable: true},
    accreditationNote: {type: Type.STRING},
    valueDisplay: {type: Type.STRING},
    unit: {type: Type.STRING},
    loqValue: {type: Type.NUMBER, nullable: true},
    loqDisplay: {type: Type.STRING},
    legalLimitValue: {type: Type.NUMBER, nullable: true},
    legalLimitDisplay: {type: Type.STRING},
  },
  required: [
    'parameter',
    'page',
    'rdpMatrix',
    'rdpMethod',
    'markedAsNonAccredited',
    'markerDetected',
    'inScope',
    'assimilableNoteUsed',
    'scopeSuspended',
    'ambiguousMatch',
    'accreditationNote',
    'valueDisplay',
    'unit',
    'loqDisplay',
    'legalLimitDisplay',
  ],
};

const CONTINUATION_PARAMETERS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    parameterChecks: {
      type: Type.ARRAY,
      items: PARAMETER_CHECK_ITEM_SCHEMA,
    },
  },
  required: ['parameterChecks'],
};

const SAMPLING_DOCS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    pianoDetected: {type: Type.BOOLEAN},
    verbaleDetected: {type: Type.BOOLEAN},
    samplingDateIso: {type: Type.STRING, nullable: true},
    samplingDateDisplay: {type: Type.STRING},
    samplingSource: {type: Type.STRING},
    samplerName: {type: Type.STRING, nullable: true},
    signatureFieldStatus: {
      type: Type.STRING,
      description: 'Uno tra: compilato, vuoto, non_applicabile',
    },
    signatureSummary: {type: Type.STRING},
    typosFindings: {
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
  required: [
    'pianoDetected',
    'verbaleDetected',
    'samplingDateDisplay',
    'samplingSource',
    'signatureFieldStatus',
    'signatureSummary',
    'typosFindings',
  ],
};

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
    totalParametersInRdp: {
      type: Type.INTEGER,
      description:
        'Numero totale esatto di righe di parametri analitici presenti su tutte le pagine del Rapporto di Prova.',
    },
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
    parameterChecks: {
      type: Type.ARRAY,
      items: PARAMETER_CHECK_ITEM_SCHEMA,
      description:
        "Elenco INTEGRALE senza omissioni di TUTTI i parametri presenti in tutte le pagine dell'RDP, con i dati di cross-check metodo/accreditamento (Controllo 2) e i dati di valore/LDQ/limite di legge (Controllo 5).",
    },
  },
  required: [
    'rdpReference',
    'sampleDescription',
    'samplingResponsibility',
    'nonAccreditedLegendSymbol',
    'totalParametersInRdp',
    'scopeMetadata',
    'controls',
    'dateTimeline',
    'parameterChecks',
  ],
};

function normalizeOutcome(raw: string | undefined): ControlOutcome {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper.includes('NON VERIFICABILE')) return 'NON VERIFICABILE';
  if (upper.includes('ANOMALIA')) return 'ANOMALIA';
  return 'CONFORME';
}

function normalizeSeverity(
  raw: string | null | undefined,
): 'GRAVE' | 'MEDIA' | 'INFORMATIVA' {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'GRAVE') return 'GRAVE';
  if (upper === 'INFORMATIVA') return 'INFORMATIVA';
  return 'MEDIA';
}

function normalizeResponsibility(
  raw: string | undefined,
): SamplingResponsibility {
  const lower = (raw ?? '').trim().toLowerCase();
  if (lower.includes('laboratorio')) return 'laboratorio';
  if (lower.includes('cliente')) return 'cliente';
  return 'non_dichiarato';
}

/**
 * Analyzes a single RDP PDF (plus any legend annexes) against the compact Scope
 * representation, running lean continuation passes (LOW thinking, RDP-only)
 * if the model reports remaining parameters on very long multi-page reports.
 */
async function analyzeSingleRdpDocument(
  ai: GoogleGenAI,
  rdpDoc: ValidatedAttachment,
  legendDocs: ValidatedAttachment[],
  scopeParts: GeminiContentPart[],
  overrideNotes: string[],
  onContinuation?: (missingCount: number, pass: number) => void,
): Promise<RawRdpPassResult> {
  const docParts: GeminiContentPart[] = [
    ...scopeParts,
    {
      text: `DOCUMENTO PRATICA DA VERIFICARE — Ruolo: ${getDocumentRoleLabel(rdpDoc.role)} | File: ${rdpDoc.name}`,
    },
    {
      inlineData: {
        mimeType: 'application/pdf',
        data: rdpDoc.base64Data,
      },
    },
  ];

  for (const leg of legendDocs) {
    docParts.push({
      text: `ALLEGATO LEGENDA — File: ${leg.name}`,
    });
    docParts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: leg.base64Data,
      },
    });
  }

  const primaryParts: GeminiContentPart[] = [
    ...docParts,
    {
      text: `Esegui i controlli documentali ISO/IEC 17025:2018 su questo Rapporto di Prova utilizzando ESCLUSIVAMENTE lo scope Accredia fornito sopra.
${overrideNotes.join('\n')}
IMPORTANTE — COPERTURA INTEGRALE E RISPOSTA RAPIDA:
1) Conta e riporta in "totalParametersInRdp" il numero totale esatto di righe di parametri analitici presenti in TUTTE le pagine del Rapporto di Prova.
2) Inserisci in "parameterChecks" OGNI SINGOLO parametro presente in tutte le pagine dell'RDP (nessuno escluso), compilando sia i campi metodo/accreditamento (Controllo 2) sia valore/LDQ/limite di legge (Controllo 5, estraendo LDQ/LdQ/LOQ anche da valori "< X" e lasciando null quando assente nel PDF).
3) Restituisci i controlli numerati 1..7 e la sequenza date (dateTimeline). Mantieni le note sintetiche (1 riga per parametro) per massima velocità e zero troncamenti.`,
    },
  ];

  const {result: response} = await executeWithGeminiResilience(
    (model) =>
      ai.models.generateContent({
        model,
        contents: {parts: primaryParts},
        config: {
          systemInstruction: ISO_17025_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: VERIFY_RESPONSE_SCHEMA,
          thinkingConfig: buildThinkingConfig(model, ThinkingLevel.MEDIUM),
        },
      }),
    {
      onRetry: ({model, attempt, nextModel, delayMs}) => {
        console.warn(
          `[verify-rdp] Transient Gemini error on ${model} for ${rdpDoc.name} (attempt ${attempt}). Retrying with ${nextModel} in ${delayMs}ms...`,
        );
      },
    },
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error(
      `Il servizio di analisi ha restituito una risposta vuota per "${rdpDoc.name}".`,
    );
  }

  const parsed = JSON.parse(rawText) as RawRdpPassResult;
  let mergedParameters: UnifiedParameterCheckInput[] = Array.isArray(
    parsed.parameterChecks,
  )
    ? [...parsed.parameterChecks]
    : [];
  const declaredTotal =
    typeof parsed.totalParametersInRdp === 'number' &&
    parsed.totalParametersInRdp > 0
      ? Math.round(parsed.totalParametersInRdp)
      : mergedParameters.length;

  // Lean continuation passes (max 2, LOW thinking, RDP + compact scope ONLY — no sampling PDFs)
  for (
    let pass = 1;
    pass <= 2 && declaredTotal > mergedParameters.length;
    pass++
  ) {
    const missingCount = declaredTotal - mergedParameters.length;
    onContinuation?.(missingCount, pass);
    const alreadyExtractedList = mergedParameters
      .map((p, idx) => `${idx + 1}. ${p.parameter} (${p.page || 'Pag. ?'})`)
      .join('\n');

    try {
      const {result: contResponse} = await executeWithGeminiResilience(
        (model) =>
          ai.models.generateContent({
            model,
            contents: {
              parts: [
                ...docParts,
                {
                  text: `Nel Rapporto di Prova "${rdpDoc.name}" hai rilevato ${declaredTotal} parametri analitici totali, ma ne sono stati estratti ${mergedParameters.length}.
Estrai ESCLUSIVAMENTE i restanti ${missingCount} parametri NON ancora presenti nell'elenco seguente (cross-check metodo/scope + valore/LDQ/limite di legge).
Parametri già estratti (NON ripetere):
${alreadyExtractedList}
Restituisci solo JSON valido con l'array "parameterChecks" (vuoto se non ne esistono altri).`,
                },
              ],
            },
            config: {
              systemInstruction: ISO_17025_SYSTEM_INSTRUCTION,
              responseMimeType: 'application/json',
              responseSchema: CONTINUATION_PARAMETERS_SCHEMA,
              thinkingConfig: buildThinkingConfig(model, ThinkingLevel.LOW),
            },
          }),
        {
          attemptsPerModel: 1,
          onRetry: ({model, attempt, nextModel, delayMs}) => {
            console.warn(
              `[verify-rdp] Continuation pass ${pass} retry on ${model} (attempt ${attempt}) -> ${nextModel} in ${delayMs}ms`,
            );
          },
        },
      );

      const contText = (contResponse.text ?? '').trim();
      if (!contText) break;
      const contParsed = JSON.parse(contText) as {
        parameterChecks?: UnifiedParameterCheckInput[];
      };
      const incoming = Array.isArray(contParsed.parameterChecks)
        ? contParsed.parameterChecks
        : [];
      if (incoming.length === 0) break;

      const beforeCount = mergedParameters.length;
      mergedParameters = mergeContinuationParameters(mergedParameters, incoming);
      if (mergedParameters.length === beforeCount) break;
    } catch (contErr) {
      console.warn(
        `[verify-rdp] Continuation pass ${pass} skipped for ${rdpDoc.name}:`,
        contErr instanceof Error ? contErr.message : contErr,
      );
      break;
    }
  }

  return {
    ...parsed,
    parameterChecks: mergedParameters,
    totalParametersInRdp: Math.max(declaredTotal, mergedParameters.length),
  };
}

/**
 * Lightweight parallel worker exclusively for Piano di Campionamento and
 * Verbale di Campionamento attachments (ThinkingLevel.LOW for minimal latency).
 */
async function analyzeSamplingDocuments(
  ai: GoogleGenAI,
  samplingDocs: ValidatedAttachment[],
): Promise<RawSamplingDocsResult> {
  const parts: GeminiContentPart[] = [];
  for (const doc of samplingDocs) {
    parts.push({
      text: `ALLEGATO CAMPIONAMENTO — Ruolo dichiarato: ${getDocumentRoleLabel(doc.role)} | File: ${doc.name}`,
    });
    parts.push({
      inlineData: {
        mimeType: 'application/pdf',
        data: doc.base64Data,
      },
    });
  }

  parts.push({
    text: `Analizza rapidamente questi allegati di campionamento per i controlli 1 (refusi), 3 (data/ora di prelievo dal verbale), 6 (conferma presenza piano/verbale) e 7 (presenza nominativo e indicazione di firma del campionatore nella sezione dedicata del verbale).`,
  });

  const {result: response} = await executeWithGeminiResilience(
    (model) =>
      ai.models.generateContent({
        model,
        contents: {parts},
        config: {
          systemInstruction: SAMPLING_DOCS_SYSTEM_INSTRUCTION,
          responseMimeType: 'application/json',
          responseSchema: SAMPLING_DOCS_SCHEMA,
          thinkingConfig: buildThinkingConfig(model, ThinkingLevel.LOW),
        },
      }),
    {
      attemptsPerModel: 2,
      onRetry: ({model, attempt, nextModel, delayMs}) => {
        console.warn(
          `[verify-rdp] Sampling-docs retry on ${model} (attempt ${attempt}) -> ${nextModel} in ${delayMs}ms`,
        );
      },
    },
  );

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    return {
      pianoDetected: samplingDocs.some((d) => d.role === 'piano_campionamento'),
      verbaleDetected: samplingDocs.some((d) => d.role === 'verbale_campionamento'),
      samplingDateIso: null,
      samplingDateDisplay: '',
      samplingSource: samplingDocs[0]?.name || 'Verbale di campionamento',
      samplerName: null,
      signatureFieldStatus: 'non_applicabile',
      signatureSummary: 'Impossibile estrarre la sezione firma dal verbale.',
      typosFindings: [],
    };
  }

  const parsed = JSON.parse(rawText) as Partial<RawSamplingDocsResult>;
  const rawSig = (parsed.signatureFieldStatus ?? '').toLowerCase();
  const signatureFieldStatus: 'compilato' | 'vuoto' | 'non_applicabile' =
    rawSig.includes('compilat')
      ? 'compilato'
      : rawSig.includes('vuot')
        ? 'vuoto'
        : 'non_applicabile';

  return {
    pianoDetected: Boolean(parsed.pianoDetected),
    verbaleDetected: Boolean(parsed.verbaleDetected),
    samplingDateIso: parsed.samplingDateIso ?? null,
    samplingDateDisplay: parsed.samplingDateDisplay ?? '',
    samplingSource:
      parsed.samplingSource ||
      samplingDocs.find((d) => d.role === 'verbale_campionamento')?.name ||
      'Verbale di campionamento',
    samplerName: parsed.samplerName ?? null,
    signatureFieldStatus,
    signatureSummary: parsed.signatureSummary ?? '',
    typosFindings: Array.isArray(parsed.typosFindings)
      ? parsed.typosFindings
      : [],
  };
}

/**
 * Shared high-speed parallel verification pipeline used by both
 * POST /api/verify-rdp and POST /api/verify-rdp-stream.
 */
async function runVerificationPipeline(
  payload: VerifyRdpRequestPayload,
  onProgress?: (state: VerificationProgressState) => void,
): Promise<RdpVerificationReport> {
  if (!payload || !Array.isArray(payload.documents) || payload.documents.length === 0) {
    throw new ClientValidationError(
      'Caricare almeno un file PDF contenente il Rapporto di Prova (RDP).',
    );
  }

  if (payload.documents.length > MAX_DOCUMENTS_PER_REQUEST) {
    throw new ClientValidationError(
      `Numero massimo di documenti superato (max ${MAX_DOCUMENTS_PER_REQUEST}).`,
    );
  }

  onProgress?.({
    step: 'validating',
    percent: 10,
    label: 'Validazione allegati e preparazione scope Accredia...',
    detail: `${payload.documents.length} ${payload.documents.length === 1 ? 'documento PDF' : 'documenti PDF'} in ingresso`,
  });

  const validRoles: DocumentRole[] = [
    'rdp',
    'piano_campionamento',
    'verbale_campionamento',
    'legenda_allegato',
  ];

  const validatedDocs: ValidatedAttachment[] = payload.documents.map((doc) => {
    const safeName = String(doc.name || 'documento.pdf').slice(0, 180);
    const role: DocumentRole = validRoles.includes(doc.role) ? doc.role : 'rdp';
    const buf = validateBase64Pdf(doc.base64Data, safeName);
    return {
      name: safeName,
      role,
      base64Data: buf.toString('base64'),
    };
  });

  // Prepare Scope Accredia: use ultra-fast compact structured text whenever available
  let scopeParts: GeminiContentPart[];
  let scopeFilename: string;
  let isDefaultBundled = true;
  let preParsedScopeMetadata: AccrediaScopeMetadata | null = null;
  let scopeCacheKey: string;

  if (payload.useDefaultScope) {
    scopeFilename = EUROLAB_SCOPE_METADATA.sourceFilename;
    isDefaultBundled = true;
    preParsedScopeMetadata = EUROLAB_SCOPE_METADATA;
    scopeParts = [{text: BUNDLED_EUROLAB_SCOPE_TABLE}];
    scopeCacheKey = `default:${EUROLAB_SCOPE_METADATA.certificateNumber}:${EUROLAB_SCOPE_METADATA.revision}`;
  } else if (
    payload.customScopeData &&
    payload.customScopeData.metadata &&
    Array.isArray(payload.customScopeData.entries) &&
    payload.customScopeData.entries.length > 0
  ) {
    isDefaultBundled = false;
    preParsedScopeMetadata = payload.customScopeData.metadata;
    scopeFilename =
      payload.customScopeData.metadata.sourceFilename || 'scope_accredia.pdf';
    const compactTable = formatScopeAsCompactTable(
      payload.customScopeData.metadata,
      payload.customScopeData.entries,
    );
    scopeParts = [{text: compactTable}];
    scopeCacheKey = `custom-table:${createHash('sha256').update(compactTable).digest('hex')}`;
  } else if (payload.customScopePdf) {
    isDefaultBundled = false;
    scopeFilename = String(
      payload.customScopePdf.name || 'scope_accredia.pdf',
    ).slice(0, 180);
    const scopeBuf = validateBase64Pdf(
      payload.customScopePdf.base64Data,
      scopeFilename,
    );
    const scopeBase64 = scopeBuf.toString('base64');
    scopeParts = [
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
    scopeCacheKey = `custom-pdf:${createHash('sha256').update(scopeBase64).digest('hex')}`;
  } else {
    // Fallback defensive check (should not happen)
    const fallbackPdf = loadDefaultBundledScopePdfFallback();
    scopeFilename = EUROLAB_SCOPE_METADATA.sourceFilename;
    scopeParts = [
      {
        inlineData: {
          mimeType: 'application/pdf',
          data: fallbackPdf,
        },
      },
    ];
    scopeCacheKey = 'default-fallback-pdf';
  }

  // Instant return on identical re-verification (cache hit)
  const cacheKey = computeRequestCacheKey(validatedDocs, scopeCacheKey, payload);
  const cached = verificationCache.get(cacheKey);
  if (cached) {
    onProgress?.({
      step: 'reconciling',
      percent: 95,
      label: 'Verifica già in cache: preparazione immediata del report...',
      detail: 'Stessi allegati e stesso scope Accredia rilevati',
    });
    return {
      ...cached,
      id: `rdp-${Date.now()}`,
      createdAtIso: new Date().toISOString(),
    };
  }

  const ai = getGeminiClient();
  const partitioned = partitionAttachmentsByRole(validatedDocs);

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

  const parallelDescParts: string[] = [
    `${partitioned.rdpDocs.length} RDP`,
  ];
  if (partitioned.hasSeparateSamplingDocs) {
    parallelDescParts.push(
      `${partitioned.samplingDocs.length} allegati campionamento`,
    );
  }
  if (partitioned.legendDocs.length > 0) {
    parallelDescParts.push(`${partitioned.legendDocs.length} legenda`);
  }

  onProgress?.({
    step: 'analyzing',
    percent: 28,
    label:
      partitioned.parallelStreamCount > 1
        ? `Analisi parallela in corso (${partitioned.parallelStreamCount} flussi simultanei)...`
        : 'Analisi documentale ed estrazione integrale dei parametri...',
    detail: parallelDescParts.join(' · '),
    parallelStreams: partitioned.parallelStreamCount,
  });

  let completedRdpCount = 0;

  // Execute RDP extraction(s) AND separate Piano/Verbale extraction IN PARALLEL!
  const rdpPromise = runWithConcurrency(
    partitioned.rdpDocs,
    3,
    async (rdpDoc) => {
      const result = await analyzeSingleRdpDocument(
        ai,
        rdpDoc,
        partitioned.legendDocs,
        scopeParts,
        overrideNotes,
        (missingCount, pass) => {
          onProgress?.({
            step: 'continuing',
            percent: Math.min(82, 65 + pass * 8),
            label: `Completamento estrazione parametri restanti (${missingCount})...`,
            detail: `${rdpDoc.name} · passaggio integrativo ${pass}/2`,
            parallelStreams: partitioned.parallelStreamCount,
          });
        },
      );
      completedRdpCount++;
      if (partitioned.hasMultipleRdps) {
        const pct = Math.min(
          80,
          28 + Math.round((completedRdpCount / partitioned.rdpDocs.length) * 48),
        );
        onProgress?.({
          step: 'analyzing',
          percent: pct,
          label: `Completati ${completedRdpCount} di ${partitioned.rdpDocs.length} Rapporti di Prova...`,
          detail: parallelDescParts.join(' · '),
          parallelStreams: partitioned.parallelStreamCount,
        });
      }
      return result;
    },
  );

  const samplingPromise: Promise<RawSamplingDocsResult | null> =
    partitioned.hasSeparateSamplingDocs
      ? analyzeSamplingDocuments(ai, partitioned.samplingDocs)
      : Promise.resolve(null);

  const [rdpPasses, samplingResult] = await Promise.all([
    rdpPromise,
    samplingPromise,
  ]);

  onProgress?.({
    step: 'reconciling',
    percent: 88,
    label: 'Cross-check deterministico metodi Accredia, date, fuori limite e LDQ...',
    detail: 'Consolidamento finale di tutti i parametri e dei 7 controlli',
  });

  const parsed = mergeMultipleRdpPasses(
    rdpPasses,
    partitioned.rdpDocs.map((d) => d.name),
  );

  const scopeMetadata: AccrediaScopeMetadata = preParsedScopeMetadata
    ? {...preParsedScopeMetadata, sourceFilename: scopeFilename, isDefaultBundled}
    : {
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

  const mergedParameters = Array.isArray(parsed.parameterChecks)
    ? parsed.parameterChecks
    : [];
  const declaredTotal =
    typeof parsed.totalParametersInRdp === 'number' &&
    parsed.totalParametersInRdp > 0
      ? Math.round(parsed.totalParametersInRdp)
      : mergedParameters.length;

  // Deterministic reconciliation for BOTH Control 2 (Methods) AND Control 5 (LDQ/LOQ + Out-of-limit)
  const {accreditationMatrix, loqChecks: verifiedLoqChecks} =
    reconcileAllRdpParameters(mergedParameters);
  const control2Computed =
    buildControl2FromAccreditationMatrix(accreditationMatrix);
  const control5Computed = buildControl5FromLoqChecks(verifiedLoqChecks);

  const defaultControlTitles: Record<1 | 2 | 3 | 4 | 5 | 6 | 7, string> = {
    1: 'Refusi ed errori di battitura',
    2: 'Marcatura metodi accreditati (cross-check con scope Accredia — tutti i parametri)',
    3: 'Coerenza date',
    4: 'Valori analitici',
    5: 'Regola LDQ / LOQ (LDQ <= limite di legge / 10 — tutti i parametri)',
    6: 'Presenza piano e verbale di campionamento',
    7: 'Firma del campionatore nel verbale',
  };

  const rawControlsMap = new Map(
    (parsed.controls ?? []).map((c) => [c.controlNumber, c]),
  );

  let normalizedControls: ControlSectionResult[] = ([1, 2, 3, 4, 5, 6, 7] as const).map(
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

      if (num === 2 && accreditationMatrix.length > 0) {
        outcome = control2Computed.outcome;
        summary = control2Computed.summary;
        findings.splice(0, findings.length, ...control2Computed.findings);
      }

      if (num === 5 && verifiedLoqChecks.length > 0) {
        outcome = control5Computed.outcome;
        summary = control5Computed.summary;
        findings.splice(0, findings.length, ...control5Computed.findings);
      }

      return {
        controlNumber: num,
        title:
          num === 2 || num === 5
            ? defaultControlTitles[num]
            : raw?.title || defaultControlTitles[num],
        outcome,
        summary,
        findings,
        ...(num === 7 ? {technicalLimitNote: SIGNATURE_TECHNICAL_LIMIT} : {}),
      };
    },
  );

  let dateTimeline: DateTimelineEntry[] = (parsed.dateTimeline ?? []).map(
    (entry) => ({
      label: entry.label || 'Data',
      dateIso: entry.dateIso ?? null,
      displayValue: entry.displayValue || 'N/D',
      source: entry.source || 'RDP',
      status:
        entry.status === 'anomalia' || entry.status === 'non_verificabile'
          ? entry.status
          : 'ok',
      note: entry.note || undefined,
    }),
  );

  // Determine effective sampling responsibility (operator override takes precedence)
  const effectiveSamplingResponsibility: SamplingResponsibility =
    payload.samplingResponsibilityOverride &&
    payload.samplingResponsibilityOverride !== 'auto'
      ? payload.samplingResponsibilityOverride
      : normalizeResponsibility(parsed.samplingResponsibility);

  // Deterministically apply parallel Piano/Verbale findings, Control 3 cross-check, Control 6 & Control 7
  const mergedWithSampling = applyParallelSamplingAnalysis(
    normalizedControls,
    dateTimeline,
    effectiveSamplingResponsibility,
    partitioned.hasPiano,
    partitioned.hasVerbale,
    samplingResult,
  );
  normalizedControls = mergedWithSampling.controls;
  dateTimeline = mergedWithSampling.dateTimeline;

  const reportWithoutText: Omit<RdpVerificationReport, 'officialReportText'> = {
    id: `rdp-${Date.now()}`,
    createdAtIso: new Date().toISOString(),
    isDemo: false,
    rdpReference: parsed.rdpReference || partitioned.rdpDocs[0].name,
    sampleDescription: parsed.sampleDescription || 'Non specificato',
    samplingResponsibility: effectiveSamplingResponsibility,
    nonAccreditedLegendSymbol:
      parsed.nonAccreditedLegendSymbol || 'Non rilevato nella legenda',
    uploadedDocumentNames: validatedDocs.map((d) => ({
      name: d.name,
      role: d.role,
    })),
    scopeMetadata,
    totalParametersDetected: Math.max(declaredTotal, accreditationMatrix.length),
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

  verificationCache.set(cacheKey, fullReport);
  return fullReport;
}

app.use('/api', express.json({limit: '75mb'}));

// Standard JSON endpoint (backwards-compatible)
app.post('/api/verify-rdp', async (req, res) => {
  try {
    const report = await runVerificationPipeline(
      req.body as VerifyRdpRequestPayload,
    );
    res.json(report);
  } catch (err: unknown) {
    const formatted = formatGeminiApiError(
      err,
      'Errore imprevisto durante la verifica del Rapporto di Prova.',
    );
    console.error(
      '[verify-rdp] Error:',
      formatted.code,
      err instanceof Error ? err.message : err,
    );
    res.status(formatted.httpStatus).json({
      error: formatted.message,
      retryable: formatted.retryable,
      code: formatted.code,
    });
  }
});

// Real-time NDJSON streaming progress endpoint for fast feedback across multi-attachment runs
app.post('/api/verify-rdp-stream', async (req, res) => {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  });

  const emit = (event: VerificationStreamEvent): void => {
    if (clientClosed || res.writableEnded) return;
    res.write(`${JSON.stringify(event)}\n`);
  };

  try {
    const report = await runVerificationPipeline(
      req.body as VerifyRdpRequestPayload,
      (progress) => emit({type: 'progress', ...progress}),
    );
    emit({type: 'result', report});
    if (!res.writableEnded) res.end();
  } catch (err: unknown) {
    const formatted = formatGeminiApiError(
      err,
      'Errore imprevisto durante la verifica del Rapporto di Prova.',
    );
    console.error(
      '[verify-rdp-stream] Error:',
      formatted.code,
      err instanceof Error ? err.message : err,
    );
    emit({
      type: 'error',
      error: formatted.message,
      retryable: formatted.retryable,
      code: formatted.code,
    });
    if (!res.writableEnded) res.end();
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
                text: "Estrai i metadati dell'intestazione (laboratorio, indirizzo, sede, norma, numero certificato di accreditamento, numero revisione, data revisione, pagine totali) e tutte le righe delle prove accreditate (categoria, matrici, presenza nota (1), denominazione prove/parametri, metodo di prova completo, tecnica di prova, colonna O&I, eventuale sospensione (*), numero pagina) da questo Elenco Prove Accreditate Accredia.",
              },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            thinkingConfig: buildThinkingConfig(model, ThinkingLevel.LOW),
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
                  required: [
                    'laboratoryName',
                    'certificateNumber',
                    'revision',
                    'date',
                  ],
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
                    required: [
                      'category',
                      'matrices',
                      'parameters',
                      'method',
                      'technique',
                      'page',
                    ],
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
    console.error(
      '[parse-scope] Error:',
      formatted.code,
      err instanceof Error ? err.message : err,
    );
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
