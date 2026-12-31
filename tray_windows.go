package main

/* Windows 화면 쪽: 알림 영역(트레이) 아이콘, 메뉴, 창 열기. Win32 를 직접 부른다. */

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	ntdll    = syscall.NewLazyDLL("ntdll.dll")

	pMessageBox      = user32.NewProc("MessageBoxW")
	pRegisterClass   = user32.NewProc("RegisterClassExW")
	pCreateWindow    = user32.NewProc("CreateWindowExW")
	pDefWindowProc   = user32.NewProc("DefWindowProcW")
	pGetMessage      = user32.NewProc("GetMessageW")
	pDispatchMessage = user32.NewProc("DispatchMessageW")
	pPostQuit        = user32.NewProc("PostQuitMessage")
	pLoadIcon        = user32.NewProc("LoadIconW")
	pCreateMenu      = user32.NewProc("CreatePopupMenu")
	pAppendMenu      = user32.NewProc("AppendMenuW")
	pTrackMenu       = user32.NewProc("TrackPopupMenu")
	pDestroyMenu     = user32.NewProc("DestroyMenu")
	pSetForeground   = user32.NewProc("SetForegroundWindow")
	pCursorPos       = user32.NewProc("GetCursorPos")
	pRegisterMessage = user32.NewProc("RegisterWindowMessageW")
	pPostMessage     = user32.NewProc("PostMessageW")
	pNotifyIcon      = shell32.NewProc("Shell_NotifyIconW")
	pShellExecute    = shell32.NewProc("ShellExecuteW")
	pGetModule       = kernel32.NewProc("GetModuleHandleW")
	pGetVersion      = ntdll.NewProc("RtlGetNtVersionNumbers")
)

func w(s string) *uint16   { p, _ := syscall.UTF16PtrFromString(s); return p }
func ptr(s string) uintptr { return uintptr(unsafe.Pointer(w(s))) }

