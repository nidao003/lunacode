package main

import (
	"encoding/json"
	"fmt"
)

type DisplayItem struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	X         int     `json:"x"`
	Y         int     `json:"y"`
	Width     int     `json:"width"`
	Height    int     `json:"height"`
	Scale     float64 `json:"scale"`
	IsPrimary bool    `json:"isPrimary"`
}

type WindowItem struct {
	WindowID    string `json:"windowId"`
	AppID       string `json:"appId"`
	AppName     string `json:"appName"`
	ExeName     string `json:"exeName"`
	Title       string `json:"windowTitle"`
	IsAgent     bool   `json:"isAgent"`
	IsMinimized bool   `json:"isMinimized"`
	X           int    `json:"x"`
	Y           int    `json:"y"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	State       string `json:"state"`
	Confidence  string `json:"confidence"`
	Reason      string `json:"reason,omitempty"`
}

type HelperRequest struct {
	ID        string   `json:"id"`
	Cmd       string   `json:"cmd"`
	X         float64  `json:"x,omitempty"`
	Y         float64  `json:"y,omitempty"`
	Button    int      `json:"button,omitempty"`
	DeltaX    float64  `json:"deltaX,omitempty"`
	DeltaY    float64  `json:"deltaY,omitempty"`
	Mode      string   `json:"mode,omitempty"`
	Code      string   `json:"code,omitempty"`
	Down      bool     `json:"down,omitempty"`
	Modifiers []string `json:"modifiers,omitempty"`
	Text      string   `json:"text,omitempty"`
	SendEnter bool     `json:"sendEnter,omitempty"`
	WindowID  string   `json:"windowId,omitempty"`
	Direction string   `json:"direction,omitempty"`
	Decision  string   `json:"decision,omitempty"`
}

type HelperResponse struct {
	ID       string        `json:"id"`
	OK       bool          `json:"ok"`
	Error    string        `json:"error,omitempty"`
	Message  string        `json:"message,omitempty"`
	Displays []DisplayItem `json:"displays,omitempty"`
	Windows  []WindowItem  `json:"windows,omitempty"`
}

type HelperBackend interface {
	ListDisplays() ([]DisplayItem, error)
	ListWindows() ([]WindowItem, error)
	FocusWindow(windowID string) error
	MoveMouse(x, y int) error
	MouseButton(down bool, button int, x, y int) error
	MouseWheel(deltaX, deltaY int, lineMode bool) error
	KeyEvent(code string, down bool, modifiers []string) error
	InjectText(windowID string, text string, sendEnter bool) error
	AdjustZoom(windowID string, direction string) error
	PasteClipboard(windowID string) error
	ExecuteApproval(windowID string, decision string) error
}

func HandleRequestLine(raw []byte, backend HelperBackend) []byte {
	var req HelperRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		out, _ := json.Marshal(HelperResponse{OK: false, Error: "invalid_json"})
		return out
	}

	resp := HelperResponse{ID: req.ID, OK: true}
	var err error

	switch req.Cmd {
	case "ping":
		resp.Message = "pong"
	case "displays.list":
		resp.Displays, err = backend.ListDisplays()
	case "windows.list":
		resp.Windows, err = backend.ListWindows()
	case "window.focus":
		err = backend.FocusWindow(req.WindowID)
	case "mouse.move":
		if req.WindowID != "" {
			_ = backend.FocusWindow(req.WindowID)
		}
		err = backend.MoveMouse(int(req.X), int(req.Y))
	case "mouse.down":
		if req.WindowID != "" {
			_ = backend.FocusWindow(req.WindowID)
		}
		err = backend.MouseButton(true, req.Button, int(req.X), int(req.Y))
	case "mouse.up":
		if req.WindowID != "" {
			_ = backend.FocusWindow(req.WindowID)
		}
		err = backend.MouseButton(false, req.Button, int(req.X), int(req.Y))
	case "mouse.wheel":
		err = backend.MouseWheel(int(req.DeltaX), int(req.DeltaY), req.Mode == "line")
	case "key.down":
		if req.WindowID != "" {
			_ = backend.FocusWindow(req.WindowID)
		}
		err = backend.KeyEvent(req.Code, true, req.Modifiers)
	case "key.up":
		err = backend.KeyEvent(req.Code, false, req.Modifiers)
	case "text.input":
		err = backend.InjectText(req.WindowID, req.Text, req.SendEnter)
	case "window.zoom":
		err = backend.AdjustZoom(req.WindowID, req.Direction)
	case "window.paste":
		err = backend.PasteClipboard(req.WindowID)
	case "agent.approval":
		err = backend.ExecuteApproval(req.WindowID, req.Decision)
	default:
		err = fmt.Errorf("unknown_cmd:%s", req.Cmd)
	}

	if err != nil {
		resp.OK = false
		resp.Error = err.Error()
	}
	out, _ := json.Marshal(resp)
	return out
}
