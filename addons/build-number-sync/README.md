# build-number-sync

Reports a released build/version payload to one or more configured backend endpoints after a successful publish.

[← Back to add-ons](../README.md)

## What it does

`publish-build-number.mjs` POSTs a JSON payload to each configured HTTPS endpoint so downstream systems (for example an in-app update check) can learn which build was released.

- **Safe by default:** if `BUILD_NUMBER_SYNC_URLS` is empty or unset, it prints a skip message, makes no requests, and exits 0.
- **When configured:** it requires `BUILD_NUMBER_SYNC_URLS` (comma/space/newline-separated HTTPS URLs), `BUILD_NUMBER_SYNC_PAYLOAD` (a JSON object), and `BUILD_NUMBER_SYNC_KEY` (sent in `BUILD_NUMBER_SYNC_KEY_HEADER`, default `X-Build-Number-Key`).
- It retries network errors, timeouts and 5xx responses, does not retry 4xx responses (including detected WAF challenge pages) or a redirect, attempts every configured endpoint, and exits non-zero if any endpoint fails.
- **It never follows a redirect.** A redirect would carry the key to wherever the server points, including a plain HTTP address. A `3xx` is reported as a failure; put the final address in `BUILD_NUMBER_SYNC_URLS`.
- **It never prints a response body,** only the HTTP status. A backend can echo the key back in an error page, and the error goes to the job log. It also never prints secret values.
- **URLs are used exactly as written.** A trailing slash stays: `/sync/` and `/sync` can be different endpoints, and a query value may end in a slash.
- **Every request has a time limit that includes reading the response,** so a server that answers and then keeps sending bytes cannot hold the job open. A timeout is retried like a 5xx. The whole sync has a total limit too, so retries across several endpoints stay well inside the job's own timeout.

## Needs

- **Variables:** none required. `BUILD_NUMBER_SYNC_URLS`, `BUILD_NUMBER_SYNC_PAYLOAD`, `BUILD_NUMBER_SYNC_KEY_HEADER` (default `X-Build-Number-Key`), `BUILD_NUMBER_SYNC_ATTEMPTS` (default `3`), `BUILD_NUMBER_SYNC_RETRY_MS` (default `3000`), `BUILD_NUMBER_SYNC_TIMEOUT_MS` (one request including its response, default `15000`) and `BUILD_NUMBER_SYNC_TOTAL_MS` (the whole sync, default `120000`) are runtime inputs, typically provided via workflow/env configuration.
- **Secrets:** `BUILD_NUMBER_SYNC_KEY` (required when URLs are configured). Only the publish workflow may reference it.
- **Packages:** none.
- **Other add-ons:** none required to run the script. The wiring below reads the build number from a step with `id: version`, which comes from [`aab-build`](../aab-build/README.md). Commonly used after a successful upload/publish step (for example with [`play-upload`](../play-upload/README.md)).

## Wire it in

1. Copy `files/scripts/publish-build-number.mjs` to `scripts/publish-build-number.mjs` in your repository.
2. In `.github/workflows/_publish.yml`, add an opt-in step after the publish/upload succeeds. It **must be non-fatal**, which is why the snippet sets `continue-on-error: true`:

   ```yaml
         - name: Sync build number
           if: ${{ success() && vars.BUILD_NUMBER_SYNC_URLS != '' }}
           continue-on-error: true
           env:
             BUILD_NUMBER_SYNC_URLS: ${{ vars.BUILD_NUMBER_SYNC_URLS }}
             BUILD_NUMBER_SYNC_PAYLOAD: ${{ toJson(fromJson(format('{{"app":"{0}","track":"{1}","build":{2}}}', inputs.app, inputs.track, steps.version.outputs.version_code))) }}
             BUILD_NUMBER_SYNC_KEY: ${{ secrets.BUILD_NUMBER_SYNC_KEY }}
             BUILD_NUMBER_SYNC_KEY_HEADER: X-Build-Number-Key
           run: node scripts/publish-build-number.mjs
   ```

   **The payload needs a build number, and the template's `_publish.yml` has no step that produces one.** The snippet reads `steps.version.outputs.version_code`, the output of the step with `id: version` in the [`aab-build`](../aab-build/README.md) wiring (it runs `resolve-version-code.mjs`). Without that step the output is empty, the payload becomes `"build":}`, and `fromJson` fails before the script starts. Because the step is non-fatal, that shows as a warning and **no sync happens**. If you do not use `aab-build`, add your own step with `id: version` that outputs the number the build actually used, or change the payload to read it from wherever you keep it. Do not put in a guessed number.

   Adjust the rest of the payload to match your backend contract. Keep `_publish.yml` as `workflow_call` only and keep all credentials in the publish workflow/environment.

### Why the step must not be able to fail the job

This step runs **after** the store upload. If it could fail the publish job, a backend outage would mark the publish as failed when the release is already out. The approval gate would then close the request and ask for a manual check of the store (see "After Publish finishes" in [SPEC.md](../../SPEC.md)), and the build number would still be unsynced. With `continue-on-error: true`, a failed sync shows as a warning and the release stands.

If the sync matters, re-run it by hand with the same variables (`node scripts/publish-build-number.mjs`). Do not make it a separate job in the same workflow: the approval gate judges the whole publish workflow, so a failing second job would still close the request.

## Safe by default

- No configured URLs: no requests are made.
- Only HTTPS URLs are accepted when configured, and redirects are never followed.
- Missing/invalid payload, key, or URL configuration fails with a clear error before/when syncing.
- Secret values and response bodies are never printed.

## How it was tested

Against a local fake HTTP server (no real backend, no network):

```bash
addons/build-number-sync/tests/run.sh
# or
node --test addons/build-number-sync/tests/build-number-sync.test.mjs
```

The tests cover skip/no-op behavior, config validation, HTTPS enforcement, successful posts, retries on 5xx/network errors, no-retry on 4xx, WAF/challenge detection, a redirect that is refused and never followed (against the real local server), a response that never ends and one that never answers, the total time limit, errors that never contain a response body that echoes the key, trailing slashes kept, multi-endpoint failure reporting, header/payload delivery, and CLI behavior.

**Where it comes from:** a live Android release pipeline that posted the released build number to its backend after the Play upload. This copy is a rewrite and has only run against a local test server.

**New in this copy, never run against a real backend:** refusing redirects, the per-request and total time limits, and never printing a response body.

**One difference that matters in this template:** in that pipeline the sync step was not marked non-fatal, so a backend failure would fail the job after the upload. Here the approval gate would then close the request and say the upload may have started, so the step must be `continue-on-error: true`, as the wiring shows. A test run on a copy of the gate confirmed both outcomes.

**Before you rely on it:** verify once against your real endpoint or endpoints.

## Why it exists

A release can succeed at the store while downstream systems still believe an older build is current. A small, opt-in sync step makes that state update explicit, automatable, and testable as part of the release-gate template.
