#!/bin/bash
set -euo pipefail
systemctl stop serial-getty@ttyAMA0.service || true
exec >/dev/console 2>&1
trap 'sync; systemctl --no-block poweroff' EXIT
mkdir -p /mnt/seed /opt/ci
mount -o ro LABEL=cidata /mnt/seed
tar -xzf /mnt/seed/root.tgz -C /opt/ci
for fs in dev sys proc; do mount --rbind "/$fs" "/opt/ci/$fs"; done
chmod 1777 /opt/ci/tmp
cat >/run/userscripts-chrome.apparmor <<'POLICY'
abi <abi/4.0>,
include <tunables/global>
profile userscripts-chrome /opt/ci/opt/google/chrome/chrome flags=(unconfined) {
  userns,
}
POLICY
apparmor_parser -r /run/userscripts-chrome.apparmor
cd /opt/ci
chroot . runuser -u runner -- /opt/runner/bin/Runner.Listener --version
chroot . runuser -u runner -- deno --version | grep -F 'deno 2.7.12'
chroot . runuser -u runner -- google-chrome --headless --disable-gpu --dump-dom 'data:text/html,<output>qualified</output>' > /tmp/userscripts-browser-check.html
grep -Fq '<output>qualified</output>' /tmp/userscripts-browser-check.html
echo USERSCRIPTS_READY
IFS= read -r ticket </dev/virtio-ports/userscripts.jit
if [[ "$ticket" = STUDIO_CHANNEL_PROBE ]]; then echo USERSCRIPTS_QUALIFIED; exit 0; fi
export https_proxy=http://10.0.2.4:3128 http_proxy=http://10.0.2.4:3128
export HTTPS_PROXY=$https_proxy HTTP_PROXY=$http_proxy
chroot . runuser -u runner -- /bin/bash -c 'cd /opt/runner && exec ./run.sh --jitconfig "$1"' -- "$ticket" > /var/log/userscripts-job.log 2>&1
echo USERSCRIPTS_FINISHED
