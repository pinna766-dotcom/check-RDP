import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import {HttpErrorResponse} from '@angular/common/http';
import {MatIconModule} from '@angular/material/icon';
import {HistoryPanel} from './components/history-panel/history-panel';
import {ProtocolReference} from './components/protocol-reference/protocol-reference';
import {ReportViewer} from './components/report-viewer/report-viewer';
import {ScopeExplorer} from './components/scope-explorer/scope-explorer';
import {
  RunVerificationEvent,
  UploadWorkspace,
} from './components/upload-workspace/upload-workspace';
import {
  buildDemoEmissionsCompliantReport,
  buildDemoWastewaterAnomalyReport,
} from './core/demo-cases';
import {formatGeminiApiError} from './core/gemini-resilience';
import {RdpApi, VerificationAbortedError} from './core/rdp-api';
import {OFFICIAL_DISCLAIMER} from './core/rdp-rules';
import {
  RdpVerificationReport,
  VerificationProgressState,
} from './core/rdp-types';

type ActiveSection = 'verify' | 'scope' | 'history' | 'protocol';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'app-root',
  imports: [
    MatIconModule,
    UploadWorkspace,
    ReportViewer,
    ScopeExplorer,
    HistoryPanel,
    ProtocolReference,
  ],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private readonly api = inject(RdpApi);

  readonly activeSection = signal<ActiveSection>('verify');
  readonly mobileMenuOpen = signal<boolean>(false);

  readonly currentReport = signal<RdpVerificationReport | null>(null);
  readonly isVerifying = signal<boolean>(false);
  readonly verifyProgress = signal<VerificationProgressState | null>(null);
  readonly verifyError = signal<string | null>(null);
  private activeAbortController: AbortController | null = null;

  readonly isParsingScope = signal<boolean>(false);
  readonly scopeError = signal<string | null>(null);

  readonly scopeMetadata = this.api.activeScopeMetadata;
  readonly scopeEntries = this.api.activeScopeEntries;
  readonly historyItems = this.api.history;
  readonly disclaimer = OFFICIAL_DISCLAIMER;

  readonly checklistSteps = [
    {num: '01', title: 'Refusi ed errori di battitura', detail: 'Intestazioni, parametri, unità di misura'},
    {num: '02', title: 'Marcatura metodi accreditati', detail: 'Esteso a tutti i parametri (matrice + norme combinate)'},
    {num: '03', title: 'Coerenza date', detail: 'Prelievo ≤ Ingresso ≤ Analisi ≤ Emissione'},
    {num: '04', title: 'Valori analitici', detail: 'Unità, plausibilità e marcature fuori limite'},
    {num: '05', title: 'Regola LDQ / LOQ', detail: 'LDQ ≤ Limite/10 verificata su tutti i parametri'},
    {num: '06', title: 'Piano e verbale campionamento', detail: 'Obbligatori se a cura del laboratorio'},
    {num: '07', title: 'Firma del campionatore', detail: 'Rilevamento testuale nel verbale'},
  ];

  readonly historyCount = computed(() => this.historyItems().length);

  navigateTo(section: ActiveSection): void {
    this.activeSection.set(section);
    this.mobileMenuOpen.set(false);
  }

  startNewVerification(): void {
    this.currentReport.set(null);
    this.verifyError.set(null);
    this.activeSection.set('verify');
    this.mobileMenuOpen.set(false);
  }

  async onRunVerification(event: RunVerificationEvent): Promise<void> {
    this.activeAbortController?.abort();
    const controller = new AbortController();
    this.activeAbortController = controller;

    this.isVerifying.set(true);
    this.verifyError.set(null);
    this.verifyProgress.set({
      step: 'validating',
      percent: 6,
      label: 'Preparazione e invio allegati al servizio di verifica...',
      detail: `${event.documents.length} ${event.documents.length === 1 ? 'file PDF' : 'file PDF'}`,
    });

    try {
      const customScope = this.api.customScopePdf();
      const useDefaultScope = customScope === null;
      const report = await this.api.verifyRdpStream(
        {
          documents: event.documents.map((d) => ({
            name: d.name,
            role: d.role,
            base64Data: d.base64Data,
          })),
          useDefaultScope,
          customScopePdf: customScope ?? undefined,
          customScopeData: useDefaultScope
            ? undefined
            : {
                metadata: this.api.activeScopeMetadata(),
                entries: this.api.activeScopeEntries(),
              },
          nonAccreditedSymbolOverride:
            event.nonAccreditedSymbolOverride || undefined,
          samplingResponsibilityOverride: event.samplingResponsibilityOverride,
        },
        (progress) => this.verifyProgress.set(progress),
        controller.signal,
      );
      this.currentReport.set(report);
    } catch (err: unknown) {
      if (err instanceof VerificationAbortedError) {
        this.verifyError.set(null);
      } else {
        this.verifyError.set(this.extractErrorMessage(err));
      }
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
      this.isVerifying.set(false);
      this.verifyProgress.set(null);
    }
  }

  onCancelVerification(): void {
    this.activeAbortController?.abort();
    this.activeAbortController = null;
    this.isVerifying.set(false);
    this.verifyProgress.set(null);
  }

  onLoadDemo(kind: 'anomalies' | 'compliant'): void {
    this.verifyError.set(null);
    const report =
      kind === 'anomalies'
        ? buildDemoWastewaterAnomalyReport()
        : buildDemoEmissionsCompliantReport();
    this.api.saveReportToHistory(report);
    this.currentReport.set(report);
    this.activeSection.set('verify');
  }

  async onReplaceScope(file: File): Promise<void> {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      this.scopeError.set('Selezionare un file in formato PDF per lo scope Accredia.');
      return;
    }
    this.isParsingScope.set(true);
    this.scopeError.set(null);
    try {
      await this.api.parseAndActivateCustomScope(file);
    } catch (err: unknown) {
      this.scopeError.set(this.extractErrorMessage(err));
    } finally {
      this.isParsingScope.set(false);
    }
  }

  onResetScope(): void {
    this.scopeError.set(null);
    this.api.resetToDefaultEurolabScope();
  }

  onOpenHistoryReport(report: RdpVerificationReport): void {
    this.currentReport.set(report);
    this.activeSection.set('verify');
  }

  onDeleteHistoryItem(id: string): void {
    this.api.deleteHistoryItem(id);
    if (this.currentReport()?.id === id) {
      this.currentReport.set(null);
    }
  }

  onClearHistory(): void {
    this.api.clearHistory();
  }

  private extractErrorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 0) {
        return 'Impossibile contattare il server di verifica. Riprova tra qualche istante.';
      }
      const serverMsg =
        typeof err.error === 'object' && err.error && 'error' in err.error
          ? String((err.error as {error: unknown}).error)
          : typeof err.error === 'string'
            ? err.error
            : null;
      if (serverMsg) {
        if (serverMsg.trim().startsWith('{')) {
          return formatGeminiApiError(serverMsg).message;
        }
        return serverMsg;
      }
      return formatGeminiApiError({status: err.status, message: err.message}).message;
    }
    return formatGeminiApiError(err, 'Errore imprevisto durante l\'elaborazione.').message;
  }
}
