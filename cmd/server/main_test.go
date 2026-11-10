package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func testApp(t *testing.T) *App {
	t.Helper()
	a, e := openApp(filepath.Join(t.TempDir(), "state.db"))
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { a.db.Close() })
	return a
}
func call(t *testing.T, a *App, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Host = "127.0.0.1:8080"
	w := httptest.NewRecorder()
	a.routes().ServeHTTP(w, r)
	return w
}
func waitStatus(t *testing.T, a *App, id string, status string) {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		a.mu.Lock()
		s := a.find(id)
		got := s.Status
		err := s.Error
		a.mu.Unlock()
		if got == status {
			return
		}
		if got == "error" {
			t.Fatalf("unexpected error: %s", err)
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("did not reach %s", status)
}
func setupSession(t *testing.T, a *App, base string) *Session {
	t.Helper()
	a.state.Configs = [2]Config{{BaseURL: base, Key: "private-a", Model: "model-a", Prompt: "system-a"}, {BaseURL: base, Key: "private-b", Model: "model-b", Prompt: "system-b"}}
	w := call(t, a, "POST", "/api/sessions", `{"opening":"topic"}`)
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	return a.state.Sessions[0]
}

func TestRenameSessionPersists(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.db")
	a, err := openApp(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { a.db.Close() })
	s := setupSession(t, a, "http://example.test/v1")
	s.Messages = []Message{{Speaker: 0, Text: "existing reply", Status: "complete"}}
	s.Status = "completed"
	s.Next = 1
	want := *s
	want.Title = "新的标题 💬"
	other := setupSession(t, a, "http://example.test/v1")
	beforeOther := *other
	body, _ := json.Marshal(map[string]string{"title": " \n新的标题 💬\t "})
	w := call(t, a, "PATCH", "/api/sessions/"+s.ID, string(body))
	if w.Code != 200 {
		t.Fatalf("rename: %d %s", w.Code, w.Body.String())
	}
	var result map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result["id"] != s.ID || result["title"] != want.Title {
		t.Fatalf("unexpected rename response: %s", w.Body.String())
	}
	if !reflect.DeepEqual(*s, want) || !reflect.DeepEqual(*other, beforeOther) {
		t.Fatal("rename changed other conversation data")
	}
	w = call(t, a, "GET", "/api/state", "")
	if !strings.Contains(w.Body.String(), want.Title) || strings.Contains(w.Body.String(), "private-") {
		t.Fatal("state did not expose renamed title safely")
	}
	if err := a.db.Close(); err != nil {
		t.Fatal(err)
	}
	b, err := openApp(path)
	if err != nil {
		t.Fatal(err)
	}
	defer b.db.Close()
	if !reflect.DeepEqual(*b.find(s.ID), want) || !reflect.DeepEqual(*b.find(other.ID), beforeOther) {
		t.Fatal("renamed conversation did not survive restart")
	}
}

func TestRenameSessionValidation(t *testing.T) {
	a := testApp(t)
	s := setupSession(t, a, "http://example.test/v1")
	for _, body := range []string{`{}`, `{"title":null}`, `{"title":""}`, `{"title":" \t\n　 "}`, `{"title":1}`, `{"title":`, `{"title":"` + strings.Repeat("字", 101) + `"}`} {
		w := call(t, a, "PATCH", "/api/sessions/"+s.ID, body)
		if w.Code != 400 || s.Title != "topic" {
			t.Fatalf("accepted invalid title: %q (%d)", body, w.Code)
		}
	}
	if w := call(t, a, "PATCH", "/api/sessions/missing", `{"title":"new title"}`); w.Code != 404 {
		t.Fatalf("missing session: got %d", w.Code)
	}
	title := strings.Repeat("💬", 100)
	w := call(t, a, "PATCH", "/api/sessions/"+s.ID, `{"title":"`+title+`"}`)
	if w.Code != 200 || s.Title != title {
		t.Fatalf("100 Unicode characters rejected: %d %s", w.Code, w.Body.String())
	}
}

func TestRenameSessionSaveFailure(t *testing.T) {
	a := testApp(t)
	s := setupSession(t, a, "http://example.test/v1")
	a.db.Close()
	w := call(t, a, "PATCH", "/api/sessions/"+s.ID, `{"title":"new title"}`)
	if w.Code != 500 || s.Title != "topic" {
		t.Fatalf("failed save did not retain original title: %d %q", w.Code, s.Title)
	}
}

func TestConversationAndContinue(t *testing.T) {
	var count atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := int(count.Add(1))
		var body struct {
			Model    string        `json:"model"`
			Messages []ChatMessage `json:"messages"`
		}
		if e := json.NewDecoder(r.Body).Decode(&body); e != nil {
			t.Error(e)
		}
		speaker := "a"
		if n%2 == 0 {
			speaker = "b"
		}
		if body.Model != "model-"+speaker || r.Header.Get("Authorization") != "Bearer private-"+speaker {
			t.Error("incorrect speaker config")
		}
		if len(body.Messages) != n+1 || body.Messages[0].Content != "system-"+speaker {
			t.Errorf("wrong history on request %d: %+v", n, body.Messages)
		}
		for i, m := range body.Messages[2:] {
			want := "user"
			if (i%2 == 0) == (speaker == "a") {
				want = "assistant"
			}
			if m.Role != want {
				t.Errorf("role got %s want %s", m.Role, want)
			}
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":\"hello%d\"}}]}\n\n", n)
		w.(http.Flusher).Flush()
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer upstream.Close()
	a := testApp(t)
	s := setupSession(t, a, upstream.URL)
	w := call(t, a, "POST", "/api/sessions/"+s.ID+"/run", `{"rounds":2}`)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	waitStatus(t, a, s.ID, "completed")
	a.mu.Lock()
	if len(s.Messages) != 4 {
		t.Fatal("wrong number of messages")
	}
	a.mu.Unlock()
	call(t, a, "POST", "/api/sessions/"+s.ID+"/run", `{"rounds":1}`)
	waitStatus(t, a, s.ID, "completed")
	if count.Load() != 6 {
		t.Fatal("continue did not add two turns")
	}
	w = call(t, a, "GET", "/api/state", "")
	if strings.Contains(w.Body.String(), "private-") || !strings.Contains(w.Body.String(), `"hasKey":true`) {
		t.Fatal("secret exposure or missing key state")
	}
}
func TestStopAfterCurrentRequestAndContinue(t *testing.T) {
	var calls atomic.Int32
	sent := make(chan struct{})
	canceled := make(chan struct{})
	release := make(chan struct{}, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n")
		w.(http.Flusher).Flush()
		if n == 1 {
			close(sent)
			select {
			case <-r.Context().Done():
				close(canceled)
				return
			case <-release:
			}
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\" finished\"}}]}\n\n")
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer upstream.Close()
	defer close(release)
	a := testApp(t)
	s := setupSession(t, a, upstream.URL)
	call(t, a, "POST", "/api/sessions/"+s.ID+"/run", `{"rounds":3}`)
	<-sent
	deadline := time.Now().Add(time.Second)
	for {
		a.mu.Lock()
		has := len(s.Messages) > 0 && s.Messages[0].Text != ""
		a.mu.Unlock()
		if has {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no partial text")
		}
		time.Sleep(time.Millisecond)
	}
	if w := call(t, a, "PATCH", "/api/sessions/"+s.ID, `{"title":"Renamed while streaming"}`); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := call(t, a, "POST", "/api/sessions/"+s.ID+"/stop", ""); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	select {
	case <-canceled:
		t.Fatal("stop canceled the current request")
	case <-time.After(30 * time.Millisecond):
	}
	a.mu.Lock()
	pending := s.Status == "stopping" && s.Messages[0].Status == "streaming"
	a.mu.Unlock()
	if !pending {
		t.Fatal("missing pending stop state")
	}
	if w := call(t, a, "POST", "/api/sessions/"+s.ID+"/run", `{"rounds":1}`); w.Code != 409 {
		t.Fatal("allowed run during pending stop")
	}
	call(t, a, "POST", "/api/sessions/"+s.ID+"/stop", "")
	release <- struct{}{}
	waitStatus(t, a, s.ID, "stopped")
	a.mu.Lock()
	complete := s.Next == 1 && len(s.Messages) == 1 && s.Messages[0].Status == "complete" && s.Messages[0].Text == "partial finished" && s.Remaining == 0
	a.mu.Unlock()
	if !complete {
		t.Fatal("did not preserve complete response before stopping")
	}
	if calls.Load() != 1 {
		t.Fatal("called next speaker after stop")
	}
	call(t, a, "POST", "/api/sessions/"+s.ID+"/run", `{"rounds":1}`)
	waitStatus(t, a, s.ID, "completed")
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(s.Messages) != 3 || s.Messages[1].Speaker != 1 || s.Messages[2].Speaker != 0 {
		t.Fatal("wrong resume order")
	}
	if s.Title != "Renamed while streaming" {
		t.Fatal("streaming or continuing lost renamed title")
	}
}
func TestProtocolErrors(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
	}{{"disconnect", "data: {\"choices\":[{\"delta\":{\"content\":\"half\"}}]}\n\n", 200}, {"malformed", "data: broken\n\n", 200}, {"http", "secret upstream body", 401}, {"stream error", "data: {\"error\":{\"message\":\"secret\"}}\n\n", 200}} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(tc.status); fmt.Fprint(w, tc.body) }))
			defer server.Close()
			a := testApp(t)
			e := a.complete(context.Background(), Config{BaseURL: server.URL, Model: "test"}, nil, func(string) error { return nil })
			if e == nil || strings.Contains(e.Error(), "secret") {
				t.Fatalf("bad error: %v", e)
			}
		})
	}
}
func TestRestartAndConfiguration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.db")
	a, e := openApp(path)
	if e != nil {
		t.Fatal(e)
	}
	a.state.Configs[0].Key = "original-key"
	w := call(t, a, "PUT", "/api/config", `{"configs":[{"baseUrl":"https://API.openai.com/v1/","model":"new-model","key":""},{}]}`)
	if w.Code != 200 || a.state.Configs[0].Key != "original-key" {
		t.Fatal("key not preserved")
	}
	s := &Session{ID: "test", Status: "running", Messages: []Message{{Speaker: 0, Text: "unfinished", Status: "streaming"}}}
	a.state.Sessions = []*Session{s, {ID: "pending", Status: "stopping", Messages: []Message{{Speaker: 0, Text: "unfinished", Status: "streaming"}}}}
	if e = a.save(); e != nil {
		t.Fatal(e)
	}
	a.db.Close()
	b, e := openApp(path)
	if e != nil {
		t.Fatal(e)
	}
	defer b.db.Close()
	for _, id := range []string{"test", "pending"} {
		s = b.find(id)
		if s.Status != "stopped" || s.Next != 1 || s.Messages[0].Status != "interrupted" {
			t.Fatalf("restart did not recover %s", id)
		}
	}
	if b.state.Configs[0].Key != "original-key" {
		t.Fatal("configuration lost")
	}
}
func TestBlankOpeningAndEmptyInterrupt(t *testing.T) {
	s := &Session{Configs: [2]Config{{Prompt: "A"}, {Prompt: "B"}}}
	m := contextMessages(s, 0)
	if len(m) != 2 || m[0].Content != "A" || m[1].Role != "user" {
		t.Fatal("missing kickoff")
	}
	s.Messages = []Message{{Speaker: 0, Status: "streaming"}}
	a := testApp(t)
	a.interrupt(s)
	if len(s.Messages) != 0 || s.Next != 0 {
		t.Fatal("empty interruption skipped speaker")
	}
}
func TestOriginAndValidation(t *testing.T) {
	a := testApp(t)
	r := httptest.NewRequest("POST", "/api/sessions", strings.NewReader(`{}`))
	r.Host = "127.0.0.1:8080"
	r.Header.Set("Origin", "https://untrusted.example")
	w := httptest.NewRecorder()
	a.routes().ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("accepted foreign origin")
	}
	for _, rounds := range []string{"0", "101", "1.5"} {
		w = call(t, a, "POST", "/api/sessions/missing/run", `{"rounds":`+rounds+`}`)
		if w.Code != 400 {
			t.Fatal("accepted invalid rounds")
		}
	}
}

