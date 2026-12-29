# multi-stage build: go + bun in the builder, a small bun runtime image.
# the render service renders pages from source, so the runtime keeps the
# site's own files and production node_modules; go ships as one static
# binary in dist/. The font, the images and the stylesheet are made here,
# by `bun run build`, into public/assets.
FROM golang:1.27 AS build
COPY --from=oven/bun:1.5 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app

# the versions the lockfile names, and no others: commit bun.lock, which
# the first `bun install` writes. A build without it stops here
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY go.mod go.sum* ./
RUN go mod download

COPY . .
ENV CGO_ENABLED=0
RUN bun run build

# everything the render service reads at run time, which is the site's own
# source. Chosen by what is left out, not by a list of what to take: a list
# goes stale the day somebody adds a directory, the image still builds, and
# the page that imports from it fails on its first request. What stays
# behind is Go's, already compiled into dist/, the build's own files, the
# originals of images/ (made into public/assets already) and deploy/
# and of what is installed, sass-embedded goes: a compiler for the build that
# has made its stylesheet, with a copy for each C library. So do the packages
# it alone brought, which no package.json left here names: with it, five
# sixths of node_modules
RUN mkdir /out \
 && for f in * .borgo; do \
      case "$f" in \
        api) mkdir /out/api && cp -r api/. /out/api && find /out/api -name '.*' -prune -exec rm -rf {} + && find /out/api -name '*.go' -delete && find /out/api -type d -empty -delete ;; \
        node_modules|main.go|go.mod|go.sum|Dockerfile|docker-compose.yml|deploy) ;; \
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
FROM oven/bun:1.5-slim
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
# spawns answers the port exposed above. BORGO_ORIGIN, the site's address,
# comes from where it runs: docker-compose.yml, or `docker run -e`
CMD ["bun", "run", "start"]
