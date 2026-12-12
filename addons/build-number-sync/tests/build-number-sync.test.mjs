import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { main, parseConfig, publishTo } from "../files/scripts/publish-build-number.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, "..", "files", "scripts", "publish-build-number.mjs");

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}`; // parseConfig enforces https; tests pass urls via config/publishTo
  try {
    return await fn(url);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function baseConfig(overrides = {}) {
  return {
    skip: false,
    urls: ["https://example.test"],
    payload: { app: "demo", build: 7 },
    key: "secret-key",
    header: "X-Build-Number-Key",
    attempts: 3,
    retryMs: 0,
    ...overrides,
  };
}

function io() {
  const out = [];
  const err = [];
  return { out, err, collect: { out: (l) => out.push(String(l)), err: (l) => err.push(String(l)) } };
}

test("parseConfig skips when no URLs are configured", () => {
  assert.deepEqual(parseConfig({ env: {} }), { skip: true, urls: [] });
  assert.deepEqual(parseConfig({ env: { BUILD_NUMBER_SYNC_URLS: "   " } }), { skip: true, urls: [] });
});

test("parseConfig parses and normalizes URLs and payload", () => {
  const cfg = parseConfig({
    env: {
      BUILD_NUMBER_SYNC_URLS: "https://a.example.com, https://b.example.com/  https://a.example.com",
      BUILD_NUMBER_SYNC_PAYLOAD: '{"app":"x","build":3}',
      BUILD_NUMBER_SYNC_KEY: "k",
    },
  });
  assert.equal(cfg.skip, false);
  // The serialised form is kept, so a trailing slash stays where it was written.
  assert.deepEqual(cfg.urls, ["https://a.example.com/", "https://b.example.com/"]);
  assert.deepEqual(cfg.payload, { app: "x", build: 3 });
  assert.equal(cfg.header, "X-Build-Number-Key");
});

test("parseConfig keeps trailing slashes in paths and queries", () => {
  const cfg = parseConfig({
    env: {
      BUILD_NUMBER_SYNC_URLS: "https://api.example/sync/ https://api.example/sync https://api.example/hook?next=/home/",
      BUILD_NUMBER_SYNC_PAYLOAD: "{}",
      BUILD_NUMBER_SYNC_KEY: "k",
    },
  });
  // "/sync/" and "/sync" can be different endpoints, so both are kept.
  assert.deepEqual(cfg.urls, [
    "https://api.example/sync/",
    "https://api.example/sync",
    "https://api.example/hook?next=/home/",
  ]);
});

test("parseConfig reads the time limits and rejects bad ones", () => {
  const env = { BUILD_NUMBER_SYNC_URLS: "https://a.example", BUILD_NUMBER_SYNC_PAYLOAD: "{}", BUILD_NUMBER_SYNC_KEY: "k" };
  const cfg = parseConfig({ env });
  assert.equal(cfg.timeoutMs, 15000);
  assert.equal(cfg.totalMs, 120000);
  const set = parseConfig({ env: { ...env, BUILD_NUMBER_SYNC_TIMEOUT_MS: "500", BUILD_NUMBER_SYNC_TOTAL_MS: "9000" } });
  assert.equal(set.timeoutMs, 500);
  assert.equal(set.totalMs, 9000);
  for (const name of ["BUILD_NUMBER_SYNC_TIMEOUT_MS", "BUILD_NUMBER_SYNC_TOTAL_MS"]) {
    for (const bad of ["0", "-1", "abc", "1.5"]) {
      assert.throws(() => parseConfig({ env: { ...env, [name]: bad } }), new RegExp(name), `${name}=${bad}`);
    }
  }
});

test("parseConfig rejects a key that HTTP headers reject, without printing it", () => {
  const env = { BUILD_NUMBER_SYNC_URLS: "https://a.example", BUILD_NUMBER_SYNC_PAYLOAD: "{}" };
  for (const key of ["KEYVALUE1\nKEYVALUE2", "KEYVALUE1\rKEYVALUE2", "KEYVALUE1\0KEYVALUE2", " KEYVALUE1", "KEYVALUE1 ", "\tKEYVALUE1", "KEYVALUE1\t"]) {
    let message = "";
    try { parseConfig({ env: { ...env, BUILD_NUMBER_SYNC_KEY: key } }); } catch (error) { message = error.message; }
    assert.match(message, /BUILD_NUMBER_SYNC_KEY contains/, JSON.stringify(key));
    assert.ok(!message.includes("KEYVALUE"), `the key was printed for ${JSON.stringify(key)}`);
  }
  // An ordinary key, with inner spaces, is fine.
  assert.equal(parseConfig({ env: { ...env, BUILD_NUMBER_SYNC_KEY: "a b-c_d" } }).key, "a b-c_d");
});

test("a network error that echoes the key is printed with the key hidden", async () => {
  const fetchImpl = async () => { throw new Error('Headers.append: "secret-key" is an invalid header value.'); };
  const result = await publishTo("https://example.test", baseConfig({ attempts: 1 }), { fetchImpl, sleep: async () => {} });
  assert.equal(result.ok, false);
  assert.ok(!result.error.includes("secret-key"), result.error);
  assert.match(result.error, /\[key hidden\]/);
});

test("parseConfig enforces https, valid JSON object payload, and key", () => {
  assert.throws(() => parseConfig({ env: { BUILD_NUMBER_SYNC_URLS: "http://a.test", BUILD_NUMBER_SYNC_PAYLOAD: "{}", BUILD_NUMBER_SYNC_KEY: "k" } }), /Refusing to send/);
  assert.throws(() => parseConfig({ env: { BUILD_NUMBER_SYNC_URLS: "not a url", BUILD_NUMBER_SYNC_PAYLOAD: "{}", BUILD_NUMBER_SYNC_KEY: "k" } }), /invalid URL/);
  assert.throws(() => parseConfig({ env: { BUILD_NUMBER_SYNC_URLS: "https://a.test", BUILD_NUMBER_SYNC_KEY: "k" } }), /PAYLOAD is required/);
  assert.throws(() => parseConfig({ env: { BUILD_NUMBER_SYNC_URLS: "https://a.test", BUILD_NUMBER_SYNC_PAYLOAD: "{", BUILD_NUMBER_SYNC_KEY: "k" } }), /not valid JSON/);
  assert.throws(() => parseConfig({ env: { BUILD_NUMBER_SYNC_URLS: "https://a.test", BUILD_NUMBER_SYNC_PAYLOAD: "[1]", BUILD_NUMBER_SYNC_KEY: "k" } }), /must be a JSON object/);
  assert.throws(() => parseConfig({ env: { BUILD_NUMBER_SYNC_URLS: "https://a.test", BUILD_NUMBER_SYNC_PAYLOAD: "{}", BUILD_NUMBER_SYNC_KEY: " " } }), /KEY is required/);
});

test("main skips when not configured", async () => {
  const c = io();
  const code = await main({ env: {}, ...c.collect });
  assert.equal(code, 0);
  assert.match(c.out.join("\n"), /Skipping/);
});

test("publishTo posts payload and auth header on success", async () => {
  await withServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      assert.equal(req.method, "POST");
      assert.equal(req.headers["x-build-number-key"], "secret-key");
      assert.equal(req.headers["content-type"], "application/json");
      assert.deepEqual(JSON.parse(body), { app: "demo", build: 7 });
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
    });
  }, async (url) => {
    const result = await publishTo(url, baseConfig(), { sleep: async () => {} });
    assert.deepEqual(result, { ok: true });
  });
});

test("publishTo retries on 5xx and then succeeds", async () => {
  let calls = 0;
  await withServer((req, res) => {
    calls += 1;
    req.resume();
    req.on("end", () => {
      if (calls < 3) {
        res.writeHead(503);
        res.end("busy");
      } else {
        res.writeHead(200);
        res.end("ok");
      }
    });
  }, async (url) => {
    const result = await publishTo(url, baseConfig({ attempts: 3 }), { sleep: async () => {} });
    assert.deepEqual(result, { ok: true });
    assert.equal(calls, 3);
  });
});

test("publishTo does not retry on 4xx and reports detail", async () => {
  let calls = 0;
  await withServer((req, res) => {
    calls += 1;
    req.resume();
    req.on("end", () => { res.writeHead(401); res.end("bad key"); });
  }, async (url) => {
    const result = await publishTo(url, baseConfig({ attempts: 3 }), { sleep: async () => {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 401/);
    assert.equal(calls, 1);
  });
});

test("publishTo never follows a redirect, so the key is not forwarded", async () => {
  const hits = { start: 0, leak: 0 };
  let leakedKey;
  await withServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.url === "/start") {
        hits.start += 1;
        res.writeHead(307, { location: "/leak" });
        res.end();
      } else {
        hits.leak += 1;
        leakedKey = req.headers["x-build-number-key"];
        res.writeHead(200);
        res.end("ok");
      }
    });
  }, async (url) => {
    const result = await publishTo(`${url}/start`, baseConfig({ attempts: 3 }), { sleep: async () => {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 307.*redirect/);
    assert.equal(hits.start, 1, "a redirect is not retried");
    assert.equal(hits.leak, 0, "the redirect target is never contacted");
    assert.equal(leakedKey, undefined);
  });
});

test("publishTo asks fetch not to follow redirects and gives it a time limit", async () => {
  let seen;
  const fetchImpl = async (url, options) => {
    seen = options;
    return { ok: true, status: 200, body: null };
  };
  await publishTo("https://example.test", baseConfig(), { fetchImpl });
  assert.equal(seen.redirect, "manual");
  assert.ok(seen.signal instanceof AbortSignal);
});

test("publishTo gives up on a response whose body never ends, and tries again", async () => {
  let requests = 0;
  const timers = [];
  await withServer((req, res) => {
    requests += 1;
    req.resume();
    req.on("end", () => {
      res.writeHead(503);
      // Keep sending a byte for ever. Each byte would reset a body timeout.
      const timer = setInterval(() => res.write("x"), 20);
      timers.push(timer);
      res.on("close", () => clearInterval(timer));
    });
  }, async (url) => {
    const started = Date.now();
    const result = await publishTo(url, baseConfig({ attempts: 2, timeoutMs: 250 }), { sleep: async () => {} });
    const took = Date.now() - started;
    assert.equal(result.ok, false);
    assert.match(result.error, /timed out after 250 ms reading the response/);
    assert.equal(requests, 2, "a timeout is retried like a 5xx");
    assert.ok(took < 3000, `took ${took} ms`);
  });
  timers.forEach(clearInterval);
});

test("a 4xx whose body then stalls is not retried", async () => {
  let requests = 0;
  const timers = [];
  await withServer((req, res) => {
    requests += 1;
    req.resume();
    req.on("end", () => {
      res.writeHead(401);
      res.write("x");
      const timer = setInterval(() => res.write("x"), 20);
      timers.push(timer);
      res.on("close", () => clearInterval(timer));
    });
  }, async (url) => {
    const result = await publishTo(url, baseConfig({ attempts: 3, timeoutMs: 250 }), { sleep: async () => {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /HTTP 401, then timed out/);
    assert.equal(requests, 1, "a 4xx is final, so the request is sent once");
  });
  timers.forEach(clearInterval);
});

test("publishTo gives up on a server that never answers", async () => {
  const sockets = new Set();
  const server = createServer((req) => { req.resume(); });
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const result = await publishTo(`http://127.0.0.1:${port}`, baseConfig({ attempts: 1, timeoutMs: 200 }), { sleep: async () => {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /timed out after 200 ms/);
  } finally {
    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => server.close(resolve));
  }
});

