package service

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptrace"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/motai/health"
	"github.com/QuantumNous/new-api/motai/nocharge"
	"github.com/QuantumNous/new-api/motai/usage"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
)

// These hooks publish local classifications and numeric counts. The only error text they publish is
// "motai_error_detail": the upstream error message after sanitizeErrorDetail (markup, control characters
// and credential-like strings removed, at most 512 runes). Raw error text is never stored.
func ObserveMotaiTerminal(c *gin.Context, info *relaycommon.RelayInfo, apiErr *types.NewAPIError) {
	if !nocharge.Enabled() {
		return
	}
	c.Set("motai_relay_info", info)
	if apiErr != nil {
		c.Set("motai_error_status", apiErr.StatusCode)
		c.Set("motai_error_code", string(apiErr.GetErrorCode()))
		if detail := sanitizeErrorDetail(apiErr.Error()); detail != "" {
			c.Set("motai_error_detail", detail)
		}
		if c.GetInt("motai_upstream_status") > 0 {
			observeMotaiHealthError(c, apiErr.RelayError)
		}
	}
	if info != nil {
		if session, ok := info.Billing.(*nocharge.Session); ok && session.Usage != nil {
			c.Set("motai_usage", *session.Usage)
		}
	}
}
func TraceMotaiRequest(c *gin.Context, req *http.Request) *http.Request {
	if !nocharge.Enabled() {
		return req
	}
	traceMotaiOutbound(c, req)
	trace := &httptrace.ClientTrace{
		WroteHeaders: func() { c.Set("motai_send_certainty", "partial") },
		WroteRequest: func(info httptrace.WroteRequestInfo) {
			if info.Err == nil {
				c.Set("motai_send_certainty", "full")
			}
		},
		GotFirstResponseByte: func() { c.Set("motai_first_byte", time.Now()) },
	}
	return req.WithContext(httptrace.WithClientTrace(req.Context(), trace))
}
func ObserveMotaiHTTP(c *gin.Context, resp *http.Response) {
	if nocharge.Enabled() && resp != nil {
		c.Set("motai_upstream_status", resp.StatusCode)
		if resp.StatusCode == http.StatusTooManyRequests {
			if deadline, ok := health.RetryAfter(resp.Header.Values("Retry-After"), time.Now().UTC(), c.GetInt("motai_retry_after_max_seconds")); ok {
				c.Set("motai_retry_after_until", deadline)
			}
		}
	}
}
func ObserveMotaiResponses(c *gin.Context, event string, response *dto.OpenAIResponsesResponse) {
	if !nocharge.Enabled() {
		return
	}
	switch event {
	case "response.completed", "response.done":
		c.Set("motai_protocol_terminal", "completed")
	case "response.failed", "response.error":
		c.Set("motai_protocol_terminal", "failed")
	case "response.incomplete", "response.cancelled", "response.canceled":
		c.Set("motai_protocol_terminal", "incomplete")
	}
	if response == nil {
		return
	}
	switch string(response.Status) {
	case `"completed"`:
		c.Set("motai_protocol_terminal", "completed")
	case `"failed"`:
		c.Set("motai_protocol_terminal", "failed")
	case `"incomplete"`, `"cancelled"`, `"canceled"`:
		c.Set("motai_protocol_terminal", "incomplete")
	}
	if c.GetString("motai_protocol_terminal") == "failed" {
		if failure := response.GetOpenAIError(); failure != nil {
			observeMotaiHealthError(c, *failure)
		}
	}
	if response.Usage != nil {
		u := response.Usage
		counts := map[string]int64{"openai_input_tokens": int64(u.InputTokens), "openai_output_tokens": int64(u.OutputTokens)}
		if u.InputTokensDetails != nil {
			counts["openai_cached_tokens"] = int64(u.InputTokensDetails.CachedTokens)
		}
		c.Set("motai_provider_usage", usage.Normalize("openai", counts, event != "response.completed" && event != "response.done" && string(response.Status) != `"completed"`))
	}
}

func observeMotaiHealthError(c *gin.Context, providerError any) {
	status := c.GetInt("motai_upstream_status")
	var code, kind, message string
	switch failure := providerError.(type) {
	case types.OpenAIError:
		code, _ = failure.Code.(string)
		kind, message = failure.Type, failure.Message
	case types.ClaudeError:
		kind, message = failure.Type, failure.Message
	default:
		return
	}
	if classification := health.Classify(status, code, kind, message); classification != "" {
		c.Set("motai_health_error_class", classification)
	}
}

const motaiTraceMaxBody = 4 << 20
const motaiTraceMaxFile = 8 << 20

var motaiTrace = struct {
	sync.Mutex
	directory string
	checked   time.Time
	modified  time.Time
	config    struct {
		Models   []string `json:"models"`
		Sessions []string `json:"sessions"`
	}
}{directory: "/data"}

