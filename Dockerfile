FROM node:22-slim

WORKDIR /app

# Install dependencies first for better layer caching.
COPY package.json package-lock.json* ./
RUN npm install --ignore-scripts

# Copy source and build.
COPY tsconfig.json ./
COPY server.ts ./
COPY src ./src
COPY public ./public

RUN npm run build
RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["node", "dist/server.js"]
