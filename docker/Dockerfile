# syntax=docker/dockerfile:1.7

# ─── Base: system deps + Rust toolchain ──────────────────────────────────────
# Pinned by digest: when Ubuntu republishes the 22.04 tag, every build layer
# below is thrown away and the next release waits for apt + all the crates
# again (v0.24.4: 21 min). Update the digest by hand to refresh the build
# tools and Rust. The runtime stage follows the tag, so the image that ships
# still gets Ubuntu's fixes.
FROM ubuntu:22.04@sha256:bac26e1aea1b05d776ee5ea7e107282e40418d3c44270a0e736f12554c5213a1 AS base

ARG NODE_MAJOR=22
ENV DEBIAN_FRONTEND=noninteractive
ENV CARGO_HOME=/usr/local/cargo
ENV RUSTUP_HOME=/usr/local/rustup
ENV PATH=/usr/local/cargo/bin:/usr/local/bin:${PATH}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        build-essential \
        ca-certificates \
        curl \
        file \
        gnupg \
        libayatana-appindicator3-dev \
        libgtk-3-dev \
        libssl-dev \
        librsvg2-dev \
        libwebkit2gtk-4.1-dev \
        patchelf \
        pkg-config \
    && rm -rf /var/lib/apt/lists/*

RUN curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs \
    | sh -s -- -y --profile minimal --default-toolchain stable

# ─── Full build ───────────────────────────────────────────────────────────────
FROM base AS build

ARG NODE_MAJOR=22

# Node.js (only needed in the full-build stage)
RUN mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
        | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
        > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# npm deps layer — cached unless package.json / package-lock.json change
# (the version bump of every release changes it; the npm cache keeps that fast)
COPY package.json package-lock.json ./
RUN --mount=type=cache,id=boxteam-npm,target=/root/.npm npm ci

COPY . .

RUN npm run build

# Cargo's target dir and crate downloads live in BuildKit cache mounts that
# stay in the builder between builds, so cargo rebuilds only what changed,
# as on the Linux/Windows runners. With cargo-chef a single new dependency
# recompiled all ~450 crates (v0.28.2: ab_glyph, +4m47s). The mounts are not
# part of the image, hence the copy of the binary out of target/.
RUN --mount=type=cache,id=boxteam-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=boxteam-cargo-git,target=/usr/local/cargo/git \
    --mount=type=cache,id=boxteam-cargo-target,target=/app/src-tauri/target \
    cargo build --manifest-path src-tauri/Cargo.toml --release --locked \
    && cp src-tauri/target/release/boxteam /app/boxteam-bin


FROM ubuntu:22.04 AS runtime

ENV DEBIAN_FRONTEND=noninteractive
ENV DISPLAY=:99
ENV GDK_BACKEND=x11
ENV LIBGL_ALWAYS_SOFTWARE=1
ENV NO_AT_BRIDGE=1
ENV WEBKIT_DISABLE_COMPOSITING_MODE=1
ENV HOME=/config/home
ENV XDG_CONFIG_HOME=/config/config
ENV XDG_CACHE_HOME=/config/cache
ENV XDG_DATA_HOME=/config/share
# Headless web-UI mode: force-enable the built-in web server and hide
# the Tauri desktop window. Override these in docker-compose or docker run.
ENV BOXTEAM_WEBGUI=1
ENV BOXTEAM_HEADLESS=1
ENV BOXTEAM_WEBGUI_HOST=0.0.0.0
ENV BOXTEAM_WEBGUI_PORT=47860
ENV BOXTEAM_WEBGUI_EXPOSED_PORT=47860

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        dbus-x11 \
        libasound2 \
        libatk-bridge2.0-0 \
        libayatana-appindicator3-1 \
        libgbm1 \
        libglib2.0-0 \
        libgtk-3-0 \
        libnss3 \
        libssl3 \
        librsvg2-2 \
        libwebkit2gtk-4.1-0 \
        libxss1 \
        sqlite3 \
        xvfb \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/boxteam

COPY --from=build /app/boxteam-bin /opt/boxteam/boxteam
COPY --from=build /app/dist /opt/boxteam/dist
COPY --from=build /app/src-tauri/resources /opt/boxteam/resources
COPY docker/entrypoint.sh /usr/local/bin/boxteam-entrypoint

RUN chmod +x /usr/local/bin/boxteam-entrypoint /opt/boxteam/boxteam \
    && mkdir -p /config/home /config/config /config/cache /config/share /downloads

EXPOSE 47860
VOLUME ["/config", "/downloads"]

ENTRYPOINT ["/usr/local/bin/boxteam-entrypoint"]
