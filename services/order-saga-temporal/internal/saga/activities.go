package saga

import (
	"crypto/rand"
	"fmt"
	"math/big"
	"os"

	"order-saga-temporal/internal/telemetry"
)

const service = "order-saga-temporal-worker"

// Same reject/failure rates as their choreography counterparts
// (fraud-service, 3ds-service, inventory-service) — kept equal on purpose so
// a run through either model has the same odds of hitting a decline or a
// compensation, making the two comparable rather than coincidentally
// different.
const inventoryFailureRate = 0.3

var (
	fraudServiceURL   = getEnv("FRAUD_SERVICE_URL", "http://fraud-service:8002")
	threeDSServiceURL = getEnv("THREEDS_SERVICE_URL", "http://3ds-service:8003")
)

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func newID() string {
	buf := make([]byte, 16)
	_, _ = rand.Read(buf)
	// UUID v4 formatting, cosmetic only (no real version/variant bits needed
	// for a lab id) — good enough to look like the uuid()s the JS services
	// generate.
	return fmt.Sprintf("%x-%x-%x-%x-%x", buf[0:4], buf[4:6], buf[6:8], buf[8:10], buf[10:16])
}

// randomFloat64 avoids math/rand's global, unseeded-by-default source so the
// inventory failure roll doesn't produce the exact same sequence on every
// worker restart.
func randomFloat64() float64 {
	n, _ := rand.Int(rand.Reader, big.NewInt(1_000_000))
	return float64(n.Int64()) / 1_000_000
}

// CheckFraud calls the real fraud-service over HTTP — the same provider the
// choreography's payment-service calls — so both models share one source of
// truth for the fraud decision instead of two independently-tuned
// simulations.
func CheckFraud(in CheckFraudInput) (CheckFraudResult, error) {
	spanID := telemetry.GenerateSpanID()

	body, _, err := telemetry.PostJSON(
		service, "fraud.check.called",
		fraudServiceURL+"/fraud-check",
		telemetry.Fields{"traceId": in.TraceID, "orderId": in.OrderID, "spanId": spanID},
		telemetry.Fields{"traceId": in.TraceID, "orderId": in.OrderID, "parentSpanId": in.ParentSpanID, "spanId": spanID},
	)
	if err != nil {
		return CheckFraudResult{}, err
	}

	approved, _ := body["approved"].(bool)
	return CheckFraudResult{Approved: approved, SpanID: spanID}, nil
}

// Authenticate3DS mirrors CheckFraud, calling the real 3ds-service.
func Authenticate3DS(in Authenticate3DSInput) (Authenticate3DSResult, error) {
	spanID := telemetry.GenerateSpanID()

	body, _, err := telemetry.PostJSON(
		service, "3ds.authenticate.called",
		threeDSServiceURL+"/authenticate",
		telemetry.Fields{"traceId": in.TraceID, "orderId": in.OrderID, "spanId": spanID},
		telemetry.Fields{"traceId": in.TraceID, "orderId": in.OrderID, "parentSpanId": in.ParentSpanID, "spanId": spanID},
	)
	if err != nil {
		return Authenticate3DSResult{}, err
	}

	authenticated, _ := body["authenticated"].(bool)
	return Authenticate3DSResult{Authenticated: authenticated, SpanID: spanID}, nil
}

// ChargePayment has no external call in the choreography either — payment
// processing itself is just an id + a log line once fraud/3ds already
// cleared the transaction.
func ChargePayment(in ChargePaymentInput) (ChargePaymentResult, error) {
	paymentID := newID()
	spanID := telemetry.LogEvent(service, "payment.processed", telemetry.Fields{
		"traceId": in.TraceID, "orderId": in.OrderID, "paymentId": paymentID, "parentSpanId": in.ParentSpanID,
	})
	return ChargePaymentResult{PaymentID: paymentID, SpanID: spanID}, nil
}

// ReserveInventory replicates inventory-service's own logic locally (there's
// no HTTP endpoint to call — the choreography version is a Kafka consumer,
// not a service). A failed reservation is a business outcome, not an error:
// returning it as a normal result (Reserved: false) instead of an error
// keeps Temporal's automatic retry from hammering a reservation that isn't
// going to succeed on retry.
func ReserveInventory(in ReserveInventoryInput) (ReserveInventoryResult, error) {
	if randomFloat64() < inventoryFailureRate {
		spanID := telemetry.LogEvent(service, "inventory.reservation_failed", telemetry.Fields{
			"traceId": in.TraceID, "orderId": in.OrderID, "paymentId": in.PaymentID,
			"reason": "out_of_stock", "parentSpanId": in.ParentSpanID,
		})
		return ReserveInventoryResult{Reserved: false, Reason: "out_of_stock", SpanID: spanID}, nil
	}

	reservationID := newID()
	spanID := telemetry.LogEvent(service, "inventory.reserved", telemetry.Fields{
		"traceId": in.TraceID, "orderId": in.OrderID, "reservationId": reservationID, "parentSpanId": in.ParentSpanID,
	})
	return ReserveInventoryResult{Reserved: true, ReservationID: reservationID, SpanID: spanID}, nil
}

// ReversePayment is the compensating activity — called explicitly by the
// workflow when ReserveInventory fails, in contrast with the choreography
// where payment-service-compensator reacts to an inventory.reservation_failed
// event on its own subscription.
func ReversePayment(in ReversePaymentInput) (ReversePaymentResult, error) {
	reversalID := newID()
	spanID := telemetry.LogEvent(service, "payment.reversed", telemetry.Fields{
		"traceId": in.TraceID, "orderId": in.OrderID, "paymentId": in.PaymentID,
		"reversalId": reversalID, "parentSpanId": in.ParentSpanID,
	})
	return ReversePaymentResult{ReversalID: reversalID, SpanID: spanID}, nil
}

// ScheduleShipping closes out a successful saga, same as shipping-service's
// consumer on inventory.reserved.
func ScheduleShipping(in ScheduleShippingInput) (ScheduleShippingResult, error) {
	shipmentID := newID()
	spanID := telemetry.LogEvent(service, "shipping.scheduled", telemetry.Fields{
		"traceId": in.TraceID, "orderId": in.OrderID, "shipmentId": shipmentID, "parentSpanId": in.ParentSpanID,
	})
	return ScheduleShippingResult{ShipmentID: shipmentID, SpanID: spanID}, nil
}
