import {HttpClient} from '@angular/common/http';
import {Injectable, PLATFORM_ID, inject, signal} from '@angular/core';
import {isPlatformBrowser} from '@angular/common';
import {firstValueFrom} from 'rxjs';
import {
  EUROLAB_SCOPE_ENTRIES,
  EUROLAB_SCOPE_METADATA,
} from './accredia-eurolab-data';
import {
  AccrediaScopeEntry,
  AccrediaScopeMetadata,
  RdpVerificationReport,
  ScopeParseResponse,
  VerifyRdpRequestPayload,
} from './rdp-types';

const HISTORY_STORAGE_KEY = 'verilab_17025_history_v1';

@Injectable({
  providedIn: 'root',
})
export class RdpApi {
  private readonly http = inject(HttpClient);
  private readonly platformId = inject(PLATFORM_ID);

  readonly activeScopeMetadata = signal<AccrediaScopeMetadata>(EUROLAB_SCOPE_METADATA);
  readonly activeScopeEntries = signal<AccrediaScopeEntry[]>(EUROLAB_SCOPE_ENTRIES);
  readonly customScopePdf = signal<{name: string; base64Data: string} | null>(null);
  readonly history = signal<RdpVerificationReport[]>([]);

  constructor() {
    this.loadHistory();
  }

  async verifyRdp(payload: VerifyRdpRequestPayload): Promise<RdpVerificationReport> {
    const report = await firstValueFrom(
      this.http.post<RdpVerificationReport>('/api/verify-rdp', payload),
    );
    this.saveReportToHistory(report);
    return report;
  }

  async parseAndActivateCustomScope(file: File): Promise<ScopeParseResponse> {
    const base64Data = await this.readFileAsBase64(file);
    const parsed = await firstValueFrom(
      this.http.post<ScopeParseResponse>('/api/parse-scope', {
        name: file.name,
        base64Data,
      }),
    );
    this.activeScopeMetadata.set(parsed.metadata);
    this.activeScopeEntries.set(parsed.entries);
    this.customScopePdf.set({name: file.name, base64Data});
    return parsed;
  }

  resetToDefaultEurolabScope(): void {
    this.activeScopeMetadata.set(EUROLAB_SCOPE_METADATA);
    this.activeScopeEntries.set(EUROLAB_SCOPE_ENTRIES);
    this.customScopePdf.set(null);
  }

  saveReportToHistory(report: RdpVerificationReport): void {
    this.history.update((items) => {
      const filtered = items.filter((item) => item.id !== report.id);
      const next = [report, ...filtered].slice(0, 25);
      this.persistHistory(next);
      return next;
    });
  }

  deleteHistoryItem(id: string): void {
    this.history.update((items) => {
      const next = items.filter((item) => item.id !== id);
      this.persistHistory(next);
      return next;
    });
  }

  clearHistory(): void {
    this.history.set([]);
    this.persistHistory([]);
  }

  readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result;
        resolve(base64);
      };
      reader.onerror = () =>
        reject(new Error(`Impossibile leggere il file "${file.name}".`));
      reader.readAsDataURL(file);
    });
  }

  downloadTextFile(filename: string, content: string): void {
    if (!isPlatformBrowser(this.platformId)) return;
    const blob = new Blob([content], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  private loadHistory(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as RdpVerificationReport[];
      if (Array.isArray(parsed)) {
        this.history.set(parsed);
      }
    } catch {
      // Ignore corrupt localStorage entries
    }
  }

  private persistHistory(items: RdpVerificationReport[]): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore quota exceeded errors
    }
  }
}