test("publishTo stops before sending anything once the total time limit has passed", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: true, status: 200, body: null }; };
  const result = await publishTo("https://example.test", baseConfig(), { fetchImpl, now: () => 1000, deadlineAt: 1000 });
  assert.equal(calls, 0);
  assert.equal(result.ok, false);
  assert.match(result.error, /total time limit/);
});

test("publishTo stops retrying when the total time limit passes between attempts", async () => {
  let clock = 0;
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return { ok: false, status: 503, text: async () => "busy" }; };
  const sleep = async () => { clock += 5000; };
  const result = await publishTo("https://example.test", baseConfig({ attempts: 5 }), { fetchImpl, sleep, now: () => clock, deadlineAt: 6000 });
  assert.equal(calls, 2);
  assert.match(result.error, /HTTP 503.*total time limit/);
});

test("an error never contains the response body, even if it echoes the key", async () => {
  const bodies = [
    ["401", 401, "invalid key: secret-key"],
    ["403", 403, "Forbidden. You sent secret-key"],
    ["503", 503, "upstream failed for secret-key"],
  ];
  for (const [label, status, text] of bodies) {
    await withServer((req, res) => {
      req.resume();
      req.on("end", () => { res.writeHead(status); res.end(text); });
    }, async (url) => {
      const result = await publishTo(url, baseConfig({ attempts: 1 }), { sleep: async () => {} });
      assert.equal(result.ok, false, label);
      assert.ok(result.error.includes(`HTTP ${status}`), label);
      assert.ok(!result.error.includes("secret-key"), `${label}: ${result.error}`);
      assert.ok(!result.error.includes(text), label);
    });
  }
});

