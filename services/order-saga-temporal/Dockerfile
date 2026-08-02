FROM golang:1.25 AS builder

WORKDIR /src/order-saga-temporal
COPY order-saga-temporal/ ./

# go.mod only declares the module — go mod tidy resolves the actual Temporal
# SDK version from the import statements and writes go.sum, same as running
# it locally would, just at build time instead of pre-committed.
RUN go mod tidy && \
    go build -o /out/api ./cmd/api && \
    go build -o /out/worker ./cmd/worker

FROM debian:bookworm-slim

WORKDIR /app
COPY --from=builder /out/api ./bin/api
COPY --from=builder /out/worker ./bin/worker

CMD ["/app/bin/api"]
