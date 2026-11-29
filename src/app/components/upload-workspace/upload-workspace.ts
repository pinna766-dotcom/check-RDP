import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {FormControl, ReactiveFormsModule} from '@angular/forms';
import {MatIconModule} from '@angular/material/icon';
import {DEFAULT_ACCREDIA_PDF_URL} from '../../core/accredia-eurolab-data';
import {RdpApi} from '../../core/rdp-api';
import {
  MAX_DOCUMENTS_PER_REQUEST,
  MAX_PDF_SIZE_BYTES,
  detectDocumentRole,
  getDocumentRoleLabel,
  validatePdfQueue,
} from '../../core/rdp-rules';
import {
  AccrediaScopeMetadata,
  DocumentRole,
  UploadedPdfDocument,
  VerificationProgressState,
  VerificationProgressStep,
} from '../../core/rdp-types';

export interface RunVerificationEvent {
  documents: UploadedPdfDocument[];
  nonAccreditedSymbolOverride: string;
  samplingResponsibilityOverride: 'auto' | 'laboratorio' | 'cliente';
}

@Component({
  selector: 'app-upload-workspace',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, ReactiveFormsModule],
  template: `
    <div class="space-y-6">
      <!-- Active Accredia Scope Source of Truth -->
      <section class="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div class="space-y-1.5">
          <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
            <span>Fonte di verità per Controllo 2</span>
            <span aria-hidden="true">·</span>
            <span>{{ scopeMetadata().standard }}</span>
          </div>
          <h2 class="text-base font-semibold text-slate-900">
            Scope Accredia attivo: {{ scopeMetadata().laboratoryName }}
            @if (scopeMetadata().site) {
              <span class="font-normal text-slate-600">({{ scopeMetadata().site }})</span>
            }
          </h2>
          <p class="text-xs sm:text-sm text-slate-600 font-mono tabular-nums leading-relaxed">
            Cert. n. {{ scopeMetadata().certificateNumber }}
            <span class="mx-2 text-slate-300" aria-hidden="true">/</span>
            Rev. {{ scopeMetadata().revision }}
            <span class="mx-2 text-slate-300" aria-hidden="true">/</span>
            Data {{ scopeMetadata().date }}
            <span class="mx-2 text-slate-300" aria-hidden="true">/</span>
            {{ scopeCount() }} prove
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2.5 pt-3 border-t border-slate-100">
          <button
            type="button"
            (click)="inspectScope.emit()"
            class="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <mat-icon class="icon-sm">table_view</mat-icon>
            <span>Consulta elenco</span>
          </button>

          <label
            class="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <mat-icon class="icon-sm">upload_file</mat-icon>
            <span>{{ isParsingScope() ? 'Lettura scope...' : 'Sostituisci scope PDF' }}</span>
            <input
              type="file"
              accept="application/pdf,.pdf"
              class="sr-only"
              [disabled]="isParsingScope() || isVerifying()"
              (change)="onScopeFileSelected($event)"
            />
          </label>

          @if (!scopeMetadata().isDefaultBundled) {
            <button
              type="button"
              (click)="resetScope.emit()"
              class="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <mat-icon class="icon-sm">restart_alt</mat-icon>
              <span>Ripristina EUROLAB Rev. 20</span>
            </button>
          } @else {
            <a
              [href]="defaultPdfUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-blue-700 hover:text-blue-900 transition-colors whitespace-nowrap shrink-0"
            >
              <mat-icon class="icon-sm">picture_as_pdf</mat-icon>
              <span>PDF originale</span>
            </a>
          }
        </div>

        @if (scopeError()) {
          <div
            role="alert"
            class="mt-4 flex items-start gap-2.5 p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800"
          >
            <mat-icon class="icon-sm text-red-700 mt-0.5 shrink-0">error_outline</mat-icon>
            <span>{{ scopeError() }}</span>
          </div>
        }
      </section>

      <!-- Document Upload & Verification Controls -->
      <section class="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
        <div class="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 border-b border-slate-200 pb-4">
          <div class="space-y-1">
            <h1 class="text-xl font-semibold text-slate-900 tracking-tight">
              Nuova verifica documentale RDP
            </h1>
            <p class="text-sm text-slate-600 max-w-2xl">
              Carica uno o più PDF della pratica (Rapporto di Prova, eventuale Piano e Verbale di campionamento, legenda) per eseguire i 7 controlli formali ISO/IEC 17025:2018.
            </p>
          </div>
          <div class="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
            {{ queuedFiles().length }} / {{ maxDocuments }} PDF caricati
          </div>
        </div>

        <!-- Drag & Drop Intake Area -->
        <div
          class="border border-dashed rounded-xl p-8 text-center transition-colors"
          [class]="isDragging() ? 'border-blue-600 bg-blue-50/50' : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'"
          (dragover)="onDragOver($event)"
          (dragleave)="onDragLeave($event)"
          (drop)="onDrop($event)"
        >
          <div class="mx-auto flex flex-col items-center max-w-md space-y-3">
            <div class="w-11 h-11 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-700">
              <mat-icon class="icon-lg">description</mat-icon>
            </div>
            <div class="space-y-1">
              <p class="text-sm font-semibold text-slate-900">
                Trascina qui i PDF della pratica oppure selezionali dal dispositivo
              </p>
              <p class="text-xs text-slate-500">
                Formati supportati: PDF testuali · Max 15 MB per file · Fino a {{ maxDocuments }} documenti in parallelo
              </p>
            </div>
            <label
              class="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
            >
              <mat-icon class="icon-sm">add</mat-icon>
              <span>Seleziona file PDF</span>
              <input
                type="file"
                accept="application/pdf,.pdf"
                multiple
                class="sr-only"
                [disabled]="isVerifying()"
                (change)="onDocumentsSelected($event)"
              />
            </label>
          </div>
        </div>

        <!-- Queued PDF Files Table -->
        @if (queuedFiles().length > 0) {
          <div class="space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 class="text-sm font-semibold text-slate-900">
                  Documenti allegati alla pratica
                </h3>
                <span class="text-xs font-mono tabular-nums text-slate-500">
                  {{ queueSummaryText() }}
                </span>
                @if (parallelStreamCount() > 1) {
                  <span class="inline-flex items-center gap-1 text-xs font-medium text-blue-700">
                    <mat-icon class="icon-sm">bolt</mat-icon>
                    <span>Analisi parallela ({{ parallelStreamCount() }} flussi)</span>
                  </span>
                }
              </div>
              <button
                type="button"
                (click)="clearAllFiles()"
                [disabled]="isVerifying()"
                class="text-xs font-medium text-slate-500 hover:text-red-700 transition-colors cursor-pointer"
              >
                Svuota elenco
              </button>
            </div>

            <div class="border border-slate-200 rounded-lg overflow-hidden divide-y divide-slate-200">
              @for (doc of queuedFiles(); track doc.id) {
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-white hover:bg-slate-50/70 transition-colors">
                  <div class="flex items-center gap-3 min-w-0">
                    <mat-icon class="text-slate-500 shrink-0">picture_as_pdf</mat-icon>
                    <div class="min-w-0">
                      <p class="text-sm font-medium text-slate-900 truncate">{{ doc.name }}</p>
                      <p class="text-xs text-slate-500 font-mono tabular-nums">
                        {{ formatBytes(doc.sizeBytes) }}
                        <span class="mx-1.5" aria-hidden="true">·</span>
                        {{ roleLabel(doc.role) }}
                      </p>
                    </div>
                  </div>

                  <div class="flex items-center gap-2.5 shrink-0">
                    <label [for]="'role-' + doc.id" class="sr-only">
                      Ruolo del documento {{ doc.name }}
                    </label>
                    <select
                      [id]="'role-' + doc.id"
                      [value]="doc.role"
                      [disabled]="isVerifying()"
                      (change)="onRoleChange(doc.id, $event)"
                      class="text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    >
                      <option value="rdp">Rapporto di Prova (RDP)</option>
                      <option value="piano_campionamento">Piano di campionamento</option>
                      <option value="verbale_campionamento">Verbale di campionamento</option>
                      <option value="legenda_allegato">Legenda / Allegato</option>
                    </select>

                    <button
                      type="button"
                      [disabled]="isVerifying()"
                      (click)="removeFile(doc.id)"
                      [attr.aria-label]="'Rimuovi ' + doc.name"
                      class="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                    >
                      <mat-icon class="icon-sm">delete_outline</mat-icon>
                    </button>
                  </div>
                </div>
              }
            </div>
          </div>
        }

        <!-- Optional Parameters -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div class="space-y-1.5">
            <label for="sampling-override" class="block text-xs font-medium text-slate-700">
              Responsabilità campionamento (Controllo 6)
            </label>
            <select
              id="sampling-override"
              [formControl]="samplingOverrideControl"
              class="w-full text-sm text-slate-900 bg-white border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              <option value="auto">Rileva automaticamente dal testo dell'RDP</option>
              <option value="laboratorio">A cura del laboratorio (richiede piano + verbale)</option>
              <option value="cliente">A cura del cliente (assenza piano/verbale conforme)</option>
            </select>
          </div>

          <div class="space-y-1.5">
            <label for="legend-symbol" class="block text-xs font-medium text-slate-700">
              Simbolo di non accreditamento nell'RDP (opzionale)
            </label>
            <input
              id="legend-symbol"
              type="text"
              [formControl]="legendSymbolControl"
              placeholder="Es. * o § (vuoto = rileva da legenda)"
              class="w-full text-sm text-slate-900 bg-white border border-slate-300 rounded-lg px-3 py-2 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
        </div>

        @if (isVerifying() && verifyProgress(); as progress) {
          <div
            role="status"
            aria-live="polite"
            class="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3"
          >
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div class="flex items-center gap-2.5 min-w-0">
                <mat-icon class="icon-sm text-blue-700 animate-spin shrink-0">sync</mat-icon>
                <div class="min-w-0">
                  <p class="text-sm font-semibold text-slate-900 truncate">{{ progress.label }}</p>
                  @if (progress.detail) {
                    <p class="text-xs text-slate-500 truncate">{{ progress.detail }}</p>
                  }
                </div>
              </div>

              <div class="flex items-center gap-3 shrink-0">
                <span class="text-xs font-mono tabular-nums font-semibold text-slate-700">
                  {{ progress.percent }}%
                </span>
                <button
                  type="button"
                  (click)="cancelVerification.emit()"
                  class="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors cursor-pointer whitespace-nowrap"
                >
                  <mat-icon class="icon-sm">close</mat-icon>
                  <span>Annulla</span>
                </button>
              </div>
            </div>

            <div class="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
              <div
                class="h-full bg-blue-700 transition-all duration-300"
                [style.width.%]="progress.percent"
              ></div>
            </div>

            <ol class="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5 text-xs">
              @for (stage of progressStages; track stage.key) {
                <li
                  class="flex items-center gap-1.5"
                  [class.text-emerald-700]="isStageDone(stage.key, progress.step)"
                  [class.text-blue-700]="progress.step === stage.key"
                  [class.font-semibold]="progress.step === stage.key"
                  [class.text-slate-400]="!isStageDone(stage.key, progress.step) && progress.step !== stage.key"
                >
                  <mat-icon class="icon-sm shrink-0">
                    {{ isStageDone(stage.key, progress.step) ? 'check_circle' : (progress.step === stage.key ? 'radio_button_checked' : 'radio_button_unchecked') }}
                  </mat-icon>
                  <span class="truncate">{{ stage.label }}</span>
                </li>
              }
            </ol>
          </div>
        }

        @if (validationError() || apiError()) {
          <div
            role="alert"
            class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800"
          >
            <div class="flex items-start gap-2.5">
              <mat-icon class="icon-sm text-red-700 mt-0.5 shrink-0">error_outline</mat-icon>
              <span>{{ validationError() || apiError() }}</span>
            </div>
            @if (apiError() && !validationError() && queuedFiles().length > 0 && !isVerifying()) {
              <button
                type="button"
                (click)="submitVerification()"
                class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-800 bg-white border border-red-300 hover:bg-red-100 rounded-md whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
              >
                <mat-icon class="icon-sm">refresh</mat-icon>
                <span>Riprova</span>
              </button>
            }
          </div>
        }

        <!-- Primary Action & Demo Scenarios -->
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 pt-2 border-t border-slate-200">
          <div class="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span class="font-medium text-slate-700">Esempi pronti:</span>
            <button
              type="button"
              [disabled]="isVerifying()"
              (click)="loadDemo.emit('anomalies')"
              class="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Acque di scarico (con anomalie)
            </button>
            <button
              type="button"
              [disabled]="isVerifying()"
              (click)="loadDemo.emit('compliant')"
              class="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Emissioni (conforme)
            </button>
          </div>

          <button
            type="button"
            [disabled]="isVerifying()"
            (click)="submitVerification()"
            class="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            @if (isVerifying()) {
              <mat-icon class="icon-sm animate-spin">sync</mat-icon>
              <span>Analisi documentale in corso...</span>
            } @else {
              <mat-icon class="icon-sm">fact_check</mat-icon>
              <span>Avvia verifica formale</span>
            }
          </button>
        </div>
      </section>
    </div>
  `,
})
export class UploadWorkspace {
  private readonly api = inject(RdpApi);