test("main never prints the key or a response body that echoes it", async () => {
  const c = io();
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => "bad key secret-key" });
  const code = await main({
    env: { BUILD_NUMBER_SYNC_URLS: "https://a.example", BUILD_NUMBER_SYNC_PAYLOAD: "{}", BUILD_NUMBER_SYNC_KEY: "secret-key" },
    fetchImpl, sleep: async () => {}, ...c.collect,
  });
  assert.equal(code, 1);
  assert.ok(!c.out.concat(c.err).join("\n").includes("secret-key"));
});

test("publishTo detects WAF/challenge HTML and does not retry", async () => {
  let calls = 0;
  await withServer((req, res) => {
    calls += 1;
    req.resume();
    req.on("end", () => { res.writeHead(403, { "content-type": "text/html" }); res.end("<!DOCTYPE html><title>Just a moment...</title>"); });
  }, async (url) => {
    const result = await publishTo(url, baseConfig({ attempts: 3 }), { sleep: async () => {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /WAF challenge/);
    assert.equal(calls, 1);
  });
});

test("publishTo retries on network errors", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls < 2) throw new Error("connect reset");
    return new Response("ok", { status: 200 });
  };
  const result = await publishTo("https://example.test", baseConfig({ attempts: 3 }), { fetchImpl, sleep: async () => {} });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 2);
});

