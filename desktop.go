package main

/* exe 로 실행했을 때: 이 PC 에서만 열리는 서버를 켜고 창을 띄운다.
 * 다른 기기에서는 접속할 수 없고, 인터넷이나 Foundry 와도 통신하지 않는다. */

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

type desktop struct {
	key  string // 켤 때마다 새로 만드는 열쇠. 이 프로그램이 연 창만 들어올 수 있다
	home string // 의견·버그 리포트를 저장하는 폴더
	data string
	port int
}

type running struct {
	Key  string `json:"key"`
	Port int    `json:"port"`
}

func writable(dir string) bool {
	if os.MkdirAll(dir, 0o755) != nil {
		return false
	}
	f, err := os.CreateTemp(dir, "test")
	if err != nil {
		return false
	}
	f.Close()
	os.Remove(f.Name())
	return true
}

func (d *desktop) url() string { return fmt.Sprintf("http://127.0.0.1:%d/#k=%s", d.port, d.key) }

func (d *desktop) report() {
	text := fmt.Sprintf("펜 지도 제작기 버그 리포트\n\n[프로그램]\ndrawmap %s, %s\n포트 %d\n저장 폴더 %s\n\n[프로그램 기록]\n%s", version, system(), d.port, d.data, logs.String())
	file := filepath.Join(d.home, reportName("bug_report"))
	if err := writeFile(file, windowsText(text)); err != nil {
		alert("버그 리포트를 저장하지 못했습니다.\n" + err.Error())
		return
	}
	reveal(file)
}

func runDesktop() {
	log.SetOutput(io.MultiWriter(logs, io.Discard))
	exe, _ := os.Executable()
	home := filepath.Dir(exe)
	data := filepath.Join(home, "drawmap-data") // exe 옆에 저장. 폴더째 옮기면 지도도 따라간다
	if !writable(data) {
		c, err := os.UserConfigDir()
		if err != nil {
			alert("지도를 저장할 폴더를 만들 수 없습니다. exe를 바탕화면이나 문서 폴더로 옮겨 다시 실행하세요.")
			return
		}
		home = filepath.Join(c, "DrawMap")
		data = filepath.Join(home, "drawmap-data")
	}
	lock := filepath.Join(data, "running.json")
	var old running // 이미 켜져 있으면 그 창만 다시 연다
	if ok, _ := readJSON(lock, &old); ok && old.Port > 0 {
		c := http.Client{Timeout: 1500 * time.Millisecond}
		if r, err := c.Get(fmt.Sprintf("http://127.0.0.1:%d/api/info", old.Port)); err == nil {
			var i struct{ Desktop bool }
			json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&i)
			r.Body.Close()
			if i.Desktop {
				openWindow((&desktop{key: old.Key, port: old.Port}).url())
				return
			}
		}
	}
	s, err := newServer(data)
	if err != nil {
		alert("지도를 저장할 폴더를 만들 수 없습니다.\n" + err.Error())
		return
	}
	d := &desktop{key: random(24), home: home, data: data}
	s.desktop = d
	var ln net.Listener
	for d.port = 30100; d.port < 30120; d.port++ { // 이미 쓰는 번호면 다음 번호로
		if ln, err = net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", d.port)); err == nil {
			break
		}
	}
	if err != nil {
		alert("프로그램을 켤 수 없습니다.\n" + err.Error())
		return
	}
	go httpServer(s).Serve(ln)
	writeJSON(lock, running{Key: d.key, Port: d.port})
	log.Printf("펜 지도 제작기 %s, 저장 폴더 %s", version, data)
	openWindow(d.url())
	tray(d)
	os.Remove(lock)
}
