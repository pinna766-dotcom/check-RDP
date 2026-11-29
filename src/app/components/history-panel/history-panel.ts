import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {FormControl, ReactiveFormsModule} from '@angular/forms';
import {MatIconModule} from '@angular/material/icon';
import {HistoryFilterMode, filterHistoryReports} from '../../core/rdp-rules';
import {RdpVerificationReport} from '../../core/rdp-types';

@Component({
  selector: 'app-history-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, ReactiveFormsModule],
  template: `
    <section class="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div class="p-6 border-b border-slate-200 space-y-4">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div class="space-y-1">
            <h1 class="text-xl font-semibold text-slate-900 tracking-tight">
              Storico verifiche RDP
            </h1>
            <p class="text-sm text-slate-600">
              Archivio locale delle revisioni documentali eseguite in questo browser (massimo 25 pratiche).
            </p>
          </div>

          @if (items().length > 0) {
            <button
              type="button"
              (click)="clearAll.emit()"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-700 border border-slate-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
            >
              <mat-icon class="icon-sm">delete_sweep</mat-icon>
              <span>Svuota storico</span>
            </button>
          }
        </div>

        @if (items().length > 0) {
          <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div class="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Filtra storico verifiche per esito">
              <button
                type="button"
                (click)="statusFilter.set('all')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="statusFilter() === 'all'"
                [class.text-slate-900]="statusFilter() === 'all'"
                [class.shadow-sm]="statusFilter() === 'all'"
                [class.text-slate-600]="statusFilter() !== 'all'"
                [class.hover:text-slate-900]="statusFilter() !== 'all'"
              >
                Tutte ({{ items().length }})
              </button>
              <button
                type="button"
                (click)="statusFilter.set('severe')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="statusFilter() === 'severe'"
                [class.text-red-700]="statusFilter() === 'severe'"
                [class.shadow-sm]="statusFilter() === 'severe'"
                [class.text-slate-600]="statusFilter() !== 'severe'"
                [class.hover:text-slate-900]="statusFilter() !== 'severe'"
              >
                Con gravi ({{ statusCounts().severe }})
              </button>
              <button
                type="button"
                (click)="statusFilter.set('anomalies')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="statusFilter() === 'anomalies'"
                [class.text-slate-900]="statusFilter() === 'anomalies'"
                [class.shadow-sm]="statusFilter() === 'anomalies'"
                [class.text-slate-600]="statusFilter() !== 'anomalies'"
                [class.hover:text-slate-900]="statusFilter() !== 'anomalies'"
              >
                Con anomalie ({{ statusCounts().anomalies }})
              </button>
              <button
                type="button"
                (click)="statusFilter.set('compliant')"
                class="px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                [class.bg-white]="statusFilter() === 'compliant'"
                [class.text-slate-900]="statusFilter() === 'compliant'"
                [class.shadow-sm]="statusFilter() === 'compliant'"
                [class.text-slate-600]="statusFilter() !== 'compliant'"
                [class.hover:text-slate-900]="statusFilter() !== 'compliant'"
              >
                Conformi ({{ statusCounts().compliant }})
              </button>
            </div>

            <div class="relative flex-1 sm:w-64 lg:max-w-xs">
              <label for="history-search" class="sr-only">Cerca nello storico</label>
              <mat-icon class="icon-sm text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                search
              </mat-icon>
              <input
                id="history-search"
                type="search"
                [formControl]="searchControl"
                (input)="searchQuery.set(searchControl.value)"
                placeholder="Cerca RDP o matrice..."
                class="w-full pl-9 pr-3 py-1.5 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>
        }
      </div>

      @if (items().length === 0) {
        <div class="p-12 text-center space-y-3">
          <div class="w-11 h-11 mx-auto rounded-lg bg-slate-100 flex items-center justify-center text-slate-500">
            <mat-icon>history</mat-icon>
          </div>
          <div class="space-y-1">
            <p class="text-sm font-semibold text-slate-900">
              Nessuna verifica registrata
            </p>
            <p class="text-xs text-slate-500 max-w-sm mx-auto">
              Le verifiche eseguite sui PDF caricati o sui casi dimostrativi compariranno qui per una rapida consultazione ed esportazione.
            </p>
          </div>
          <button
            type="button"
            (click)="startNew.emit()"
            class="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          >
            <mat-icon class="icon-sm">add</mat-icon>
            <span>Avvia la prima verifica</span>
          </button>
        </div>
      } @else if (filteredItems().length === 0) {
        <div class="p-10 text-center space-y-2">
          <p class="text-sm font-medium text-slate-700">
            Nessuna verifica in archivio corrisponde ai filtri selezionati
          </p>
          <button
            type="button"
            (click)="resetFilters()"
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
                <th scope="col" class="py-3 px-4 whitespace-nowrap">Data verifica</th>
                <th scope="col" class="py-3 px-4">Rapporto di Prova / Matrice</th>
                <th scope="col" class="py-3 px-4 whitespace-nowrap">Scope Accredia</th>
                <th scope="col" class="py-3 px-4 whitespace-nowrap">Esito</th>
                <th scope="col" class="py-3 px-4 text-right whitespace-nowrap">Azioni</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200">
              @for (item of filteredItems(); track item.id) {
                <tr class="hover:bg-slate-50/70">
                  <td class="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                    {{ formatDate(item.createdAtIso) }}
                    @if (item.isDemo) {
                      <span class="block text-blue-700 font-sans font-medium mt-0.5">Demo</span>
                    }
                  </td>
                  <td class="py-3.5 px-4">
                    <p class="text-sm font-semibold text-slate-900">
                      {{ item.rdpReference }}
                    </p>
                    <p class="text-xs text-slate-600 mt-0.5">
                      {{ item.sampleDescription }}
                    </p>
                  </td>
                  <td class="py-3.5 px-4 font-mono tabular-nums text-xs text-slate-600 whitespace-nowrap">
                    Rev. {{ item.scopeMetadata.revision }} ({{ item.scopeMetadata.date }})
                  </td>
                  <td class="py-3.5 px-4 text-xs font-mono tabular-nums whitespace-nowrap">
                    @if (countSevere(item) > 0) {
                      <span class="inline-flex items-center gap-1 font-semibold text-red-700">
                        <mat-icon class="icon-sm">gpp_bad</mat-icon>
                        <span>{{ countSevere(item) }} gravi</span>
                      </span>
                    } @else if (countAnomalies(item) > 0) {
                      <span class="inline-flex items-center gap-1 font-semibold text-amber-700">
                        <mat-icon class="icon-sm">warning_amber</mat-icon>
                        <span>{{ countAnomalies(item) }} anomalie</span>
                      </span>
                    } @else {
                      <span class="inline-flex items-center gap-1 font-semibold text-emerald-700">
                        <mat-icon class="icon-sm">check_circle_outline</mat-icon>
                        <span>Conforme</span>
                      </span>
                    }
                  </td>
                  <td class="py-3.5 px-4 text-right whitespace-nowrap">
                    <div class="inline-flex items-center gap-2">
                      <button
                        type="button"
                        (click)="openReport.emit(item)"
                        class="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <mat-icon class="icon-sm">visibility</mat-icon>
                        <span>Apri report</span>
                      </button>

                      <button
                        type="button"
                        (click)="deleteItem.emit(item.id)"
                        [attr.aria-label]="'Elimina report ' + item.rdpReference"
                        class="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                      >
                        <mat-icon class="icon-sm">delete_outline</mat-icon>
                      </button>
                    </div>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </section>
  `,
})
export class HistoryPanel {
  readonly items = input.required<RdpVerificationReport[]>();
  readonly openReport = output<RdpVerificationReport>();
  readonly deleteItem = output<string>();
  readonly clearAll = output<void>();
  readonly startNew = output<void>();

  readonly searchControl = new FormControl<string>('', {nonNullable: true});
  readonly searchQuery = signal<string>('');
  readonly statusFilter = signal<HistoryFilterMode>('all');

  readonly statusCounts = computed(() => {
    const list = this.items();
    return {
      severe: list.filter((item) => this.countSevere(item) > 0).length,
      anomalies: list.filter((item) => this.countAnomalies(item) > 0).length,
      compliant: list.filter(
        (item) => this.countAnomalies(item) === 0 && this.countSevere(item) === 0,
      ).length,
    };
  });

  readonly filteredItems = computed(() =>
    filterHistoryReports(this.items(), this.statusFilter(), this.searchQuery()),
  );

  resetFilters(): void {
    this.statusFilter.set('all');
    this.searchControl.setValue('');
    this.searchQuery.set('');
  }

  countAnomalies(report: RdpVerificationReport): number {
    return report.controls.filter((c) => c.outcome === 'ANOMALIA').length;
  }

  countSevere(report: RdpVerificationReport): number {
    let severe = 0;
    for (const c of report.controls) {
      for (const f of c.findings) {
        if (f.severity === 'GRAVE') severe++;
      }
    }
    return severe;
  }

  formatDate(iso: string): string {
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
