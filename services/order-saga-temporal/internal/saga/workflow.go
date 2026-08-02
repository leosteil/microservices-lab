package saga

import (
	"time"

	"go.temporal.io/sdk/workflow"
)

// OrderSagaWorkflow runs the exact same DAG as the choreography saga
// (order → payment[fraud+3ds] → inventory → shipping, with a payment
// reversal compensating a failed inventory reservation) but as explicit,
// sequential code instead of services independently reacting to Kafka
// events. Every activity call here is where the choreography instead
// crosses a topic boundary — compare this file against order-service,
// payment-service/consumer.js, inventory-service/consumer.js and
// shipping-service/consumer.js to see the same steps on both sides.
//
// No I/O, randomness or id generation happens directly in this function —
// only calls to activities — because Temporal replays workflow code from
// history to rebuild state, and replay must be deterministic.
func OrderSagaWorkflow(ctx workflow.Context, input OrderSagaInput) (OrderSagaResult, error) {
	ao := workflow.ActivityOptions{
		StartToCloseTimeout: 30 * time.Second,
	}
	ctx = workflow.WithActivityOptions(ctx, ao)

	base := step{TraceID: input.TraceID, OrderID: input.OrderID}

	var fraud CheckFraudResult
	if err := workflow.ExecuteActivity(ctx, CheckFraud, CheckFraudInput{base}).Get(ctx, &fraud); err != nil {
		return OrderSagaResult{}, err
	}
	if !fraud.Approved {
		return OrderSagaResult{Status: "failed", Reason: "fraud_declined"}, nil
	}
	base.ParentSpanID = fraud.SpanID

	var threeDS Authenticate3DSResult
	if err := workflow.ExecuteActivity(ctx, Authenticate3DS, Authenticate3DSInput{base}).Get(ctx, &threeDS); err != nil {
		return OrderSagaResult{}, err
	}
	if !threeDS.Authenticated {
		return OrderSagaResult{Status: "failed", Reason: "3ds_declined"}, nil
	}
	base.ParentSpanID = threeDS.SpanID

	var payment ChargePaymentResult
	if err := workflow.ExecuteActivity(ctx, ChargePayment, ChargePaymentInput{base}).Get(ctx, &payment); err != nil {
		return OrderSagaResult{}, err
	}
	base.ParentSpanID = payment.SpanID

	var inventory ReserveInventoryResult
	inventoryInput := ReserveInventoryInput{step: base, PaymentID: payment.PaymentID}
	if err := workflow.ExecuteActivity(ctx, ReserveInventory, inventoryInput).Get(ctx, &inventory); err != nil {
		return OrderSagaResult{}, err
	}

	if !inventory.Reserved {
		// Explicit compensation: the workflow itself knows charging the
		// payment needs to be undone here — this is the code-level
		// counterpart of payment-service-compensator's separate
		// subscription to inventory.reservation_failed in the choreography.
		reverseInput := ReversePaymentInput{step: base, PaymentID: payment.PaymentID}
		reverseInput.ParentSpanID = inventory.SpanID
		var reversal ReversePaymentResult
		if err := workflow.ExecuteActivity(ctx, ReversePayment, reverseInput).Get(ctx, &reversal); err != nil {
			return OrderSagaResult{}, err
		}
		return OrderSagaResult{
			Status:      "failed",
			Reason:      inventory.Reason,
			PaymentID:   payment.PaymentID,
			Compensated: true,
		}, nil
	}
	base.ParentSpanID = inventory.SpanID

	var shipping ScheduleShippingResult
	shippingInput := ScheduleShippingInput{step: base, ReservationID: inventory.ReservationID}
	if err := workflow.ExecuteActivity(ctx, ScheduleShipping, shippingInput).Get(ctx, &shipping); err != nil {
		return OrderSagaResult{}, err
	}

	return OrderSagaResult{
		Status:        "completed",
		PaymentID:     payment.PaymentID,
		ReservationID: inventory.ReservationID,
		ShipmentID:    shipping.ShipmentID,
	}, nil
}
