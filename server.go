package main

/* 펜 지도 서버: 에디터 화면, 지도 보관, Foundry 모듈 배포.
 * NAS(도커)와 Windows exe 가 같은 코드를 쓴다. exe(단독 실행판)에서는 Foundry 기능이 모두 꺼진다.
 *
 *   /                          에디터
 *   /api/info                  { setup, version, desktop }                     (공개)
 *   /api/login                 비밀번호 또는 PC 열쇠 → 토큰                     (공개)
 *   /api/maps, /api/maps/ID    목록, 원본 선 읽기·저장·삭제
 *   /api/maps/ID/scene[/이름]  Foundry용 묶음과 그림 조각
 *   /api/feedback              의견 저장
 *   /foundry/module.json       Foundry '모듈 설치' 창에 넣는 주소                (공개)
 */

import (
	"archive/zip"
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const version = "0.4.0"

//go:embed web
var web embed.FS

const day = int64(86400000)

func now() int64 { return time.Now().UnixMilli() }

type fail struct {
	code int
	msg  string
	rev  int
}

func (f fail) Error() string { return f.msg }

type authFile struct {
	Salt   string           `json:"salt"`
	Hash   string           `json:"hash"`
	Tokens map[string]int64 `json:"tokens"`
}

type meta struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Cols    int    `json:"cols"`
	Rows    int    `json:"rows"`
	Rev     int    `json:"rev"`
	Updated int64  `json:"updated"`
	Sent    int64  `json:"sent"`
	Thumb   string `json:"thumb,omitempty"`
}

type server struct {
	data    string
	desktop *desktop // exe 로 실행했을 때만
	mu      sync.Mutex
	maps    sync.Mutex
	fails   map[string]*attempt
}

type attempt struct {
	n     int
	until int64
}

func newServer(data string) (*server, error) {
	s := &server{data: data, fails: map[string]*attempt{}}
	return s, os.MkdirAll(filepath.Join(data, "maps"), 0o755)
}

func random(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func readJSON(file string, v any) (bool, error) {
	b, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, json.Unmarshal(b, v)
}

// 쓰다가 꺼져도 예전 파일이 남도록 옆에 쓰고 바꾼다
func writeFile(file string, b []byte) error {
	t := file + "." + hex.EncodeToString([]byte(random(3))) + ".tmp"
	if err := os.WriteFile(t, b, 0o644); err != nil {
		return err
	}
	if err := os.Rename(t, file); err != nil {
		os.Remove(t)
		return err
	}
	return nil
}
func writeJSON(file string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return writeFile(file, b)
}

func body(w http.ResponseWriter, r *http.Request, max int64) ([]byte, error) {
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, max))
	var big *http.MaxBytesError
	if errors.As(err, &big) {
		return nil, fail{code: 413, msg: "파일이 너무 큽니다."}
	}
	if err != nil {
		return nil, fail{code: 400, msg: "내용을 끝까지 받지 못했습니다."}
	}
	return b, nil
}
func parse(b []byte, v any) error {
	if json.Unmarshal(b, v) != nil {
		return fail{code: 400, msg: "내용을 읽을 수 없습니다."}
	}
	return nil
}

// ---------------------------------------------------------------- 비밀번호와 토큰
func (s *server) authPath() string { return filepath.Join(s.data, "auth.json") }
func (s *server) auth() (a authFile, err error) {
	_, err = readJSON(s.authPath(), &a)
	if a.Tokens == nil {
		a.Tokens = map[string]int64{}
	}
	return
}
func hashToken(t string) string { h := sha256.Sum256([]byte(t)); return hex.EncodeToString(h[:]) }

