#!/usr/bin/env node

// Publishes a build/version payload to one or more configured backend
// endpoints after a release has been accepted.
//
// Safe by default: if BUILD_NUMBER_SYNC_URLS is not set, it prints a skip
// message and exits 0 without making any request.
//
// When enabled it requires:
//   - BUILD_NUMBER_SYNC_URLS    comma/space/newline-separated HTTPS URLs
//   - BUILD_NUMBER_SYNC_PAYLOAD valid JSON object to send as the request body
//   - BUILD_NUMBER_SYNC_KEY     shared secret sent in the auth header
//
// Optional:
//   - BUILD_NUMBER_SYNC_KEY_HEADER header name for the key (default: X-Build-Number-Key)
//   - BUILD_NUMBER_SYNC_ATTEMPTS   retry attempts per URL (default: 3)
//   - BUILD_NUMBER_SYNC_RETRY_MS   delay between retries in ms (default: 3000)
//   - BUILD_NUMBER_SYNC_TIMEOUT_MS time limit for one request, including reading
//                                  the response, in ms (default: 15000)
//   - BUILD_NUMBER_SYNC_TOTAL_MS   time limit for the whole sync, all endpoints
//                                  and retries, in ms (default: 120000)
//
// Retries on network errors, timeouts and 5xx responses. Does not retry on 4xx
// responses (including WAF challenge pages) or on a redirect. Attempts every URL
// even if one fails, then exits 1 if any failed.
//
// Never prints secret values, and never prints a response body: a backend could
// echo the key back in an error page. Redirects are never followed, so the key
// can not be forwarded to another address, least of all over plain HTTP. Point
// the URL at the final address. A trailing slash in a URL is kept as written.

import { pathToFileURL } from "node:url";

const USER_AGENT = "release-gate-build-number-sync/1.0";
const DEFAULT_HEADER = "X-Build-Number-Key";
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_TOTAL_MS = 120_000;

function splitUrls(raw) {
  return String(raw ?? "")
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function isChallenge(body) {
  return /^\s*</.test(body) &&
    /just a moment|cf-browser-verification|challenge-platform|attention required/i.test(body);
}

export function parseConfig({ env = process.env } = {}) {
  const urls = splitUrls(env.BUILD_NUMBER_SYNC_URLS);
  if (urls.length === 0) return { skip: true, urls: [] };

  const seen = new Set();
  const targets = [];
  for (const value of urls) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`BUILD_NUMBER_SYNC_URLS contains an invalid URL: ${value}`);
    }
    if (url.protocol !== "https:") {
      throw new Error(`Refusing to send the build number sync key over ${url.protocol}//: ${value}`);
    }
    // Keep the path and query exactly as written: "/sync/" and "/sync" can be
    // different endpoints, and a query value may end in a slash.
    const normalized = url.toString();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      targets.push(normalized);
    }
  }

  const payloadRaw = env.BUILD_NUMBER_SYNC_PAYLOAD;
  if (payloadRaw === undefined || payloadRaw === null || String(payloadRaw).trim() === "") {
    throw new Error("BUILD_NUMBER_SYNC_PAYLOAD is required when BUILD_NUMBER_SYNC_URLS is set.");
  }
  let payload;
  try {
    payload = JSON.parse(String(payloadRaw));
  } catch (error) {
    throw new Error(`BUILD_NUMBER_SYNC_PAYLOAD is not valid JSON: ${error.message}`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("BUILD_NUMBER_SYNC_PAYLOAD must be a JSON object.");
  }

  const key = env.BUILD_NUMBER_SYNC_KEY;
  if (key === undefined || key === null || String(key).trim() === "") {
    throw new Error("BUILD_NUMBER_SYNC_KEY is required when BUILD_NUMBER_SYNC_URLS is set.");
  }
  // A header value with a line break or a null, or with a space or tab at either
  // end, is rejected by fetch, and on some Node versions the error message
  // includes the value. Refuse it here, before any request, and never print it.
  if (/[\0\r\n]|^[ \t]|[ \t]$/.test(String(key))) {
    throw new Error("BUILD_NUMBER_SYNC_KEY contains a line break or a null, or starts or ends with a space or tab. HTTP headers reject these. Remove them from the secret.");
  }

  const header = String(env.BUILD_NUMBER_SYNC_KEY_HEADER ?? DEFAULT_HEADER).trim() || DEFAULT_HEADER;
  const attempts = Number(env.BUILD_NUMBER_SYNC_ATTEMPTS ?? 3);
  if (!Number.isSafeInteger(attempts) || attempts < 1) {
    throw new Error("BUILD_NUMBER_SYNC_ATTEMPTS must be a whole number of 1 or more.");
  }
  const retryMs = Number(env.BUILD_NUMBER_SYNC_RETRY_MS ?? 3000);
  if (!Number.isSafeInteger(retryMs) || retryMs < 0) {
    throw new Error("BUILD_NUMBER_SYNC_RETRY_MS must be a whole number of 0 or more.");
  }

  const timeoutMs = Number(env.BUILD_NUMBER_SYNC_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    throw new Error("BUILD_NUMBER_SYNC_TIMEOUT_MS must be a whole number of 1 or more.");
  }
  const totalMs = Number(env.BUILD_NUMBER_SYNC_TOTAL_MS ?? DEFAULT_TOTAL_MS);
  if (!Number.isSafeInteger(totalMs) || totalMs < 1) {
    throw new Error("BUILD_NUMBER_SYNC_TOTAL_MS must be a whole number of 1 or more.");
  }

  return { skip: false, urls: targets, payload, key: String(key), header, attempts, retryMs, timeoutMs, totalMs };
}

