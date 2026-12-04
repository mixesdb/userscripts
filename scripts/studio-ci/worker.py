"""Serve one queued userscripts regression job per poll. Keep registration host-side."""

import argparse
import fcntl
import json
import os
import signal
import subprocess
from datetime import UTC, datetime
from pathlib import Path

from guest import run as run_guest
from job_logs import result_host

REPO = "repos/mixesdb/userscripts"
REPO_ID = 856918489
WORKFLOW = ".github/workflows/soundcloud-metadata-tests.yml"
STATE = Path.home() / "Library/Application Support/MixesDB Userscripts CI"


def api(path, method="GET", body=None):
    command = ["gh", "api", "--method", method, f"{REPO}/{path}"]
    if body is not None:
        command += ["--input", "-"]
    output = subprocess.run(
        command,
        input=json.dumps(body) if body else None,
        capture_output=True,
        text=True,
        timeout=25,
        check=False,
    )
    if output.returncode:
        raise RuntimeError(f"GitHub {method} failed for {path.split('?')[0]}")
    return json.loads(output.stdout) if output.stdout.strip() else None


def pages(path, field):
    join = "&" if "?" in path else "?"
    for page in range(1, 1001):
        entries = api(f"{path}{join}per_page=100&page={page}")[field]
        yield from entries
        if len(entries) < 100:
            return
    raise ValueError("GitHub pagination did not finish")


def save(name, data):
    path = STATE / name
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data) + "\n")
    tmp.replace(path)


def candidate(run):
    if (
        run["repository"]["id"] != REPO_ID
        or run["workflow_id"] != 393541598
        or run["path"] != WORKFLOW
        or run["status"] not in {"queued", "in_progress"}
        or run["event"] not in {"push", "pull_request"}
    ):
        return None
    # Every eligible revision is untrusted test code, including superseded PR revisions.
    # GitHub has already applied fork approvals before making a job eligible for assignment.
    if run["event"] == "push" and (
        run["head_branch"] != "main"
        or (run.get("head_repository") or {}).get("id") != REPO_ID
    ):
        return None
    ident, attempt = run["id"], run["run_attempt"]
    label = f"userscripts-ci-{ident}-{attempt}"
    jobs = list(pages(f"actions/runs/{ident}/attempts/{attempt}/jobs", "jobs"))
    matches = [
        j
        for j in jobs
        if j["name"] == "offline-regressions"
        and j["status"] == "queued"
        and not j["runner_id"]
        and j["labels"] == [label]
    ]
    if len(jobs) != 1 or len(matches) != 1:
        return None
    job = matches[0]
    if (job["run_id"], job["run_attempt"], job["head_sha"]) != (
        ident,
        attempt,
        run["head_sha"],
    ):
        return None
    return {
        "run": ident,
        "attempt": attempt,
        "job": job["id"],
        "sha": run["head_sha"],
        "label": label,
        "name": f"userscripts-studio-{job['id']}",
    }


def poll():
    journal = STATE / "active.json"
    if journal.exists():
        previous = json.loads(journal.read_text())
        job = api(f"actions/jobs/{previous['job']}")
        registered = [
            r
            for r in pages("actions/runners", "runners")
            if r["name"] == previous["name"]
        ]
        if len(registered) > 1:
            raise RuntimeError("Duplicate userscripts runner registration")
        if registered:
            runner = registered[0]
            if (
                runner["id"] != previous.get("runner_id")
                or runner["busy"]
                or runner["status"] != "offline"
            ):
                raise RuntimeError(
                    "Registered runner still active or needs operator reconciliation"
                )
            api(f"actions/runners/{runner['id']}", "DELETE")
        if job["status"] == "completed":
            if job["runner_id"] and job["runner_id"] != previous.get("runner_id"):
                raise RuntimeError("GitHub runner differs from journal")
            save(
                f"result-{job['id']}.json",
                {
                    **previous,
                    "conclusion": job["conclusion"],
                    "group": job["runner_group_id"],
                    "url": job["html_url"],
                },
            )
        elif job["status"] != "queued" or job["runner_id"]:
            raise RuntimeError("Job still assigned or in progress")
        journal.unlink()
    path = "actions/workflows/soundcloud-metadata-tests.yml/runs"
    for status in ("queued", "in_progress"):
        for workflow_run in pages(f"{path}?status={status}", "workflow_runs"):
            target = candidate(workflow_run)
            if target is None:
                continue
            save("active.json", target)

            def handoff():
                current = candidate(api(f"actions/runs/{target['run']}"))
                if current != target:
                    raise RuntimeError("Job changed during guest qualification")
                jit = api(
                    "actions/runners/generate-jitconfig",
                    "POST",
                    {
                        "name": target["name"],
                        "runner_group_id": 1,
                        "labels": [target["label"]],
                        "work_folder": "_work",
                    },
                )
                if jit["runner"]["name"] != target["name"]:
                    raise RuntimeError("Unexpected GitHub registration")
                save("active.json", {**target, "runner_id": jit["runner"]["id"]})
                return jit["encoded_jit_config"]

            run_guest(result_host(target["job"]), handoff)
            return


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--qualify", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    STATE.mkdir(parents=True, exist_ok=True)

    def terminate(signum, frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, terminate)
    with (STATE / "worker.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("Another userscripts worker is active")
        try:
            if args.qualify:
                run_guest()
            else:
                poll()
        except Exception as error:
            save(
                "health.json",
                {
                    "time": datetime.now(UTC).isoformat(),
                    "state": "error",
                    "error": type(error).__name__,
                },
            )
            raise
        save(
            "health.json",
            {"time": datetime.now(UTC).isoformat(), "state": "ready"},
        )
