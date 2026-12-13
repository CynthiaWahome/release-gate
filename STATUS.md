# Status: where the release gate stands, and where to pick it up

Last updated 2026-12-13. This file is a hand-off. If it is more than a few weeks old, check it against the pull requests and issues before trusting it.

## What this is

A two-person release gate for GitHub Actions: one person requests a release, a different named person approves it, and only then does the publish workflow run. Optional **add-ons** (in `addons/`) add the real mobile release machinery on top. The core is described in [SPEC.md](SPEC.md), set up with [SETUP.md](SETUP.md), and its threat model is in [THREAT_MODEL.md](THREAT_MODEL.md).

## The core gate: done, hardened, and proven in a real adoption

The gate was attacked with two accounts, fixed, and then adopted in a separate repository (a Capacitor Android app) to test it for real.

| Fixed | Pull request |
|---|---|
| Approval bound to the exact head commit | #31 |
| Forged requester, replay and tampered requests refused | #33 |
| Closing a published request, and a stricter expiry job | #35 |
| Actions moved to Node 24 and pinned to commit SHAs | #37 |
| A re-run of a request run can no longer forge a requester | #39 |
| Trigger guard now reads quoted keys; a failed parent read gives a refusal | #42 |

Proven in the adoption, on a real repository: a request, a refused self-approval, approval by a different person, a publish, and a single-use close; an Android bundle built inside the gate; the publish job pausing for a deployment-environment reviewer; and a real read-only call to Google Play (below). Rulesets with required code-owner review were also used for real: a workflow change was blocked until the second owner approved it.

## The add-ons: honest test status

All six pass their own tests against fakes. Only one has run against the real service.

| Add-on | Tests | Real service | Used in the adoption |
|---|---|---|---|
| `runner-fallback` | fixture workflows | no | no (public repository, hosted minutes are free) |
| `disk-cleanup` | a fake filesystem | the reclaim script was measured once on a real hosted runner | no (the build used about 1.5 GiB) |
| `play-version-code` | a fake Play client | **yes**: one app, internal track, read-only (2026-12-13) | **yes**, the script unchanged |
| `aab-build` | a fake runner, real keystores | no | no (it is built around Expo; the adoption was Capacitor) |
| `play-upload` | fake inputs | no | no |
| `build-number-sync` | a local test server | no | no |

What the `play-version-code` run showed: it reported the highest version code of an existing release, and the bundle list returned `[1, 2]` while the track held only `2`. So the bundle list **does** include an uploaded bundle that no release uses.

The add-ons were extracted from a live Expo release pipeline that has shipped to Google Play. That pipeline is the reference for behaviour. These copies are rewrites, and each README says what is new compared with the source.

## Open items

| Item | Where |
|---|---|
| Verification runs from the pull request's merge ref; decide how to move it to trusted code, or document the plan requirement | #41 |
| Keep the country-availability diagnostic on one line | #43 |
| Say a rejected environment deployment is not an unknown upload outcome | #44 |
| Write the deployment-environment pattern into SETUP.md (required reviewer, why "prevent self-review" is off, an environment does accept a run from a pull request) | not filed |
| A Capacitor build add-on: the build steps worked, signing in CI is **untested** | idea |
| An installer that reads each add-on's `addon.json` (`copies` and `patches`) instead of copying by hand | idea, parked |
| Rulesets for this repository (see below) | not done |
| Adopting the gate in a second, Expo app. Start by reading its existing release workflows, and add the gate as a dry run only | not started |

## Rulesets for this repository

Importable rulesets are in the public gist [two importable packs](https://gist.github.com/CynthiaWahome/3c5973a231c4ac6c59340dfa85839859). Before importing the release-gate pack here:

1. Give the second owner in `.github/CODEOWNERS` **write access**. Today GitHub reports two CODEOWNERS errors for exactly that reason. With code-owner review required and no second eligible owner, the author cannot get a workflow change approved, and an empty bypass list means nobody can skip it.
2. Confirm `CODEOWNERS` shows no errors.
3. An old `protect dev` ruleset exists here but is **disabled**. Replace or enable it deliberately.

## Gotchas learned the hard way

- **Merging a request pull request publishes nothing.** Approve it with a review. The merge button sits right under the review box.
- **Stacked pull requests and "dismiss stale approvals".** Merging the lower pull request moves the base, and GitHub dismisses the approval on the upper one ("The merge-base changed after approval"). Rebase the upper branch and approve once more.
- **Merge as the main account.** A second account that merges through the web exposes its own email in the merge commit unless it has email privacy on. Turn on "Keep my email addresses private" and "Block command line pushes that expose my email" for every account.
- **Job logs on a public repository are public.** The lookup script prints release notes as diagnostics. Hide them, and note that GitHub masks every `{` if the secret is a multi-line JSON file.
- **A repository secret is readable by any workflow on any branch.** Keep store credentials in a deployment environment with a required reviewer.
- **GitHub reports `BLOCKED` without saying why.** The merge box has the reason; the API does not.

## To pick up, in order

1. Merge or close any open pull requests and read the open items above.
2. Fix #43 and #44 (each small), then copy the fixed script into any repository that vendored it.
3. Give the second owner write access here, then import the release-gate ruleset pack.
4. Decide #41.
5. Signing in CI, tested **without uploading**, then the upload to a testing track. Both involve a keystore, so they come last and only after the credentials sit in a protected environment.
6. Update this file.
