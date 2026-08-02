FROM node:20-slim

WORKDIR /app
COPY common ./common
COPY inventory-service ./inventory-service

WORKDIR /app/inventory-service
RUN npm install
CMD ["node", "consumer.js"]
