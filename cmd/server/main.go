package main

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

type Config struct {
	BaseURL string `json:"baseUrl"`
	Key     string `json:"key,omitempty"`
	HasKey  bool   `json:"hasKey"`
	Model   string `json:"model"`
	Prompt  string `json:"prompt"`
}
type Message struct {
	Speaker int    `json:"speaker"`
	Text    string `json:"text"`
	Status  string `json:"status"`
}
type Session struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	Created   string    `json:"created"`
	Configs   [2]Config `json:"configs"`
	Opening   string    `json:"opening"`
	Messages  []Message `json:"messages"`
	Status    string    `json:"status"`
	Error     string    `json:"error"`
	Next      int       `json:"next"`
	Remaining int       `json:"remaining"`
}
type State struct {
	Configs  [2]Config  `json:"configs"`
	Sessions []*Session `json:"sessions"`
}
type App struct {
	mu       sync.Mutex
	db       *sql.DB
	state    State
	cancels  map[string]context.CancelFunc
	versions map[string]int
	client   *http.Client
}

func openApp(path string) (*App, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err = db.Exec(`CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY, body TEXT NOT NULL)`); err != nil {
		db.Close()
		return nil, err
	}
	if err = os.Chmod(path, 0600); err != nil {
		db.Close()
		return nil, err
	}
	a := &App{db: db, cancels: map[string]context.CancelFunc{}, versions: map[string]int{}, client: &http.Client{Timeout: 10 * time.Minute}}
	a.state = State{Configs: [2]Config{{BaseURL: "https://api.openai.com/v1", Prompt: "你是一位好奇、善于提出问题的对话者。请用中文交流。"}, {BaseURL: "https://api.openai.com/v1", Prompt: "你是一位严谨、善于分析和回应的对话者。请用中文交流。"}}, Sessions: []*Session{}}
	var body string
	err = db.QueryRow(`SELECT body FROM app_state WHERE id=1`).Scan(&body)
	if err == nil {
		err = json.Unmarshal([]byte(body), &a.state)
	} else if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	if err != nil {
		db.Close()
		return nil, err
	}
	for _, s := range a.state.Sessions {
		if s.Status == "running" || s.Status == "stopping" {
			a.interrupt(s)
			s.Status = "stopped"
			s.Error = "服务已重启，上次生成已中断。"
		}
	}
	if err = a.save(); err != nil {
		db.Close()
		return nil, err
	}
	return a, nil
}
func (a *App) save() error {
	b, e := json.Marshal(a.state)
	if e != nil {
		return e
	}
	_, e = a.db.Exec(`INSERT INTO app_state(id,body) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`, string(b))
	return e
}
func (a *App) persist() {
	if err := a.save(); err != nil {
		log.Printf("save: %v", err)
	}
}
func publicConfig(c Config) Config { c.HasKey = c.Key != ""; c.Key = ""; return c }
func (a *App) public() State {
	out := State{Sessions: []*Session{}}
	for i, c := range a.state.Configs {
		out.Configs[i] = publicConfig(c)
	}
	for _, s := range a.state.Sessions {
		v := *s
		v.Messages = append([]Message{}, s.Messages...)
		for i, c := range v.Configs {
			v.Configs[i] = publicConfig(c)
		}
		out.Sessions = append(out.Sessions, &v)
	}
	return out
}
func (a *App) find(id string) *Session {
	for _, s := range a.state.Sessions {
		if s.ID == id {
			return s
		}
	}
	return nil
}
func respond(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, s string) {
	respond(w, status, map[string]string{"error": s})
}
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		fail(w, 400, "请求格式不正确")
		return false
	}
	return true
}
func valid(c Config) error {
	u, e := url.Parse(c.BaseURL)
	if e != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("Base URL 必须是有效的 HTTP(S) 地址，且不含查询参数或认证信息")
	}
	if err := keyTransportOK(c); err != nil {
		return err
	}
	if strings.TrimSpace(c.Model) == "" {
		return errors.New("请填写双方的模型名称")
	}
	return nil
}

// endpointOrigin returns the lower-cased scheme://host[:port] of a Base URL,
// or "" when it cannot be parsed.
func endpointOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	return strings.ToLower(u.Scheme + "://" + u.Host)
}

