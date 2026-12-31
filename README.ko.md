[English](README.md) | 한국어

# FreehandDrawMap

FreehandDrawMap(펜 지도 제작기)은 펜이나 손가락으로 경계를 그으면 숲, 강, 동굴 같은 지형을 자동으로 채워 주는 TTRPG 지도 에디터입니다. 그림 실력이나 유료 에셋 없이, 선 몇 개로 큰 전투 지도를 빨리 만들려고 만들었습니다. 지형은 AI가 아니라 절차적 생성으로 만들며, 같은 선은 언제나 같은 지도가 됩니다.

화면은 한국어로만 되어 있습니다.

## 할 수 있는 것

- 영역, 길·강, 벽, 문을 그으면 지형과 나무, 그림자가 채워집니다.
- 지도 크기는 6×6칸부터 200×200칸까지입니다. 만든 뒤에도 바꿀 수 있습니다.
- 그림(JPG)으로 저장합니다.
- Foundry VTT 장면으로 보냅니다: 배경, 나무 타일, 벽, 문, 지형 리전 (서버판).

## 두 가지 실행 방식

| | Windows 단독 실행판 | 서버판 |
|---|---|---|
| 파일 | `drawmap.exe` | `drawmap-server-0.3.1.zip` |
| 쓰는 곳 | 그 PC에서만 | NAS에서 실행하고 태블릿과 PC에서 접속 |
| 비밀번호 | 없음 | 처음 접속할 때 정함 |
| Foundry 연동 | 없음 | 있음 |

## 실행 환경

- 단독 실행판: Windows 10 / 11 64비트, Edge 또는 Chrome. 개발 과정에서는 실제 Windows가 아니라 Wine에서 시험했습니다.
- 서버판: 64비트 인텔/AMD NAS의 Docker (시놀로지 Container Manager 기준). ARM용 실행 파일은 없습니다.
- 브라우저: 최신 Safari, Chrome, Edge.
- Foundry VTT (선택): v13 또는 v14. API를 흉내 낸 환경에서만 시험했습니다.

## 설치

**Windows 단독 실행판**

1. `drawmap.exe`를 빈 폴더에 넣고 실행합니다. 지도는 옆에 생기는 `drawmap-data` 폴더에 저장됩니다.
2. 서명이 없는 프로그램이라 'Windows의 PC 보호' 창이 뜨면 '추가 정보 > 실행'을 누릅니다.
3. 창을 닫아도 계속 켜져 있습니다. 작업 표시줄 알림 영역의 아이콘을 오른쪽 클릭해 '종료'를 누르면 끝납니다.

**서버판 (시놀로지)**

1. `drawmap-server-0.3.1.zip`을 풀어 `drawmap-server` 폴더를 `docker` 공유 폴더에 올립니다.
2. Container Manager에서 그 폴더로 프로젝트를 만들고, 들어 있는 `docker-compose.yml`을 사용합니다.
3. `http://나스주소:30100`을 열고 비밀번호를 정합니다.
4. Foundry에서는 `http://나스주소:30100/foundry/module.json`으로 모듈을 설치합니다.

업데이트할 때 `data` 폴더는 지우지 마세요. 지도와 비밀번호가 들어 있습니다.

> 서버의 포트를 공유기에서 외부로 열지 마세요. 암호화되지 않은 http로 통신합니다. 밖에서는 Tailscale 같은 VPN으로 접속하세요.

## 사용 방법

1. 팔레트에서 지형을 고르고 도구(영역, 길·강, 벽, 문, 지우개)를 고릅니다.
2. 펜, 손가락, 마우스로 긋습니다. 두 손가락으로 지도를 옮기고 확대하며, 두 손가락으로 톡 치면 되돌립니다.

## 소스

- `web/editor/core.js`: 지도 생성 알고리듬. 화면에 의존하지 않아 다른 환경으로 옮길 수 있습니다.
- `web/editor/app.js`, `index.html`: 펜 입력, 화면, 저장
- `server.go`, `desktop.go`, `tray_windows.go`: 서버와 Windows 단독 실행판. `web/foundry/`: Foundry 모듈. `server/`: NAS용 묶음에 들어가는 파일
- `build.sh`: 리눅스에서 두 실행 파일을 만듭니다. Go 1.24, gcc, `x86_64-w64-mingw32-windres`가 필요합니다.
- 외부 라이브러리는 쓰지 않습니다.
- 버전별 차이: [CHANGELOG.ko.md](CHANGELOG.ko.md)

## 라이선스

아직 라이선스를 정하지 않았습니다. 정하기 전까지는 모든 권리를 보유합니다.
