FROM node:20-slim

WORKDIR /app
COPY common ./common
COPY 3ds-service ./3ds-service

WORKDIR /app/3ds-service
CMD ["node", "index.js"]
