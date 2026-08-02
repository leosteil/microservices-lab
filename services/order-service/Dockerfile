FROM node:20-slim

WORKDIR /app
COPY common ./common
COPY order-service ./order-service

WORKDIR /app/order-service
CMD ["node", "index.js"]
