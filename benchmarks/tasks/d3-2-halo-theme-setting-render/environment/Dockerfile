FROM node:24-bookworm
RUN npm install -g pnpm
WORKDIR /workspace
RUN git clone --filter=blob:none https://github.com/halo-dev/halo.git . \
    && git checkout 9a17b28fce
RUN pnpm -C ui install --frozen-lockfile || true
