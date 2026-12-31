package main

import (
	"io"
	"log"
	"net/http"
	"os"
	"time"
	_ "time/tzdata" // 도커에서도 한국 시간으로 기록
)

func httpServer(h http.Handler) *http.Server {
	return &http.Server{Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 5 * time.Minute, WriteTimeout: 5 * time.Minute, IdleTimeout: 2 * time.Minute, ErrorLog: log.New(io.Discard, "", 0)}
}

func main() {
	if data := os.Getenv("DATA"); data != "" { // 서버(도커)로 실행
		log.SetOutput(io.MultiWriter(os.Stderr, logs))
		s, err := newServer(data)
		if err != nil {
			log.Fatal(err)
		}
		port := os.Getenv("PORT")
		if port == "" {
			port = "30100"
		}
		h := httpServer(s)
		h.Addr = ":" + port
		log.Printf("펜 지도 서버 %s - 포트 %s, 저장 폴더 %s", version, port, data)
		log.Fatal(h.ListenAndServe())
	}
	runDesktop()
}
