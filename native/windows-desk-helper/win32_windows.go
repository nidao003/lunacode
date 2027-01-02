//go:build windows

package main

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")
	dwmapi   = syscall.NewLazyDLL("dwmapi.dll")

	procSetProcessDpiAwarenessContext = user32.NewProc("SetProcessDpiAwarenessContext")
	procSetProcessDPIAware            = user32.NewProc("SetProcessDPIAware")
	procGetSystemMetrics              = user32.NewProc("GetSystemMetrics")
	procEnumDisplayMonitors           = user32.NewProc("EnumDisplayMonitors")
	procGetMonitorInfoW               = user32.NewProc("GetMonitorInfoW")
	procEnumWindows                   = user32.NewProc("EnumWindows")
	procIsWindowVisible               = user32.NewProc("IsWindowVisible")
	procIsIconic                      = user32.NewProc("IsIconic")
	procGetWindowTextLengthW          = user32.NewProc("GetWindowTextLengthW")
	procGetWindowTextW                = user32.NewProc("GetWindowTextW")
	procGetWindowRect                 = user32.NewProc("GetWindowRect")
	procGetWindowLongPtrW             = user32.NewProc("GetWindowLongPtrW")
	procGetWindowThreadProcessId      = user32.NewProc("GetWindowThreadProcessId")
	procGetForegroundWindow           = user32.NewProc("GetForegroundWindow")
	procShowWindow                    = user32.NewProc("ShowWindow")
	procSetForegroundWindow           = user32.NewProc("SetForegroundWindow")
	procBringWindowToTop              = user32.NewProc("BringWindowToTop")
	procAttachThreadInput             = user32.NewProc("AttachThreadInput")
	procSendInput                     = user32.NewProc("SendInput")
	procOpenClipboard                 = user32.NewProc("OpenClipboard")
	procCloseClipboard                = user32.NewProc("CloseClipboard")
	procEmptyClipboard                = user32.NewProc("EmptyClipboard")
	procSetClipboardData              = user32.NewProc("SetClipboardData")

	procGetCurrentThreadId          = kernel32.NewProc("GetCurrentThreadId")
	procOpenProcess                 = kernel32.NewProc("OpenProcess")
	procCloseHandle                 = kernel32.NewProc("CloseHandle")
	procQueryFullProcessImageNameW  = kernel32.NewProc("QueryFullProcessImageNameW")
	procGlobalAlloc                 = kernel32.NewProc("GlobalAlloc")
	procGlobalLock                  = kernel32.NewProc("GlobalLock")
	procGlobalUnlock                = kernel32.NewProc("GlobalUnlock")
	procGlobalFree                  = kernel32.NewProc("GlobalFree")
	procRtlMoveMemory               = kernel32.NewProc("RtlMoveMemory")

	procDwmGetWindowAttribute = dwmapi.NewProc("DwmGetWindowAttribute")
)

const (
	smXVirtualScreen  = 76
	smYVirtualScreen  = 77
	smCXVirtualScreen = 78
	smCYVirtualScreen = 79

	gwlExStyle        = ^uintptr(19) // -20 (GWL_EXSTYLE)
	wsExToolWindow    = 0x00000080
	dwmwaCloaked      = 14
	swRestore         = 9
	processQueryLimit = 0x1000
	monitorPrimary    = 0x00000001

	inputMouse    uint32 = 0
	inputKeyboard uint32 = 1

	mouseEventfMove        uint32 = 0x0001
	mouseEventfLeftDown    uint32 = 0x0002
	mouseEventfLeftUp      uint32 = 0x0004
	mouseEventfRightDown   uint32 = 0x0008
	mouseEventfRightUp     uint32 = 0x0010
	mouseEventfMiddleDown  uint32 = 0x0020
	mouseEventfMiddleUp    uint32 = 0x0040
	mouseEventfWheel       uint32 = 0x0800
	mouseEventfHWheel      uint32 = 0x1000
	mouseEventfVirtualDesk uint32 = 0x4000
	mouseEventfAbsolute    uint32 = 0x8000

	keyEventfExtendedKey uint32 = 0x0001
	keyEventfKeyUp       uint32 = 0x0002
	keyEventfUnicode     uint32 = 0x0004

	cfUnicodeText uint32 = 13
	gmemMoveable  uint32 = 0x0002
)

