export const GEMINI_PRIMARY_MODEL = 'gemini-4-hydrogen';
export const GEMINI_FALLBACK_MODEL = 'gemini-3.1-flash-lite';

export interface FormattedApiError {
  httpStatus: number;
  message: string;
  retryable: boolean;
  code: string;
}

export class ClientValidationError extends Error {
  readonly httpStatus = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ClientValidationError';
  }
}

interface ParsedUpstreamError {
  code: number | null;
  status: string;
  message: string;
}

/**
 * Extracts HTTP code, gRPC status, and message from SDK errors,
 * including stringified JSON payloads like:
 * {"error":{"code":503,"message":"This model is currently experiencing high demand...","status":"UNAVAILABLE"}}
 */
export function parseUpstreamGeminiError(err: unknown): ParsedUpstreamError {
  let code: number | null = null;
  let status = '';
  let message = '';

  if (err && typeof err === 'object') {
    const obj = err as Record<string, unknown>;
    if (typeof obj['status'] === 'number') {
      code = obj['status'];
    } else if (typeof obj['code'] === 'number') {
      code = obj['code'];
    }
    if (typeof obj['status'] === 'string') {
      status = obj['status'];
    }
    if (typeof obj['message'] === 'string') {
      message = obj['message'];
    }
    if (obj['error'] && typeof obj['error'] === 'object') {
      const nested = obj['error'] as Record<string, unknown>;
      if (typeof nested['code'] === 'number') code = nested['code'];
      if (typeof nested['status'] === 'string') status = nested['status'];
      if (typeof nested['message'] === 'string') message = nested['message'];
    }
  } else if (typeof err === 'string') {
    message = err;
  }

  // Try parsing embedded JSON inside err.message (common in @google/genai ApiError)
  const trimmed = message.trim();
  if (trimmed.startsWith('{') || trimmed.includes('{"error"')) {
    const jsonStart = trimmed.indexOf('{');
    if (jsonStart >= 0) {
      try {
        const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
          error?: {code?: number; status?: string; message?: string};
          code?: number;
          status?: string;
          message?: string;
        };
        const inner = parsed.error ?? parsed;
        if (typeof inner.code === 'number') code = inner.code;
        if (typeof inner.status === 'string') status = inner.status;
        if (typeof inner.message === 'string') message = inner.message;
      } catch {
        // Keep raw message if JSON is truncated
      }
    }
  }

  return {code, status: status.toUpperCase(), message};
}

/**
 * Returns true if the error is a transient upstream failure worth retrying
 * or falling back to a secondary free-tier model.
 */
export function isTransientGeminiError(err: unknown): boolean {
  if (err instanceof ClientValidationError) {
    return false;
  }
  const {code, status, message} = parseUpstreamGeminiError(err);
  const lower = message.toLowerCase();

  if (code === 503 || code === 500 || code === 502 || code === 504 || code === 429) {
    return true;
  }
  if (
    status === 'UNAVAILABLE' ||
    status === 'RESOURCE_EXHAUSTED' ||
    status === 'INTERNAL' ||
    status === 'DEADLINE_EXCEEDED'
  ) {
    return true;
  }
  if (
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('try again later') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('fetch failed')
  ) {
    return true;
  }

  return false;
}

/**
 * Maps any server/upstream Gemini error into a clean Italian message and HTTP status,
 * never exposing raw upstream JSON error blobs to the UI.
 */
