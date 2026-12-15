package openai

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/constant"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/gin-gonic/gin"
)

// Exercise the entry point so a build missing the compatibility hook fails too.
func TestMotaiGeminiResponsesRequestBoundary(t *testing.T) {
	for _, model := range []string{"gemini-4-neon", "gpt-test"} {
		t.Run(model, func(t *testing.T) {
			input := []byte(fmt.Sprintf(` { "model":%q,"tools":[{"type":"namespace","name":"mcp__sakura","tools":[{"type":"function","name":"sakura_workspace_list","parameters":{"type":"object","properties":{"project_id":{"type":"string"}},"required":["project_id"]}}]},{"type":"namespace","name":"multi_agent_v1","tools":[{"type":"function","name":"spawn_agent","parameters":{"type":"object","properties":{"message":{"type":"string"},"task_name":{"type":"string"}},"required":["message","task_name"]}}]},{"type":"function","name":"exec_command","parameters":{"type":"object","properties":{"cmd":{"type":"string"}},"required":["cmd"]}}] } `, model))
			captured := make(chan []byte, 1)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				data, err := io.ReadAll(r.Body)
				if err != nil {
					http.Error(w, err.Error(), http.StatusBadRequest)
					return
				}
				captured <- data
				var request struct {
					Tools []struct {
						Name string `json:"name"`
					} `json:"tools"`
				}
				if err := json.Unmarshal(data, &request); err != nil || len(request.Tools) != 3 {
					http.Error(w, "invalid tools", http.StatusBadRequest)
					return
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{"output": []any{map[string]any{
					"type": "function_call", "name": request.Tools[1].Name,
					"call_id": "boundary-call", "arguments": `{"message":"ok","task_name":"probe"}`,
				}}})
			}))
			defer upstream.Close()
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/responses", nil)
			ctx.Request.Header.Set("Content-Type", "application/json")
			info := &relaycommon.RelayInfo{
				RelayMode: relayconstant.RelayModeResponses, RequestURLPath: "/v1/responses",
				StartTime: time.Now(), OriginModelName: model,
				ChannelMeta: &relaycommon.ChannelMeta{ChannelType: constant.ChannelTypeOpenAI,
					ChannelBaseUrl: upstream.URL, UpstreamModelName: model},
			}
			result, err := (&Adaptor{}).DoRequest(ctx, info, bytes.NewReader(input))
			if err != nil {
				t.Fatal(err)
			}
			response := result.(*http.Response)
			defer response.Body.Close()
			if response.StatusCode != http.StatusOK {
				t.Fatalf("upstream status: %d", response.StatusCode)
			}
			data := <-captured
			if model == "gpt-test" {
				if !bytes.Equal(data, input) {
					t.Fatalf("GPT request changed: %s", data)
				}
				return
			}
			var request, original map[string]any
			if err := json.Unmarshal(data, &request); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal(input, &original); err != nil {
				t.Fatal(err)
			}
			tools := request["tools"].([]any)
			for index, namespace := range []string{"mcp__sakura", "multi_agent_v1", ""} {
				tool := tools[index].(map[string]any)
				name, _ := tool["name"].(string)
				if tool["type"] != "function" || (namespace != "" && !strings.HasPrefix(name, "gmn_"+namespace+"_")) {
					t.Fatalf("namespace not converted to a leaf function: %s", data)
				}
				if _, exists := tool["tools"]; exists {
					t.Fatalf("namespace stub survived: %s", data)
				}
				want := original["tools"].([]any)[index].(map[string]any)
				if namespace != "" {
					want = want["tools"].([]any)[0].(map[string]any)
				} else if name != "exec_command" {
					t.Fatalf("plain tool renamed: %s", name)
				}
				if !reflect.DeepEqual(tool["parameters"], want["parameters"]) {
					t.Fatalf("parameter schema changed: %s", data)
				}
			}
			var restored struct {
				Output []map[string]any `json:"output"`
			}
			if err := json.NewDecoder(response.Body).Decode(&restored); err != nil {
				t.Fatal(err)
			}
			if len(restored.Output) != 1 || restored.Output[0]["namespace"] != "multi_agent_v1" ||
				restored.Output[0]["name"] != "spawn_agent" || restored.Output[0]["call_id"] != "boundary-call" {
				t.Fatalf("spawn identity not restored: %+v", restored.Output)
			}
		})
	}
}
