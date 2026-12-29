# The site of borgo, as an image. Built from the root of the repository,
# because its pages are made from the repository's own docs, changelog and
# benchmark results:
#
#   docker build -f site/Dockerfile -t borgo-site .
#
# Two stages: go and bun in the builder, a small bun image to run. The render
# service renders pages from source, so the runtime keeps the pages and the
# production node_modules; go ships as one static binary in dist/.
#
# The image does not know its address: BORGO_ORIGIN is set where it runs
# (deploy/docker-compose.yml), and the start is refused without it.
# the base images are pinned by digest, the tag beside it for the reader:
# a tag moves, a digest does not, and Dependabot proposes the next one
FROM golang:1.27@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS build
COPY --from=oven/bun:1.5@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo/site

COPY site/package.json site/bun.lock* ./
RUN bun install --frozen-lockfile

COPY site/go.mod site/go.sum* ./
RUN go mod download

# the whole checkout, less what Dockerfile.dockerignore leaves out: the pages
# are made from the docs, the changelog and the benchmark results, and
# content.ts checks every link the docs make into the repository against the
# files that are there
COPY . /repo
ENV CGO_ENABLED=0
RUN bun run build

# everything the render service reads at run time, which is the app's own
# source. Chosen by what is left out, not by a list of what to take: a list
# goes stale the day somebody adds a directory, the image still builds, and
# the page that imports from it fails on its first request. The build's image
# cache goes: its files are already in public/assets, and so does
# sass-embedded with what it alone brought: a compiler, for
# the build above. The Markdown of
# content/ stays behind too: the build rendered it into .borgo/content.json
RUN mkdir /out \
 && for f in * .borgo; do \
      case "$f" in \
        api) mkdir /out/api && cp -r api/. /out/api && find /out/api -name '.*' -prune -exec rm -rf {} + && find /out/api -name '*.go' -delete && find /out/api -type d -empty -delete ;; \
        node_modules|scripts|content|deploy|main.go|go.mod|go.sum|Dockerfile*|docker-compose.yml|README.md) ;; \
        *) cp -r "$f" /out/ ;; \
      esac; \
    done \
 && rm -rf /out/.borgo/cache \
 && cd /out && bun install --production --frozen-lockfile \
 && rm -rf node_modules/sass-embedded* \
 && for p in colorjs.io rxjs immutable @bufbuild/protobuf; do \
      grep -rlF --include=package.json "\"$p\"" package.json node_modules \
        | grep -qvF "node_modules/$p/" || rm -rf "node_modules/$p"; \
    done

# node_modules, as installed above for this image's platform, holds oxc-parser
# and one binding of it (@oxc-parser/binding-linux-<arch>-gnu on this debian
# base; -musl on an alpine one): the native parser borgo's own page renderer
# reads pages with, in an app that turns it on (BORGO_SSR=borgo with
# BORGO_SSR_STATIC=1; neither is set here, and pages are react-dom/server's).
# It is an optional dependency: an install that leaves those out,
# or node_modules copied in from another platform, has none, and pages then
# load as written - correct, without that speed. `borgo doctor` names it.
FROM oven/bun:1.5-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
ARG VERSION=dev
LABEL org.opencontainers.image.title="borgo-site" \
      org.opencontainers.image.description="The site of borgo, a borgo app" \
      org.opencontainers.image.source="https://github.com/LuigiDavideMicca/borgo" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="$VERSION"
WORKDIR /app
ENV NODE_ENV=production
# bun's outbound fetch pool defaults to 256 requests, and the render
# service holds one for the life of every api call a loader makes.
# it must be set in the environment: bun reads it when the process starts
ENV BUN_CONFIG_MAX_HTTP_REQUESTS=16384
USER bun
COPY --from=build --chown=bun:bun /out /app
EXPOSE 3000
# ready when both processes answer: the same probe the compose file runs,
# so a plain docker run reports healthy too
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3000/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# borgo start supervises both processes: it renders, and the go binary it
# spawns answers the port exposed above
CMD ["bun", "run", "start"]