func system() string {
	var a, b, c uint32
	pGetVersion.Call(uintptr(unsafe.Pointer(&a)), uintptr(unsafe.Pointer(&b)), uintptr(unsafe.Pointer(&c)))
	return fmt.Sprintf("Windows %d.%d.%d %s, CPU %d개", a, b, c&0xffff, runtime.GOARCH, runtime.NumCPU())
}
func alert(text string) { pMessageBox.Call(0, ptr(text), ptr("펜 지도 제작기"), 0x40) }
func shellOpen(target string) {
	pShellExecute.Call(0, ptr("open"), ptr(target), 0, 0, 1)
}
func reveal(file string) {
	c := exec.Command("explorer.exe")
	c.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer.exe /select,"` + file + `"`}
	c.Start()
}

// 엣지의 앱 창으로 열어 프로그램처럼 보이게 하고, 없으면 기본 브라우저로 연다
func openWindow(u string) {
	for _, base := range []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), os.Getenv("LocalAppData")} {
		if base == "" {
			continue
		}
		for _, p := range []string{`Microsoft\Edge\Application\msedge.exe`, `Google\Chrome\Application\chrome.exe`} {
			if f := filepath.Join(base, p); fileExists(f) && exec.Command(f, "--app="+u, "--window-size=1400,900").Start() == nil {
				return
			}
		}
	}
	shellOpen(u)
}
func fileExists(f string) bool { _, err := os.Stat(f); return err == nil }

type wndClass struct {
	size, style                        uint32
	proc                               uintptr
	clsExtra, wndExtra                 int32
	instance, icon, cursor, background uintptr
	menuName, className                *uint16
	iconSm                             uintptr
}
type point struct{ x, y int32 }
type message struct {
	hwnd    uintptr
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      point
	private uint32
}
type notifyIcon struct {
	size            uint32
	hwnd            uintptr
	id, flags, call uint32
	icon            uintptr
	tip             [128]uint16
	state, mask     uint32
	info            [256]uint16
	timeout         uint32
	infoTitle       [64]uint16
	infoFlags       uint32
	guid            [16]byte
	balloonIcon     uintptr
}

const (
	wmDestroy, wmCommand, wmClose, wmLButtonUp, wmRButtonUp, wmTray = 0x2, 0x111, 0x10, 0x202, 0x205, 0x8001
	idOpen, idFolder, idReport, idQuit                              = 1, 2, 3, 4
)

func tray(d *desktop) {
	runtime.LockOSThread()
	inst, _, _ := pGetModule.Call(0)
	icon, _, _ := pLoadIcon.Call(inst, 1)
	name := w("DrawMapTray")
	restarted, _, _ := pRegisterMessage.Call(ptr("TaskbarCreated"))
	var n notifyIcon
	n.size = uint32(unsafe.Sizeof(n))
	n.id, n.call, n.icon = 1, wmTray, icon
	copy(n.tip[:], syscall.StringToUTF16("펜 지도 제작기"))
	add := func(balloon bool) {
		n.flags = 1 | 2 | 4 // 메시지, 아이콘, 도움말
		if balloon {
			n.flags |= 16
			copy(n.infoTitle[:], syscall.StringToUTF16("펜 지도 제작기가 켜졌습니다"))
			copy(n.info[:], syscall.StringToUTF16("창을 닫아도 여기 남아 있습니다. 끝내려면 이 아이콘을 오른쪽 클릭해 '종료'를 누르세요."))
		}
		pNotifyIcon.Call(0, uintptr(unsafe.Pointer(&n)))
	}
	menu := func(hwnd uintptr) {
		m, _, _ := pCreateMenu.Call()
		item := func(id uintptr, text string) { pAppendMenu.Call(m, 0, id, ptr(text)) }
		item(idOpen, "지도 그리기 열기")
		item(idFolder, "저장 폴더 열기")
		item(idReport, "버그 리포트 저장")
		pAppendMenu.Call(m, 0x800, 0, 0)
		item(idQuit, "종료")
		var p point
		pCursorPos.Call(uintptr(unsafe.Pointer(&p)))
		pSetForeground.Call(hwnd)
		pTrackMenu.Call(m, 0x20, uintptr(p.x), uintptr(p.y), 0, hwnd, 0)
		pPostMessage.Call(hwnd, 0, 0, 0)
		pDestroyMenu.Call(m)
	}
	proc := syscall.NewCallback(func(hwnd, msg, wp, lp uintptr) uintptr {
		switch {
		case msg == restarted && restarted != 0: // 탐색기가 다시 켜지면 아이콘도 다시
			add(false)
		case msg == wmTray && lp&0xffff == wmLButtonUp:
			go openWindow(d.url())
		case msg == wmTray && lp&0xffff == wmRButtonUp:
			menu(hwnd)
		case msg == wmCommand:
			switch wp & 0xffff {
			case idOpen:
				go openWindow(d.url())
			case idFolder:
				go shellOpen(d.data)
			case idReport:
				go d.report()
			case idQuit:
				pNotifyIcon.Call(2, uintptr(unsafe.Pointer(&n)))
				pPostQuit.Call(0)
			}
		case msg == wmDestroy || msg == wmClose:
			pNotifyIcon.Call(2, uintptr(unsafe.Pointer(&n)))
			pPostQuit.Call(0)
		default:
			r, _, _ := pDefWindowProc.Call(hwnd, msg, wp, lp)
			return r
		}
		return 0
	})
	c := wndClass{proc: proc, instance: inst, icon: icon, className: name}
	c.size = uint32(unsafe.Sizeof(c))
	pRegisterClass.Call(uintptr(unsafe.Pointer(&c)))
	n.hwnd, _, _ = pCreateWindow.Call(0, uintptr(unsafe.Pointer(name)), ptr("펜 지도 제작기"), 0, 0, 0, 0, 0, 0, 0, inst, 0)
	add(true)
	var m message
	for {
		r, _, _ := pGetMessage.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(r) <= 0 {
			return
		}
		pDispatchMessage.Call(uintptr(unsafe.Pointer(&m)))
	}
}
