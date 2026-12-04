"""Export a local ARM64 Studio image and print the immutable cache name and digest."""

import argparse
import gzip
import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


def cache(tag):
    os.umask(0o077)
    volume = Path("/Volumes/MixesDBOverflow")
    root = volume / "BuildArtifacts/userscripts-ci-tools"
    if not volume.is_mount() or root.is_symlink():
        raise ValueError("Required external cache unavailable")
    root.mkdir(mode=0o700, exist_ok=True)
    info = subprocess.check_output(
        [
            "docker",
            "image",
            "inspect",
            "--format",
            "{{.Os}}/{{.Architecture}} {{.Id}}",
            tag,
        ],
        text=True,
    ).split()
    if len(info) != 2 or info[0] != "linux/arm64" or not info[1].startswith("sha256:"):
        raise ValueError("Expected native Linux ARM64 Docker image")
    out = root / (info[1].removeprefix("sha256:") + ".tar.gz")
    if not out.exists():
        with tempfile.TemporaryDirectory(dir=root) as directory:
            temp = Path(directory) / "rootfs.tar.gz"
            container = subprocess.check_output(
                ["docker", "create", "--network", "none", info[1], "true"], text=True
            ).strip()
            try:
                with subprocess.Popen(
                    ["docker", "export", container], stdout=subprocess.PIPE
                ) as export:
                    with (
                        temp.open("wb") as stream,
                        gzip.GzipFile(
                            filename="",
                            fileobj=stream,
                            mode="wb",
                            compresslevel=1,
                            mtime=0,
                        ) as zipfile,
                    ):
                        shutil.copyfileobj(export.stdout, zipfile, length=1024 * 1024)
                    if export.wait():
                        raise RuntimeError("Docker export failed")
                temp.chmod(0o400)
                temp.replace(out)
            finally:
                subprocess.run(
                    ["docker", "rm", container], check=True, stdout=subprocess.DEVNULL
                )
    if out.is_symlink():
        raise ValueError("Refusing linked image")
    with out.open("rb") as stream:
        print(out.name, hashlib.file_digest(stream, "sha256").hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    cache(parser.parse_args().tag)
