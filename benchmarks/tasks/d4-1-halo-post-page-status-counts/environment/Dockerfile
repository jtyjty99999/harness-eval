FROM eclipse-temurin:21-jdk-jammy
RUN apt-get update && apt-get install -y git curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt-get install -y nodejs && npm install -g pnpm
WORKDIR /workspace
RUN git clone --filter=blob:none https://github.com/halo-dev/halo.git . \
    && git checkout 85ba8e2d8400452e5b475dc1e91e874723d36855
RUN pnpm -C ui install --frozen-lockfile || true