  readonly scopeMetadata = input.required<AccrediaScopeMetadata>();
  readonly scopeCount = input.required<number>();
  readonly isVerifying = input<boolean>(false);
  readonly verifyProgress = input<VerificationProgressState | null>(null);
  readonly isParsingScope = input<boolean>(false);
  readonly apiError = input<string | null>(null);
  readonly scopeError = input<string | null>(null);

  readonly runVerification = output<RunVerificationEvent>();
  readonly cancelVerification = output<void>();
  readonly loadDemo = output<'anomalies' | 'compliant'>();
  readonly replaceScope = output<File>();
  readonly resetScope = output<void>();
  readonly inspectScope = output<void>();

  readonly defaultPdfUrl = DEFAULT_ACCREDIA_PDF_URL;
  readonly maxDocuments = MAX_DOCUMENTS_PER_REQUEST;
  readonly queuedFiles = signal<UploadedPdfDocument[]>([]);
  readonly isDragging = signal<boolean>(false);
  readonly validationError = signal<string | null>(null);

  readonly progressStages: {key: VerificationProgressStep; label: string}[] = [
    {key: 'validating', label: 'Validazione PDF'},
    {key: 'analyzing', label: 'Analisi parallela'},
    {key: 'continuing', label: 'Copertura totale'},
    {key: 'reconciling', label: 'Cross-check 17025'},
  ];

