# The relay on its own: build with `docker build apps/relay`.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
# Buffers live outside the heap; this keeps the whole process within a small (256 MB) instance.
ENV NODE_OPTIONS=--max-old-space-size=160
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
EXPOSE 8080
USER node
CMD ["node", "src/main.ts"]