export function formatGeminiApiError(
  err: unknown,
  fallbackMessage = 'Errore imprevisto durante la verifica del Rapporto di Prova.',
): FormattedApiError {
  if (err instanceof ClientValidationError) {
    return {
      httpStatus: 400,
      message: err.message,
      retryable: false,
      code: 'VALIDATION_ERROR',
    };
  }

  const {code, status, message} = parseUpstreamGeminiError(err);
  const lower = message.toLowerCase();

  if (
    code === 503 ||
    status === 'UNAVAILABLE' ||
    lower.includes('high demand') ||
    lower.includes('overloaded')
  ) {
    return {
      httpStatus: 503,
      message:
        'Il servizio di analisi AI sta registrando un picco temporaneo di richieste (errore 503). I tentativi automatici non hanno avuto successo: attendi qualche secondo e riprova.',
      retryable: true,
      code: 'UNAVAILABLE',
    };
  }

  if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
    return {
      httpStatus: 429,
      message:
        'Limite temporaneo di richieste raggiunto sul servizio AI (errore 429). Attendi qualche istante e riprova, oppure verifica il piano della chiave API in Settings > Secrets.',
      retryable: true,
      code: 'RESOURCE_EXHAUSTED',
    };
  }

  if (
    code === 401 ||
    code === 403 ||
    status === 'PERMISSION_DENIED' ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('gemini_api_key')
  ) {
    return {
      httpStatus: 403,
      message:
        'Chiave API Gemini mancante o non autorizzata. Verifica GEMINI_API_KEY nel pannello Settings > Secrets.',
      retryable: false,
      code: 'AUTH_ERROR',
    };
  }

  if (code === 404 || status === 'NOT_FOUND') {
    return {
      httpStatus: 502,
      message:
        'Il modello di analisi richiesto non è al momento disponibile (errore 404). Riprova tra qualche istante.',
      retryable: false,
      code: 'MODEL_NOT_FOUND',
    };
  }

  if (code === 500 || code === 502 || code === 504 || status === 'INTERNAL' || status === 'DEADLINE_EXCEEDED') {
    return {
      httpStatus: 503,
      message:
        'Il servizio di analisi ha impiegato troppo tempo o ha riscontrato un errore temporaneo. Riprova tra pochi secondi.',
      retryable: true,
      code: status || 'UPSTREAM_ERROR',
    };
  }

  // Safe non-JSON Italian message from local code
  if (message && !message.trim().startsWith('{')) {
    return {
      httpStatus: 500,
      message,
      retryable: false,
      code: 'INTERNAL_ERROR',
    };
  }

  return {
    httpStatus: 500,
    message: fallbackMessage,
    retryable: true,
    code: 'INTERNAL_ERROR',
  };
}

export interface ResilienceOptions {
  models?: readonly string[];
  attemptsPerModel?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  onRetry?: (info: {model: string; attempt: number; nextModel: string; delayMs: number}) => void;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Executes a Gemini model operation with exponential backoff retries on transient
 * errors (503 UNAVAILABLE, 429, 5xx, network hiccups) and automatic fallback
 * across free-tier models (gemini-4-hydrogen -> gemini-3.1-flash-lite).
 */
export async function executeWithGeminiResilience<T>(
  operation: (model: string) => Promise<T>,
  options: ResilienceOptions = {},
): Promise<{result: T; modelUsed: string; attempts: number}> {
  const models = options.models ?? [GEMINI_PRIMARY_MODEL, GEMINI_FALLBACK_MODEL];
  const attemptsPerModel = options.attemptsPerModel ?? 2;
  const baseDelayMs = options.baseDelayMs ?? 1200;
  const sleep = options.sleep ?? defaultSleep;

  const plan: string[] = [];
  for (const model of models) {
    for (let i = 0; i < attemptsPerModel; i++) {
      plan.push(model);
    }
  }

  let lastError: unknown;

  for (let idx = 0; idx < plan.length; idx++) {
    const model = plan[idx];
    try {
      const result = await operation(model);
      return {result, modelUsed: model, attempts: idx + 1};
    } catch (err: unknown) {
      lastError = err;
      const isLast = idx === plan.length - 1;
      if (isLast || !isTransientGeminiError(err)) {
        throw err;
      }

      const nextModel = plan[idx + 1];
      // Shorter pause when switching to fallback model; exponential backoff on same model
      const delayMs =
        nextModel !== model
          ? Math.round(baseDelayMs * 0.6)
          : Math.round(baseDelayMs * Math.pow(1.8, idx));

      options.onRetry?.({
        model,
        attempt: idx + 1,
        nextModel,
        delayMs,
      });

      await sleep(delayMs);
    }
  }

  throw lastError;
}