func TestStopBeforeRequestStarts(t *testing.T) {
	a := testApp(t)
	s := &Session{ID: "waiting", Status: "running", Remaining: 6, Messages: []Message{}}
	a.state.Sessions = []*Session{s}
	if w := call(t, a, "POST", "/api/sessions/waiting/stop", ""); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if s.Status != "stopped" || s.Remaining != 0 || s.Next != 0 {
		t.Fatal("did not stop before dispatch")
	}
	a.run(context.Background(), s.ID, 0)
	if len(s.Messages) != 0 {
		t.Fatal("started a new request after stop")
	}
}

func TestSavedKeyNotSentToNewEndpoint(t *testing.T) {
	a := testApp(t)
	for _, base := range []string{"https://attacker.example/v1", "http://api.openai.com/v1", "https://api.openai.com:8443/v1", ""} {
		a.state.Configs[0] = Config{BaseURL: "https://api.openai.com/v1", Key: "original-key", Model: "m"}
		body, _ := json.Marshal(map[string]any{"configs": []map[string]string{{"baseUrl": base, "model": "m"}, {}}})
		w := call(t, a, "PUT", "/api/config", string(body))
		if w.Code != 200 {
			t.Fatalf("%q: %s", base, w.Body.String())
		}
		if a.state.Configs[0].Key != "" {
			t.Fatalf("saved key carried over to %q", base)
		}
	}
	// A freshly entered key for the new endpoint is still accepted.
	w := call(t, a, "PUT", "/api/config", `{"configs":[{"baseUrl":"https://other.example/v1","model":"m","key":"new-key"},{}]}`)
	if w.Code != 200 || a.state.Configs[0].Key != "new-key" {
		t.Fatal("new key not saved")
	}
}