// localHost reports whether a host is loopback or on a private network, where
// plain HTTP is acceptable for local model servers.
func localHost(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast())
}

// keyTransportOK refuses to send an API key over plain HTTP to a public host.
func keyTransportOK(c Config) error {
	if c.Key == "" {
		return nil
	}
	u, err := url.Parse(strings.TrimSpace(c.BaseURL))
	if err != nil || u.Scheme != "http" || localHost(u.Hostname()) {
		return nil
	}
	return errors.New("API Key 只能通过 HTTPS 发送；HTTP 仅限本机或局域网地址")
}
func (a *App) interrupt(s *Session) {
	if n := len(s.Messages); n > 0 && s.Messages[n-1].Status == "streaming" {
		m := &s.Messages[n-1]
		if m.Text == "" {
			s.Messages = s.Messages[:n-1]
		} else {
			m.Status = "interrupted"
			s.Next = 1 - m.Speaker
		}
	}
	s.Remaining = 0
}
func (a *App) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		defer a.mu.Unlock()
		respond(w, 200, a.public())
	})
	mux.HandleFunc("PUT /api/config", func(w http.ResponseWriter, r *http.Request) {
		var v struct {
			Configs [2]Config `json:"configs"`
		}
		if !decode(w, r, &v) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		for i := range v.Configs {
			// Keep the saved key only for the same scheme and host, so a blank
			// key field never forwards an old credential to a new endpoint.
			old := a.state.Configs[i]
			if v.Configs[i].Key == "" && old.Key != "" {
				if o := endpointOrigin(v.Configs[i].BaseURL); o != "" && o == endpointOrigin(old.BaseURL) {
					v.Configs[i].Key = old.Key
				}
			}
			v.Configs[i].HasKey = false
			if err := keyTransportOK(v.Configs[i]); err != nil {
				fail(w, 400, err.Error())
				return
			}
		}
		old := a.state.Configs
		a.state.Configs = v.Configs
		if err := a.save(); err != nil {
			a.state.Configs = old
			fail(w, 500, "配置保存失败")
			return
		}
		respond(w, 200, a.public())
	})
	mux.HandleFunc("POST /api/sessions", func(w http.ResponseWriter, r *http.Request) {
		var v struct {
			Opening string `json:"opening"`
		}
		if !decode(w, r, &v) {
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		s := &Session{ID: fmt.Sprint(time.Now().UnixNano()), Created: time.Now().Format(time.RFC3339), Title: "自由对话", Opening: strings.TrimSpace(v.Opening), Configs: a.state.Configs, Messages: []Message{}, Status: "idle"}
		if s.Opening != "" {
			t := []rune(s.Opening)
			if len(t) > 28 {
				t = t[:28]
			}
			s.Title = string(t)
		}
		a.state.Sessions = append([]*Session{s}, a.state.Sessions...)
		if err := a.save(); err != nil {
			a.state.Sessions = a.state.Sessions[1:]
			fail(w, 500, "创建会话失败")
			return
		}
		respond(w, 201, map[string]string{"id": s.ID})
	})
	mux.HandleFunc("PATCH /api/sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
		var v struct {
			Title string `json:"title"`
		}
		if !decode(w, r, &v) {
			return
		}
		v.Title = strings.TrimSpace(v.Title)
		if v.Title == "" || utf8.RuneCountInString(v.Title) > 100 {
			fail(w, 400, "标题须为 1–100 个字符")
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		s := a.find(r.PathValue("id"))
		if s == nil {
			fail(w, 404, "会话不存在")
			return
		}
		old := s.Title
		s.Title = v.Title
		if err := a.save(); err != nil {
			s.Title = old
			fail(w, 500, "标题保存失败")
			return
		}
		respond(w, 200, map[string]string{"id": s.ID, "title": s.Title})
	})
	mux.HandleFunc("POST /api/sessions/{id}/run", func(w http.ResponseWriter, r *http.Request) {
		var v struct {
			Rounds int `json:"rounds"`
		}
		if !decode(w, r, &v) {
			return
		}
		if v.Rounds < 1 || v.Rounds > 100 {
			fail(w, 400, "轮数必须在 1 至 100 之间")
			return
		}
		a.mu.Lock()
		defer a.mu.Unlock()
		s := a.find(r.PathValue("id"))
		if s == nil {
			fail(w, 404, "会话不存在")
			return
		}
		if s.Status == "running" || s.Status == "stopping" {
			fail(w, 409, "会话正在运行")
			return
		}
		for _, c := range s.Configs {
			if err := valid(c); err != nil {
				fail(w, 400, err.Error())
				return
			}
		}
		ctx, cancel := context.WithCancel(context.Background())
		a.cancels[s.ID] = cancel
		a.versions[s.ID]++
		version := a.versions[s.ID]
		s.Status = "running"
		s.Error = ""
		s.Remaining = v.Rounds * 2
		if err := a.save(); err != nil {
			cancel()
			delete(a.cancels, s.ID)
			s.Status = "error"
			s.Remaining = 0
			fail(w, 500, "无法保存运行状态")
			return
		}
		go a.run(ctx, s.ID, version)
		respond(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /api/sessions/{id}/stop", func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		defer a.mu.Unlock()
		s := a.find(r.PathValue("id"))
		if s == nil {
			fail(w, 404, "会话不存在")
			return
		}
		if s.Status == "running" {
			remaining := s.Remaining
			s.Status = "stopping"
			// If no request is active, stop before starting another one.
			if n := len(s.Messages); n == 0 || s.Messages[n-1].Status != "streaming" {
				s.Status = "stopped"
				s.Remaining = 0
			}
			if err := a.save(); err != nil {
				s.Status = "running"
				s.Remaining = remaining
				fail(w, 500, "无法保存停止状态")
				return
			}
		}
		respond(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("GET /api/events", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Accel-Buffering", "no")
		f, ok := w.(http.Flusher)
		if !ok {
			return
		}
		ticker := time.NewTicker(120 * time.Millisecond)
		defer ticker.Stop()
		var last string
		for {
			a.mu.Lock()
			b, _ := json.Marshal(a.public())
			a.mu.Unlock()
			if string(b) != last {
				if _, err := fmt.Fprintf(w, "data: %s\n\n", b); err != nil {
					return
				}
				f.Flush()
				last = string(b)
			}
			select {
			case <-r.Context().Done():
				return
			case <-ticker.C:
			}
		}
	})
	mux.Handle("/", http.FileServer(http.Dir("web/dist")))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "127.0.0.1:8080" && r.Host != "localhost:8080" {
			fail(w, 403, "不允许的 Host")
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && origin != "http://127.0.0.1:8080" && origin != "http://localhost:8080" && origin != "http://127.0.0.1:5173" && origin != "http://localhost:5173" {
			fail(w, 403, "不允许的来源")
			return
		}
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		mux.ServeHTTP(w, r)
	})
}

// The UI only needs its own bundle; inline styles cover KaTeX and Radix.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

type ChatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

func contextMessages(s *Session, speaker int) []ChatMessage {
	ms := []ChatMessage{{Role: "system", Content: s.Configs[speaker].Prompt}}
	if s.Opening != "" {
		ms = append(ms, ChatMessage{Role: "user", Content: s.Opening})
	}
	for _, m := range s.Messages {
		if m.Text == "" {
			continue
		}
		role := "user"
		if m.Speaker == speaker {
			role = "assistant"
		}
		ms = append(ms, ChatMessage{Role: role, Content: m.Text})
	}
	if len(ms) == 1 {
		ms = append(ms, ChatMessage{Role: "user", Content: "请根据你的角色设定主动开始对话。"})
	}
	return ms
}
func (a *App) run(ctx context.Context, id string, version int) {
	defer func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.versions[id] == version {
			if c := a.cancels[id]; c != nil {
				c()
			}
			delete(a.cancels, id)
		}
	}()
	for {
		a.mu.Lock()
		s := a.find(id)
		if a.versions[id] != version || s.Status != "running" {
			a.mu.Unlock()
			return
		}
		speaker := s.Next
		config := s.Configs[speaker]
		messages := contextMessages(s, speaker)
		s.Messages = append(s.Messages, Message{Speaker: speaker, Status: "streaming"})
		index := len(s.Messages) - 1
		a.persist()
		a.mu.Unlock()
		err := a.complete(ctx, config, messages, func(chunk string) error {
			a.mu.Lock()
			defer a.mu.Unlock()
			if a.versions[id] != version {
				return context.Canceled
			}
			s.Messages[index].Text += chunk
			return a.save()
		})
		a.mu.Lock()
		if a.versions[id] != version {
			a.mu.Unlock()
			return
		}
		if err != nil {
			a.interrupt(s)
			s.Status = "error"
			s.Error = err.Error()
			a.persist()
			a.mu.Unlock()
			return
		}
		if s.Messages[index].Text == "" {
			s.Messages = s.Messages[:index]
			s.Status = "error"
			s.Error = "模型未返回可显示的文本。"
			s.Remaining = 0
			a.persist()
			a.mu.Unlock()
			return
		}
		s.Messages[index].Status = "complete"
		s.Next = 1 - speaker
		s.Remaining--
		if s.Status == "stopping" {
			s.Status = "stopped"
			s.Remaining = 0
		} else if s.Remaining == 0 {
			s.Status = "completed"
		}
		a.persist()
		done := s.Status != "running"
		a.mu.Unlock()
		if done {
			return
		}
	}
}
func (a *App) complete(ctx context.Context, c Config, ms []ChatMessage, emit func(string) error) error {
	body, _ := json.Marshal(map[string]any{"model": c.Model, "messages": ms, "stream": true})
	endpoint := strings.TrimRight(c.BaseURL, "/") + "/chat/completions"
	req, err := http.NewRequestWithContext(ctx, "POST", endpoint, strings.NewReader(string(body)))
	if err != nil {
		return errors.New("模型请求地址无效")
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	if c.Key != "" {
		req.Header.Set("Authorization", "Bearer "+c.Key)
	}
	res, err := a.client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("无法连接模型服务，或请求超时，请检查地址与网络")
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return fmt.Errorf("模型服务返回 HTTP %d，请检查地址、Key、模型名及服务额度", res.StatusCode)
	}
	scanner := bufio.NewScanner(res.Body)
	scanner.Buffer(make([]byte, 4096), 4<<20)
	data := []string{}
	finished := false
	dispatch := func() error {
		if len(data) == 0 {
			return nil
		}
		raw := strings.Join(data, "\n")
		data = nil
		if raw == "[DONE]" {
			finished = true
			return nil
		}
		var event struct {
			Error   json.RawMessage `json:"error"`
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
				Finish *string `json:"finish_reason"`
			} `json:"choices"`
		}
		if err := json.Unmarshal([]byte(raw), &event); err != nil {
			return errors.New("模型返回了无效的流式数据")
		}
		if len(event.Error) > 0 && string(event.Error) != "null" {
			return errors.New("模型服务在生成过程中返回错误")
		}
		if len(event.Choices) > 0 {
			v := event.Choices[0]
			if v.Delta.Content != "" {
				if err := emit(v.Delta.Content); err != nil {
					return err
				}
			}
			if v.Finish != nil {
				finished = true
			}
		}
		return nil
	}
	for scanner.Scan() {
		line := scanner.Text()
		if line == "" {
			if err := dispatch(); err != nil {
				return err
			}
			if finished {
				return nil
			}
		} else if strings.HasPrefix(line, "data:") {
			data = append(data, strings.TrimPrefix(strings.TrimPrefix(line, "data:"), " "))
		}
	}
	if err := scanner.Err(); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("模型连接中断，请重试")
	}
	if err := dispatch(); err != nil {
		return err
	}
	if !finished {
		return io.ErrUnexpectedEOF
	}
	return nil
}
func main() {
	path := os.Getenv("DIALOGUE_DB")
	if path == "" {
		path = "data/dialogue.db"
	}
	a, err := openApp(path)
	if err != nil {
		log.Fatal(err)
	}
	defer a.db.Close()
	log.Print("AI Dialogue: http://127.0.0.1:8080")
	log.Fatal((&http.Server{Addr: "127.0.0.1:8080", Handler: a.routes(), ReadHeaderTimeout: 10 * time.Second}).ListenAndServe())
}