func (a *authFile) setPassword(pw string) error {
	if len([]rune(pw)) < 8 {
		return fail{code: 400, msg: "비밀번호는 8자 이상으로 정하세요."}
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	a.Salt = hex.EncodeToString(salt)
	k, err := scryptKey(pw, a.Salt, 16384, 8, 32)
	a.Hash = hex.EncodeToString(k)
	return err
}

func remote(r *http.Request) net.IP {
	h, _, _ := net.SplitHostPort(r.RemoteAddr)
	return net.ParseIP(h)
}

func (s *server) login(w http.ResponseWriter, r *http.Request) (any, error) {
	b, err := body(w, r, 4096)
	if err != nil {
		return nil, err
	}
	var in struct{ Password, Key string }
	if err := parse(b, &in); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ip := remote(r).String()
	t := s.fails[ip]
	if t == nil {
		if len(s.fails) > 10000 {
			s.fails = map[string]*attempt{}
		}
		t = &attempt{}
		s.fails[ip] = t
	}
	if now() < t.until {
		return nil, fail{code: 429, msg: "여러 번 틀렸습니다. 1분 뒤에 다시 시도하세요."}
	}
	a, err := s.auth()
	if err != nil {
		return nil, err
	}
	ok := false
	switch {
	case in.Key != "": // exe 가 연 창: 켤 때마다 바뀌는 열쇠
		ok = s.desktop != nil && remote(r).IsLoopback() && subtle.ConstantTimeCompare([]byte(in.Key), []byte(s.desktop.key)) == 1
	case s.desktop != nil:
		return nil, fail{code: 403, msg: "화면 오른쪽 아래 알림 영역의 아이콘을 눌러 여세요."}
	case a.Hash == "":
		if err := a.setPassword(in.Password); err != nil {
			return nil, err
		}
		ok = true
	default:
		k, err := scryptKey(in.Password, a.Salt, 16384, 8, 32)
		if err != nil {
			return nil, err
		}
		ok = subtle.ConstantTimeCompare([]byte(hex.EncodeToString(k)), []byte(a.Hash)) == 1
	}
	if !ok {
		if t.n++; t.n >= 8 {
			t.n, t.until = 0, now()+60000
		}
		return nil, fail{code: 403, msg: "비밀번호가 맞지 않습니다."}
	}
	delete(s.fails, ip)
	for k, at := range a.Tokens {
		if now()-at > 180*day {
			delete(a.Tokens, k)
		}
	}
	token := random(32)
	a.Tokens[hashToken(token)] = now()
	return map[string]string{"token": token}, writeJSON(s.authPath(), a)
}

func (s *server) guard(r *http.Request) error {
	t, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if ok {
		s.mu.Lock()
		a, err := s.auth()
		s.mu.Unlock()
		if err != nil {
			return err
		}
		if at := a.Tokens[hashToken(t)]; at > 0 && now()-at < 180*day {
			return nil
		}
	}
	return fail{code: 401, msg: "로그인이 필요합니다."}
}

// ---------------------------------------------------------------- 지도 보관
var okID = regexp.MustCompile(`^[A-Za-z0-9]{6,40}$`)
var okPiece = regexp.MustCompile(`^[a-z0-9]{6,40}-\d{1,3}-(ground|color|alpha)\.jpg$`)
var okThumb = regexp.MustCompile(`^data:image/jpeg;base64,[A-Za-z0-9+/=]+$`)

func (s *server) dir(id string) string { return filepath.Join(s.data, "maps", id) }

func checkDoc(raw []byte, id string) (m meta, err error) {
	var d struct {
		V          int
		UID, Name  string
		Cols, Rows int
		OX, OY     int
		Strokes    []json.RawMessage
	}
	if json.Unmarshal(raw, &d) != nil || d.V != 1 || d.UID != id || len([]rune(d.Name)) > 80 || d.Cols < 6 || d.Cols > 200 || d.Rows < 6 || d.Rows > 200 || d.Strokes == nil {
		return m, fail{code: 400, msg: "지도 형식이 잘못됐습니다."}
	}
	return meta{ID: id, Name: d.Name, Cols: d.Cols, Rows: d.Rows}, nil
}

func (s *server) list() (any, error) {
	out := []meta{}
	es, err := os.ReadDir(filepath.Join(s.data, "maps"))
	if err != nil {
		return nil, err
	}
	for _, e := range es {
		var m meta
		if ok, err := readJSON(filepath.Join(s.dir(e.Name()), "meta.json"), &m); okID.MatchString(e.Name()) && ok && err == nil {
			out = append(out, m)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Updated > out[j].Updated })
	return out, nil
}

func (s *server) saveMap(id string, b []byte) (any, error) {
	var in struct {
		Doc   json.RawMessage
		Rev   int
		Thumb string
		Force bool
	}
	if err := parse(b, &in); err != nil {
		return nil, err
	}
	m, err := checkDoc(in.Doc, id)
	if err != nil {
		return nil, err
	}
	var old meta
	if _, err := readJSON(filepath.Join(s.dir(id), "meta.json"), &old); err != nil {
		return nil, err
	}
	if !in.Force && in.Rev != old.Rev {
		return nil, fail{code: 409, msg: "다른 기기에서 이 지도를 바꿨습니다.", rev: old.Rev}
	}
	m.Rev, m.Updated, m.Sent, m.Thumb = old.Rev+1, now(), old.Sent, old.Thumb
	if len(in.Thumb) < 200000 && okThumb.MatchString(in.Thumb) {
		m.Thumb = in.Thumb
	}
	if err := os.MkdirAll(s.dir(id), 0o755); err != nil {
		return nil, err
	}
	if err := writeFile(filepath.Join(s.dir(id), "doc.json"), in.Doc); err != nil {
		return nil, err
	}
	return map[string]int{"rev": m.Rev}, writeJSON(filepath.Join(s.dir(id), "meta.json"), m)
}

func (s *server) loadMap(id string) (any, error) {
	var m meta
	d, err := os.ReadFile(filepath.Join(s.dir(id), "doc.json"))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, fail{code: 404, msg: "없는 지도입니다."}
	}
	if err == nil {
		_, err = readJSON(filepath.Join(s.dir(id), "meta.json"), &m)
	}
	return map[string]any{"doc": json.RawMessage(d), "rev": m.Rev}, err
}

