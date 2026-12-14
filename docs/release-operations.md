# Mica release and recovery

A web deployment, a TestFlight distribution, an App Review submission and a public
launch are separate decisions. Keep account contacts, screenshots with personal
data, release profiles, agreements, secrets and unpublished pages outside Git.
Use dedicated synthetic accounts and approved fixture images.

## 1. Reproduce the candidate

1. Start with a clean copy of the candidate commit, the checked-in lockfile and
   Node 24. Run `npm ci`, `npm audit` and `npx playwright install chromium webkit`.
2. Run `CI=1 npm run release:check` and `npm run test:native`. Run
   `python3 -B tests/market-collector.test.py`, `python3 -B tests/public-sales.test.py`
   and `python3 -B tests/auction-references.test.py`. Keep any traces private.
   The CI reporter prints counts and failure locations. Review every skip,
   including database-only tests covered by the next step.
3. If the static baseline changes, inspect the actual changes first. Build with
   `node scripts/build.mjs --neutral-public-config` and compare each relative
   filename and digest against `scripts/preview.sha256`. Only after review, replace
   that file with the sorted SHA-256 list for `dist` using the existing format.
   Run `npm run verify:preview-artifact` from clean source. Preserve older evidence.
4. On a Mac with Supabase CLI and the dedicated local Docker context
   `colima-mica-dev` running, run `npm run verify:local-release`. Stop if the
   expected local context is unavailable or another drill owns the ports.
   This creates a temporary project and local mail inbox, applies migrations
   there, exercises database policies, accounts, private photos, sales,
   idempotent retries, imports, deletion and restoration, then removes its
   temporary stack. It never needs a hosted service key. An interrupted run may
   need cleanup. Confirm the temporary work directory, project and container
   labels match before cleaning only that drill.
5. Run `MICA_RELEASE_COMMIT="$(git rev-parse HEAD)" CI=1 npm run beta:check`
   in the clean Git checkout. For an exported source archive, supply the full
   originating commit hash directly. It replaces the local staging directory
   `/tmp/mica-client-reset-corrected`. Keep that path exclusive throughout
   preparation and verification. Never upload the source directory as the build.

Do not automatically reconcile older migration names against production. Verify
deployed function signatures, constraints and grants independently. A successful
local run does not establish hosted parity.

## 2. Verify a web release

- Check the intended project and team, deployed revision, previous healthy
  deployment, Git integration, schedules and provider limits. Verify the
  staged output and manifest again with `npm run verify:release-routing`.
- Keep `MICA_INCLUDE_APP_LINKS` unset until the owner has confirmed the domain,
  team and registered ID and explicitly approved the binding. Verify the
  signed-out fallback at `/auth/native-return`. It must clear the query string,
  suppress referrers, prevent caching and avoid booting the main application.
- Use only the reviewed prebuilt output. Stage without moving the public
  alias. Check the shell, critical asset digests, held routes, service status
  and callback headers before moving the alias. Check the alias again afterward.
- Run `npm run release:health -- <commit>` after publication with the exact
  commit ID. It reads the shell, core services, capability states and callback.
  It does not request a paid lookup. A healthy result establishes reachability
  and the expected feature holds. Check signed-in actions separately.
- Exercise search, a confirmed printing, add, restart, edit and delete on a
  dedicated test collection. Verify a signed-out browser can only see public
  content. Test permission denial, manual search and withdrawal. With an
  approved budget and approved image, verify an actual identification.
- Do not publish private drafts as part of a production build. Review
  new domains, access changes and any new provider costs separately.

## 3. Prepare iOS

1. For a local Debug smoke test, run `npm run ios:device`. This removes any
   previous distribution settings. Never upload this target as a release.
2. Require a registered app ID, team, controlled HTTPS host, version, unique
   build number and supported device families. Prepare a private JSON file
   with `teamId`, `bundleId`, `version`, positive integer `build` and `devices`
   (`iphone` or `universal`). Set `appIdPrefix` separately if it differs from
   the team ID. Do not include credentials. Set `MICA_IOS_PROFILE` to the
   absolute file path. Pin the reviewed service origins before building.
3. Run `npm run ios:prepare` and `npm run ios:verify`. Open the Xcode project
   and verify the Release scheme, identity and Associated Domains entitlement.
   Only after domain approval, set `MICA_INCLUDE_APP_LINKS=1` for the intended
   web package and route check using that same profile. Inspect the resulting
   JSON over HTTPS without redirects. Check its app ID prefix and limit the
   path to `/auth/native-return`. Verify the hosted authentication redirect
   allowlist and the actual sender. Test signup and recovery links both cold
   and warm on a real device. Test wrong-device, invalid and replayed links.
4. Once signing is authorized, archive for iOS. Set `MICA_IOS_ARCHIVE` to the
   signed `.xcarchive` and run `npm run ios:archive:verify`. Validate with
   Apple using the approved account. Review the combined privacy report and
   data handling by included SDKs. Preserve the exact build, matching symbols,
   signing record, source revision and results privately.
5. Verify a fresh install and update on each supported device family. Exercise
   camera permission, an actual photo, denied permissions, search, offline retry,
   account switching and deletion on test data. Require an independent reviewer
   to repeat the test path on the signed candidate before submission.

## 4. Respond to an incident

Use `GET /api/health?scope=core` for service checks without contacting the
market provider. Monitor failures, authentication, writes, scan latency and
provider limits separately. Route a test alert to the designated responder
and verify acknowledgement before relying on the alert.

- Stop rollout on an ownership leak, loss of saved data, stuck sign-in or bad
  deployment. Record the affected version, UTC window and aggregate impact.
  Keep personal content, credentials and request bodies out of public logs.
- For a scan incident, set `MICA_PAUSE_CLOUD_SCANS=1` on the approved service
  and deploy the reviewed configuration. Verify a paused response before
  authentication or quota use, manual search and unchanged stored cards.
  The health check should flag the changed capability. Re-enable only after
  resolving the problem and rerunning consent and availability checks.
- For a web regression, restore the previous reviewed, compatible deployment.
  Check its expected service behavior and run old and current client saves.
  Keep permission enforcement in place. If the old endpoint lacks safeguards,
  pause the affected route or ship a compatible fix forward. Never assume a
  web rollback can remove a binary already installed on a phone.
- Preserve restricted evidence. Have an authorized owner revoke compromised
  access, rotate affected keys, verify recovery and evaluate any notifications.
  A database reversal needs its own reviewed plan and approval.

## 5. Restore with verification

Record the owner, responder, recovery time and acceptable loss window. Confirm
encrypted backups cover both database rows and actual private Storage objects.
Verify separate key custody, retention and a deletion ledger. Never put keys or
recovery archives into source, CI output or a release bundle.

The local drill uses a unique in-memory key and synthetic objects. It checks
authenticated decryption, ownership, content hashes and post-snapshot deletion.
For real recovery, rehearse an approved snapshot in an isolated, access-controlled
environment with email, jobs and external providers disabled. Restore objects
and rows together, replay deletions before access, check counts, hashes, access
policies and signed URLs with test identities, and measure elapsed time. Document
the verified recovery point and impact. Only an authorized operator may switch
traffic or restore production. Retire the rehearsal environment under the
approved retention policy and repeat after material storage changes.