  readonly samplingOverrideControl = new FormControl<'auto' | 'laboratorio' | 'cliente'>('auto', {
    nonNullable: true,
  });
  readonly legendSymbolControl = new FormControl<string>('', {nonNullable: true});

  readonly hasRdpInQueue = computed(() =>
    this.queuedFiles().some((f) => f.role === 'rdp'),
  );

  readonly parallelStreamCount = computed(() => {
    const files = this.queuedFiles();
    const rdpCount = files.filter((f) => f.role === 'rdp').length;
    const hasSampling = files.some(
      (f) => f.role === 'piano_campionamento' || f.role === 'verbale_campionamento',
    );
    return Math.max(rdpCount, files.length > 0 ? 1 : 0) + (hasSampling ? 1 : 0);
  });

  readonly queueSummaryText = computed(() => {
    const files = this.queuedFiles();
    const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    const rdpCount = files.filter((f) => f.role === 'rdp').length;
    const pianoCount = files.filter((f) => f.role === 'piano_campionamento').length;
    const verbaleCount = files.filter((f) => f.role === 'verbale_campionamento').length;
    const legCount = files.filter((f) => f.role === 'legenda_allegato').length;

    const parts: string[] = [];
    if (rdpCount > 0) parts.push(`${rdpCount} RDP`);
    if (pianoCount > 0) parts.push(`${pianoCount} Piano`);
    if (verbaleCount > 0) parts.push(`${verbaleCount} Verbale`);
    if (legCount > 0) parts.push(`${legCount} Legenda`);
    parts.push(this.formatBytes(totalBytes));
    return parts.join(' · ');
  });

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(true);
  }

  onDragLeave(event: DragEvent): void {
    event.preventDefault();
    this.isDragging.set(false);
  }

  async onDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    this.isDragging.set(false);
    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      await this.addFiles(Array.from(files));
    }
  }

  async onDocumentsSelected(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    if (inputEl.files && inputEl.files.length > 0) {
      await this.addFiles(Array.from(inputEl.files));
      inputEl.value = '';
    }
  }

  onScopeFileSelected(event: Event): void {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    if (file) {
      this.replaceScope.emit(file);
      inputEl.value = '';
    }
  }

  private async addFiles(files: File[]): Promise<void> {
    this.validationError.set(null);
    const current = this.queuedFiles();
    const existingKeys = new Set(current.map((d) => `${d.name}::${d.sizeBytes}`));
    const remainingSlots = Math.max(0, this.maxDocuments - current.length);
    const eligible: File[] = [];

    for (const file of files) {
      if (!file.name.toLowerCase().endsWith('.pdf')) {
        this.validationError.set(
          `Il file "${file.name}" è stato ignorato: sono accettati solo file PDF.`,
        );
        continue;
      }
      if (file.size > MAX_PDF_SIZE_BYTES) {
        this.validationError.set(
          `Il file "${file.name}" supera il limite di 15 MB.`,
        );
        continue;
      }
      const key = `${file.name}::${file.size}`;
      if (existingKeys.has(key)) {
        continue;
      }
      if (eligible.length >= remainingSlots) {
        this.validationError.set(
          `Limite massimo di ${this.maxDocuments} file PDF per singola verifica raggiunto.`,
        );
        break;
      }
      existingKeys.add(key);
      eligible.push(file);
    }

    if (eligible.length === 0) return;

    // Parallel FileReader base64 encoding for instant multi-attachment intake
    const added = await Promise.all(
      eligible.map(async (file, idx): Promise<UploadedPdfDocument> => {
        const base64Data = await this.api.readFileAsBase64(file);
        return {
          id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name,
          sizeBytes: file.size,
          role: detectDocumentRole(file.name),
          base64Data,
        };
      }),
    );

    if (added.length > 0) {
      this.queuedFiles.update((list) => [...list, ...added]);
    }
  }

  isStageDone(
    stageKey: VerificationProgressStep,
    currentStep: VerificationProgressStep,
  ): boolean {
    const order: VerificationProgressStep[] = [
      'validating',
      'analyzing',
      'continuing',
      'reconciling',
    ];
    return order.indexOf(stageKey) < order.indexOf(currentStep);
  }

  onRoleChange(id: string, event: Event): void {
    const selectEl = event.target as HTMLSelectElement;
    const role = selectEl.value as DocumentRole;
    this.queuedFiles.update((list) =>
      list.map((doc) => (doc.id === id ? {...doc, role} : doc)),
    );
    this.validationError.set(null);
  }

  removeFile(id: string): void {
    this.queuedFiles.update((list) => list.filter((doc) => doc.id !== id));
    this.validationError.set(null);
  }

  clearAllFiles(): void {
    this.queuedFiles.set([]);
    this.validationError.set(null);
  }

  submitVerification(): void {
    const docs = this.queuedFiles();
    const error = validatePdfQueue(docs);
    if (error) {
      this.validationError.set(error);
      return;
    }
    this.validationError.set(null);
    this.runVerification.emit({
      documents: docs,
      nonAccreditedSymbolOverride: this.legendSymbolControl.value,
      samplingResponsibilityOverride: this.samplingOverrideControl.value,
    });
  }

  roleLabel(role: DocumentRole): string {
    return getDocumentRoleLabel(role);
  }

  formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
}