type rect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

type monitorInfoExW struct {
	CbSize    uint32
	RcMonitor rect
	RcWork    rect
	DwFlags   uint32
	SzDevice  [32]uint16
}

// 64-bit Windows INPUT layout: 4-byte Type + 4-byte padding + 32-byte union = 40 bytes.
type mouseInputStruct struct {
	Type        uint32
	_           uint32
	Dx          int32
	Dy          int32
	MouseData   uint32
	DwFlags     uint32
	Time        uint32
	_           uint32
	DwExtraInfo uintptr
}

type keybdInputStruct struct {
	Type        uint32
	_           uint32
	WVk         uint16
	WScan       uint16
	DwFlags     uint32
	Time        uint32
	_           uint32
	DwExtraInfo uintptr
	_           [8]byte
}

// Compile-time guard: Win64 INPUT union must be exactly 40 bytes for SendInput.
var (
	_ [40]byte = [unsafe.Sizeof(mouseInputStruct{})]byte{}
	_ [40]byte = [unsafe.Sizeof(keybdInputStruct{})]byte{}
)

type win32Backend struct{}

func newPlatformBackend() HelperBackend {
	// Per-Monitor DPI Aware V2 (-4) ensures virtual desktop coordinates match physical pixels.
	if procSetProcessDpiAwarenessContext.Find() == nil {
		const dpiAwarenessPerMonitorAwareV2 = ^uintptr(3)
		procSetProcessDpiAwarenessContext.Call(dpiAwarenessPerMonitorAwareV2)
	} else if procSetProcessDPIAware.Find() == nil {
		procSetProcessDPIAware.Call()
	}
	return &win32Backend{}
}

func (b *win32Backend) ListDisplays() ([]DisplayItem, error) {
	var displays []DisplayItem
	idx := 0
	cb := syscall.NewCallback(func(hMonitor uintptr, _ uintptr, _ *rect, _ uintptr) uintptr {
		idx++
		var info monitorInfoExW
		info.CbSize = uint32(unsafe.Sizeof(info))
		r, _, _ := procGetMonitorInfoW.Call(hMonitor, uintptr(unsafe.Pointer(&info)))
		if r == 0 {
			return 1
		}
		isPrimary := (info.DwFlags & monitorPrimary) != 0
		name := fmt.Sprintf("显示器 %d", idx)
		if isPrimary {
			name = "主显示器"
		}
		w := int(info.RcMonitor.Right - info.RcMonitor.Left)
		h := int(info.RcMonitor.Bottom - info.RcMonitor.Top)
		displays = append(displays, DisplayItem{
			ID:        strconv.FormatUint(uint64(hMonitor), 10),
			Name:      name,
			X:         int(info.RcMonitor.Left),
			Y:         int(info.RcMonitor.Top),
			Width:     w,
			Height:    h,
			Scale:     1.0,
			IsPrimary: isPrimary,
		})
		return 1
	})
	procEnumDisplayMonitors.Call(0, 0, cb, 0)
	return displays, nil
}

func queryExeName(pid uint32) string {
	h, _, _ := procOpenProcess.Call(processQueryLimit, 0, uintptr(pid))
	if h == 0 {
		return ""
	}
	defer procCloseHandle.Call(h)
	buf := make([]uint16, 512)
	size := uint32(len(buf))
	r, _, _ := procQueryFullProcessImageNameW.Call(h, 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if r == 0 || size == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:size])
}

