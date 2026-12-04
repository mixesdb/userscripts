"""Stage verified Git blobs, qualify a guest and optionally activate the main revision."""

import argparse
import os
import plistlib
import re
import subprocess
import sys
from pathlib import Path

FILES = ("worker.py", "guest.py", "guest.sh", "job_logs.py")
STATE = Path.home() / "Library/Application Support/MixesDB Userscripts CI"
LABEL = "com.mixesdb.userscripts-validation"


def install(revision, stage):
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Supply the full reviewed commit")
    if not stage:
        remote = subprocess.check_output(
            ["gh", "api", "repos/mixesdb/userscripts/commits/main", "--jq", ".sha"],
            text=True,
            timeout=15,
        ).strip()
        if remote != revision:
            raise ValueError("Activation requires the exact current main commit")
    domain = f"gui/{os.getuid()}"
    if not stage and (
        subprocess.run(
            ["launchctl", "print", f"{domain}/{LABEL}"], capture_output=True
        ).returncode
        == 0
        or (STATE / "active.json").exists()
    ):
        raise ValueError("Drain the active worker before replacement")
    os.umask(0o077)
    source = Path(__file__).resolve().parents[2]
    dest = STATE / "versions" / revision
    dest.mkdir(mode=0o700, parents=True, exist_ok=True)
    for name in FILES:
        data = subprocess.check_output(
            ["git", "-C", source, "show", f"{revision}:scripts/studio-ci/{name}"]
        )
        file = dest / name
        if file.exists():
            if file.is_symlink() or file.read_bytes() != data:
                raise ValueError("Installed code differs from reviewed source")
        else:
            with file.open("xb") as stream:
                stream.write(data)
            file.chmod(0o400)
    subprocess.run(
        [sys.executable, "-B", dest / "worker.py", "--qualify"], check=True, timeout=600
    )
    if stage:
        print("Qualified disposable userscripts worker", revision)
        return
    config = {
        "Label": LABEL,
        "RunAtLoad": True,
        "StartInterval": 60,
        "ProgramArguments": [sys.executable, "-B", str(dest / "worker.py")],
        "EnvironmentVariables": {
            "PATH": "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        },
        "StandardOutPath": str(STATE / "worker.log"),
        "StandardErrorPath": str(STATE / "worker-error.log"),
    }
    plist = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"
    temp = plist.with_suffix(".tmp")
    temp.write_bytes(plistlib.dumps(config))
    temp.replace(plist)
    subprocess.run(["launchctl", "bootstrap", domain, plist], check=True)
    print("Activated the Studio userscripts worker", revision)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision")
    parser.add_argument("--stage", action="store_true")
    args = parser.parse_args()
    install(args.revision, args.stage)
