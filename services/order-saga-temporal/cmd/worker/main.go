package main

import (
	"log"
	"os"

	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/worker"

	"order-saga-temporal/internal/saga"
)

const taskQueue = "order-saga"

func main() {
	hostPort := getEnv("TEMPORAL_HOST", "temporal:7233")

	c, err := client.Dial(client.Options{HostPort: hostPort})
	if err != nil {
		log.Fatalf("unable to connect to temporal at %s: %v", hostPort, err)
	}
	defer c.Close()

	w := worker.New(c, taskQueue, worker.Options{})
	w.RegisterWorkflow(saga.OrderSagaWorkflow)
	w.RegisterActivity(saga.CheckFraud)
	w.RegisterActivity(saga.Authenticate3DS)
	w.RegisterActivity(saga.ChargePayment)
	w.RegisterActivity(saga.ReserveInventory)
	w.RegisterActivity(saga.ReversePayment)
	w.RegisterActivity(saga.ScheduleShipping)

	log.Printf("order-saga-temporal-worker polling task queue %q on %s", taskQueue, hostPort)
	if err := w.Run(worker.InterruptCh()); err != nil {
		log.Fatalf("worker stopped: %v", err)
	}
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
