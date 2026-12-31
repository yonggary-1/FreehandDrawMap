[English](README.md) | 한국어

# FreehandDrawMap

FreehandDrawMap(펜 지도 제작기)은 펜이나 손가락으로 경계를 그으면 숲, 강, 동굴 같은 지형을 자동으로 채워 주는 TTRPG 지도 에디터입니다. 그림 실력이나 유료 에셋 없이, 선 몇 개로 큰 전투 지도를 빨리 만들려고 만들었습니다. 지형은 AI가 아니라 절차적 생성으로 만들며, 같은 선은 언제나 같은 지도가 됩니다.

화면은 한국어로만 되어 있습니다.

## 할 수 있는 것

- 영역, 길·강, 벽, 문을 그으면 지형과 나무, 그림자가 채워집니다.
- 지도 크기는 6×6칸부터 40×40칸까지입니다.
- 그림(JPG)으로 저장합니다.
- Foundry VTT 장면으로 보냅니다: 배경, 나무 타일, 벽, 문, 지형 리전.

## 실행 환경

- 서버: Docker나 Node.js 22를 돌릴 수 있는 기기. 시놀로지 Container Manager에 맞춰 만들었습니다.
- 브라우저: 최신 Safari, Chrome, Edge.
- Foundry VTT (선택): v13 또는 v14. API를 흉내 낸 환경에서만 시험했습니다.

## 설치

1. `drawmap-server-0.2.0.zip`을 풀어 `drawmap-server` 폴더를 `docker` 공유 폴더에 올립니다.
2. Container Manager에서 그 폴더로 프로젝트를 만들고, 들어 있는 `docker-compose.yml`을 사용합니다.
3. `http://나스주소:30100`을 열고 비밀번호를 정합니다.
4. Foundry에서는 `http://나스주소:30100/foundry/module.json`으로 모듈을 설치합니다.

업데이트할 때 `data` 폴더는 지우지 마세요. 지도와 비밀번호가 들어 있습니다.

> 서버의 포트를 공유기에서 외부로 열지 마세요. 암호화되지 않은 http로 통신합니다. 밖에서는 Tailscale 같은 VPN으로 접속하세요.

## 사용 방법

1. 팔레트에서 지형을 고르고 도구(영역, 길·강, 벽, 문, 지우개)를 고릅니다.
2. 펜, 손가락, 마우스로 긋습니다. 두 손가락으로 지도를 옮기고 확대하며, 두 손가락으로 톡 치면 되돌립니다.

## 소스

- `editor/core.js`: 지도 생성 알고리듬. 화면에 의존하지 않아 다른 환경으로 옮길 수 있습니다.
- `editor/app.js`, `index.html`: 펜 입력, 화면, 저장
- `server.mjs`: 서버 (`node server.mjs`). `foundry/`: Foundry 모듈. `server/`: Docker용 파일. NAS용 묶음에서는 `server.mjs`, `editor/`, `foundry/`가 `app` 폴더에 들어갑니다.
- 외부 라이브러리는 쓰지 않습니다.
- 버전별 차이: [CHANGELOG.ko.md](CHANGELOG.ko.md)

## 라이선스

아직 라이선스를 정하지 않았습니다. 정하기 전까지는 모든 권리를 보유합니다.
