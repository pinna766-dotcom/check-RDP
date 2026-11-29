import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ClientValidationError,
  GEMINI_FALLBACK_MODEL,
  GEMINI_PRIMARY_MODEL,
  executeWithGeminiResilience,
  formatGeminiApiError,
  isTransientGeminiError,
  parseUpstreamGeminiError,
} from './gemini-resilience';

const RAW_503_ERROR = new Error(
  '{"error":{"code":503,"message":"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.","status":"UNAVAILABLE"}}',
);

test('parseUpstreamGeminiError extracts code, status, and message from raw JSON error string', () => {
  const parsed = parseUpstreamGeminiError(RAW_503_ERROR);
  assert.equal(parsed.code, 503);
  assert.equal(parsed.status, 'UNAVAILABLE');
  assert.match(parsed.message, /high demand/i);
  assert.equal(isTransientGeminiError(RAW_503_ERROR), true);
});

test('formatGeminiApiError translates raw 503 JSON into clean Italian retryable error', () => {
  const formatted = formatGeminiApiError(RAW_503_ERROR);
  assert.equal(formatted.httpStatus, 503);
  assert.equal(formatted.retryable, true);
  assert.equal(formatted.code, 'UNAVAILABLE');
  assert.doesNotMatch(formatted.message, /\{.*"error"/);
  assert.match(formatted.message, /503/);
});

test('formatGeminiApiError distinguishes 400 validation, 403 auth, and 429 quota errors', () => {
  const valErr = formatGeminiApiError(new ClientValidationError('Il file supera 15 MB.'));
  assert.equal(valErr.httpStatus, 400);
  assert.equal(valErr.retryable, false);
  assert.equal(valErr.message, 'Il file supera 15 MB.');

  const authErr = formatGeminiApiError(
    new Error('{"error":{"code":403,"message":"API_KEY_INVALID","status":"PERMISSION_DENIED"}}'),
  );
  assert.equal(authErr.httpStatus, 403);
  assert.equal(authErr.retryable, false);
  assert.match(authErr.message, /Settings > Secrets/);

  const quotaErr = formatGeminiApiError(
    new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}'),
  );
  assert.equal(quotaErr.httpStatus, 429);
  assert.equal(quotaErr.retryable, true);
});

test('executeWithGeminiResilience retries transient 503 on primary then falls back to secondary model', async () => {
  const calls: string[] = [];
  const delays: number[] = [];

  const outcome = await executeWithGeminiResilience(
    async (model) => {
      calls.push(model);
      if (model === GEMINI_PRIMARY_MODEL) {
        throw RAW_503_ERROR;
      }
      return 'OK_FROM_FALLBACK';
    },
    {
      attemptsPerModel: 2,
      baseDelayMs: 100,
      sleep: async (ms) => {
        delays.push(ms);
      },
    },
  );

  assert.equal(outcome.result, 'OK_FROM_FALLBACK');
  assert.equal(outcome.modelUsed, GEMINI_FALLBACK_MODEL);
  assert.equal(outcome.attempts, 3);
  assert.deepEqual(calls, [
    GEMINI_PRIMARY_MODEL,
    GEMINI_PRIMARY_MODEL,
    GEMINI_FALLBACK_MODEL,
  ]);
  assert.equal(delays.length, 2);
});

test('executeWithGeminiResilience aborts immediately on non-transient errors without retrying', async () => {
  let attempts = 0;
  await assert.rejects(
    () =>
      executeWithGeminiResilience(
        async () => {
          attempts++;
          throw new Error(
            '{"error":{"code":403,"message":"API_KEY_INVALID","status":"PERMISSION_DENIED"}}',
          );
        },
        {
          attemptsPerModel: 2,
          sleep: () => Promise.resolve(),
        },
      ),
    /PERMISSION_DENIED/,
  );
  assert.equal(attempts, 1);
});
