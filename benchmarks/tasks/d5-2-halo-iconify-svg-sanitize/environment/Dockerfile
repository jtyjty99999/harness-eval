FROM node:24-bookworm
RUN npm install -g pnpm
WORKDIR /workspace
RUN git clone --filter=blob:none https://github.com/halo-dev/halo.git . \
    && git checkout 0688f958f84a2a5d91691dcf96ca212bc92fd5cb
RUN pnpm -C ui install --frozen-lockfile || true
