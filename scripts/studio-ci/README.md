# Disposable userscripts checks on the Studio

The SoundCloud metadata workflow uses one repository-scoped Linux ARM64 runner per job. Pull requests, including forks, and pushes to main execute as an unprivileged account inside a fresh VM with the normal Chrome sandbox. The operator uses the signed-in GitHub CLI for repository Actions reads and repository runner registration. Its credentials stay on the host. The VM has no shared host directories or deploy keys. Its network only forwards the GitHub control and checkout endpoints and the storage account GitHub assigns to the job log.

## Provision the operator

Use the Mac Studio operator session with Homebrew Python 3.11+, QEMU, GitHub CLI and the mounted external build volume. The existing Studio validation proxy and bridge in `/Users/Shared/MixesDB-Runner-Setup` and the cached ARM64 Ubuntu cloud image are digest-checked by `guest.py`. Store the production origin addresses, one IP per line, in the operator-owned `~/Library/Application Support/MixesDB Userscripts CI/deny-addresses`. The proxy denies these addresses along with non-public routes. Keep the operator signed in and the machine awake. Reauthenticate the repository CLI identity when it expires.

The Dockerfile pins the Ubuntu base manifest, Google Chrome, Deno and the Actions runner. Rebuild in this directory with `docker build --platform linux/arm64 -t mixesdb-userscripts-studio:checked .`, then run `python3 cache_image.py mixesdb-userscripts-studio:checked`. The cache command prints the archive filename and SHA-256. A rebuild that changes those values needs a reviewed update to the two constants in `guest.py`. Existing cached archives remain usable for recovery.

From this checkout, run `python3 scripts/studio-ci/install.py FULL_REVIEWED_SHA --stage` to copy the immutable operator and qualify a disposable guest without registration. For an initial routing PR, the operator can invoke the staged `worker.py` once for its real GitHub check. After merge, fetch main and run the installer at the exact protected merge SHA without `--stage`. The per-user launch agent polls once per minute. If the Studio is unavailable, the job waits for its unique run-and-attempt label.

## Monitor and recover

The agent writes `health.json`, an active job journal, and result receipts under `~/Library/Application Support/MixesDB Userscripts CI/`. Verify the job URL, conclusion, runner ID, group, and downloadable log against GitHub. An offline registration may be removed after its name and ID match the local journal. A busy or unmatched registration requires operator reconciliation. Let any active job finish before unloading `com.mixesdb.userscripts-validation` and replacing the installation. To roll back, revert the routing or operator change through a reviewed PR, fetch the new main revision, and install it from that commit.
