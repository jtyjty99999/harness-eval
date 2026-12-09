FROM node:24-bookworm
RUN npm install -g pnpm
WORKDIR /workspace
RUN git clone --filter=blob:none https://github.com/halo-dev/halo.git . \
    && git checkout 85ba8e2d8400452e5b475dc1e91e874723d36855
RUN pnpm -C ui install --frozen-lockfile || true
