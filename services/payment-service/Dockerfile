FROM node:20-slim

WORKDIR /app
COPY common ./common
COPY payment-service ./payment-service

WORKDIR /app/payment-service
RUN npm install
CMD ["node", "consumer.js"]
