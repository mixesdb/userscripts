"""Run one disposable, native ARM64 worker using a read-only image and a bounded GitHub proxy."""

import hashlib
import importlib.util
import ipaddress
import socket
import subprocess
import tempfile
import threading
import time
import uuid
from contextlib import ExitStack
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VOLUME = Path("/Volumes/MixesDBOverflow")
STORAGE = VOLUME / "BuildArtifacts"
BASE_SHA = "7df0201546f75b8bcc1044594c806c35749421ad3c9bc1be2a3ab806cfae39cc"
IMAGE_SHA = "760c62700b1f4034b2bf61d7a04b530c2704f6b8441488dcdd3d0c5357451ed6"
IMAGE_FILE = "40255a6a9acfee5c319c6e175bb2db71abbbfab9354eae993710e8e1f0fb2c1e.tar.gz"
SHARED = Path("/Users/Shared/MixesDB-Runner-Setup")


def verify(path, expected):
    if path.is_symlink() or not path.is_file():
        raise RuntimeError(f"Required regular file unavailable: {path.name}")
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != expected:
            raise ValueError(f"Digest mismatch: {path.name}")
    return path


def stop(vm):
    if vm.poll() is None:
        vm.terminate()
        try:
            vm.wait(timeout=12)
        except subprocess.TimeoutExpired:
            vm.kill()
            vm.wait(timeout=10)


def run(log_host=None, handoff=None):
    if not VOLUME.is_mount() or STORAGE.is_symlink():
        raise ValueError("Studio build volume is unavailable")
    base = verify(STORAGE / "reports-reconcile-tools" / BASE_SHA, BASE_SHA)
    image = verify(STORAGE / "userscripts-ci-tools" / IMAGE_FILE, IMAGE_SHA)
    bridge = verify(
        SHARED / "proxy_bridge.py",
        "7b1547d84645f05cc48e2b19b1679a7c0c63f7eb19205f84583ddbdbe4729cfd",
    )
    module_path = verify(
        SHARED / "egress_proxy.py",
        "54ca8bbcc2a29e157816915fd42d4abcd77c09cd92721948cfc50375ac4dd247",
    )
    spec = importlib.util.spec_from_file_location("egress_proxy", module_path)
    proxy = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(proxy)
    parse = proxy.destination
    allowed = {
        "github.com",
        "api.github.com",
        "codeload.github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    }
    if log_host:
        allowed.add(log_host)

    def destination(header):
        host, port, request = parse(header)
        if (
            request is not None
            or port != 443
            or not (host in allowed or host.endswith(".actions.githubusercontent.com"))
        ):
            raise ValueError("Destination outside the GitHub validation policy")
        return host, port, request

    proxy.destination = destination
    with ExitStack() as resources:
        guest = Path(
            resources.enter_context(
                tempfile.TemporaryDirectory(dir=STORAGE, prefix="userscripts-job-")
            )
        )
        sockets = Path(
            resources.enter_context(
                tempfile.TemporaryDirectory(dir="/private/tmp", prefix="uci-")
            )
        )
        seed = guest / "seed"
        seed.mkdir()
        (seed / "root.tgz").hardlink_to(image)
        (seed / "user-data").write_bytes((ROOT / "guest.sh").read_bytes())
        (seed / "meta-data").write_text(
            f"instance-id: userscripts-{uuid.uuid4().hex}\nlocal-hostname: userscripts\n"
        )
        iso = guest / "seed.iso"
        disk = guest / "overlay"
        subprocess.run(
            [
                "hdiutil",
                "makehybrid",
                "-iso",
                "-joliet",
                "-default-volume-name",
                "cidata",
                "-o",
                iso,
                seed,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        subprocess.run(
            [
                "qemu-img",
                "create",
                "-f",
                "qcow2",
                "-F",
                "qcow2",
                "-b",
                base,
                disk,
                "12G",
            ],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        deny_file = (
            Path.home()
            / "Library/Application Support/MixesDB Userscripts CI/deny-addresses"
        )
        denied = {
            str(ipaddress.ip_address(value))
            for value in deny_file.read_text().splitlines()
            if value
        }
        if not denied:
            raise ValueError("Missing operator production address exclusions")
        server = proxy.Server(str(sockets / "proxy"), denied)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        resources.callback(server.server_close)
        resources.callback(server.shutdown)
        policy = (
            f"user,id=net0,restrict=on,ipv6=off,guestfwd=tcp:10.0.2.4:3128-"
            f"cmd:/opt/homebrew/bin/python3 -B {bridge} --socket {sockets}/proxy"
        )
        console = guest / "console"
        output = resources.enter_context(console.open("wb"))
        vm = subprocess.Popen(
            [
                "/opt/homebrew/bin/qemu-system-aarch64",
                "-machine",
                "virt,accel=hvf",
                "-cpu",
                "host",
                "-smp",
                "3",
                "-m",
                "3072",
                "-bios",
                "/opt/homebrew/share/qemu/edk2-aarch64-code.fd",
                "-display",
                "none",
                "-monitor",
                "none",
                "-serial",
                "stdio",
                "-no-reboot",
                "-drive",
                f"if=virtio,format=qcow2,file={disk}",
                "-drive",
                f"if=virtio,format=raw,readonly=on,file={iso}",
                "-netdev",
                policy,
                "-device",
                "virtio-net-pci,netdev=net0",
                "-device",
                "virtio-serial-pci",
                "-chardev",
                f"socket,id=jit,path={sockets}/ticket,server=on,wait=off",
                "-device",
                "virtserialport,chardev=jit,name=userscripts.jit",
            ],
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            env={"PATH": "/usr/bin:/bin", "HOME": str(guest)},
        )
        resources.callback(stop, vm)
        channel = resources.enter_context(socket.socket(socket.AF_UNIX))
        channel.settimeout(10)
        deadline = time.monotonic() + 300
        while True:
            if vm.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Guest ticket socket unavailable")
            try:
                channel.connect(str(sockets / "ticket"))
                break
            except (FileNotFoundError, ConnectionRefusedError):
                time.sleep(0.1)
        while b"USERSCRIPTS_READY" not in console.read_bytes():
            if vm.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Guest tools or sandbox did not qualify")
            time.sleep(1)
        message = handoff() if handoff else "STUDIO_CHANNEL_PROBE"
        channel.sendall(message.encode() + b"\n")
        vm.wait(timeout=800 if handoff else 60)
        marker = b"USERSCRIPTS_FINISHED" if handoff else b"USERSCRIPTS_QUALIFIED"
        if marker not in console.read_bytes():
            raise RuntimeError("Guest did not return its completion marker")
        print(marker.decode(), flush=True)


if __name__ == "__main__":
    run()
