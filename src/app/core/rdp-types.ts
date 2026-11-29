export type ControlOutcome = 'CONFORME' | 'ANOMALIA' | 'NON VERIFICABILE';

export type AnomalySeverity = 'GRAVE' | 'MEDIA' | 'INFORMATIVA';

export type DocumentRole =
  | 'rdp'
  | 'piano_campionamento'
  | 'verbale_campionamento'
  | 'legenda_allegato';

export type SamplingResponsibility = 'laboratorio' | 'cliente' | 'non_dichiarato';

export interface AccrediaScopeMetadata {
  laboratoryName: string;
  address: string;
  site: string;
  standard: string;
  certificateNumber: string;
  revision: string;
  date: string;
  totalPages: number;
  sourceFilename: string;
  isDefaultBundled: boolean;
}

export interface AccrediaScopeEntry {
  id: string;
  category: 'Categoria 0' | 'Categoria III';
  matrices: string[];
  hasAssimilableMatrixNote: boolean;
  parameters: string;
  method: string;
  isCombinedMethod: boolean;
  technique: string;
  oi: boolean;
  suspended: boolean;
  page: number;
}

export interface UploadedPdfDocument {
  id: string;
  name: string;
  sizeBytes: number;
  role: DocumentRole;
  base64Data: string;
}

export interface ControlFinding {
  id: string;
  location: string;
  description: string;
  expected: string;
  found: string;
  severity: AnomalySeverity;
}

export interface ControlSectionResult {
  controlNumber: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  title: string;
  outcome: ControlOutcome;
  summary: string;
  findings: ControlFinding[];
  technicalLimitNote?: string;
}

export interface AccreditationCheckRow {
  parameter: string;
  rdpMatrix: string;
  rdpMethod: string;
  markedAsNonAccredited: boolean;
  markerDetected: string;
  matchedScopeMatrix: string | null;
  matchedScopeMethod: string | null;
  assimilableNoteUsed: boolean;
  scopeSuspended: boolean;
  outcome: ControlOutcome;
  severity: AnomalySeverity | null;
  note: string;
  page: string;
}

export interface DateTimelineEntry {
  label: string;
  dateIso: string | null;
  displayValue: string;
  source: string;
  status: 'ok' | 'anomalia' | 'non_verificabile';
  note?: string;
}

export interface LoqCheckRow {
  parameter: string;
  valueDisplay: string;
  unit: string;
  loqValue: number | null;
  loqDisplay: string;
  legalLimitValue: number | null;
  legalLimitDisplay: string;
  thresholdDisplay: string;
  ratioPercent: number | null;
  outcome: ControlOutcome;
  note: string;
  page: string;
}

export interface RdpVerificationReport {
  id: string;
  createdAtIso: string;
  isDemo: boolean;
  rdpReference: string;
  sampleDescription: string;
  samplingResponsibility: SamplingResponsibility;
  nonAccreditedLegendSymbol: string;
  uploadedDocumentNames: {name: string; role: DocumentRole}[];
  scopeMetadata: AccrediaScopeMetadata;
  controls: ControlSectionResult[];
  accreditationMatrix: AccreditationCheckRow[];
  dateTimeline: DateTimelineEntry[];
  loqChecks: LoqCheckRow[];
  officialReportText: string;
  disclaimer: string;
}

export interface VerifyRdpRequestPayload {
  documents: {
    name: string;
    role: DocumentRole;
    base64Data: string;
  }[];
  useDefaultScope: boolean;
  customScopePdf?: {
    name: string;
    base64Data: string;
  };
  nonAccreditedSymbolOverride?: string;
  samplingResponsibilityOverride?: 'auto' | 'laboratorio' | 'cliente';
}

export interface ScopeParseResponse {
  metadata: AccrediaScopeMetadata;
  entries: AccrediaScopeEntry[];
}
