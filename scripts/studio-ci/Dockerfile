FROM ubuntu:24.04@sha256:0441d7a15b4d567b3e581c598cea45bd2f38cb2834c3b706550c8bebf075064f
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip git tar libicu74 && rm -rf /var/lib/apt/lists/*
RUN set -eu; curl -fsSL --retry 3 -o /tmp/chrome.deb https://dl.google.com/linux/chrome/deb/pool/main/g/google-chrome-stable/google-chrome-stable_158.0.8127.107-1_arm64.deb; \
    echo '5219b93ae567c8ccc4e80626d1c5f959147222caee961b8efa6bd2f60f1b9fa5  /tmp/chrome.deb' | sha256sum -c -; \
    apt-get update && apt-get install -y --no-install-recommends /tmp/chrome.deb && rm -rf /var/lib/apt/lists/* /tmp/chrome.deb
RUN set -eu; curl -fsSL --retry 3 -o /tmp/deno.zip https://github.com/denoland/deno/releases/download/v2.7.12/deno-aarch64-unknown-linux-gnu.zip; \
    echo '4116c1bb5fa2bba348a1f89c5392d5ecdbb505dd7166796870660556ea6c6c53  /tmp/deno.zip' | sha256sum -c -; \
    unzip -q /tmp/deno.zip -d /usr/local/bin && rm /tmp/deno.zip
RUN set -eu; curl -fsSL --retry 3 -o /tmp/runner.tgz https://github.com/actions/runner/releases/download/v2.338.2/actions-runner-linux-arm64-2.338.2.tar.gz; \
    echo '670adb2f268fe21dcbb58b3db0e0aa9d5b3bddfe2c651481336e561ff86de945  /tmp/runner.tgz' | sha256sum -c -; \
    mkdir /opt/runner; tar xzf /tmp/runner.tgz -C /opt/runner; rm /tmp/runner.tgz; useradd -m -s /bin/bash runner; chown -R runner:runner /opt/runner
USER runner
WORKDIR /opt/runner
