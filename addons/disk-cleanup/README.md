# disk-cleanup

Frees disk space on a GitHub-hosted runner before a heavy native build, then fails in seconds with a clear message if there still is not enough.

[← Back to add-ons](../README.md)

## What it does

Two small scripts:

- **`reclaim-runner-disk.sh`** deletes preinstalled toolchains a mobile build never uses: .NET, GHC, PowerShell, Swift, CodeQL, Chromium, and the Android emulator and system images. Measured on 2026-11-20 on a GitHub-hosted `ubuntu-latest` runner (image `ubuntu-26.04`, version `20261116.202.1`): free space went from 15 GiB to 32 GiB, so it freed about 17 GiB. The figure depends on the runner image, which GitHub changes, so check the before and after output on your own runner. The project this came from remembered a larger figure, but that was never measured.
- **`check-free-disk.sh`** reads the free space and fails with a plain error if it is below a minimum you choose.

It leaves the Android SDK platforms, build-tools, cmake and the NDK alone. Native modules compile C++ against the NDK, so removing it breaks the build in a way that looks unrelated.

## Needs

- **Variables:** none.
- **Secrets:** none.
- **Other add-ons:** none.

## Wire it in

1. Copy `files/scripts/reclaim-runner-disk.sh` and `files/scripts/check-free-disk.sh` to `scripts/` in your repository, and keep them executable.
2. In `.github/workflows/_publish.yml`, add these steps before the **Build** step:

   ```yaml
         - name: Reclaim runner disk space
           if: runner.environment == 'github-hosted'
           run: scripts/reclaim-runner-disk.sh

         - name: Verify enough disk space for the build
           run: scripts/check-free-disk.sh 12
   ```

3. Change `12` to the number of GiB your build needs. The Android release build this came from ran out of space starting at 6.7 GiB, so 12 left a margin.

## Safe by default

- It does nothing on a self-hosted runner. The script checks `RUNNER_ENVIRONMENT` itself, not only the workflow's `if:`, because it deletes system directories. That costs nothing on a VM destroyed after the job, but permanently removes tools from a persistent machine that other repositories may use. A runner that cannot be identified is skipped too.
- A path that is missing from a newer runner image is ignored, not treated as a failure.
- It never publishes or uploads anything.

## How it was tested

Against a fake filesystem in a temporary folder, with the real scripts:

```bash
addons/disk-cleanup/tests/run.sh
```

The tests check that every listed toolchain is removed, that the NDK, build-tools and platforms are kept, that missing paths are tolerated, that a self-hosted or unidentified runner is left untouched, and that the free-space check passes, fails and rejects bad input as expected. I also broke the hosted-runner check on purpose and confirmed the tests fail.

**Where it comes from:** the same reclaim-then-check steps ran in a live Android release pipeline that shipped to Google Play. That pipeline is why the threshold is 12 GiB.

**Run on a real runner:** the reclaim script and the check were run once on a real GitHub-hosted runner, and the before and after figures are in the list above. Runner images change, so re-measure now and then.

**Not tested:** a full release build after the cleanup, with this copy of the scripts. The source pipeline did that; this copy has not.

## Why it exists

A hosted runner has about 7 GB free. A dev APK fits. A release build does not: `expo prebuild --clean` regenerates `android/`, then Gradle builds an AAB with R8 and a JS bundle on top. The first release build died with "No space left on device" at 3.6 GB remaining.