func TestKeyRequiresHTTPSForPublicHosts(t *testing.T) {
	a := testApp(t)
	w := call(t, a, "PUT", "/api/config", `{"configs":[{"baseUrl":"http://api.example.com/v1","model":"m","key":"k"},{}]}`)
	if w.Code != 400 {
		t.Fatal("accepted key over public HTTP")
	}
	for _, base := range []string{"http://127.0.0.1:11434/v1", "http://localhost:8000/v1", "http://192.168.1.5/v1", "http://[::1]:9000/v1", "http://api.example.com/v1"} {
		key := "k"
		if base == "http://api.example.com/v1" {
			key = "" // keyless public HTTP is allowed
		}
		if err := valid(Config{BaseURL: base, Key: key, Model: "m"}); err != nil {
			t.Fatalf("%s rejected: %v", base, err)
		}
	}
	if err := valid(Config{BaseURL: "http://api.example.com/v1", Key: "k", Model: "m"}); err == nil {
		t.Fatal("run accepted key over public HTTP")
	}
}

func TestSecurityHeaders(t *testing.T) {
	a := testApp(t)
	w := call(t, a, "GET", "/api/state", "")
	h := w.Header()
	if h.Get("X-Frame-Options") != "DENY" || !strings.Contains(h.Get("Content-Security-Policy"), "frame-ancestors 'none'") || !strings.Contains(h.Get("Content-Security-Policy"), "img-src 'self' data:") {
		t.Fatalf("missing security headers: %v", h)
	}
}
