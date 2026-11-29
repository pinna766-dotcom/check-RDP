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
import {
  ACCREDIA_LEGEND_NOTES,
  DEFAULT_ACCREDIA_PDF_URL,
} from '../../core/accredia-eurolab-data';
import {AccrediaScopeEntry, AccrediaScopeMetadata} from '../../core/rdp-types';

@Component({
  selector: 'app-scope-explorer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIconModule, ReactiveFormsModule],
  template: `
    <div class="space-y-6">
      <!-- Scope Header -->
      <section class="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div class="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
          <div class="space-y-1">
            <div class="flex items-center gap-2 text-xs text-slate-500">
              <span>Elenco Prove Accreditate ACCREDIA</span>
              <span aria-hidden="true">·</span>
              <span>{{ metadata().standard }}</span>
            </div>
            <h1 class="text-xl font-semibold text-slate-900 tracking-tight">
              {{ metadata().laboratoryName }}
              @if (metadata().site) {
                <span class="font-normal text-slate-600">— {{ metadata().site }}</span>
              }
            </h1>
            @if (metadata().address) {
              <p class="text-sm text-slate-600">{{ metadata().address }}</p>
            }
          </div>

          <div class="flex flex-wrap items-center gap-2.5 shrink-0">
            @if (metadata().isDefaultBundled) {
              <a
                [href]="defaultPdfUrl"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
              >
                <mat-icon class="icon-sm">picture_as_pdf</mat-icon>
                <span>Apri PDF Accredia</span>
              </a>
            } @else {
              <button
                type="button"
                (click)="resetScope.emit()"
                class="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <mat-icon class="icon-sm">restart_alt</mat-icon>
                <span>Ripristina EUROLAB Rev. 20</span>
              </button>
            }

            <label
              class="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <mat-icon class="icon-sm">upload_file</mat-icon>
              <span>{{ isParsing() ? 'Analisi scope...' : 'Carica nuovo scope PDF' }}</span>
              <input
                type="file"
                accept="application/pdf,.pdf"
                class="sr-only"
                [disabled]="isParsing()"
                (change)="onFileSelected($event)"
              />
            </label>
          </div>
        </div>

        <div class="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200 text-sm">
          <div>
            <p class="text-xs text-slate-500">Certificato n.</p>
            <p class="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
              {{ metadata().certificateNumber }}
            </p>
          </div>
          <div>
            <p class="text-xs text-slate-500">Revisione elenco</p>
            <p class="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
              Rev. {{ metadata().revision }}
            </p>
          </div>
          <div>
            <p class="text-xs text-slate-500">Data revisione</p>
            <p class="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
              {{ metadata().date }}
            </p>
          </div>
          <div>
            <p class="text-xs text-slate-500">Prove censite</p>
            <p class="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
              {{ entries().length }} ({{ metadata().totalPages }} pag.)
            </p>
          </div>
        </div>

        @if (parseError()) {
          <div
            role="alert"
            class="flex items-start gap-2.5 p-3.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800"
          >
            <mat-icon class="icon-sm text-red-700 mt-0.5 shrink-0">error_outline</mat-icon>
            <span>{{ parseError() }}</span>
          </div>
        }
      </section>

      <!-- Search & Filter Bar -->
      <section class="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div class="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div class="relative flex-1 max-w-md">
            <label for="scope-search" class="sr-only">
              Cerca per matrice, parametro, metodo o tecnica
            </label>
            <mat-icon class="icon-sm text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
              search
            </mat-icon>
            <input
              id="scope-search"
              type="search"
              [formControl]="searchControl"
              (input)="onSearchInput()"
              placeholder="Cerca matrice, parametro, norma (es. 11885, Emissioni, Rifiuti)..."
              class="w-full pl-9 pr-3 py-2 text-sm text-slate-900 bg-slate-50 border border-slate-200 rounded-lg placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div class="flex flex-wrap items-center gap-3">
            <div class="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                (click)="categoryFilter.set('all')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer"
                [class.bg-white]="categoryFilter() === 'all'"
                [class.text-slate-900]="categoryFilter() === 'all'"
                [class.shadow-sm]="categoryFilter() === 'all'"
                [class.text-slate-600]="categoryFilter() !== 'all'"
                [class.hover:text-slate-900]="categoryFilter() !== 'all'"
              >
                Tutte ({{ entries().length }})
              </button>
              <button
                type="button"
                (click)="categoryFilter.set('Categoria 0')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer"
                [class.bg-white]="categoryFilter() === 'Categoria 0'"
                [class.text-slate-900]="categoryFilter() === 'Categoria 0'"
                [class.shadow-sm]="categoryFilter() === 'Categoria 0'"
                [class.text-slate-600]="categoryFilter() !== 'Categoria 0'"
                [class.hover:text-slate-900]="categoryFilter() !== 'Categoria 0'"
              >
                Categoria 0
              </button>
              <button
                type="button"
                (click)="categoryFilter.set('Categoria III')"
                class="px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer"
                [class.bg-white]="categoryFilter() === 'Categoria III'"
                [class.text-slate-900]="categoryFilter() === 'Categoria III'"
                [class.shadow-sm]="categoryFilter() === 'Categoria III'"
                [class.text-slate-600]="categoryFilter() !== 'Categoria III'"
                [class.hover:text-slate-900]="categoryFilter() !== 'Categoria III'"
              >
                Categoria III
              </button>
            </div>

            <span class="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
              {{ filteredEntries().length }} risultati
            </span>
          </div>
        </div>

        <!-- Scope Data Table -->
        @if (filteredEntries().length === 0) {
          <div class="p-10 text-center space-y-2">
            <p class="text-sm font-medium text-slate-700">
              Nessuna prova trovata per i filtri selezionati
            </p>
            <button
              type="button"
              (click)="clearFilters()"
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
                  <th class="py-3 px-4">Cat. / Pag.</th>
                  <th class="py-3 px-4">Matrici</th>
                  <th class="py-3 px-4">Denominazione prova / Parametri</th>
                  <th class="py-3 px-4">Metodo di prova</th>
                  <th class="py-3 px-4">Tecnica</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200">
                @for (item of filteredEntries(); track item.id) {
                  <tr class="hover:bg-slate-50/70 align-top">
                    <td class="py-3 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {{ item.category === 'Categoria III' ? 'Cat. III' : 'Cat. 0' }}
                      <span class="block text-slate-400">Pag. {{ item.page }}</span>
                    </td>
                    <td class="py-3 px-4 text-xs text-slate-700 max-w-xs leading-relaxed">
                      {{ item.matrices.join(' · ') }}
                    </td>
                    <td class="py-3 px-4 text-slate-900 max-w-md leading-relaxed">
                      {{ item.parameters }}
                    </td>
                    <td class="py-3 px-4 font-mono text-xs text-slate-900 max-w-xs">
                      <span>{{ item.method }}</span>
                      @if (item.isCombinedMethod) {
                        <span class="block text-blue-700 font-sans mt-0.5">
                          Combinazione di norme richiesta
                        </span>
                      }
                      @if (item.suspended) {
                        <span class="block text-red-700 font-sans font-semibold mt-0.5">
                          Sospensione attiva (*)
                        </span>
                      }
                    </td>
                    <td class="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {{ item.technique }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>

      <!-- Accredia Legend Notes -->
      <section class="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <h2 class="text-sm font-semibold text-slate-900">
          Legenda simboli dello scope Accredia
        </h2>
        <div class="divide-y divide-slate-200 text-xs">
          @for (note of legendNotes; track note.symbol) {
            <div class="py-2.5 flex flex-col sm:flex-row sm:items-baseline gap-2">
              <span class="font-mono font-semibold text-slate-900 w-24 shrink-0">
                {{ note.symbol }}
              </span>
              <span class="text-slate-600 leading-relaxed">{{ note.description }}</span>
            </div>
          }
        </div>
      </section>
    </div>
  `,
})
export class ScopeExplorer {
  readonly metadata = input.required<AccrediaScopeMetadata>();
  readonly entries = input.required<AccrediaScopeEntry[]>();
  readonly isParsing = input<boolean>(false);
  readonly parseError = input<string | null>(null);

  readonly replaceScope = output<File>();
  readonly resetScope = output<void>();

  readonly defaultPdfUrl = DEFAULT_ACCREDIA_PDF_URL;
  readonly legendNotes = ACCREDIA_LEGEND_NOTES;

  readonly searchControl = new FormControl<string>('', {nonNullable: true});
  readonly searchQuery = signal<string>('');
  readonly categoryFilter = signal<'all' | 'Categoria 0' | 'Categoria III'>('all');

  readonly filteredEntries = computed(() => {
    const query = this.searchQuery().trim().toLowerCase();
    const cat = this.categoryFilter();

    return this.entries().filter((entry) => {
      if (cat !== 'all' && entry.category !== cat) return false;
      if (!query) return true;
      const haystack = [
        entry.parameters,
        entry.method,
        entry.technique,
        ...entry.matrices,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  });

  onSearchInput(): void {
    this.searchQuery.set(this.searchControl.value);
  }

  clearFilters(): void {
    this.searchControl.setValue('');
    this.searchQuery.set('');
    this.categoryFilter.set('all');
  }

  onFileSelected(event: Event): void {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    if (file) {
      this.replaceScope.emit(file);
      inputEl.value = '';
    }
  }
}
