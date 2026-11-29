import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import {FormControl, ReactiveFormsModule} from '@angular/forms';
import {MatIconModule} from '@angular/material/icon';
import {RdpApi} from '../../core/rdp-api';
import {
  AccreditationSortKey,
  ControlFilterMode,
  LoqFilterMode,
  LoqSortKey,
  SortDirection,
  evaluateValueAgainstLimit,
  filterAccreditationRows,
  filterControlSections,
  filterLoqRows,
  getDocumentRoleLabel,
  parseLessThanResultValue,
  sortAccreditationRows,
  sortLoqRows,
} from '../../core/rdp-rules';
import {
  ControlOutcome,
  DocumentRole,
  LoqCheckRow,
  RdpVerificationReport,
} from '../../core/rdp-types';

type ReportTab = 'controls' | 'accreditation' | 'dates_loq' | 'official_text';

@Component({
  selector: 'app-report-viewer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, ReactiveFormsModule],
  template: `
    <div class="space-y-6">
      <!-- Report Header & Traceability Strip -->
      <section class="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div class="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div class="space-y-1.5">
            <div class="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>Report di verifica formale ISO/IEC 17025</span>
              <span aria-hidden="true">·</span>
              <span class="font-mono tabular-nums">{{ formatDateTime(report().createdAtIso) }}</span>
              @if (report().isDemo) {
                <span aria-hidden="true">·</span>
                <span class="font-medium text-blue-700">Esempio dimostrativo</span>
              }
            </div>
            <h1 class="text-xl font-semibold text-slate-900 tracking-tight">
              {{ report().rdpReference }}
            </h1>
            <p class="text-sm text-slate-600">
              {{ report().sampleDescription }}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2 shrink-0 no-print">
            <button
              type="button"
              (click)="copyOfficialText()"
              class="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <mat-icon class="icon-sm">{{ copied() ? 'check' : 'content_copy' }}</mat-icon>
              <span>{{ copied() ? 'Copiato' : 'Copia report' }}</span>
            </button>

            <button
              type="button"
              (click)="downloadTxt()"
              class="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <mat-icon class="icon-sm">download</mat-icon>
              <span>Scarica .txt</span>
            </button>

            <button
              type="button"
              (click)="printReport()"
              class="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <mat-icon class="icon-sm">print</mat-icon>
              <span>Stampa / PDF</span>
            </button>
          </div>
        </div>

        <!-- Mandatory Accredia Scope Traceability Block -->
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200 text-sm">
          <div>
            <p class="text-xs text-slate-500">Certificato Accredia (Controllo 2)</p>
            <p class="font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              n. {{ report().scopeMetadata.certificateNumber }}
            </p>
            <p class="text-xs text-slate-500 mt-0.5">
              {{ report().scopeMetadata.laboratoryName }}
              @if (report().scopeMetadata.site) {
                — {{ report().scopeMetadata.site }}
              }
            </p>
          </div>
          <div>
            <p class="text-xs text-slate-500">Revisione e data scope</p>
            <p class="font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              Rev. {{ report().scopeMetadata.revision }} — {{ report().scopeMetadata.date }}
            </p>
            <p class="text-xs text-slate-500 mt-0.5 truncate">
              File: {{ report().scopeMetadata.sourceFilename }}
            </p>
          </div>
          <div>
            <p class="text-xs text-slate-500">Campionamento e legenda RDP</p>
            <p class="font-medium text-slate-900 mt-0.5">
              Campionamento: {{ responsibilityLabel(report().samplingResponsibility) }}
            </p>
            <p class="text-xs text-slate-500 mt-0.5">
              Marcatura non accr.: <span class="font-mono text-slate-800">{{ report().nonAccreditedLegendSymbol }}</span>
            </p>
          </div>
          <div>
            <p class="text-xs text-slate-500">Copertura parametri RDP</p>
            <p class="font-mono tabular-nums font-medium text-slate-900 mt-0.5">
              {{ report().accreditationMatrix.length }} / {{ totalParamsDetected() }} parametri
            </p>
            <p class="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
              Metodi ({{ report().accreditationMatrix.length }}) · LDQ ({{ report().loqChecks.length }})
            </p>
          </div>
        </div>

        <!-- 4-Column Summary Strip (clickable quick-filters for Control checks) -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden">
          <button
            type="button"
            (click)="toggleQuickFilter('compliant')"
            [attr.aria-pressed]="activeTab() === 'controls' && controlFilter() === 'compliant'"
            class="text-left p-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
            [class.bg-emerald-50]="activeTab() === 'controls' && controlFilter() === 'compliant'"
            [class.bg-white]="!(activeTab() === 'controls' && controlFilter() === 'compliant')"
            [class.hover:bg-slate-50]="!(activeTab() === 'controls' && controlFilter() === 'compliant')"
          >
            <p class="text-xs text-slate-500">Controlli conformi</p>
            <p class="text-2xl font-mono tabular-nums font-semibold text-emerald-700 mt-1">
              {{ summaryCounts().compliant }} <span class="text-xs font-normal text-slate-400">/ 7</span>
            </p>
          </button>
          <button
            type="button"
            (click)="toggleQuickFilter('anomalies')"
            [attr.aria-pressed]="activeTab() === 'controls' && controlFilter() === 'anomalies'"
            class="text-left p-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
            [class.bg-amber-50]="activeTab() === 'controls' && controlFilter() === 'anomalies'"
            [class.bg-white]="!(activeTab() === 'controls' && controlFilter() === 'anomalies')"
            [class.hover:bg-slate-50]="!(activeTab() === 'controls' && controlFilter() === 'anomalies')"
          >
            <p class="text-xs text-slate-500">Controlli con anomalie</p>
            <p class="text-2xl font-mono tabular-nums font-semibold mt-1" [class.text-amber-700]="summaryCounts().anomalousControls > 0" [class.text-slate-900]="summaryCounts().anomalousControls === 0">
              {{ summaryCounts().anomalousControls }} <span class="text-xs font-normal text-slate-400">/ 7</span>
            </p>
          </button>
          <button
            type="button"
            (click)="toggleQuickFilter('severe')"
            [attr.aria-pressed]="activeTab() === 'controls' && controlFilter() === 'severe'"
            class="text-left p-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
            [class.bg-red-50]="activeTab() === 'controls' && controlFilter() === 'severe'"
            [class.bg-white]="!(activeTab() === 'controls' && controlFilter() === 'severe')"
            [class.hover:bg-slate-50]="!(activeTab() === 'controls' && controlFilter() === 'severe')"
          >
            <p class="text-xs text-slate-500">Anomalie gravi</p>
            <p class="text-2xl font-mono tabular-nums font-semibold mt-1" [class.text-red-700]="summaryCounts().severeFindings > 0" [class.text-slate-900]="summaryCounts().severeFindings === 0">
              {{ summaryCounts().severeFindings }}
            </p>
          </button>
          <button
            type="button"
            (click)="toggleQuickFilter('unverifiable')"
            [attr.aria-pressed]="activeTab() === 'controls' && controlFilter() === 'unverifiable'"
            class="text-left p-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
            [class.bg-slate-100]="activeTab() === 'controls' && controlFilter() === 'unverifiable'"
            [class.bg-white]="!(activeTab() === 'controls' && controlFilter() === 'unverifiable')"
            [class.hover:bg-slate-50]="!(activeTab() === 'controls' && controlFilter() === 'unverifiable')"
          >
            <p class="text-xs text-slate-500">Non verificabili</p>
            <p class="text-2xl font-mono tabular-nums font-semibold text-slate-700 mt-1">
              {{ summaryCounts().unverifiable }}
            </p>
          </button>
        </div>
      </section>

      <!-- Segmented View Selector -->
      <div class="flex flex-wrap items-center justify-between gap-4 no-print">
        <div class="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg" role="tablist" aria-label="Sezioni del report">
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="activeTab() === 'controls'"
            (click)="activeTab.set('controls')"
            class="px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            [class.bg-white]="activeTab() === 'controls'"
            [class.text-slate-900]="activeTab() === 'controls'"
            [class.shadow-sm]="activeTab() === 'controls'"
            [class.text-slate-600]="activeTab() !== 'controls'"
            [class.hover:text-slate-900]="activeTab() !== 'controls'"
          >
            Report 7 controlli
          </button>
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="activeTab() === 'accreditation'"
            (click)="activeTab.set('accreditation')"
            class="px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            [class.bg-white]="activeTab() === 'accreditation'"
            [class.text-slate-900]="activeTab() === 'accreditation'"
            [class.shadow-sm]="activeTab() === 'accreditation'"
            [class.text-slate-600]="activeTab() !== 'accreditation'"
            [class.hover:text-slate-900]="activeTab() !== 'accreditation'"
          >
            Metodi e accreditamento ({{ report().accreditationMatrix.length }})
          </button>
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="activeTab() === 'dates_loq'"
            (click)="activeTab.set('dates_loq')"
            class="px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            [class.bg-white]="activeTab() === 'dates_loq'"
            [class.text-slate-900]="activeTab() === 'dates_loq'"
            [class.shadow-sm]="activeTab() === 'dates_loq'"
            [class.text-slate-600]="activeTab() !== 'dates_loq'"
            [class.hover:text-slate-900]="activeTab() !== 'dates_loq'"
          >
            Date e regola LDQ ({{ report().loqChecks.length }})
          </button>
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="activeTab() === 'official_text'"
            (click)="activeTab.set('official_text')"
            class="px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            [class.bg-white]="activeTab() === 'official_text'"
            [class.text-slate-900]="activeTab() === 'official_text'"
            [class.shadow-sm]="activeTab() === 'official_text'"
            [class.text-slate-600]="activeTab() !== 'official_text'"
            [class.hover:text-slate-900]="activeTab() !== 'official_text'"
          >
            Testo ufficiale
          </button>
        </div>

        <div class="text-xs text-slate-500">
          Documenti analizzati:
          @for (doc of report().uploadedDocumentNames; track doc.name; let last = $last) {
            <span class="font-medium text-slate-700">{{ doc.name }}</span>
            <span class="text-slate-400"> ({{ roleLabel(doc.role) }})</span>@if (!last) {<span>, </span>}
          }
        </div>
      </div>

      <!-- Visual Highlighting Legend & Toggle Strip -->
      @if (activeTab() !== 'official_text') {
        <div
          class="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs no-print"
          role="region"
          aria-label="Legenda evidenziazione non conformità"
        >
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-slate-600">
            <span class="font-semibold text-slate-800">Legenda evidenziazione:</span>
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-sm bg-red-100 border border-red-300 shrink-0" aria-hidden="true"></span>
              <span>Anomalia grave / Fuori limite</span>
            </span>
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-sm bg-amber-100 border border-amber-300 shrink-0" aria-hidden="true"></span>
              <span>Anomalia / Mancata verifica LDQ</span>
            </span>
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-sm bg-slate-100 border border-slate-300 shrink-0" aria-hidden="true"></span>
              <span>Non verificabile / Minore</span>
            </span>
            <span class="inline-flex items-center gap-1.5">
              <span class="w-3 h-3 rounded-sm bg-white border border-slate-300 shrink-0" aria-hidden="true"></span>
              <span>Conforme</span>
            </span>
          </div>

          <button
            type="button"
            (click)="toggleHighlighting()"
            [attr.aria-pressed]="highlightNonConformities()"
            class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            [class.bg-slate-900]="highlightNonConformities()"
            [class.text-white]="highlightNonConformities()"
            [class.border-slate-900]="highlightNonConformities()"
            [class.bg-white]="!highlightNonConformities()"
            [class.text-slate-700]="!highlightNonConformities()"
            [class.border-slate-300]="!highlightNonConformities()"
            [class.hover:bg-slate-50]="!highlightNonConformities()"
          >
            <mat-icon class="icon-sm">{{ highlightNonConformities() ? 'visibility' : 'visibility_off' }}</mat-icon>
            <span>{{ highlightNonConformities() ? 'Evidenziazione attiva' : 'Evidenziazione disattiva' }}</span>
          </button>
        </div>
      }

      <!-- Tab 1: 7 Controls Structured Report -->
      @if (activeTab() === 'controls') {
        <section class="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <!-- Controls Filter Bar -->
          <div class="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 no-print">
            <div class="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Filtra controlli per esito">
              <button
                type="button"
                (click)="controlFilter.set('all')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="controlFilter() === 'all'"
                [class.text-slate-900]="controlFilter() === 'all'"
                [class.shadow-sm]="controlFilter() === 'all'"
                [class.text-slate-600]="controlFilter() !== 'all'"
                [class.hover:text-slate-900]="controlFilter() !== 'all'"
              >
                Tutti ({{ report().controls.length }})
              </button>
              <button
                type="button"
                (click)="controlFilter.set('anomalies')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="controlFilter() === 'anomalies'"
                [class.text-slate-900]="controlFilter() === 'anomalies'"
                [class.shadow-sm]="controlFilter() === 'anomalies'"
                [class.text-slate-600]="controlFilter() !== 'anomalies'"
                [class.hover:text-slate-900]="controlFilter() !== 'anomalies'"
              >
                Anomalie ({{ summaryCounts().anomalousControls }})
              </button>
              <button
                type="button"
                (click)="controlFilter.set('severe')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="controlFilter() === 'severe'"
                [class.text-red-700]="controlFilter() === 'severe'"
                [class.shadow-sm]="controlFilter() === 'severe'"
                [class.text-slate-600]="controlFilter() !== 'severe'"
                [class.hover:text-slate-900]="controlFilter() !== 'severe'"
              >
                Solo gravi ({{ summaryCounts().severeFindings }})
              </button>
              <button
                type="button"
                (click)="controlFilter.set('compliant')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="controlFilter() === 'compliant'"
                [class.text-slate-900]="controlFilter() === 'compliant'"
                [class.shadow-sm]="controlFilter() === 'compliant'"
                [class.text-slate-600]="controlFilter() !== 'compliant'"
                [class.hover:text-slate-900]="controlFilter() !== 'compliant'"
              >
                Conformi ({{ summaryCounts().compliant }})
              </button>
              <button
                type="button"
                (click)="controlFilter.set('unverifiable')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="controlFilter() === 'unverifiable'"
                [class.text-slate-900]="controlFilter() === 'unverifiable'"
                [class.shadow-sm]="controlFilter() === 'unverifiable'"
                [class.text-slate-600]="controlFilter() !== 'unverifiable'"
                [class.hover:text-slate-900]="controlFilter() !== 'unverifiable'"
              >
                Non verificabili ({{ summaryCounts().unverifiable }})
              </button>
            </div>

            <div class="flex items-center gap-3">
              <div class="relative flex-1 sm:w-72">
                <label for="controls-search" class="sr-only">Cerca tra le verifiche rilevate</label>
                <mat-icon class="icon-sm text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                  search
                </mat-icon>
                <input
                  id="controls-search"
                  type="search"
                  [formControl]="controlSearchControl"
                  (input)="controlSearchQuery.set(controlSearchControl.value)"
                  placeholder="Cerca parametro, pagina, nota..."
                  class="w-full pl-9 pr-3 py-1.5 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <span class="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                {{ filteredControls().length }} / {{ report().controls.length }}
              </span>
            </div>
          </div>

          <!-- Navigable 7-Controls Header Index -->
          <nav
            aria-label="Indice navigabile dei 7 controlli"
            class="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center gap-1.5 overflow-x-auto no-print"
          >
            @for (navCtrl of report().controls; track navCtrl.controlNumber) {
              <button
                type="button"
                (click)="jumpToControl(navCtrl.controlNumber)"
                class="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 bg-white text-slate-700 hover:border-slate-400 hover:text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span class="font-mono tabular-nums text-slate-400">0{{ navCtrl.controlNumber }}</span>
                <span>{{ shortControlLabel(navCtrl.controlNumber) }}</span>
                <mat-icon
                  class="icon-sm"
                  [class.text-red-700]="hasSevereFinding(navCtrl)"
                  [class.text-amber-700]="!hasSevereFinding(navCtrl) && navCtrl.outcome === 'ANOMALIA'"
                  [class.text-emerald-700]="!hasSevereFinding(navCtrl) && navCtrl.outcome === 'CONFORME'"
                  [class.text-slate-500]="!hasSevereFinding(navCtrl) && navCtrl.outcome === 'NON VERIFICABILE'"
                >
                  {{ hasSevereFinding(navCtrl) ? 'gpp_bad' : outcomeIcon(navCtrl.outcome) }}
                </mat-icon>
              </button>
            }
          </nav>

          @if (filteredControls().length === 0) {
            <div class="p-10 text-center space-y-2">
              <p class="text-sm font-medium text-slate-700">
                Nessuna verifica corrisponde ai filtri selezionati
              </p>
              <button
                type="button"
                (click)="resetControlFilters()"
                class="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                Reimposta filtri
              </button>
            </div>
          } @else {
            <div class="divide-y divide-slate-200">
              @for (ctrl of filteredControls(); track ctrl.controlNumber) {
                <article
                  [id]="'controllo-' + ctrl.controlNumber"
                  class="scroll-mt-20"
                >
                  <!-- Navigable Section Header -->
                  <div class="px-6 py-4 bg-slate-50/60 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div class="flex items-baseline gap-3">
                      <span class="text-xs font-mono tabular-nums font-semibold text-slate-400">
                        0{{ ctrl.controlNumber }}.
                      </span>
                      <h2 class="text-sm sm:text-base font-semibold text-slate-900">
                        {{ ctrl.title }}
                      </h2>
                    </div>

                    <div
                      class="inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
                      [class.text-red-700]="hasSevereFinding(ctrl)"
                      [class.text-amber-700]="!hasSevereFinding(ctrl) && ctrl.outcome === 'ANOMALIA'"
                      [class.text-emerald-700]="!hasSevereFinding(ctrl) && ctrl.outcome === 'CONFORME'"
                      [class.text-slate-500]="!hasSevereFinding(ctrl) && ctrl.outcome === 'NON VERIFICABILE'"
                    >
                      <mat-icon class="icon-sm">{{ hasSevereFinding(ctrl) ? 'gpp_bad' : outcomeIcon(ctrl.outcome) }}</mat-icon>
                      <span>{{ ctrl.outcome }}</span>
                      @if (ctrl.findings.length > 0) {
                        <span class="font-mono tabular-nums text-slate-500 font-normal">
                          ({{ ctrl.findings.length }})
                        </span>
                      }
                    </div>
                  </div>

                  <div class="p-6 space-y-4">
                    @if (ctrl.outcome === 'CONFORME' && ctrl.findings.length === 0) {
                      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <p class="text-sm text-emerald-800">
                          Conforme — <span class="text-slate-600">{{ ctrl.summary }}</span>
                        </p>
                        @if (ctrl.controlNumber === 2 && report().accreditationMatrix.length > 0) {
                          <button
                            type="button"
                            (click)="openAccreditationTable()"
                            class="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 cursor-pointer no-print"
                          >
                            <mat-icon class="icon-sm">table_view</mat-icon>
                            <span>Matrice metodi completa ({{ report().accreditationMatrix.length }} parametri)</span>
                          </button>
                        }
                        @if (ctrl.controlNumber === 5 && report().loqChecks.length > 0) {
                          <button
                            type="button"
                            (click)="openLoqTable()"
                            class="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 cursor-pointer no-print"
                          >
                            <mat-icon class="icon-sm">table_view</mat-icon>
                            <span>Tabella LDQ completa ({{ report().loqChecks.length }} parametri)</span>
                          </button>
                        }
                      </div>
                    } @else {
                      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        @if (ctrl.summary) {
                          <p class="text-sm text-slate-600">{{ ctrl.summary }}</p>
                        }
                        @if (ctrl.controlNumber === 2 && report().accreditationMatrix.length > 0) {
                          <button
                            type="button"
                            (click)="openAccreditationTable()"
                            class="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 cursor-pointer no-print"
                          >
                            <mat-icon class="icon-sm">table_view</mat-icon>
                            <span>Matrice metodi completa ({{ report().accreditationMatrix.length }} parametri)</span>
                          </button>
                        }
                        @if (ctrl.controlNumber === 5 && report().loqChecks.length > 0) {
                          <button
                            type="button"
                            (click)="openLoqTable()"
                            class="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-900 whitespace-nowrap shrink-0 cursor-pointer no-print"
                          >
                            <mat-icon class="icon-sm">table_view</mat-icon>
                            <span>Tabella LDQ completa ({{ report().loqChecks.length }} parametri)</span>
                          </button>
                        }
                      </div>

                      @if (ctrl.findings.length > 0) {
                        <div class="border border-slate-200 rounded-lg overflow-x-auto">
                          <table class="w-full text-left border-collapse text-xs sm:text-sm">
                            <thead>
                              <tr class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                                <th scope="col" class="py-2.5 px-3.5 w-48">Posizione</th>
                                <th scope="col" class="py-2.5 px-3.5 w-36">Gravità</th>
                                <th scope="col" class="py-2.5 px-3.5">Descrizione anomalia</th>
                                <th scope="col" class="py-2.5 px-3.5 w-48">Dato atteso</th>
                                <th scope="col" class="py-2.5 px-3.5 w-48">Dato trovato</th>
                              </tr>
                            </thead>
                            <tbody class="divide-y divide-slate-200">
                              @for (finding of ctrl.findings; track finding.id) {
                                <tr
                                  class="align-top transition-colors"
                                  [class.bg-red-50]="highlightNonConformities() && finding.severity === 'GRAVE'"
                                  [class.bg-amber-50]="highlightNonConformities() && finding.severity === 'MEDIA'"
                                  [class.bg-slate-50]="highlightNonConformities() && finding.severity === 'INFORMATIVA'"
                                  [class.hover:bg-slate-50]="!highlightNonConformities()"
                                >
                                  <td class="py-3 px-3.5 font-mono text-xs font-medium text-slate-900">
                                    {{ finding.location }}
                                  </td>
                                  <td class="py-3 px-3.5 whitespace-nowrap">
                                    <span
                                      class="inline-flex items-center gap-1 text-xs font-semibold"
                                      [class.text-red-700]="finding.severity === 'GRAVE'"
                                      [class.text-amber-700]="finding.severity === 'MEDIA'"
                                      [class.text-slate-600]="finding.severity === 'INFORMATIVA'"
                                    >
                                      <mat-icon class="icon-sm">
                                        {{ finding.severity === 'GRAVE' ? 'gpp_bad' : (finding.severity === 'MEDIA' ? 'warning_amber' : 'info_outline') }}
                                      </mat-icon>
                                      <span>
                                        {{ finding.severity === 'GRAVE' ? 'GRAVE' : (finding.severity === 'MEDIA' ? 'ANOMALIA' : 'MINORE') }}
                                      </span>
                                    </span>
                                  </td>
                                  <td class="py-3 px-3.5 text-slate-800 leading-relaxed">
                                    {{ finding.description }}
                                  </td>
                                  <td class="py-3 px-3.5 font-mono text-xs text-slate-800 leading-relaxed">
                                    {{ finding.expected }}
                                  </td>
                                  <td
                                    class="py-3 px-3.5 font-mono text-xs leading-relaxed"
                                    [class.bg-red-100]="highlightNonConformities() && finding.severity === 'GRAVE'"
                                    [class.text-red-900]="highlightNonConformities() && finding.severity === 'GRAVE'"
                                    [class.font-semibold]="highlightNonConformities() && (finding.severity === 'GRAVE' || finding.severity === 'MEDIA')"
                                    [class.bg-amber-100]="highlightNonConformities() && finding.severity === 'MEDIA'"
                                    [class.text-amber-900]="highlightNonConformities() && finding.severity === 'MEDIA'"
                                    [class.text-slate-900]="!(highlightNonConformities() && (finding.severity === 'GRAVE' || finding.severity === 'MEDIA'))"
                                  >
                                    {{ finding.found }}
                                  </td>
                                </tr>
                              }
                            </tbody>
                          </table>
                        </div>
                      }
                    }

                    @if (ctrl.technicalLimitNote) {
                      <p class="text-xs text-slate-500 pt-1">
                        {{ ctrl.technicalLimitNote }}
                      </p>
                    }
                  </div>
                </article>
              }
            </div>
          }
        </section>
      }

      <!-- Tab 2: Accreditation Cross-Check Matrix (Control 2) -->
      @if (activeTab() === 'accreditation') {
        <section class="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div class="p-5 border-b border-slate-200 space-y-4">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 class="text-base font-semibold text-slate-900">
                  Matrice Metodi e Accreditamento su tutti i parametri (Controllo 2)
                </h2>
                <p class="text-xs text-slate-500 mt-0.5">
                  Verifica estesa a tutti i {{ report().accreditationMatrix.length }} parametri dell'RDP — confronto parametro + matrice + metodo con Scope Accredia Rev. {{ report().scopeMetadata.revision }} ({{ report().scopeMetadata.date }})
                </p>
              </div>
              <span class="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                {{ filteredAccreditationMatrix().length }} / {{ report().accreditationMatrix.length }} parametri
              </span>
            </div>

            @if (report().accreditationMatrix.length > 0) {
              <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3 no-print">
                <div class="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Filtra matrice accreditamento">
                  <button
                    type="button"
                    (click)="accreditationFilter.set('all')"
                    class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    [class.bg-white]="accreditationFilter() === 'all'"
                    [class.text-slate-900]="accreditationFilter() === 'all'"
                    [class.shadow-sm]="accreditationFilter() === 'all'"
                    [class.text-slate-600]="accreditationFilter() !== 'all'"
                    [class.hover:text-slate-900]="accreditationFilter() !== 'all'"
                  >
                    Tutte ({{ report().accreditationMatrix.length }})
                  </button>
                  <button
                    type="button"
                    (click)="accreditationFilter.set('severe')"
                    class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    [class.bg-white]="accreditationFilter() === 'severe'"
                    [class.text-red-700]="accreditationFilter() === 'severe'"
                    [class.shadow-sm]="accreditationFilter() === 'severe'"
                    [class.text-slate-600]="accreditationFilter() !== 'severe'"
                    [class.hover:text-slate-900]="accreditationFilter() !== 'severe'"
                  >
                    Solo gravi ({{ accreditationCounts().severe }})
                  </button>
                  <button
                    type="button"
                    (click)="accreditationFilter.set('anomalies')"
                    class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    [class.bg-white]="accreditationFilter() === 'anomalies'"
                    [class.text-slate-900]="accreditationFilter() === 'anomalies'"
                    [class.shadow-sm]="accreditationFilter() === 'anomalies'"
                    [class.text-slate-600]="accreditationFilter() !== 'anomalies'"
                    [class.hover:text-slate-900]="accreditationFilter() !== 'anomalies'"
                  >
                    Anomalie ({{ accreditationCounts().anomalies }})
                  </button>
                  <button
                    type="button"
                    (click)="accreditationFilter.set('compliant')"
                    class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    [class.bg-white]="accreditationFilter() === 'compliant'"
                    [class.text-slate-900]="accreditationFilter() === 'compliant'"
                    [class.shadow-sm]="accreditationFilter() === 'compliant'"
                    [class.text-slate-600]="accreditationFilter() !== 'compliant'"
                    [class.hover:text-slate-900]="accreditationFilter() !== 'compliant'"
                  >
                    Conformi ({{ accreditationCounts().compliant }})
                  </button>
                  <button
                    type="button"
                    (click)="accreditationFilter.set('unverifiable')"
                    class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    [class.bg-white]="accreditationFilter() === 'unverifiable'"
                    [class.text-slate-900]="accreditationFilter() === 'unverifiable'"
                    [class.shadow-sm]="accreditationFilter() === 'unverifiable'"
                    [class.text-slate-600]="accreditationFilter() !== 'unverifiable'"
                    [class.hover:text-slate-900]="accreditationFilter() !== 'unverifiable'"
                  >
                    Non verificabili ({{ accreditationCounts().unverifiable }})
                  </button>
                </div>

                <div class="relative flex-1 sm:w-64 lg:max-w-xs">
                  <label for="accreditation-search" class="sr-only">Cerca nella matrice accreditamento</label>
                  <mat-icon class="icon-sm text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                    search
                  </mat-icon>
                  <input
                    id="accreditation-search"
                    type="search"
                    [formControl]="accreditationSearchControl"
                    (input)="accreditationSearchQuery.set(accreditationSearchControl.value)"
                    placeholder="Cerca parametro, matrice o metodo..."
                    class="w-full pl-9 pr-3 py-1.5 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
              </div>
            }
          </div>

          @if (report().accreditationMatrix.length === 0) {
            <div class="p-8 text-center text-sm text-slate-500">
              Nessun risultato analitico estratto per la matrice di cross-check.
            </div>
          } @else if (filteredAccreditationMatrix().length === 0) {
            <div class="p-10 text-center space-y-2">
              <p class="text-sm font-medium text-slate-700">
                Nessuna prova corrisponde ai filtri selezionati
              </p>
              <button
                type="button"
                (click)="resetAccreditationFilters()"
                class="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
              >
                Reimposta filtri
              </button>
            </div>
          } @else {
            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse text-sm">
                <thead>
                  <tr class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                    <th scope="col" class="py-3 px-4" [attr.aria-sort]="ariaSort(accreditationSortKey(), accreditationSortDir(), 'parameter')">
                      <button
                        type="button"
                        (click)="toggleAccreditationSort('parameter')"
                        class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                      >
                        <span>Parametro / Pag.</span>
                        <mat-icon class="icon-sm text-slate-400">{{ sortIcon(accreditationSortKey(), accreditationSortDir(), 'parameter') }}</mat-icon>
                      </button>
                    </th>
                    <th scope="col" class="py-3 px-4" [attr.aria-sort]="ariaSort(accreditationSortKey(), accreditationSortDir(), 'rdpMatrix')">
                      <button
                        type="button"
                        (click)="toggleAccreditationSort('rdpMatrix')"
                        class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                      >
                        <span>Matrice RDP</span>
                        <mat-icon class="icon-sm text-slate-400">{{ sortIcon(accreditationSortKey(), accreditationSortDir(), 'rdpMatrix') }}</mat-icon>
                      </button>
                    </th>
                    <th scope="col" class="py-3 px-4">Metodo RDP</th>
                    <th scope="col" class="py-3 px-4">Marcatura</th>
                    <th scope="col" class="py-3 px-4">Riga Scope Accredia</th>
                    <th scope="col" class="py-3 px-4" [attr.aria-sort]="ariaSort(accreditationSortKey(), accreditationSortDir(), 'outcome')">
                      <button
                        type="button"
                        (click)="toggleAccreditationSort('outcome')"
                        class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                      >
                        <span>Esito</span>
                        <mat-icon class="icon-sm text-slate-400">{{ sortIcon(accreditationSortKey(), accreditationSortDir(), 'outcome') }}</mat-icon>
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-200">
                  @for (row of filteredAccreditationMatrix(); track $index + '-' + row.parameter + '-' + row.page) {
                    <tr
                      class="align-top transition-colors"
                      [class.bg-red-50]="highlightNonConformities() && row.severity === 'GRAVE'"
                      [class.bg-amber-50]="highlightNonConformities() && row.severity !== 'GRAVE' && row.outcome === 'ANOMALIA'"
                      [class.bg-slate-50]="highlightNonConformities() && row.outcome === 'NON VERIFICABILE'"
                      [class.hover:bg-slate-50]="!highlightNonConformities() || row.outcome === 'CONFORME'"
                    >
                      <td class="py-3.5 px-4">
                        <p class="font-medium text-slate-900">{{ row.parameter }}</p>
                        <p class="text-xs text-slate-500 font-mono mt-0.5">{{ row.page }}</p>
                      </td>
                      <td class="py-3.5 px-4 text-slate-700">{{ row.rdpMatrix }}</td>
                      <td
                        class="py-3.5 px-4 font-mono text-xs"
                        [class.bg-red-100]="highlightNonConformities() && row.severity === 'GRAVE'"
                        [class.text-red-900]="highlightNonConformities() && row.severity === 'GRAVE'"
                        [class.font-semibold]="highlightNonConformities() && row.severity === 'GRAVE'"
                        [class.text-slate-800]="!(highlightNonConformities() && row.severity === 'GRAVE')"
                      >
                        {{ row.rdpMethod }}
                      </td>
                      <td
                        class="py-3.5 px-4 font-mono text-xs"
                        [class.bg-red-100]="highlightNonConformities() && row.severity === 'GRAVE'"
                        [class.text-red-900]="highlightNonConformities() && row.severity === 'GRAVE'"
                        [class.bg-amber-100]="highlightNonConformities() && row.severity !== 'GRAVE' && row.outcome === 'ANOMALIA'"
                        [class.text-amber-900]="highlightNonConformities() && row.severity !== 'GRAVE' && row.outcome === 'ANOMALIA'"
                        [class.font-semibold]="highlightNonConformities() && row.outcome === 'ANOMALIA'"
                        [class.text-slate-700]="!(highlightNonConformities() && row.outcome === 'ANOMALIA')"
                      >
                        <span>{{ row.markedAsNonAccredited ? row.markerDetected : 'Nessuna' }}</span>
                        @if (row.severity === 'GRAVE' && !row.markedAsNonAccredited) {
                          <span class="block font-sans text-[11px] font-semibold text-red-700 mt-0.5">
                            Marcatura mancante
                          </span>
                        } @else if (row.severity !== 'GRAVE' && row.outcome === 'ANOMALIA' && row.markedAsNonAccredited) {
                          <span class="block font-sans text-[11px] font-semibold text-amber-800 mt-0.5">
                            Sotto-dichiarato
                          </span>
                        }
                      </td>
                      <td class="py-3.5 px-4 text-xs text-slate-700">
                        @if (row.matchedScopeMethod) {
                          <p class="font-mono text-slate-900">{{ row.matchedScopeMethod }}</p>
                          <p class="text-slate-500 mt-0.5">
                            {{ row.matchedScopeMatrix }}
                            @if (row.assimilableNoteUsed) {
                              <span> · nota (1) assimilabile</span>
                            }
                            @if (row.scopeSuspended) {
                              <span class="text-red-700 font-semibold"> · SOSPESA (*)</span>
                            }
                          </p>
                        } @else {
                          <span class="text-slate-500">Assente dallo scope allegato</span>
                        }
                      </td>
                      <td class="py-3.5 px-4">
                        <div
                          class="inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap"
                          [class.text-red-700]="row.severity === 'GRAVE'"
                          [class.text-amber-700]="row.severity !== 'GRAVE' && row.outcome === 'ANOMALIA'"
                          [class.text-emerald-700]="row.severity !== 'GRAVE' && row.outcome === 'CONFORME'"
                          [class.text-slate-500]="row.severity !== 'GRAVE' && row.outcome === 'NON VERIFICABILE'"
                        >
                          <mat-icon class="icon-sm">{{ row.severity === 'GRAVE' ? 'gpp_bad' : outcomeIcon(row.outcome) }}</mat-icon>
                          <span>{{ row.severity === 'GRAVE' ? 'ANOMALIA GRAVE' : row.outcome }}</span>
                        </div>
                        <p class="text-xs text-slate-600 mt-1 max-w-xs">{{ row.note }}</p>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>
      }

      <!-- Tab 3: Date Timeline & LOQ Rule (Controls 3 & 5) -->
      @if (activeTab() === 'dates_loq') {
        <div class="space-y-6">
          <!-- Date Chronology -->
          <section class="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="p-5 border-b border-slate-200">
              <h2 class="text-base font-semibold text-slate-900">
                Sequenza cronologica date (Controllo 3)
              </h2>
              <p class="text-xs text-slate-500 mt-0.5">
                Verifica: Prelievo &le; Ingresso campione &le; Inizio analisi &le; Fine analisi &le; Emissione RDP
              </p>
            </div>

            @if (report().dateTimeline.length === 0) {
              <div class="p-6 text-sm text-slate-500">
                Nessuna data strutturata estratta dal documento.
              </div>
            } @else {
              <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th scope="col" class="py-3 px-4">Fase documentale</th>
                      <th scope="col" class="py-3 px-4">Data / Ora</th>
                      <th scope="col" class="py-3 px-4">Fonte</th>
                      <th scope="col" class="py-3 px-4">Esito</th>
                      <th scope="col" class="py-3 px-4">Note</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-200">
                    @for (entry of report().dateTimeline; track entry.label + entry.displayValue) {
                      <tr
                        class="transition-colors"
                        [class.bg-red-50]="highlightNonConformities() && entry.status === 'anomalia'"
                        [class.bg-slate-50]="highlightNonConformities() && entry.status === 'non_verificabile'"
                        [class.hover:bg-slate-50]="!highlightNonConformities() || entry.status === 'ok'"
                      >
                        <td class="py-3 px-4 font-medium text-slate-900">
                          {{ entry.label }}
                        </td>
                        <td
                          class="py-3 px-4 font-mono tabular-nums font-semibold whitespace-nowrap"
                          [class.bg-red-100]="highlightNonConformities() && entry.status === 'anomalia'"
                          [class.text-red-900]="highlightNonConformities() && entry.status === 'anomalia'"
                          [class.text-slate-900]="!(highlightNonConformities() && entry.status === 'anomalia')"
                        >
                          {{ entry.displayValue }}
                        </td>
                        <td class="py-3 px-4 text-xs text-slate-600">
                          {{ entry.source }}
                        </td>
                        <td class="py-3 px-4 whitespace-nowrap">
                          <span
                            class="inline-flex items-center gap-1 text-xs font-semibold"
                            [class.text-emerald-700]="entry.status === 'ok'"
                            [class.text-red-700]="entry.status === 'anomalia'"
                            [class.text-slate-500]="entry.status === 'non_verificabile'"
                          >
                            <mat-icon class="icon-sm">
                              {{ entry.status === 'ok' ? 'check_circle_outline' : (entry.status === 'anomalia' ? 'error_outline' : 'help_outline') }}
                            </mat-icon>
                            <span>
                              {{ entry.status === 'ok' ? 'Coerente' : (entry.status === 'anomalia' ? 'Anomalia' : 'N/V') }}
                            </span>
                          </span>
                        </td>
                        <td class="py-3 px-4 text-xs" [class.text-red-700]="entry.status === 'anomalia'" [class.font-medium]="entry.status === 'anomalia'" [class.text-slate-500]="entry.status !== 'anomalia'">
                          {{ entry.note || '—' }}
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>

          <!-- LDQ / LOQ Rule Table (All Parameters) -->
          <section class="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div class="p-5 border-b border-slate-200 space-y-4">
              <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
                <div>
                  <h2 class="text-base font-semibold text-slate-900">
                    Verifica Regola LDQ / LOQ e valori fuori limite (Controlli 4 e 5)
                  </h2>
                  <p class="text-xs text-slate-500 mt-0.5">
                    Verifica estesa a tutti i parametri dell'RDP: LDQ / LOQ e valori &ldquo;&lt; X&rdquo; &le; Limite di legge / 10, con evidenziazione dei valori fuori limite
                  </p>
                </div>
                @if (normalizedLoqChecks().length > 0) {
                  <p class="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
                    {{ filteredLoqChecks().length }} / {{ normalizedLoqChecks().length }} parametri mostrati
                  </p>
                }
              </div>

              @if (normalizedLoqChecks().length > 0) {
                <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3 no-print">
                  <div class="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Filtra verifiche LDQ e valori fuori limite">
                    <button
                      type="button"
                      (click)="loqFilter.set('all')"
                      class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                      [class.bg-white]="loqFilter() === 'all'"
                      [class.text-slate-900]="loqFilter() === 'all'"
                      [class.shadow-sm]="loqFilter() === 'all'"
                      [class.text-slate-600]="loqFilter() !== 'all'"
                      [class.hover:text-slate-900]="loqFilter() !== 'all'"
                    >
                      Tutti ({{ normalizedLoqChecks().length }})
                    </button>
                    <button
                      type="button"
                      (click)="loqFilter.set('out_of_limit')"
                      class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                      [class.bg-white]="loqFilter() === 'out_of_limit'"
                      [class.text-red-700]="loqFilter() === 'out_of_limit'"
                      [class.shadow-sm]="loqFilter() === 'out_of_limit'"
                      [class.text-slate-600]="loqFilter() !== 'out_of_limit'"
                      [class.hover:text-slate-900]="loqFilter() !== 'out_of_limit'"
                    >
                      Fuori limite ({{ loqCounts().outOfLimit }})
                    </button>
                    <button
                      type="button"
                      (click)="loqFilter.set('anomalies')"
                      class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                      [class.bg-white]="loqFilter() === 'anomalies'"
                      [class.text-amber-800]="loqFilter() === 'anomalies'"
                      [class.shadow-sm]="loqFilter() === 'anomalies'"
                      [class.text-slate-600]="loqFilter() !== 'anomalies'"
                      [class.hover:text-slate-900]="loqFilter() !== 'anomalies'"
                    >
                      Anomalie LDQ ({{ loqCounts().anomalies }})
                    </button>
                    <button
                      type="button"
                      (click)="loqFilter.set('compliant')"
                      class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                      [class.bg-white]="loqFilter() === 'compliant'"
                      [class.text-slate-900]="loqFilter() === 'compliant'"
                      [class.shadow-sm]="loqFilter() === 'compliant'"
                      [class.text-slate-600]="loqFilter() !== 'compliant'"
                      [class.hover:text-slate-900]="loqFilter() !== 'compliant'"
                    >
                      Conformi ({{ loqCounts().compliant }})
                    </button>
                    <button
                      type="button"
                      (click)="loqFilter.set('unverifiable')"
                      class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                      [class.bg-white]="loqFilter() === 'unverifiable'"
                      [class.text-slate-900]="loqFilter() === 'unverifiable'"
                      [class.shadow-sm]="loqFilter() === 'unverifiable'"
                      [class.text-slate-600]="loqFilter() !== 'unverifiable'"
                      [class.hover:text-slate-900]="loqFilter() !== 'unverifiable'"
                    >
                      Non verificabili ({{ loqCounts().unverifiable }})
                    </button>
                  </div>

                  <div class="relative flex-1 sm:w-64 lg:max-w-xs">
                    <label for="loq-search" class="sr-only">Cerca parametro nella tabella LDQ</label>
                    <mat-icon class="icon-sm text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                      search
                    </mat-icon>
                    <input
                      id="loq-search"
                      type="search"
                      [formControl]="loqSearchControl"
                      (input)="loqSearchQuery.set(loqSearchControl.value)"
                      placeholder="Cerca parametro, metodo o pagina..."
                      class="w-full pl-9 pr-3 py-1.5 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                </div>
              }
            </div>

            @if (report().loqChecks.length === 0) {
              <div class="p-6 text-sm text-slate-500">
                Nessun parametro analitico estratto per la verifica LDQ / LOQ.
              </div>
            } @else if (filteredLoqChecks().length === 0) {
              <div class="p-10 text-center space-y-2">
                <p class="text-sm font-medium text-slate-700">
                  Nessun parametro LDQ corrisponde ai filtri selezionati
                </p>
                <button
                  type="button"
                  (click)="resetLoqFilters()"
                  class="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
                >
                  Reimposta filtri
                </button>
              </div>
            } @else {
              <div class="overflow-x-auto">
                <table class="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr class="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <th scope="col" class="py-3 px-4" [attr.aria-sort]="ariaSort(loqSortKey(), loqSortDir(), 'parameter')">
                        <button
                          type="button"
                          (click)="toggleLoqSort('parameter')"
                          class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                        >
                          <span>Parametro</span>
                          <mat-icon class="icon-sm text-slate-400">{{ sortIcon(loqSortKey(), loqSortDir(), 'parameter') }}</mat-icon>
                        </button>
                      </th>
                      <th scope="col" class="py-3 px-4 text-right whitespace-nowrap">Valore</th>
                      <th scope="col" class="py-3 px-4 text-right" [attr.aria-sort]="ariaSort(loqSortKey(), loqSortDir(), 'loqValue')">
                        <button
                          type="button"
                          (click)="toggleLoqSort('loqValue')"
                          class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap ml-auto"
                        >
                          <span>LDQ / LOQ</span>
                          <mat-icon class="icon-sm text-slate-400">{{ sortIcon(loqSortKey(), loqSortDir(), 'loqValue') }}</mat-icon>
                        </button>
                      </th>
                      <th scope="col" class="py-3 px-4 text-right" [attr.aria-sort]="ariaSort(loqSortKey(), loqSortDir(), 'legalLimitValue')">
                        <button
                          type="button"
                          (click)="toggleLoqSort('legalLimitValue')"
                          class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap ml-auto"
                        >
                          <span>Limite nel PDF</span>
                          <mat-icon class="icon-sm text-slate-400">{{ sortIcon(loqSortKey(), loqSortDir(), 'legalLimitValue') }}</mat-icon>
                        </button>
                      </th>
                      <th scope="col" class="py-3 px-4 text-right whitespace-nowrap">Soglia (Lim/10)</th>
                      <th scope="col" class="py-3 px-4 text-right" [attr.aria-sort]="ariaSort(loqSortKey(), loqSortDir(), 'ratioPercent')">
                        <button
                          type="button"
                          (click)="toggleLoqSort('ratioPercent')"
                          class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap ml-auto"
                        >
                          <span>Rapporto</span>
                          <mat-icon class="icon-sm text-slate-400">{{ sortIcon(loqSortKey(), loqSortDir(), 'ratioPercent') }}</mat-icon>
                        </button>
                      </th>
                      <th scope="col" class="py-3 px-4" [attr.aria-sort]="ariaSort(loqSortKey(), loqSortDir(), 'outcome')">
                        <button
                          type="button"
                          (click)="toggleLoqSort('outcome')"
                          class="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer whitespace-nowrap"
                        >
                          <span>Esito</span>
                          <mat-icon class="icon-sm text-slate-400">{{ sortIcon(loqSortKey(), loqSortDir(), 'outcome') }}</mat-icon>
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody class="divide-y divide-slate-200">
                    @for (row of filteredLoqChecks(); track $index + '-' + row.parameter + '-' + row.page) {
                      <tr
                        class="align-top transition-colors"
                        [class.bg-red-50]="highlightNonConformities() && row.exceedsLegalLimit"
                        [class.bg-amber-50]="highlightNonConformities() && !row.exceedsLegalLimit && row.outcome === 'ANOMALIA'"
                        [class.bg-slate-50]="highlightNonConformities() && !row.exceedsLegalLimit && row.outcome === 'NON VERIFICABILE'"
                        [class.hover:bg-slate-50]="!highlightNonConformities() || (!row.exceedsLegalLimit && row.outcome === 'CONFORME')"
                      >
                        <td class="py-3 px-4">
                          <span class="font-medium text-slate-900">{{ row.parameter }}</span>
                          <span class="block text-xs text-slate-500 font-mono">
                            {{ row.page }}
                            @if (row.rdpMethod) {
                              <span> · {{ row.rdpMethod }}</span>
                            }
                          </span>
                        </td>
                        <td
                          class="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap"
                          [class.bg-red-100]="highlightNonConformities() && row.exceedsLegalLimit"
                          [class.text-red-900]="row.exceedsLegalLimit"
                          [class.bg-amber-100]="highlightNonConformities() && !row.exceedsLegalLimit && row.loqDerivedFromLessThanResult && row.outcome === 'ANOMALIA'"
                          [class.text-amber-900]="!row.exceedsLegalLimit && row.loqDerivedFromLessThanResult && row.outcome === 'ANOMALIA'"
                          [class.font-semibold]="row.exceedsLegalLimit || (row.loqDerivedFromLessThanResult && row.outcome === 'ANOMALIA')"
                          [class.text-slate-800]="!row.exceedsLegalLimit && !(row.loqDerivedFromLessThanResult && row.outcome === 'ANOMALIA')"
                        >
                          <span>{{ row.valueDisplay }}{{ row.unit ? ' ' + row.unit : '' }}</span>
                          @if (row.exceedsLegalLimit) {
                            <span class="flex items-center justify-end gap-1 font-sans text-[11px] font-semibold text-red-700 mt-0.5">
                              <mat-icon class="icon-sm">error_outline</mat-icon>
                              <span>Fuori limite</span>
                            </span>
                          } @else if (row.loqDerivedFromLessThanResult && row.outcome === 'ANOMALIA') {
                            <span class="flex items-center justify-end gap-1 font-sans text-[11px] font-semibold text-amber-800 mt-0.5">
                              <mat-icon class="icon-sm">warning_amber</mat-icon>
                              <span>&lt; non &le; Lim/10</span>
                            </span>
                          }
                        </td>
                        <td
                          class="py-3 px-4 text-right font-mono tabular-nums"
                          [class.bg-amber-100]="highlightNonConformities() && row.outcome === 'ANOMALIA'"
                          [class.text-amber-900]="highlightNonConformities() && row.outcome === 'ANOMALIA'"
                          [class.font-semibold]="highlightNonConformities() && row.outcome === 'ANOMALIA'"
                          [class.text-slate-900]="!(highlightNonConformities() && row.outcome === 'ANOMALIA')"
                        >
                          {{ row.loqDisplay }}
                        </td>
                        <td
                          class="py-3 px-4 text-right font-mono tabular-nums"
                          [class.text-red-900]="row.exceedsLegalLimit"
                          [class.font-semibold]="row.exceedsLegalLimit"
                          [class.text-slate-700]="!row.exceedsLegalLimit"
                        >
                          {{ row.legalLimitDisplay }}
                        </td>
                        <td class="py-3 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {{ row.thresholdDisplay }}
                        </td>
                        <td
                          class="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap"
                          [class.bg-amber-100]="highlightNonConformities() && row.outcome === 'ANOMALIA'"
                          [class.text-red-800]="row.outcome === 'ANOMALIA'"
                          [class.font-bold]="row.outcome === 'ANOMALIA'"
                          [class.font-medium]="row.outcome !== 'ANOMALIA'"
                          [class.text-slate-800]="row.outcome !== 'ANOMALIA'"
                        >
                          <span>{{ row.ratioPercent !== null ? row.ratioPercent + '%' : '—' }}</span>
                          @if (row.outcome === 'ANOMALIA') {
                            <span class="block font-sans text-[11px] font-semibold text-amber-800 mt-0.5">
                              LDQ &gt; 10%
                            </span>
                          }
                        </td>
                        <td class="py-3 px-4">
                          <div
                            class="inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap"
                            [class.text-emerald-700]="row.outcome === 'CONFORME'"
                            [class.text-amber-700]="row.outcome === 'ANOMALIA'"
                            [class.text-slate-600]="row.outcome === 'NON VERIFICABILE'"
                          >
                            <mat-icon class="icon-sm">{{ outcomeIcon(row.outcome) }}</mat-icon>
                            <span>{{ row.outcome }}</span>
                          </div>
                          @if (row.exceedsLegalLimit && row.exceedsLimitNote) {
                            <p class="text-xs font-semibold text-red-700 mt-1 max-w-xs">
                              {{ row.exceedsLimitNote }}
                            </p>
                          }
                          @if (row.note) {
                            <p class="text-xs text-slate-600 mt-1 max-w-xs">{{ row.note }}</p>
                          }
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>
        </div>
      }

      <!-- Tab 4: Official Plain-Text Report -->
      @if (activeTab() === 'official_text') {
        <section class="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div class="p-4 border-b border-slate-200 flex items-center justify-between">
            <h2 class="text-sm font-semibold text-slate-900">
              Formato testuale pronto per verbale / e-mail interna
            </h2>
            <button
              type="button"
              (click)="copyOfficialText()"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer"
            >
              <mat-icon class="icon-sm">{{ copied() ? 'check' : 'content_copy' }}</mat-icon>
              <span>{{ copied() ? 'Testo copiato' : 'Copia tutto' }}</span>
            </button>
          </div>
          <pre class="p-6 text-xs font-mono text-slate-800 leading-relaxed whitespace-pre-wrap overflow-x-auto bg-slate-50/50">{{ report().officialReportText }}</pre>
        </section>
      }

      <!-- Fixed Mandatory Verbatim Closing Disclaimer -->
      <section class="bg-slate-100 border border-slate-200 rounded-xl p-5">
        <div class="flex items-start gap-3">
          <mat-icon class="text-slate-600 mt-0.5 shrink-0">gavel</mat-icon>
          <p class="text-xs text-slate-700 leading-relaxed">
            {{ report().disclaimer }}
          </p>
        </div>
      </section>
    </div>
  `,
})
export class ReportViewer {
  private readonly api = inject(RdpApi);

