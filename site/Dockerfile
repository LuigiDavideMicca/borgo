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
FROM golang:1.27 AS build
COPY --from=oven/bun:1.4 /usr/local/bin/bun /usr/local/bin/bun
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
# cache goes: its files are already in public/assets. The Markdown of
# content/ stays behind too: the build rendered it into .borgo/content.json
RUN mkdir /out \
 && for f in * .borgo; do \
      case "$f" in \
        node_modules|api|scripts|content|deploy|main.go|go.mod|go.sum|Dockerfile*|docker-compose.yml|README.md) ;; \
        *) cp -r "$f" /out/ ;; \
      esac; \
    done \
 && rm -rf /out/.borgo/cache \
 && cd /out && bun install --production --frozen-lockfile

FROM oven/bun:1.4-slim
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
# borgo start supervises both processes: it renders, and the go binary it
# spawns answers the port exposed above
CMD ["bun", "run", "start"]
