FROM node:20-slim

WORKDIR /app
COPY common ./common
COPY order-projection ./order-projection

WORKDIR /app/order-projection
RUN npm install
CMD ["node", "index.js"]