  readonly report = input.required<RdpVerificationReport>();

  readonly activeTab = signal<ReportTab>('controls');
  readonly copied = signal<boolean>(false);
  readonly highlightNonConformities = signal<boolean>(true);

  readonly controlFilter = signal<ControlFilterMode>('all');
  readonly controlSearchControl = new FormControl<string>('', {nonNullable: true});
  readonly controlSearchQuery = signal<string>('');

  readonly accreditationFilter = signal<ControlFilterMode>('all');
  readonly accreditationSearchControl = new FormControl<string>('', {nonNullable: true});
  readonly accreditationSearchQuery = signal<string>('');
  readonly accreditationSortKey = signal<AccreditationSortKey>('outcome');
  readonly accreditationSortDir = signal<SortDirection>('asc');

  readonly loqFilter = signal<LoqFilterMode>('all');
  readonly loqSearchControl = new FormControl<string>('', {nonNullable: true});
  readonly loqSearchQuery = signal<string>('');
  readonly loqSortKey = signal<LoqSortKey>('outcome');
  readonly loqSortDir = signal<SortDirection>('asc');

  readonly summaryCounts = computed(() => {
    const controls = this.report().controls;
    let compliant = 0;
    let anomalousControls = 0;
    let unverifiable = 0;
    let severeFindings = 0;

    for (const c of controls) {
      if (c.outcome === 'CONFORME') compliant++;
      else if (c.outcome === 'ANOMALIA') anomalousControls++;
      else unverifiable++;

      for (const f of c.findings) {
        if (f.severity === 'GRAVE') severeFindings++;
      }
    }

    return {compliant, anomalousControls, unverifiable, severeFindings};
  });