func traceMotaiOutbound(c *gin.Context, req *http.Request) {
	if req == nil || req.GetBody == nil || req.URL == nil || c.Request == nil {
		return
	}
	// Read a replay copy, never the live upload stream. Diagnostic failures stay local.
	motaiTrace.Lock()
	defer motaiTrace.Unlock()
	now := time.Now()
	if now.Sub(motaiTrace.checked) >= 5*time.Second {
		motaiTrace.checked = now
		path := filepath.Join(motaiTrace.directory, "outbound-trace.json")
		info, err := os.Stat(path)
		if err != nil {
			motaiTrace.config.Models, motaiTrace.config.Sessions = nil, nil
			motaiTrace.modified = time.Time{}
		} else if !info.ModTime().Equal(motaiTrace.modified) {
			motaiTrace.config.Models, motaiTrace.config.Sessions = nil, nil
			data, err := os.ReadFile(path)
			if err == nil && len(data) <= 16<<10 {
				var config struct {
					Models   []string `json:"models"`
					Sessions []string `json:"sessions"`
				}
				if json.Unmarshal(data, &config) == nil {
					motaiTrace.config = config
				}
			}
			motaiTrace.modified = info.ModTime()
		}
	}
	session := c.GetHeader("X-Motai-Session")
	if session == "" {
		session = c.GetHeader("Session_id")
	}
	matches := func(values []string, value string) bool {
		for _, item := range values {
			if item == value && item != "" {
				return true
			}
		}
		return false
	}
	if !matches(motaiTrace.config.Sessions, session) {
		return
	}
	reader, err := req.GetBody()
	if err != nil {
		return
	}
	defer reader.Close()
	h := sha256.New()
	data, err := io.ReadAll(io.LimitReader(io.TeeReader(reader, h), motaiTraceMaxBody+1))
	if err != nil {
		return
	}
	var payload map[string]any
	truncated := len(data) > motaiTraceMaxBody
	if truncated {
		// A truncated JSON body cannot be safely redacted; keep only its full hash.
		if _, err = io.Copy(h, reader); err != nil {
			return
		}
	} else if json.Unmarshal(data, &payload) != nil {
		return
	}
	model, _ := payload["model"].(string)
	requestedModel := c.GetString("original_model")
	if !matches(motaiTrace.config.Models, model) && !matches(motaiTrace.config.Models, requestedModel) {
		return
	}
	record := map[string]any{
		"at": now.UTC().Format(time.RFC3339Nano), "stage": "gateway_outbound",
		"request_id": c.Writer.Header().Get("X-Motai-Request-Id"),
		"attempt_id": c.Writer.Header().Get("X-Motai-Attempt-Id"),
		"channel_id": c.GetString("specific_channel_id"), "caller": c.GetString("token_name"),
		"requested_model": requestedModel, "model": model,
		"host": req.URL.Host, "path": req.URL.EscapedPath(),
		"sha256": hex.EncodeToString(h.Sum(nil)), "truncated": truncated,
		"payload": redactMotaiTrace(payload),
	}
	row, err := json.Marshal(record)
	if err != nil {
		return
	}
	row = append(row, '\n')
	path := filepath.Join(motaiTrace.directory, "outbound-trace.jsonl")
	if info, err := os.Stat(path); err == nil && info.Size()+int64(len(row)) > motaiTraceMaxFile {
		for i := 3; i >= 1; i-- {
			old := path
			if i > 1 {
				old += "." + string(rune('0'+i-1))
			}
			next := path + "." + string(rune('0'+i))
			if err := os.Rename(old, next); err != nil && !os.IsNotExist(err) {
				log.Print("motai outbound trace rotation failed")
				return
			}
		}
	}
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		log.Print("motai outbound trace open failed")
		return
	}
	defer file.Close()
	if err = file.Chmod(0600); err == nil {
		_, err = file.Write(row)
	}
	if err != nil {
		log.Print("motai outbound trace write failed")
	}
}

func redactMotaiTrace(value any) any {
	switch value := value.(type) {
	case map[string]any:
		result := make(map[string]any, len(value))
		for key, item := range value {
			lower := strings.ToLower(key)
			switch lower {
			case "authorization", "api_key", "apikey", "access_token", "refresh_token", "password", "secret", "headers":
				result[key] = "[redacted]"
			case "image_url", "input_image", "video_url", "input_audio", "audio", "file_data", "file_url", "inline_data", "inlinedata":
				data, _ := json.Marshal(item)
				sum := sha256.Sum256(data)
				result[key] = map[string]any{"omitted": "media", "bytes": len(data), "sha256": hex.EncodeToString(sum[:])}
			default:
				result[key] = redactMotaiTrace(item)
			}
		}
		return result
	case []any:
		result := make([]any, len(value))
		for i, item := range value {
			result[i] = redactMotaiTrace(item)
		}
		return result
	case string:
		if strings.HasPrefix(value, "data:") {
			sum := sha256.Sum256([]byte(value))
			return map[string]any{"omitted": "media", "bytes": len(value), "sha256": hex.EncodeToString(sum[:])}
		}
	}
	return value
}
