FROM node:22-bookworm-slim

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV PROFILES_DIR=/app/profiles
ENV HEADLESS=true
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

# Install dependencies and Chromium matched strictly to package.json's Playwright version
COPY package*.json ./
RUN npm install --no-audit --no-fund \
  && npx playwright install chromium \
  && npx playwright install-deps chromium \
  && rm -rf /var/lib/apt/lists/*

# Copy source and build frontend bundle
COPY . .
RUN npm run build \
  && mkdir -p /app/data /app/profiles

EXPOSE 3000

CMD ["npx", "tsx", "server.ts"]