  readonly filteredControls = computed(() =>
    filterControlSections(
      this.report().controls,
      this.controlFilter(),
      this.controlSearchQuery(),
    ),
  );

  readonly accreditationCounts = computed(() => {
    const rows = this.report().accreditationMatrix;
    return {
      severe: rows.filter((r) => r.severity === 'GRAVE').length,
      anomalies: rows.filter((r) => r.outcome === 'ANOMALIA').length,
      compliant: rows.filter((r) => r.outcome === 'CONFORME').length,
      unverifiable: rows.filter((r) => r.outcome === 'NON VERIFICABILE').length,
    };
  });

  readonly filteredAccreditationMatrix = computed(() =>
    sortAccreditationRows(
      filterAccreditationRows(
        this.report().accreditationMatrix,
        this.accreditationFilter(),
        this.accreditationSearchQuery(),
      ),
      this.accreditationSortKey(),
      this.accreditationSortDir(),
    ),
  );

  readonly normalizedLoqChecks = computed<LoqCheckRow[]>(() =>
    this.report().loqChecks.map((row) => {
      const hasLessThan =
        typeof row.loqDerivedFromLessThanResult === 'boolean'
          ? row.loqDerivedFromLessThanResult
          : parseLessThanResultValue(row.valueDisplay) !== null;

      if (typeof row.exceedsLegalLimit === 'boolean') {
        return hasLessThan === row.loqDerivedFromLessThanResult
          ? row
          : {...row, loqDerivedFromLessThanResult: hasLessThan};
      }
      const evalRes = evaluateValueAgainstLimit(
        row.valueDisplay,
        row.unit,
        row.legalLimitValue,
        row.legalLimitDisplay,
      );
      return {
        ...row,
        loqDerivedFromLessThanResult: hasLessThan,
        exceedsLegalLimit: evalRes.exceeds,
        exceedsLimitNote: evalRes.note,
      };
    }),
  );

