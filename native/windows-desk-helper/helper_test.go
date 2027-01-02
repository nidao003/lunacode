package main

import (
	"encoding/json"
	"testing"
)

type fakeBackend struct {
	focused   string
	lastText  string
	lastEnter bool
	lastZoom  string
}

func (f *fakeBackend) ListDisplays() ([]DisplayItem, error) {
	return []DisplayItem{{ID: "1", Name: "主显示器", X: 0, Y: 0, Width: 1920, Height: 1080, Scale: 1, IsPrimary: true}}, nil
}
func (f *fakeBackend) ListWindows() ([]WindowItem, error) {
	return []WindowItem{{WindowID: "1001", AppID: "antigravity", AppName: "Antigravity", Title: "geo - Antigravity", IsAgent: true, Width: 1400, Height: 900, State: "idle-unknown", Confidence: "weak"}}, nil
}
func (f *fakeBackend) FocusWindow(id string) error                  { f.focused = id; return nil }
func (f *fakeBackend) MoveMouse(int, int) error                     { return nil }
func (f *fakeBackend) MouseButton(bool, int, int, int) error        { return nil }
func (f *fakeBackend) MouseWheel(int, int, bool) error              { return nil }
func (f *fakeBackend) KeyEvent(string, bool, []string) error        { return nil }
func (f *fakeBackend) InjectText(id, text string, enter bool) error { f.focused = id; f.lastText = text; f.lastEnter = enter; return nil }
func (f *fakeBackend) AdjustZoom(id, dir string) error              { f.focused = id; f.lastZoom = dir; return nil }
func (f *fakeBackend) PasteClipboard(id string) error               { f.focused = id; return nil }
func (f *fakeBackend) ExecuteApproval(id, _ string) error           { f.focused = id; return nil }

func TestResolveDomCode(t *testing.T) {
	cases := []struct {
		code string
		vk   uint16
		ext  bool
	}{
		{"KeyA", 'A', false},
		{"Digit9", '9', false},
		{"ArrowUp", vkUp, true},
		{"Enter", vkReturn, false},
		{"F12", vkF1 + 11, false},
		{"BracketLeft", vkOem4, false},
	}
	for _, tc := range cases {
		got, ok := ResolveDomCode(tc.code)
		if !ok || got.VK != tc.vk || got.Extended != tc.ext {
			t.Fatalf("ResolveDomCode(%q) = (%+v, %v), want vk=0x%x ext=%v", tc.code, got, ok, tc.vk, tc.ext)
		}
	}
}

func TestNormalizeVirtualDesktopCoord(t *testing.T) {
	// Secondary display positioned to the left of primary: [-1920, 0]..[1920, 1080] => width 3840.
	nx, ny := NormalizeVirtualDesktopCoord(-1920, 0, -1920, 0, 3840, 1080)
	if nx != 0 || ny != 0 {
		t.Fatalf("expected top-left (0,0), got (%d,%d)", nx, ny)
	}
	nx2, ny2 := NormalizeVirtualDesktopCoord(1919, 1079, -1920, 0, 3840, 1080)
	if nx2 != 65535 || ny2 != 65535 {
		t.Fatalf("expected bottom-right (65535,65535), got (%d,%d)", nx2, ny2)
	}
}

func TestClassifyWindowsApp(t *testing.T) {
	if id, _ := ClassifyWindowsApp(`C:\Users\dev\AppData\Local\Antigravity\Antigravity.exe`, "geo"); id != "antigravity" {
		t.Fatalf("expected antigravity, got %s", id)
	}
	if id, _ := ClassifyWindowsApp(`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`, "claude code"); id != "claude-code" {
		t.Fatalf("expected claude-code, got %s", id)
	}
	if id, _ := ClassifyWindowsApp(`C:\Program Files\WindowsApps\WindowsTerminal.exe`, "PowerShell"); id != "terminal" {
		t.Fatalf("expected terminal, got %s", id)
	}
	if id, name := ClassifyWindowsApp(`C:\Program Files\Google\Chrome\Application\chrome.exe`, "Docs"); id != "generic" || name != "chrome" {
		t.Fatalf("expected generic/chrome, got %s/%s", id, name)
	}
}

func TestHandleRequestLine(t *testing.T) {
	fb := &fakeBackend{}
	raw := HandleRequestLine([]byte(`{"id":"1","cmd":"text.input","windowId":"1001","text":"你好世界","sendEnter":true}`), fb)
	var resp HelperResponse
	if err := json.Unmarshal(raw, &resp); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if !resp.OK || fb.lastText != "你好世界" || !fb.lastEnter || fb.focused != "1001" {
		t.Fatalf("unexpected result: resp=%+v fb=%+v", resp, fb)
	}
}