func isWindowCloaked(hwnd uintptr) bool {
	if procDwmGetWindowAttribute.Find() != nil {
		return false
	}
	var cloaked uint32
	hr, _, _ := procDwmGetWindowAttribute.Call(hwnd, dwmwaCloaked, uintptr(unsafe.Pointer(&cloaked)), unsafe.Sizeof(cloaked))
	return hr == 0 && cloaked != 0
}

func (b *win32Backend) ListWindows() ([]WindowItem, error) {
	var items []WindowItem
	cb := syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		if isWindowCloaked(hwnd) {
			return 1
		}
		exStyle, _, _ := procGetWindowLongPtrW.Call(hwnd, gwlExStyle)
		if (exStyle & wsExToolWindow) != 0 {
			return 1
		}
		titleLen, _, _ := procGetWindowTextLengthW.Call(hwnd)
		if titleLen == 0 {
			return 1
		}
		titleBuf := make([]uint16, titleLen+1)
		procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&titleBuf[0])), titleLen+1)
		title := strings.TrimSpace(syscall.UTF16ToString(titleBuf))
		if title == "" {
			return 1
		}

		iconic, _, _ := procIsIconic.Call(hwnd)
		isMinimized := iconic != 0

		var rc rect
		procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rc)))
		w := int(rc.Right - rc.Left)
		h := int(rc.Bottom - rc.Top)
		if !isMinimized && (w < 120 || h < 80) {
			return 1
		}

		var pid uint32
		procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
		exePath := queryExeName(pid)
		if strings.Contains(strings.ToLower(exePath), "luna-desk-win-helper") {
			return 1
		}

		appID, appName := ClassifyWindowsApp(exePath, title)
		state, confidence, reason := DetectWindowTaskState(title)
		items = append(items, WindowItem{
			WindowID:    strconv.FormatUint(uint64(hwnd), 10),
			AppID:       appID,
			AppName:     appName,
			ExeName:     exePath,
			Title:       title,
			IsAgent:     appID != "generic",
			IsMinimized: isMinimized,
			X:           int(rc.Left),
			Y:           int(rc.Top),
			Width:       w,
			Height:      h,
			State:       state,
			Confidence:  confidence,
			Reason:      reason,
		})
		return 1
	})
	procEnumWindows.Call(cb, 0)
	return items, nil
}

func (b *win32Backend) FocusWindow(windowID string) error {
	id, err := strconv.ParseUint(strings.TrimSpace(windowID), 10, 64)
	if err != nil || id == 0 {
		return errors.New("invalid_window_id")
	}
	hwnd := uintptr(id)
	if iconic, _, _ := procIsIconic.Call(hwnd); iconic != 0 {
		procShowWindow.Call(hwnd, swRestore)
	}
	fg, _, _ := procGetForegroundWindow.Call()
	curTid, _, _ := procGetCurrentThreadId.Call()
	var fgTid uintptr
	if fg != 0 {
		fgTid, _, _ = procGetWindowThreadProcessId.Call(fg, 0)
	}
	targetTid, _, _ := procGetWindowThreadProcessId.Call(hwnd, 0)
	if fgTid != 0 && fgTid != curTid {
		procAttachThreadInput.Call(curTid, fgTid, 1)
		defer procAttachThreadInput.Call(curTid, fgTid, 0)
	}
	if targetTid != 0 && targetTid != curTid && targetTid != fgTid {
		procAttachThreadInput.Call(curTid, targetTid, 1)
		defer procAttachThreadInput.Call(curTid, targetTid, 0)
	}
	procBringWindowToTop.Call(hwnd)
	procSetForegroundWindow.Call(hwnd)
	return nil
}

func sendMouseInput(dx, dy int32, mouseData, flags uint32) error {
	in := mouseInputStruct{
		Type:      inputMouse,
		Dx:        dx,
		Dy:        dy,
		MouseData: mouseData,
		DwFlags:   flags,
	}
	r, _, err := procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	if r == 0 {
		return err
	}
	return nil
}