  readonly loqCounts = computed(() => {
    const rows = this.normalizedLoqChecks();
    return {
      outOfLimit: rows.filter((r) => Boolean(r.exceedsLegalLimit)).length,
      anomalies: rows.filter((r) => r.outcome === 'ANOMALIA').length,
      compliant: rows.filter((r) => r.outcome === 'CONFORME').length,
      unverifiable: rows.filter((r) => r.outcome === 'NON VERIFICABILE').length,
    };
  });

  readonly filteredLoqChecks = computed(() =>
    sortLoqRows(
      filterLoqRows(
        this.normalizedLoqChecks(),
        this.loqFilter(),
        this.loqSearchQuery(),
      ),
      this.loqSortKey(),
      this.loqSortDir(),
    ),
  );

  toggleHighlighting(): void {
    this.highlightNonConformities.update((v) => !v);
  }

  toggleQuickFilter(mode: Exclude<ControlFilterMode, 'all'>): void {
    if (this.activeTab() === 'controls' && this.controlFilter() === mode) {
      this.controlFilter.set('all');
    } else {
      this.activeTab.set('controls');
      this.controlFilter.set(mode);
    }
  }

  jumpToControl(controlNumber: number): void {
    const isVisible = this.filteredControls().some(
      (c) => c.controlNumber === controlNumber,
    );
    if (!isVisible) {
      this.resetControlFilters();
    }
    setTimeout(() => {
      const target = document.getElementById(`controllo-${controlNumber}`);
      target?.scrollIntoView({behavior: 'smooth', block: 'start'});
    }, 0);
  }

