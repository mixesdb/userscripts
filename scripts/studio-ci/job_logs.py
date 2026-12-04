"""Resolve the single storage account GitHub assigns to a userscripts job log."""

import os
import re
import subprocess
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def result_host(job):
    if type(job) is not int or job <= 0:
        raise ValueError("Expected admitted GitHub job ID")
    credential = subprocess.check_output(
        ["gh", "auth", "token", "--hostname", "github.com"],
        env={
            k: v for k, v in os.environ.items() if k not in ("GH_TOKEN", "GITHUB_TOKEN")
        },
        text=True,
        timeout=8,
        stderr=subprocess.DEVNULL,
    ).strip()
    url = f"https://api.github.com/repos/mixesdb/userscripts/actions/jobs/{job}/logs"
    request = urllib.request.Request(
        url, headers={"Authorization": "Bearer " + credential}
    )
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with client.open(request, timeout=8):
            raise ValueError("Expected GitHub job log redirect")
    except urllib.error.HTTPError as response:
        with response:
            if response.code != 302:
                raise ValueError(
                    f"GitHub log endpoint returned HTTP {response.code}"
                ) from None
            target = urllib.parse.urlsplit(response.headers["Location"])
    if (
        target.scheme != "https"
        or target.username is not None
        or target.password is not None
        or target.port not in (443, None)
        or not re.fullmatch(
            r"productionresultssa[0-9]+\.blob\.core\.windows\.net",
            target.hostname or "",
        )
    ):
        raise ValueError("Unrecognized GitHub result storage")
    return target.hostname