func (s *server) removeMap(id string) (any, error) {
	trash := filepath.Join(s.data, "trash")
	if err := os.MkdirAll(trash, 0o755); err != nil {
		return nil, err
	}
	err := os.Rename(s.dir(id), filepath.Join(trash, fmt.Sprintf("%s-%d", id, now())))
	if errors.Is(err, fs.ErrNotExist) {
		err = nil
	}
	return struct{}{}, err
}

func (s *server) saveScene(id string, b []byte) (any, error) {
	var p struct {
		Format  string
		Version int
		UID     string
		Pieces  []struct{ Ground, Color, Alpha string }
	}
	if err := parse(b, &p); err != nil {
		return nil, err
	}
	if p.Format != "drawmap-scene" || p.Version != 2 || p.UID != id || len(p.Pieces) == 0 {
		return nil, fail{code: 400, msg: "Foundry용 묶음이 아닙니다."}
	}
	var m meta
	if ok, err := readJSON(filepath.Join(s.dir(id), "meta.json"), &m); err != nil {
		return nil, err
	} else if !ok {
		return nil, fail{code: 404, msg: "먼저 지도를 저장해야 합니다."}
	}
	dir, keep := filepath.Join(s.dir(id), "scene"), map[string]bool{}
	for _, q := range p.Pieces {
		for _, n := range []string{q.Ground, q.Color, q.Alpha} {
			if n == "" {
				continue
			}
			if _, err := os.Stat(filepath.Join(dir, n)); !okPiece.MatchString(n) || err != nil {
				return nil, fail{code: 400, msg: "그림 조각이 빠졌습니다. 다시 보내 주세요."}
			}
			keep[n] = true
		}
	}
	if err := writeFile(filepath.Join(s.dir(id), "scene.json"), b); err != nil {
		return nil, err
	}
	es, _ := os.ReadDir(dir)
	for _, e := range es { // 예전에 보낸 그림 정리
		if !keep[e.Name()] {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	m.Sent = now()
	return map[string]int64{"sent": m.Sent}, writeJSON(filepath.Join(s.dir(id), "meta.json"), m)
}

// ---------------------------------------------------------------- 의견
func (s *server) feedback(b []byte) (any, error) {
	var in struct {
		Text string
		Doc  json.RawMessage
	}
	if err := parse(b, &in); err != nil {
		return nil, err
	}
	dir := filepath.Join(s.data, "feedback")
	if s.desktop != nil {
		dir = s.desktop.home
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	var t bytes.Buffer
	fmt.Fprintf(&t, "%s\n[프로그램]\ndrawmap %s, %s\n\n[프로그램 기록]\n%s", in.Text, version, system(), logs.String())
	if len(in.Doc) > 0 && string(in.Doc) != "null" {
		fmt.Fprintf(&t, "\n[지도 원본]\n%s\n", in.Doc)
	}
	name := reportName("feedback")
	if err := writeFile(filepath.Join(dir, name), windowsText(t.String())); err != nil {
		return nil, err
	}
	if s.desktop != nil {
		reveal(filepath.Join(dir, name))
	}
	return map[string]any{"name": name, "opened": s.desktop != nil}, nil
}

func reportName(kind string) string {
	return fmt.Sprintf("drawmap_%s_%s_%s.txt", strings.ReplaceAll(version, ".", ""), kind, time.Now().Format("200601021504"))
}
func windowsText(s string) []byte { // 메모장에서 한글과 줄바꿈이 깨지지 않게
	return []byte("\ufeff" + strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\n", "\r\n"))
}

// ---------------------------------------------------------------- Foundry 모듈
var okHost = regexp.MustCompile(`^[\w.\-:\[\]]+$`)

func manifest(r *http.Request) ([]byte, error) {
	if !okHost.MatchString(r.Host) {
		return nil, fail{code: 400, msg: "주소가 잘못됐습니다."}
	}
	base := "http://" + r.Host
	if r.Header.Get("X-Forwarded-Proto") == "https" {
		base = "https://" + r.Host
	}
	b, _ := web.ReadFile("web/foundry/module.json")
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	m["version"], m["url"], m["manifest"], m["download"] = version, base, base+"/foundry/module.json", base+"/foundry/drawmap.zip"
	return json.MarshalIndent(m, "", "  ")
}
func moduleZip(r *http.Request) ([]byte, error) {
	m, err := manifest(r)
	if err != nil {
		return nil, err
	}
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for _, n := range []string{"module.json", "scripts/apply.mjs", "scripts/apply.css"} {
		c := m
		if n != "module.json" {
			if c, err = web.ReadFile("web/foundry/" + n); err != nil {
				return nil, err
			}
		}
		w, err := z.Create(n)
		if err != nil {
			return nil, err
		}
		w.Write(c)
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

// ---------------------------------------------------------------- 요청 처리
var mapPath = regexp.MustCompile(`^/api/maps/([^/]+)(/scene(?:/([^/]+))?)?$`)
var okFile = regexp.MustCompile(`^[\w-]+\.(html|js|css)$`)
var types = map[string]string{".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h, p := w.Header(), r.URL.Path
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Content-Type-Options", "nosniff")
	if s.desktop == nil && (strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/foundry/")) { // 쿠키가 아니라 토큰으로 확인하므로 다른 주소의 Foundry 에서 불러도 된다
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
		h.Set("Access-Control-Allow-Methods", "GET, PUT, POST, DELETE")
		h.Set("Access-Control-Allow-Private-Network", "true")
		if r.Method == http.MethodOptions {
			w.WriteHeader(204)
			return
		}
	} else {
		h.Set("X-Frame-Options", "DENY")
	}
	kind, out, err := s.route(w, r)
	if err != nil {
		f, known := err.(fail)
		if !known {
			log.Printf("%s %s: %v", r.Method, p, err)
			f = fail{code: 500, msg: "서버 오류입니다: " + err.Error()}
		}
		e := map[string]any{"error": f.msg}
		if f.code == 409 {
			e["rev"] = f.rev
		}
		h.Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(f.code)
		json.NewEncoder(w).Encode(e)
		return
	}
	if code, bare := out.(int); bare {
		w.WriteHeader(code)
		return
	}
	if b, raw := out.([]byte); raw {
		h.Set("Content-Type", kind)
		w.Write(b)
		return
	}
	h.Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(out)
}

func (s *server) route(w http.ResponseWriter, r *http.Request) (string, any, error) {
	const js = "application/json; charset=utf-8"
	p, how := r.URL.Path, r.Method
	if s.desktop != nil && (strings.HasPrefix(p, "/foundry/") || strings.HasSuffix(p, "/scene") || strings.Contains(p, "/scene/")) {
		return "", nil, fail{code: 404, msg: "없는 주소입니다."}
	}
	wrap := func(v any, err error) (string, any, error) { return js, v, err }
	switch {
	case p == "/api/info":
		s.mu.Lock()
		a, err := s.auth()
		s.mu.Unlock()
		return js, map[string]any{"version": version, "setup": a.Hash == "" && s.desktop == nil, "desktop": s.desktop != nil}, err
	case p == "/api/login" && how == "POST":
		return wrap(s.login(w, r))
	case p == "/foundry/module.json":
		b, err := manifest(r)
		return js, b, err
	case p == "/foundry/drawmap.zip":
		b, err := moduleZip(r)
		return "application/zip", b, err
	case strings.HasPrefix(p, "/api/"):
		if err := s.guard(r); err != nil {
			return "", nil, err
		}
		return s.api(w, r)
	}
	if how != "GET" && how != "HEAD" {
		return "", nil, fail{code: 405, msg: "지원하지 않는 요청입니다."}
	}
	name := strings.TrimPrefix(p, "/")
	if name == "" {
		name = "index.html"
	}
	if okFile.MatchString(name) {
		if b, err := web.ReadFile("web/editor/" + name); err == nil {
			h := sha256.Sum256(b) // 바뀌지 않은 파일은 다시 보내지 않는다
			w.Header().Set("ETag", `"`+hex.EncodeToString(h[:8])+`"`)
			if r.Header.Get("If-None-Match") == w.Header().Get("ETag") {
				return "", http.StatusNotModified, nil
			}
			return types[filepath.Ext(name)], b, nil
		}
	}
	return "", nil, fail{code: 404, msg: "없는 주소입니다."}
}

func (s *server) api(w http.ResponseWriter, r *http.Request) (string, any, error) {
	const js = "application/json; charset=utf-8"
	p, how := r.URL.Path, r.Method
	var b []byte
	var err error
	if how == "PUT" || how == "POST" {
		if b, err = body(w, r, 40<<20); err != nil {
			return "", nil, err
		}
	}
	if p == "/api/feedback" && how == "POST" {
		v, err := s.feedback(b)
		return js, v, err
	}
	s.maps.Lock() // 저장은 한 번에 하나씩
	defer s.maps.Unlock()
	if p == "/api/maps" && how == "GET" {
		v, err := s.list()
		return js, v, err
	}
	m := mapPath.FindStringSubmatch(p)
	if m == nil {
		return "", nil, fail{code: 404, msg: "없는 주소입니다."}
	}
	id, scene, piece := m[1], m[2] != "", m[3]
	if !okID.MatchString(id) || (piece != "" && !okPiece.MatchString(piece)) {
		return "", nil, fail{code: 400, msg: "지도 번호가 잘못됐습니다."}
	}
	var v any
	switch {
	case piece != "" && how == "PUT":
		if _, err := os.Stat(filepath.Join(s.dir(id), "meta.json")); err != nil {
			return "", nil, fail{code: 404, msg: "먼저 지도를 저장해야 합니다."}
		}
		dir := filepath.Join(s.dir(id), "scene")
		if err = os.MkdirAll(dir, 0o755); err == nil {
			err = writeFile(filepath.Join(dir, piece), b)
		}
		return js, struct{}{}, err
	case scene && how == "GET":
		file, kind := "scene.json", js
		if piece != "" {
			file, kind = filepath.Join("scene", piece), "image/jpeg"
		}
		b, err := os.ReadFile(filepath.Join(s.dir(id), file))
		if errors.Is(err, fs.ErrNotExist) {
			err = fail{code: 404, msg: "아직 Foundry로 보내지 않은 지도입니다."}
		}
		return kind, b, err
	case scene && how == "PUT":
		v, err = s.saveScene(id, b)
	case !scene && how == "PUT":
		v, err = s.saveMap(id, b)
	case !scene && how == "GET":
		v, err = s.loadMap(id)
	case !scene && how == "DELETE":
		v, err = s.removeMap(id)
	default:
		err = fail{code: 405, msg: "지원하지 않는 요청입니다."}
	}
	return js, v, err
}

// ---------------------------------------------------------------- 최근 기록 (의견·버그 리포트에 들어간다)
type ring struct {
	mu sync.Mutex
	b  []byte
}

func (r *ring) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.b = append(r.b, p...); len(r.b) > 64<<10 {
		r.b = append([]byte(nil), r.b[len(r.b)-48<<10:]...)
	}
	return len(p), nil
}
func (r *ring) String() string { r.mu.Lock(); defer r.mu.Unlock(); return string(r.b) }

var logs = &ring{}