  readonly totalParamsDetected = computed(() =>
    Math.max(
      this.report().totalParametersDetected ?? 0,
      this.report().accreditationMatrix.length,
      this.report().loqChecks.length,
    ),
  );

  openAccreditationTable(): void {
    this.activeTab.set('accreditation');
  }

  openLoqTable(): void {
    this.activeTab.set('dates_loq');
  }

  shortControlLabel(num: number): string {
    switch (num) {
      case 1:
        return 'Refusi';
      case 2:
        return 'Accreditamento';
      case 3:
        return 'Date';
      case 4:
        return 'Valori';
      case 5:
        return 'LDQ / LOQ';
      case 6:
        return 'Piano/Verbale';
      case 7:
        return 'Firma';
      default:
        return `Controllo ${num}`;
    }
  }

  hasSevereFinding(ctrl: {findings: {severity: string}[]}): boolean {
    return ctrl.findings.some((f) => f.severity === 'GRAVE');
  }

  toggleAccreditationSort(key: AccreditationSortKey): void {
    if (this.accreditationSortKey() === key) {
      this.accreditationSortDir.update((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      this.accreditationSortKey.set(key);
      this.accreditationSortDir.set('asc');
    }
  }

  toggleLoqSort(key: LoqSortKey): void {
    if (this.loqSortKey() === key) {
      this.loqSortDir.update((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      this.loqSortKey.set(key);
      this.loqSortDir.set(key === 'ratioPercent' ? 'desc' : 'asc');
    }
  }

  sortIcon(activeKey: string, dir: SortDirection, colKey: string): string {
    if (activeKey !== colKey) return 'unfold_more';
    return dir === 'asc' ? 'arrow_upward' : 'arrow_downward';
  }

  ariaSort(activeKey: string, dir: SortDirection, colKey: string): string {
    if (activeKey !== colKey) return 'none';
    return dir === 'asc' ? 'ascending' : 'descending';
  }

  resetControlFilters(): void {
    this.controlFilter.set('all');
    this.controlSearchControl.setValue('');
    this.controlSearchQuery.set('');
  }

  resetAccreditationFilters(): void {
    this.accreditationFilter.set('all');
    this.accreditationSearchControl.setValue('');
    this.accreditationSearchQuery.set('');
  }

  resetLoqFilters(): void {
    this.loqFilter.set('all');
    this.loqSearchControl.setValue('');
    this.loqSearchQuery.set('');
  }

  async copyOfficialText(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.report().officialReportText);
      this.copied.set(true);
      setTimeout(() => this.copied.set(false), 2000);
    } catch {
      this.downloadTxt();
    }
  }

  downloadTxt(): void {
    const safeSlug = this.report()
      .rdpReference.replace(/[^a-zA-Z0-9_-]+/g, '_')
      .slice(0, 60);
    this.api.downloadTextFile(
      `Verifica_${safeSlug}.txt`,
      this.report().officialReportText,
    );
  }

  printReport(): void {
    window.print();
  }

  outcomeTextClass(outcome: ControlOutcome): string {
    switch (outcome) {
      case 'CONFORME':
        return 'text-emerald-700';
      case 'ANOMALIA':
        return 'text-amber-700';
      case 'NON VERIFICABILE':
        return 'text-slate-600';
    }
  }

  outcomeIcon(outcome: ControlOutcome): string {
    switch (outcome) {
      case 'CONFORME':
        return 'check_circle_outline';
      case 'ANOMALIA':
        return 'warning_amber';
      case 'NON VERIFICABILE':
        return 'help_outline';
    }
  }

  responsibilityLabel(val: string): string {
    if (val === 'laboratorio') return 'A cura del laboratorio';
    if (val === 'cliente') return 'A cura del cliente';
    return 'Non dichiarato';
  }

  roleLabel(role: DocumentRole): string {
    return getDocumentRoleLabel(role);
  }

  formatDateTime(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('it-IT', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
}