test("main attempts every endpoint and fails if any fails", async () => {
  let okCalls = 0;
  let badCalls = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("good")) { okCalls += 1; return new Response("ok", { status: 200 }); }
    badCalls += 1;
    return new Response("nope", { status: 401 });
  };
  const c = io();
  const code = await main({
    env: {
      BUILD_NUMBER_SYNC_URLS: "https://good.example, https://bad.example",
      BUILD_NUMBER_SYNC_PAYLOAD: '{"app":"x","build":1}',
      BUILD_NUMBER_SYNC_KEY: "k",
      BUILD_NUMBER_SYNC_ATTEMPTS: "1",
    },
    fetchImpl,
    sleep: async () => {},
    ...c.collect,
  });
  assert.equal(code, 1);
  assert.equal(okCalls, 1);
  assert.equal(badCalls, 1);
  assert.match(c.err.join("\n"), /failed for 1\/2/);
});

test("main reports config errors and never prints key", async () => {
  const c = io();
  const code = await main({ env: { BUILD_NUMBER_SYNC_URLS: "http://bad" }, ...c.collect });
  assert.equal(code, 1);
  assert.match(c.err.join("\n"), /Refusing to send/);
  assert.ok(!c.err.join("\n").includes("secret"));
});

test("CLI skips when not configured", () => {
  const r = spawnSync(process.execPath, [script], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Skipping/);
});

test("CLI fails on bad config", () => {
  const r = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, BUILD_NUMBER_SYNC_URLS: "http://example.com", BUILD_NUMBER_SYNC_PAYLOAD: "{}", BUILD_NUMBER_SYNC_KEY: "k" },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Refusing to send/);
});
