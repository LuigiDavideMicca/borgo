# build from the repo root, so the workspace borgo packages are available:
#   docker build -f examples/tasks/Dockerfile -t borgo-tasks .
# a standalone app scaffolded by create-borgo uses its own generated
# dockerfile instead, which installs borgo from npm.
FROM golang:1.27 AS build
COPY --from=oven/bun:1.5 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /repo

COPY . .
RUN bun install --frozen-lockfile

ENV CGO_ENABLED=0
WORKDIR /repo/examples/tasks
RUN bun run build

# everything the render service reads at run time, chosen by what is left
# out, as the create-borgo templates choose it: a list of what to take went
# stale twice. What stays behind is Go's, compiled into dist/
# sass-embedded and what it alone brought go: a compiler, for the build above
RUN mkdir /out \
 && for f in * .borgo; do \
      case "$f" in \
        api) mkdir /out/api && cp -r api/. /out/api && find /out/api -name '.*' -prune -exec rm -rf {} + && find /out/api -name '*.go' -delete && find /out/api -type d -empty -delete ;; \
        node_modules|db|env|main.go|go.mod|go.sum|Dockerfile|docker-compose.yml) ;; \
        *) cp -r "$f" /out/ ;; \
      esac; \
    done \
 && rm -rf /out/.borgo/cache \
 && cp -rL node_modules /out/node_modules \
 && rm -rf /out/node_modules/typescript /out/node_modules/@types /out/node_modules/.bin /out/node_modules/sharp \
           /out/node_modules/borgo-framework/node_modules/typescript /out/node_modules/borgo-framework/node_modules/@types \
 && bun /repo/scripts/runtime-deps.ts . /out/node_modules \
 && rm -rf /out/node_modules/sass-embedded* /out/node_modules/borgo-framework/node_modules/sass-embedded* \
 && for p in colorjs.io rxjs immutable @bufbuild/protobuf; do \
      grep -rlF --include=package.json "\"$p\"" /out/package.json /out/node_modules \
        | grep -qvF "node_modules/$p/" || rm -rf "/out/node_modules/$p"; \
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
ENV NODE_ENV=production DB_PATH=/data/tasks.db UPLOADS_DIR=/data/uploads
# bun's outbound fetch pool defaults to 256 requests, and the front server
# holds one for the life of every proxied request - an event stream included.
# it must be set in the environment: bun reads it when the process starts
ENV BUN_CONFIG_MAX_HTTP_REQUESTS=16384
RUN mkdir -p /data/uploads && chown -R bun:bun /data
USER bun
COPY --from=build --chown=bun:bun /out /app
EXPOSE 3000
# node_modules is a dereferenced copy of the workspace, so the cli is
# invoked directly instead of through the .bin shim
CMD ["bun", "node_modules/borgo-framework/src/cli.ts", "start"]
