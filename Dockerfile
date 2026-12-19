# syntax=docker/dockerfile:1
#
# Napkin Studio OS as one container: the axum host and the shell. One process,
# no Python, and no API key.
#
# Inference is the visitor's own: they paste an Anthropic key, it stays in their
# browser, and their browser calls Claude directly. The host assembles the
# prompt — schema, digests, provenance, split for caching — and hands it over.
# So this image costs whoever runs it nothing per draft, and holds nobody's
# credentials.
#
#   docker build -t napkin .
#   docker run -p 8080:8080 -v napkin:/data napkin
#
# Build with --build-arg WITH_PDF=0 to drop Chromium (~400 MB); HTML export
# still works and PDF export tells the user why it can't.

# ── the device host, and the published templates ─────────────────────────────
# The shell opens files on the device (the public /view page, offline copies)
# with napkin-host compiled to WebAssembly, and its service worker precaches
# the templates in public/apps/. Both are build output, made here with the Rust
# toolchain the shell stage does not have. Without them the shell still builds,
# but offline it can only say that it cannot open anything.
FROM rust:1-slim-bookworm AS device
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential pkg-config \
 && rm -rf /var/lib/apt/lists/*
RUN rustup target add wasm32-unknown-unknown
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ ./crates/
COPY spec/ ./spec/
COPY app/templates/ ./app/templates/
# The Production Tool's document template (make_production reads it: its schema is the tool's own).
COPY production-tool/clan-store/src/app-template.gen.ts ./production-tool/clan-store/src/app-template.gen.ts
# The frame scripts napkin-host compiles in (crates/napkin-host/src/frame.rs).
COPY app/src/shell/bridge/ ./app/src/shell/bridge/
RUN sed -i 's#, "app/src-tauri"##' Cargo.toml
# The CLI must be the exact version the crate pins, or the bindings are
# rejected at load.
RUN version=$(grep -oP 'wasm-bindgen = "=\K[0-9.]+' crates/napkin-wasm/Cargo.toml) \
 && cargo install wasm-bindgen-cli --version "$version" --locked
RUN cargo build --release -p napkin-wasm --target wasm32-unknown-unknown \
 && wasm-bindgen --target web --typescript --out-dir /out/wasm \
      target/wasm32-unknown-unknown/release/napkin_wasm.wasm
RUN mkdir -p /out/apps \
 && cargo run --release -p clan-sdk --example make_brief_maker \
 && mv brief-maker.app.clan /out/apps/ \
 && cargo run --release -p clan-sdk --example make_campaign_research -- \
      /out/apps/campaign-research.app.clan /out/apps/campaign-research.example.clan \
 && cargo run --release -p clan-sdk --example make_deck_maker -- \
      /out/apps/deck-maker.app.clan /out/apps/deck-maker.example.clan \
 && cargo run --release -p clan-sdk --example make_ideation -- \
      /out/apps/ideation.app.clan /out/apps/ideation.example.clan \
 && cargo run --release -p clan-sdk --example make_brand_clan -- \
      /out/apps/brand-clan.app.clan /tmp/brand-clan.example.clan
# Production takes part in spin-offs as an app (features/production-spinoff.clan); its documents
# stay in the relay and open at /production.
RUN cargo run --release -p clan-sdk --example make_production -- \
      /out/apps/production.app.clan /tmp/production.example.clan

# ── the shell ────────────────────────────────────────────────────────────────
FROM node:20-bookworm-slim AS shell
WORKDIR /src/app
# Dependencies first, so editing a component doesn't re-run npm ci.
COPY app/package.json app/package-lock.json ./
RUN npm ci
COPY app/ ./
COPY --from=device /out/wasm/ ./src/wasm/
COPY --from=device /out/apps/ ./public/apps/
RUN npm run build

# ── the Production Tool ──────────────────────────────────────────────────────
# The tool's web app (production-tool/web), served by napkin-web at /production
# and talking to the relay through napkin-web's own routes (/api/t/{tenant}/.../production)
# (features/os-sign-in.clan). It bundles the CLAN store
# (production-tool/clan-store), which loads napkin-wasm: the device stage's
# bindings, so there is no second Rust build. It also bundles our own canvas
# engine (production-tool/canvas-engine, features/canvas-engine.clan), which
# the app's src/canvas/adapter/own imports. Each package resolves its own
# node_modules, and the app imports ../contracts. canvas-engine installs its dev
# dependencies too: the app's `tsc -b` type-checks the engine's sources, which
# need its @types (rbush). The Set engine (production-tool/set-engine,
# features/set-engine.clan) is installed and copied the same way, dev
# dependencies included (@types/three, for the same `tsc -b`); its browser
# acceptance suite stays out (.dockerignore). The new UI's shared pieces come from the shell's own
# source, imported as @napkin/app (features/production-new-ui.clan): the agency
# looks, the new-UI tokens, the Deep O mark and the agent spheres; only those
# folders are copied (../app from /src/production-tool). Only web/dist leaves this stage.
FROM node:20-bookworm-slim AS production
WORKDIR /src/production-tool
COPY production-tool/clan-store/package.json production-tool/clan-store/package-lock.json ./clan-store/
COPY production-tool/canvas-engine/package.json production-tool/canvas-engine/package-lock.json ./canvas-engine/
COPY production-tool/set-engine/package.json production-tool/set-engine/package-lock.json ./set-engine/
COPY production-tool/web/package.json production-tool/web/package-lock.json ./web/
RUN cd clan-store && npm ci --no-audit --no-fund \
 && cd ../canvas-engine && npm ci --no-audit --no-fund \
 && cd ../set-engine && npm ci --no-audit --no-fund \
 && cd ../web && npm ci --no-audit --no-fund
COPY production-tool/contracts/ ./contracts/
COPY production-tool/clan-store/ ./clan-store/
COPY production-tool/canvas-engine/ ./canvas-engine/
COPY production-tool/set-engine/ ./set-engine/
COPY production-tool/web/ ./web/
COPY app/src/shell/agency/ ../app/src/shell/agency/
COPY app/src/shell/agents/ ../app/src/shell/agents/
COPY app/src/shell/nui/tokens.css ../app/src/shell/nui/tokens.css
COPY app/src/brand/ ../app/src/brand/
COPY app/src/frame/ ../app/src/frame/
COPY app/src/tour/ ../app/src/tour/
COPY app/src/components/medallionMotion.ts app/src/components/medallionLook.ts ../app/src/components/
COPY app/templates/shared/agent-sphere/ ../app/templates/shared/agent-sphere/
# The Set's text art draws in the repo's pinned Geist and Geist Mono (web/src/set/views/fonts.ts; licences/fonts.toml).
COPY fonts/Geist/ ../fonts/Geist/
COPY fonts/GeistMono/ ../fonts/GeistMono/
COPY --from=device /out/wasm/ ./clan-store/src/wasm/
WORKDIR /src/production-tool/web
RUN VITE_RELAY_URL=/production/api VITE_BASE=/production/ npm run build:web \
 && test -f dist/index.html

# ── the host, and the seed template ──────────────────────────────────────────
FROM rust:1-slim-bookworm AS host
# `ring` (via rustls) needs a C compiler; nothing here needs OpenSSL.
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential pkg-config \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates/ ./crates/
COPY spec/ ./spec/
COPY app/templates/ ./app/templates/
# The frame scripts napkin-host compiles in (crates/napkin-host/src/frame.rs).
COPY app/src/shell/bridge/ ./app/src/shell/bridge/
# The Tauri app is a workspace member that needs GTK/WebKit to build. It is not
# part of this image, so drop it rather than resolve its whole dependency tree.
RUN sed -i 's#, "app/src-tauri"##' Cargo.toml
RUN cargo build --release -p napkin-web

# ── runtime ──────────────────────────────────────────────────────────────────
FROM debian:bookworm-slim AS runtime
ARG WITH_PDF=1
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tini \
 && if [ "$WITH_PDF" = "1" ]; then \
      apt-get install -y --no-install-recommends chromium; \
    fi \
 && rm -rf /var/lib/apt/lists/*
# The apps' fonts (Geist, Geist Mono, Newsreader; OFL, licences/fonts.toml), where
# fontconfig finds them by name: the PDF renderer prints offline and never fetches
# Google Fonts (features/pdf-renders-offline.clan).
COPY fonts/ /usr/share/fonts/truetype/napkin/

# The knowledge digests are compiled into the binary, so there is nothing to
# copy but the binary, the shell, and one seed template.
WORKDIR /srv/napkin
COPY --from=host /src/target/release/napkin-web /usr/local/bin/napkin-web
# Every workspace starts with both tools (the example document is not a template).
COPY --from=device /out/apps/ /srv/napkin/seed/
RUN rm -f /srv/napkin/seed/*.example.clan
COPY --from=shell /src/app/dist/ /srv/napkin/dist/
# The Production Tool at /production (served only when NAPKIN_PRODUCTION_RELAY_URL is set).
COPY --from=production /src/production-tool/web/dist/ /srv/napkin/production/
# Who may sign in when NAPKIN_AUTH=roster (staging): user@agency<TAB>Display name.
# UAT's deploy passes ROSTER=accounts.uat.tsv: the studio's accounts and a mock sign-in per agency.
ARG ROSTER=accounts.napkin.tsv
COPY infra/scripts/${ROSTER} /srv/napkin/accounts.tsv

ENV NAPKIN_WEB_DATA=/data \
    NAPKIN_WEB_STATIC=/srv/napkin/dist \
    NAPKIN_WEB_SEED=/srv/napkin/seed \
    NAPKIN_PRODUCTION_STATIC=/srv/napkin/production \
    PORT=8080
# Unprivileged, and the uid the EFS access point writes as (infra/modules/services).
# With a home: tools it runs (Chromium, for PDF export) expect one, though the
# host also gives each PDF render its own (features/pdf-export.clan).
RUN useradd --uid 10001 --user-group --create-home --home-dir /home/napkin napkin \
 && mkdir -p /data && chown napkin:napkin /data
USER napkin
VOLUME ["/data"]
EXPOSE 8080

# tini for signal handling; one process, nothing to supervise.
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/napkin-web"]
