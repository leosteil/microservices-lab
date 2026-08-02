FROM node:20-slim

WORKDIR /app
COPY common ./common
COPY fraud-service ./fraud-service

WORKDIR /app/fraud-service
CMD ["node", "index.js"]
