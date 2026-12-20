# Image for project sandboxes (ADR 0004). Build: docker build -t harness-sandbox -f docker/sandbox.Dockerfile docker
FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git procps ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && corepack enable \
 && mkdir /workspace && chown 1000:1000 /workspace
USER 1000:1000
WORKDIR /workspace
CMD ["sleep", "infinity"]