func sendKeyInput(vk, scan uint16, flags uint32) error {
	in := keybdInputStruct{
		Type:    inputKeyboard,
		WVk:     vk,
		WScan:   scan,
		DwFlags: flags,
	}
	r, _, err := procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	if r == 0 {
		return err
	}
	return nil
}

func virtualDesktopBounds() (int, int, int, int) {
	vx, _, _ := procGetSystemMetrics.Call(smXVirtualScreen)
	vy, _, _ := procGetSystemMetrics.Call(smYVirtualScreen)
	vw, _, _ := procGetSystemMetrics.Call(smCXVirtualScreen)
	vh, _, _ := procGetSystemMetrics.Call(smCYVirtualScreen)
	return int(int32(vx)), int(int32(vy)), int(int32(vw)), int(int32(vh))
}

func (b *win32Backend) MoveMouse(x, y int) error {
	vx, vy, vw, vh := virtualDesktopBounds()
	nx, ny := NormalizeVirtualDesktopCoord(x, y, vx, vy, vw, vh)
	return sendMouseInput(nx, ny, 0, mouseEventfMove|mouseEventfAbsolute|mouseEventfVirtualDesk)
}

func (b *win32Backend) MouseButton(down bool, button int, x, y int) error {
	if err := b.MoveMouse(x, y); err != nil {
		return err
	}
	var flag uint32
	switch button {
	case 2:
		if down {
			flag = mouseEventfRightDown
		} else {
			flag = mouseEventfRightUp
		}
	case 1:
		if down {
			flag = mouseEventfMiddleDown
		} else {
			flag = mouseEventfMiddleUp
		}
	default:
		if down {
			flag = mouseEventfLeftDown
		} else {
			flag = mouseEventfLeftUp
		}
	}
	return sendMouseInput(0, 0, 0, flag)
}

func (b *win32Backend) MouseWheel(deltaX, deltaY int, lineMode bool) error {
	mult := 2
	if lineMode {
		mult = 120
	}
	if deltaY != 0 {
		amount := int32(deltaY * mult)
		if err := sendMouseInput(0, 0, uint32(amount), mouseEventfWheel); err != nil {
			return err
		}
	}
	if deltaX != 0 {
		amount := int32(deltaX * mult)
		if err := sendMouseInput(0, 0, uint32(amount), mouseEventfHWheel); err != nil {
			return err
		}
	}
	return nil
}

func modifierVKs(modifiers []string) []uint16 {
	var out []uint16
	for _, m := range modifiers {
		switch m {
		case "ctrl":
			out = append(out, vkControl)
		case "alt":
			out = append(out, vkMenu)
		case "shift":
			out = append(out, vkShift)
		case "meta":
			out = append(out, vkLWin)
		}
	}
	return out
}

func (b *win32Backend) KeyEvent(code string, down bool, modifiers []string) error {
	if code == "InputSourceToggle" {
		if down {
			// Win+Space switches Windows IME input source.
			_ = sendKeyInput(vkLWin, 0, keyEventfExtendedKey)
			_ = sendKeyInput(vkSpace, 0, 0)
			_ = sendKeyInput(vkSpace, 0, keyEventfKeyUp)
			_ = sendKeyInput(vkLWin, 0, keyEventfExtendedKey|keyEventfKeyUp)
		}
		return nil
	}
	mapped, ok := ResolveDomCode(code)
	if !ok {
		return nil
	}
	mods := modifierVKs(modifiers)
	if down {
		for _, m := range mods {
			_ = sendKeyInput(m, 0, 0)
		}
		flags := uint32(0)
		if mapped.Extended {
			flags |= keyEventfExtendedKey
		}
		return sendKeyInput(mapped.VK, 0, flags)
	}
	flags := keyEventfKeyUp
	if mapped.Extended {
		flags |= keyEventfExtendedKey
	}
	err := sendKeyInput(mapped.VK, 0, flags)
	for i := len(mods) - 1; i >= 0; i-- {
		_ = sendKeyInput(mods[i], 0, keyEventfKeyUp)
	}
	return err
}

