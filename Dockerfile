# ============================================================
# Stage 1: base — pinned Node LTS + pnpm via Corepack
# ============================================================
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
ENV CI=true
RUN corepack enable
WORKDIR /app

# ============================================================
# Stage 2: deps — install full dependencies (with devDeps)
# ============================================================
FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile

# ============================================================
# Stage 3: build — compile readable JavaScript and API declarations
# ============================================================
FROM deps AS build
COPY . .
RUN pnpm build

# ============================================================
# Stage 4: prod-deps — production-only node_modules
# ============================================================
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod

# ============================================================
# Stage 5: epubcheck — download EPUBCheck (cached separately)
# ============================================================
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS epubcheck
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl unzip ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt
# Use the single-source install script so the EPUBCheck version matches CI.
COPY scripts/install-epubcheck.sh ./install-epubcheck.sh
RUN bash ./install-epubcheck.sh /opt/epubcheck

# ============================================================
# Stage 6: jre — Java runtime reduced to the modules EPUBCheck uses
# ============================================================
# Built from Debian's OpenJDK so it receives the same security updates as the
# rest of the image; CI rebuilds this stage without its layer cache.
# Modules come from:
#   jdeps --multi-release 17 --ignore-missing-deps --print-module-deps \
#     --class-path "epubcheck/lib/*" epubcheck/epubcheck.jar epubcheck/lib/*.jar
# plus java.logging, java.naming, java.xml, jdk.charsets (non-UTF-8 documents)
# and jdk.crypto.ec. Recheck them when EPUBCheck is updated.
FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS jre
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends openjdk-17-jdk-headless binutils \
 && rm -rf /var/lib/apt/lists/*
# jlink --strip-debug runs objcopy from binutils; neither tool reaches the runtime.
# The class-data archive keeps JVM startup as fast as Debian's full runtime.
# The package version lets scans compare the runtime with Debian's latest build.
RUN jlink \
      --add-modules java.base,java.compiler,java.desktop,java.logging,java.naming,java.security.jgss,java.sql,java.xml,jdk.charsets,jdk.crypto.ec,jdk.unsupported \
      --strip-debug --no-man-pages --no-header-files --compress=2 \
      --output /opt/java \
 && /opt/java/bin/java -Xshare:dump \
 && dpkg-query -W -f '${Version}\n' openjdk-17-jdk-headless > /opt/java/debian-package-version

# ============================================================
# Stage 7: runtime — slim final image (no build tooling)
# ============================================================
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS runtime

LABEL org.opencontainers.image.title="epub-optimizer" \
      org.opencontainers.image.description="Optimize EPUB files by compressing HTML, CSS, images and recompressing the archive" \
      org.opencontainers.image.source="https://github.com/kiki-le-singe/epub-optimizer" \
      org.opencontainers.image.licenses="MIT"

# Apply distribution security updates. The reduced Java runtime loads these two
# libraries for colour management and JPEG decoding.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends liblcms2-2 libjpeg62-turbo \
 && rm -rf /var/lib/apt/lists/*

# The runtime invokes Node directly; package managers are build-only tools.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
          /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=jre /opt/java /opt/java
ENV NODE_ENV=production \
    JAVA_HOME=/opt/java \
    PATH=/opt/java/bin:$PATH \
    EPUBCHECK_PATH=/app/epubcheck/epubcheck.jar

WORKDIR /app

# Copy built artifacts, prod-only deps, and EPUBCheck
COPY --from=build     --chown=node:node /app/dist         ./dist
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build     --chown=node:node /app/package.json ./package.json
COPY --from=epubcheck --chown=node:node /opt/epubcheck    ./epubcheck

# Entrypoint wrapper
COPY --chown=node:node docker-entrypoint.sh /usr/local/bin/
RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
 && chmod +x /usr/local/bin/docker-entrypoint.sh

VOLUME ["/epub-files"]
WORKDIR /epub-files
USER node

ENTRYPOINT ["docker-entrypoint.sh"]
