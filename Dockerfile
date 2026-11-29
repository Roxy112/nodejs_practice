# Use Debian-based Node 24 slim image (compatible with bcrypt prebuilds)
FROM node:24-slim

WORKDIR /app

# Copy lockfiles first to leverage Docker layer cache
COPY package.json package-lock.json ./
RUN npm ci

# Copy application source, scripts, and tests
COPY src ./src
COPY scripts ./scripts
COPY test ./test

EXPOSE 3000

CMD ["node", "src/index.js"]