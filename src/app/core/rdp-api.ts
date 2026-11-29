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
  VerificationProgressState,
  VerificationStreamEvent,
  VerifyRdpRequestPayload,
} from './rdp-types';

const HISTORY_STORAGE_KEY = 'verilab_17025_history_v1';

export class VerificationAbortedError extends Error {
  constructor() {
    super('Verifica annullata dall\'operatore.');
    this.name = 'VerificationAbortedError';
  }
}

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

  async verifyRdpStream(
    payload: VerifyRdpRequestPayload,
    onProgress?: (state: VerificationProgressState) => void,
    signal?: AbortSignal,
  ): Promise<RdpVerificationReport> {
    let response: Response;
    try {
      response = await fetch('/api/verify-rdp-stream', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(payload),
        signal,
      });
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new VerificationAbortedError();
      }
      throw new Error(
        'Impossibile contattare il server di verifica. Riprova tra qualche istante.',
      );
    }

    if (!response.ok && !response.body) {
      const errText = await response.text().catch(() => '');
      throw new Error(errText || `Errore del server (${response.status}).`);
    }

    if (!response.body) {
      return this.verifyRdp(payload);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalReport: RdpVerificationReport | null = null;

    const processLine = (line: string): void => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const evt = JSON.parse(trimmed) as VerificationStreamEvent;
      if (evt.type === 'progress') {
        onProgress?.({
          step: evt.step,
          percent: evt.percent,
          label: evt.label,
          detail: evt.detail,
          parallelStreams: evt.parallelStreams,
        });
      } else if (evt.type === 'result') {
        finalReport = evt.report;
      } else if (evt.type === 'error') {
        throw new Error(evt.error || 'Errore durante la verifica documentale.');
      }
    };

    try {
      while (true) {
        const {done, value} = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, {stream: true});
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          processLine(line);
        }
      }
      if (buffer.trim()) {
        processLine(buffer);
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new VerificationAbortedError();
      }
      throw err;
    }

    if (!finalReport) {
      throw new Error('Risposta incompleta dal server di verifica. Riprova.');
    }

    this.saveReportToHistory(finalReport);
    return finalReport;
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
