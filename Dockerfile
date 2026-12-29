# syntax=docker/dockerfile:1
FROM rust:1.100-bookworm AS rust

FROM python:3.12-slim-bookworm AS base
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git libgomp1 libmagic1 libsqlite3-0 tmux \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
COPY --from=rust /usr/local/cargo /usr/local/cargo
COPY --from=rust /usr/local/rustup /usr/local/rustup
ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup PATH=/usr/local/cargo/bin:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential clang cmake libssl-dev pkg-config
COPY clank-code/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY clank-code/ .
# Use the same pinned engine and locked workers as source installs. Never
# initialize an administrator, provider store or database in an image layer.
RUN python -c "import setup; setup.ensure_managed_engine(); setup.ensure_native_workers()" \
    && mkdir /workers \
    && find native/memery/target/release packages/*/target/release \
       -maxdepth 1 -type f -executable -exec cp --parents {} /workers/ \;

FROM base AS runtime
COPY --from=build /usr/local/lib/python3.12/site-packages/ /usr/local/lib/python3.12/site-packages/
COPY clank-code/ .
COPY --from=build /workers/ ./
COPY --from=build --chown=1000:1000 /app/libexec/ ./libexec/
RUN useradd --uid 1000 --create-home openclank \
    && install -d -m 0700 -o openclank -g openclank /app/data /app/logs /app/cache /app/services/cache
ENV HOME=/home/openclank OPEN_CLANK_DATA_DIR=/app/data
USER openclank
# Validate the staged engine and fresh profile as the runtime user.
RUN python scripts/openclank_bootstrap.py check
EXPOSE 7777
CMD ["python", "scripts/openclank_bootstrap.py", "serve", "--host", "0.0.0.0", "--port", "7777"]
