FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV PROFILES_DIR=/app/profiles
ENV HEADLESS=false
ENV ENABLE_NOVNC=true
ENV DISPLAY=:99
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

# Install Xvfb + fluxbox + x11vnc + noVNC for headed Chromium & interactive Google login
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    xvfb \
    fluxbox \
    x11vnc \
    novnc \
    websockify \
    fonts-noto-cjk \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install dependencies and Chromium matched strictly to package.json's Playwright version
COPY package*.json ./
RUN npm install --no-audit --no-fund \
  && npx playwright install chromium \
  && npx playwright install-deps chromium \
  && rm -rf /var/lib/apt/lists/*

# Copy source and build frontend bundle
COPY . .
RUN chmod +x /app/docker/entrypoint.sh \
  && npm run build \
  && mkdir -p /app/data/screenshots /app/profiles

EXPOSE 3000 6080

ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["npx", "tsx", "server.ts"]
