// Package telemetry is a Go port of services/common/telemetry.js's logEvent/
// emitSpan/postJson trio — same OpenSearch index ("saga-logs") and the same
// hand-rolled OTLP-over-HTTP payload to Jaeger, so a workflow run by the Go
// worker shows up in the exact same backends as the choreography services,
// and the two models can be compared side by side instead of in two
// separate log stores.
package telemetry

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"time"
)

var (
	openSearchURL  = getEnv("OPENSEARCH_URL", "http://opensearch:9200")
	jaegerOTLPURL  = getEnv("JAEGER_OTLP_URL", "http://jaeger:4318/v1/traces")
	httpClient     = &http.Client{Timeout: 10 * time.Second}
)

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// Fields carries whatever extra attributes a call wants attached to its log
// document / span — same free-form shape as the "fields" object in the JS
// version.
type Fields map[string]any

// GenerateSpanID mirrors generateSpanId() in telemetry.js: 8 random bytes,
// hex-encoded.
func GenerateSpanID() string {
	buf := make([]byte, 8)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}

var spanMetaKeys = map[string]bool{
	"service": true, "event": true, "timestamp": true,
	"traceId": true, "spanId": true, "parentSpanId": true,
	"spanStartedAt": true, "spanKind": true,
}

// LogEvent writes one document to OpenSearch and, if the fields carry a
// traceId, emits the matching OTLP span to Jaeger. Returns the spanId this
// event was logged under, so the caller can chain it forward as the next
// step's parentSpanId — same pattern the JS services use to turn a flat
// per-trace span list into an actual call tree.
func LogEvent(service, event string, fields Fields) string {
	spanID, _ := fields["spanId"].(string)
	if spanID == "" {
		spanID = GenerateSpanID()
	}

	doc := Fields{}
	for k, v := range fields {
		doc[k] = v
	}
	doc["service"] = service
	doc["event"] = event
	doc["timestamp"] = time.Now().UTC().Format(time.RFC3339Nano)
	doc["spanId"] = spanID

	log.Printf("[%s] %s %v", service, event, fields)

	body, _ := json.Marshal(doc)
	resp, err := httpClient.Post(openSearchURL+"/saga-logs/_doc", "application/json", bytes.NewReader(body))
	if err != nil {
		log.Printf("[%s] failed to reach OpenSearch: %v", service, err)
	} else {
		defer resp.Body.Close()
		if resp.StatusCode >= 300 {
			b, _ := io.ReadAll(resp.Body)
			log.Printf("[%s] OpenSearch rejected log: %d %s", service, resp.StatusCode, b)
		}
	}

	emitSpan(service, event, doc, spanID)

	return spanID
}

func emitSpan(service, name string, fields Fields, spanID string) {
	traceID, _ := fields["traceId"].(string)
	if traceID == "" {
		return
	}

	startMs := time.Now().UnixMilli()
	if started, ok := fields["spanStartedAt"].(int64); ok {
		startMs = started
	}
	endMs := time.Now().UnixMilli()

	var attributes []map[string]any
	for k, v := range fields {
		if spanMetaKeys[k] {
			continue
		}
		switch v.(type) {
		case map[string]any, []map[string]any:
			continue
		case nil:
			continue
		}
		attributes = append(attributes, map[string]any{
			"key":   k,
			"value": map[string]any{"stringValue": fmt.Sprintf("%v", v)},
		})
	}

	spanKind := 1
	if kind, ok := fields["spanKind"].(int); ok {
		spanKind = kind
	}

	span := Fields{
		"traceId":            stripDashes(traceID),
		"spanId":             spanID,
		"name":               name,
		"kind":               spanKind,
		"startTimeUnixNano":  fmt.Sprintf("%d", startMs*1_000_000),
		"endTimeUnixNano":    fmt.Sprintf("%d", endMs*1_000_000),
		"attributes":         attributes,
	}
	if parent, ok := fields["parentSpanId"].(string); ok && parent != "" {
		span["parentSpanId"] = parent
	}

	payload := Fields{
		"resourceSpans": []Fields{{
			"resource": Fields{"attributes": []Fields{{
				"key": "service.name", "value": Fields{"stringValue": service},
			}}},
			"scopeSpans": []Fields{{
				"scope": Fields{"name": "saga-lab"},
				"spans": []Fields{span},
			}},
		}},
	}

	body, _ := json.Marshal(payload)
	resp, err := httpClient.Post(jaegerOTLPURL, "application/json", bytes.NewReader(body))
	if err != nil {
		log.Printf("[%s] failed to reach Jaeger: %v", service, err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		log.Printf("[%s] Jaeger rejected span: %d %s", service, resp.StatusCode, b)
	}
}

func stripDashes(s string) string {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] != '-' {
			out = append(out, s[i])
		}
	}
	return string(out)
}

// PostJSON is the client-side counterpart of LogEvent: fires an outgoing
// call, logs the full request/response exchange as a single entry with the
// call's real duration, and returns the decoded JSON response body plus the
// spanId this call was logged under (same contract as postJson() in
// telemetry.js).
func PostJSON(service, event, url string, payload any, fields Fields) (map[string]any, string, error) {
	startedAt := time.Now().UnixMilli()

	reqBody, _ := json.Marshal(payload)
	resp, err := httpClient.Post(url, "application/json", bytes.NewReader(reqBody))
	if err != nil {
		return nil, "", fmt.Errorf("postJSON %s failed: %w", url, err)
	}
	defer resp.Body.Close()

	rawBody, _ := io.ReadAll(resp.Body)
	var parsedBody map[string]any
	_ = json.Unmarshal(rawBody, &parsedBody)

	logFields := Fields{}
	for k, v := range fields {
		logFields[k] = v
	}
	logFields["spanStartedAt"] = startedAt
	logFields["spanKind"] = 3 // SPAN_KIND_CLIENT
	logFields["request"] = Fields{"method": "POST", "url": url, "body": payload}
	logFields["response"] = Fields{"status": resp.StatusCode, "body": parsedBody}

	spanID := LogEvent(service, event, logFields)

	if resp.StatusCode >= 300 {
		return nil, spanID, fmt.Errorf("postJSON %s failed: %d %s", url, resp.StatusCode, rawBody)
	}

	return parsedBody, spanID, nil
}
