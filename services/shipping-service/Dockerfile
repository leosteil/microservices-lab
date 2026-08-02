FROM node:20-slim

WORKDIR /app
COPY common ./common
COPY shipping-service ./shipping-service

WORKDIR /app/shipping-service
CMD ["node", "consumer.js"]
