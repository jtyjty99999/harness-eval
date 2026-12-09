FROM eclipse-temurin:21-jdk-jammy
RUN apt-get update && apt-get install -y git curl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
RUN git clone --filter=blob:none https://github.com/halo-dev/halo.git . \
    && git checkout 7bd3998253fd4997950f0b2350f97490bbf2a997