// Reads the response body, but gives up when the request's time limit passes.
// The limit covers the body too: a server that keeps sending bytes slowly would
// otherwise keep the read open for ever, because each byte resets a body timer.
function readBody(response, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("timed out"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    response.text().then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

// The key must never reach the job log, even inside an error from fetch.
function hideKey(text, key) {
  const value = String(key ?? "");
  return value ? String(text).split(value).join("[key hidden]") : String(text);
}

function discard(response) {
  response.body?.cancel?.().catch?.(() => {});
}

export async function publishTo(url, config, {
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
  deadlineAt = Infinity,
} = {}) {
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let lastError;
  for (let attempt = 1; attempt <= config.attempts; attempt++) {
    if (now() >= deadlineAt) {
      return {
        ok: false,
        error: lastError
          ? `${lastError}; the total time limit for the sync ran out`
          : "the total time limit for the sync ran out before this endpoint was tried",
      };
    }

    // One time limit per attempt, shared by the request and reading its body.
    const signal = AbortSignal.timeout(timeoutMs);

    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        // Never follow a redirect: it would carry the key to wherever the
        // server points, including a plain HTTP address.
        redirect: "manual",
        signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          [config.header]: config.key,
          "User-Agent": USER_AGENT,
        },
        body: JSON.stringify(config.payload),
      });
    } catch (error) {
      lastError = signal.aborted
        ? `timed out after ${timeoutMs} ms`
        : `network error: ${hideKey(error.message, config.key)}`;
      if (attempt < config.attempts) {
        await sleep(config.retryMs);
        continue;
      }
      return { ok: false, error: lastError };
    }

    if (response.ok) {
      discard(response);
      return { ok: true };
    }

    if (response.status >= 300 && response.status < 400) {
      discard(response);
      return {
        ok: false,
        error: `HTTP ${response.status}: the endpoint redirected, and redirects are not followed so the key is not forwarded. Use the final address in BUILD_NUMBER_SYNC_URLS.`,
      };
    }

    let body;
    try {
      body = await readBody(response, signal);
    } catch (error) {
      discard(response);
      lastError = signal.aborted
        ? `HTTP ${response.status}, then timed out after ${timeoutMs} ms reading the response`
        : `HTTP ${response.status}, then the response could not be read`;
      // A 4xx will not change on a second try, so it is never retried, even if
      // its body stalls. Only a retryable status (5xx) goes round again.
      if (response.status >= 400 && response.status < 500) {
        return { ok: false, error: lastError };
      }
      if (attempt < config.attempts) {
        await sleep(config.retryMs);
        continue;
      }
      return { ok: false, error: lastError };
    }

    if (isChallenge(body)) {
      return {
        ok: false,
        error: `HTTP ${response.status}: blocked by a WAF challenge before reaching the backend.`,
      };
    }

    // The body is used only to spot a challenge page. It is never put in the
    // error: a backend can echo the key back in a 401 page, and the error is
    // printed to the job log.
    if (response.status >= 400 && response.status < 500) {
      return { ok: false, error: `HTTP ${response.status} (response body not shown)` };
    }

    lastError = `HTTP ${response.status} (response body not shown)`;
    if (attempt < config.attempts) {
      await sleep(config.retryMs);
      continue;
    }
  }
  return { ok: false, error: lastError };
}

export async function main({
  env = process.env,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  out = (line) => console.log(line),
  err = (line) => console.error(line),
} = {}) {
  let config;
  try {
    config = parseConfig({ env });
  } catch (error) {
    err(error.message);
    return 1;
  }

  if (config.skip) {
    out("No build number sync URLs configured. Skipping.");
    return 0;
  }

  out(`Publishing build number payload to ${config.urls.length} endpoint(s).`);
  const deadlineAt = Date.now() + config.totalMs;
  const results = [];
  for (const url of config.urls) {
    out(`→ ${url}`);
    const result = await publishTo(url, config, { fetchImpl, sleep, deadlineAt });
    if (result.ok) out("  ok");
    else err(`  failed: ${result.error}`);
    results.push({ url, ...result });
  }

  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    err(`Build number sync failed for ${failed.length}/${results.length} endpoint(s).`);
    return 1;
  }

  out("All endpoints updated.");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
