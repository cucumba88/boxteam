# syntax=docker/dockerfile:1.7
# Build from the repo root: docker build -f server/peticiones/Dockerfile server/peticiones
FROM rust:1-bookworm AS build
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
# Cache dependencies separately from the sources.
RUN mkdir src && echo 'fn main() {}' > src/main.rs && cargo build --release --locked && rm -rf src
COPY src ./src
RUN touch src/main.rs && cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home /data peticiones \
    && mkdir -p /data && chown peticiones /data
COPY --from=build /src/target/release/boxteam-peticiones /usr/local/bin/boxteam-peticiones
USER peticiones
ENV PETICIONES_DATA_DIR=/data PETICIONES_BIND=0.0.0.0:8787
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=60s --timeout=5s CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8787"]
CMD ["boxteam-peticiones"]
