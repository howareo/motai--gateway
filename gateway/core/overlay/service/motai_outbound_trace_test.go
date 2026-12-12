package service

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func TestMotaiOutboundTrace(t *testing.T) {
	previous := motaiTrace.directory
	motaiTrace.directory = t.TempDir()
	t.Cleanup(func() {
		motaiTrace.directory = previous
		motaiTrace.checked = time.Time{}
		motaiTrace.modified = time.Time{}
		motaiTrace.config.Models = nil
		motaiTrace.config.Sessions = nil
	})
	path := filepath.Join(motaiTrace.directory, "outbound-trace.jsonl")
	body := `{"model":"gemini-3.8-flash","messages":[{"role":"system","content":"在教室"}],"api_key":"never-log","image_url":"data:image/png;base64,secret"}`
	invoke := func(session string, getBody bool) {
		c, w := gin.CreateTestContext(httptest.NewRecorder())
		_ = w
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
		c.Request.Header.Set("Session_id", session)
		c.Set("original_model", "gemini-3.8-flash")
		c.Set("specific_channel_id", "channel-test")
		c.Set("token_name", "bot-test")
		c.Header("X-Motai-Request-Id", "request-test")
		c.Header("X-Motai-Attempt-Id", "attempt-test")
		request, err := http.NewRequest(http.MethodPost, "https://example.test/v1/chat/completions?key=never-log", strings.NewReader(body))
		require.NoError(t, err)
		if !getBody {
			request.GetBody = nil
		}
		traceMotaiOutbound(c, request)
		actual, err := io.ReadAll(request.Body)
		require.NoError(t, err)
		require.Equal(t, body, string(actual), "observation must leave live body unchanged")
	}
	reset := func() { motaiTrace.checked = time.Time{}; motaiTrace.modified = time.Time{} }
	invoke("session-test", true)
	_, err := os.Stat(path)
	require.True(t, os.IsNotExist(err), "disabled trace writes nothing")
	config := filepath.Join(motaiTrace.directory, "outbound-trace.json")
	require.NoError(t, os.WriteFile(config, []byte(`{"models":["gemini-3.8-flash"],"sessions":["session-test"]}`), 0600))
	reset()
	invoke("not-allowed", true)
	invoke("session-test", false)
	_, err = os.Stat(path)
	require.True(t, os.IsNotExist(err), "nonallowlisted and nonreplayable requests write nothing")
	invoke("session-test", true)
	data, err := os.ReadFile(path)
	require.NoError(t, err)
	require.NotContains(t, string(data), "never-log")
	require.NotContains(t, string(data), "base64,secret")
	require.NotContains(t, string(data), "?key=")
	var record map[string]any
	require.NoError(t, json.Unmarshal(data, &record))
	sum := sha256.Sum256([]byte(body))
	require.Equal(t, hex.EncodeToString(sum[:]), record["sha256"])
	require.Equal(t, "request-test", record["request_id"])
	require.Equal(t, "attempt-test", record["attempt_id"])
	info, err := os.Stat(path)
	require.NoError(t, err)
	require.Equal(t, os.FileMode(0600), info.Mode().Perm())
	require.NoError(t, os.WriteFile(path, make([]byte, motaiTraceMaxFile), 0600))
	invoke("session-test", true)
	info, err = os.Stat(path + ".1")
	require.NoError(t, err)
	require.EqualValues(t, motaiTraceMaxFile, info.Size())
	after, err := os.ReadFile(path)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(config, []byte(`{"models":["gemini-3.8-flash"],"sessions":["session-test"],`), 0600))
	reset()
	invoke("session-test", true)
	unchanged, err := os.ReadFile(path)
	require.NoError(t, err)
	require.Equal(t, after, unchanged, "invalid config disables capture")
}
