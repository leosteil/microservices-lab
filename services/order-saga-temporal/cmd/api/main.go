// cmd/api is the orchestration-side counterpart of order-service/index.js:
// same POST /orders entrypoint, same generated orderId/traceId, but instead
// of publishing an order.created event to Redpanda, it starts a Temporal
// workflow execution directly.
package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"

	"go.temporal.io/sdk/client"

	"order-saga-temporal/internal/saga"
)

const taskQueue = "order-saga"

var temporalClient client.Client

func main() {
	hostPort := getEnv("TEMPORAL_HOST", "temporal:7233")
	port := getEnv("PORT", "8004")

	c, err := client.Dial(client.Options{HostPort: hostPort})
	if err != nil {
		log.Fatalf("unable to connect to temporal at %s: %v", hostPort, err)
	}
	defer c.Close()
	temporalClient = c

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", handleHealth)
	mux.HandleFunc("POST /orders", handleCreateOrder)

	log.Printf("order-saga-temporal-api listening on :%s", port)
	if err := http.ListenAndServe(":"+port, mux); err != nil {
		log.Fatalf("server stopped: %v", err)
	}
}

func handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}

func handleCreateOrder(w http.ResponseWriter, r *http.Request) {
	traceID := newID()
	orderID := newID()
	workflowID := "order-saga-" + orderID

	we, err := temporalClient.ExecuteWorkflow(
		context.Background(),
		client.StartWorkflowOptions{ID: workflowID, TaskQueue: taskQueue},
		saga.OrderSagaWorkflow,
		saga.OrderSagaInput{TraceID: traceID, OrderID: orderID},
	)

	w.Header().Set("Content-Type", "application/json")

	if err != nil {
		log.Printf("failed to start workflow: %v", err)
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": "failed to start order saga workflow"})
		return
	}

	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(map[string]string{
		"orderId":    orderID,
		"traceId":    traceID,
		"workflowId": we.GetID(),
		"runId":      we.GetRunID(),
	})
}

func newID() string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	return fmt.Sprintf("%x-%x-%x-%x-%x", buf[0:4], buf[4:6], buf[6:8], buf[8:10], buf[10:16])
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