func setWindowsClipboardText(text string) error {
	units := utf16.Encode([]rune(text))
	units = append(units, 0)
	byteLen := uintptr(len(units) * 2)

	hMem, _, err := procGlobalAlloc.Call(uintptr(gmemMoveable), byteLen)
	if hMem == 0 {
		return err
	}
	ptr, _, err := procGlobalLock.Call(hMem)
	if ptr == 0 {
		procGlobalFree.Call(hMem)
		return err
	}
	procRtlMoveMemory.Call(ptr, uintptr(unsafe.Pointer(&units[0])), byteLen)
	procGlobalUnlock.Call(hMem)

	for i := 0; i < 5; i++ {
		if r, _, _ := procOpenClipboard.Call(0); r != 0 {
			procEmptyClipboard.Call()
			if setR, _, setErr := procSetClipboardData.Call(uintptr(cfUnicodeText), hMem); setR == 0 {
				procCloseClipboard.Call()
				procGlobalFree.Call(hMem)
				return setErr
			}
			procCloseClipboard.Call()
			return nil
		}
		time.Sleep(15 * time.Millisecond)
	}
	procGlobalFree.Call(hMem)
	return errors.New("clipboard_busy")
}

func sendCtrlChord(vk uint16) error {
	if err := sendKeyInput(vkControl, 0, 0); err != nil {
		return err
	}
	_ = sendKeyInput(vk, 0, 0)
	_ = sendKeyInput(vk, 0, keyEventfKeyUp)
	return sendKeyInput(vkControl, 0, keyEventfKeyUp)
}

func (b *win32Backend) InjectText(windowID string, text string, sendEnter bool) error {
	if windowID != "" {
		_ = b.FocusWindow(windowID)
		time.Sleep(60 * time.Millisecond)
	}
	if text != "" {
		hasNewline := strings.ContainsAny(text, "\r\n")
		if !hasNewline && len([]rune(text)) <= 120 {
			units := utf16.Encode([]rune(text))
			for _, u := range units {
				if err := sendKeyInput(0, u, keyEventfUnicode); err != nil {
					return err
				}
				if err := sendKeyInput(0, u, keyEventfUnicode|keyEventfKeyUp); err != nil {
					return err
				}
			}
		} else {
			if err := setWindowsClipboardText(text); err != nil {
				return err
			}
			time.Sleep(30 * time.Millisecond)
			if err := sendCtrlChord('V'); err != nil {
				return err
			}
			time.Sleep(40 * time.Millisecond)
		}
	}
	if sendEnter {
		_ = sendKeyInput(vkReturn, 0, 0)
		_ = sendKeyInput(vkReturn, 0, keyEventfKeyUp)
	}
	return nil
}

func (b *win32Backend) AdjustZoom(windowID string, direction string) error {
	if windowID != "" {
		_ = b.FocusWindow(windowID)
		time.Sleep(40 * time.Millisecond)
	}
	switch direction {
	case "in":
		return sendCtrlChord(vkOemPlus)
	case "out":
		return sendCtrlChord(vkOemMinus)
	case "reset":
		return sendCtrlChord('0')
	default:
		return nil
	}
}

func (b *win32Backend) PasteClipboard(windowID string) error {
	if windowID != "" {
		_ = b.FocusWindow(windowID)
		time.Sleep(60 * time.Millisecond)
	}
	return sendCtrlChord('V')
}

func (b *win32Backend) ExecuteApproval(windowID string, decision string) error {
	if windowID != "" {
		_ = b.FocusWindow(windowID)
		time.Sleep(80 * time.Millisecond)
	}
	if decision == "approve" {
		_ = sendKeyInput(vkReturn, 0, 0)
		return sendKeyInput(vkReturn, 0, keyEventfKeyUp)
	}
	_ = sendKeyInput(vkEscape, 0, 0)
	return sendKeyInput(vkEscape, 0, keyEventfKeyUp)
}
