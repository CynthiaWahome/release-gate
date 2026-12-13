# play-version-code

Asks Google Play for the highest `versionCode` it already knows about, so each automated build can use the next one up.

[← Back to add-ons](../README.md)

## What it does

`get-play-version-code.mjs <packageName> [track]` looks at **every track** (internal, alpha, beta, production and any custom ones) and **every release** on them. It also reads **every uploaded app bundle** for the app, including one that no release uses any more. It prints one number: the highest `versionCode` found in either place. It prints `0` when the app has nothing on Play yet.

Bundles matter because Play never accepts a `versionCode` it has already seen. A bundle that was uploaded and then dropped from its release is on no track, so reading tracks alone could return a number lower than one Play has already used. Google's page for the bundle list says it lists "all current Android App Bundles of the app and edit". It does include one that no release uses: in a real run (2026-12-13) the bundle list returned `[1, 2]` while the only release held `2`. Taking the maximum of both lists means a dropped draft cannot make the number too low. A project that ships APKs instead of bundles needs the same read for APKs, which this add-on does not do.

Because it reads Play's own record instead of a local counter, it stays correct even if someone uploads a build to Play by hand. Google Play rejects a bundle whose `versionCode` it has already seen, so a counter that drifts breaks the release.

**Your build should use that number plus one.**

**A re-run builds a new, higher version.** Because the build adds one to the highest code Play already has, re-running a publish *after* the upload succeeded does not fail as a duplicate. It builds the next version and releases that too. The approval gate closes a request when a publish fails at or after the upload, so a re-run is normally refused; see "After Publish finishes" in [SPEC.md](../../SPEC.md). If the close step itself fails, the request can stay open, and a re-run then releases again. If a publish failed late, check Play Console before you start a new request.

It only reads. It opens a temporary edit to read the track and bundle lists, then deletes it. It changes nothing in Play Console.

**Do not run it at the same time as another publish that uses the same service account for the same app.** Opening an edit makes Google invalidate any other edit that the same service account has open for that app, so a publish running in parallel can fail when it tries to commit. Either run the lookup and the publish one after the other for each app (the approval gate already runs one publish at a time per request), or give the lookup its own service account with read access.

STDOUT carries exactly the one number. Diagnostics go to STDERR, including every track the package has and, for the track you name, its releases and country availability. That helps when a workflow publishes to a different track than the one you are looking at in Play Console.

## Needs

- **Variables:** `ANDROID_PACKAGE_NAME`, the package to look up. If you release more than one app, give each app its own package name.
- **Secrets:** `PLAY_PUBLISHER_SERVICE_ACCOUNT_JSON`, the contents of a Google Play service account key with access to the app. Only `_publish.yml` may reference it.
- **Packages:** `googleapis`. The source project used `^174.0.1`; the current release when this was written was 189.0.0. Only `google.auth.GoogleAuth` and `google.androidpublisher({ version: "v3" })` are used, but newer versions have not been run here.
- **Other add-ons:** none.

## Wire it in

1. Copy `files/scripts/get-play-version-code.mjs` to `scripts/` in your repository.
2. Add the dependency so `npm ci` installs it from your lockfile:

   ```bash
   npm install --save-dev googleapis
   ```

3. In `.github/workflows/_publish.yml`, add this step before the **Build** step:

   ```yaml
         - name: Look up the highest Play versionCode
           env:
             PLAY_PUBLISHER_SERVICE_ACCOUNT_JSON: ${{ secrets.PLAY_PUBLISHER_SERVICE_ACCOUNT_JSON }}
             PACKAGE_NAME: ${{ vars.ANDROID_PACKAGE_NAME }}
             TRACK: ${{ inputs.track }}
           run: |
             version_code="$(node scripts/get-play-version-code.mjs "$PACKAGE_NAME" "$TRACK")"
             echo "Highest existing Play versionCode: $version_code"
             echo "PLAY_MAX_VERSION_CODE=$version_code" >> "$GITHUB_ENV"
   ```

4. Make your build use `PLAY_MAX_VERSION_CODE + 1` as the new `versionCode`.
5. Create the service account key in Google Cloud, grant it access to the app in Play Console, and store the key as the `PLAY_PUBLISHER_SERVICE_ACCOUNT_JSON` secret.

The values go in through `env:`, never pasted into the script text.

## Safe by default

- Read-only: it never uploads or edits anything in Play.
- It fails loudly, with a message, when the secret is missing, is not valid JSON, or Play returns anything other than "not found". It will not guess a number.
- A 404 is treated as "no releases yet" and prints `0`. Google Play returns the same 404 for a mistyped package name, so the script writes a warning to stderr when it happens. If your app already exists, check the package name.
- Until you wire it in and add the secret, nothing changes.

## How it was tested

Against a fake Google Play client, with the real script:

```bash
addons/play-version-code/tests/run.sh
```

The 25 tests check that the highest code is picked across tracks and releases, that numeric strings are compared as numbers, that non-numeric values are ignored, that only the number reaches stdout while diagnostics reach stderr, that the temporary edit is always deleted (even after an error), that 404 gives `0` with a warning, that 403 and 500 fail without printing a number, and that missing or invalid input fails before any client is created. Two more run the file directly to check the usage and missing-secret failures.

I also broke the script four ways on purpose: taking the lowest code instead of the highest, no longer tolerating a 404, printing diagnostics to stdout, and never deleting the edit. Each made tests fail, and the script was restored afterwards.

**Where it comes from:** a version-code lookup that ran against the real Google Play API in a live Android release pipeline, which shipped to Google Play with it. This copy is a rewrite for the template. Its tests use a fake client, and the script itself has also been run once against the real API (below).

**Run against real Play once (2026-12-13):** in a first adoption, one app, the internal track, with a service account invited to that one app. It reported the highest version code of the existing release (2), read the uploaded bundles (`[1, 2]`, where only 2 is in a release), and the build used 3. The `edits.bundles.list` read is new compared with the original script, and it worked as intended in that run.

**Not covered by that run:** other tracks, an app with no releases yet (the 404 path), and the permission-denied path.

**Before you rely on it:** run it once against your real app, read the stderr output, and compare the number with the highest version code in Play Console.

## Why it exists

Play rejects an upload whose `versionCode` it has already seen, and a hand-kept counter drifts the first time someone uploads from a laptop, or a release is rolled back. Reading Play's own highest code removes that whole class of failure.
