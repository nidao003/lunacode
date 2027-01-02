package main

import (
	"strings"
)

func baseExeName(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if idx := strings.LastIndexAny(trimmed, `/\`); idx >= 0 {
		trimmed = trimmed[idx+1:]
	}
	return trimmed
}

// ClassifyWindowsApp maps a Windows process executable name and window title
// into LunaCode's canonical DeskAgentAppId values.
func ClassifyWindowsApp(exeName, title string) (appId string, displayName string) {
	rawBase := baseExeName(exeName)
	base := strings.ToLower(strings.TrimSuffix(rawBase, ".exe"))
	lowerTitle := strings.ToLower(title)

	if strings.Contains(base, "codex") || strings.Contains(lowerTitle, "codex") {
		return "codex", "Codex"
	}
	if strings.Contains(base, "antigravity") || strings.Contains(lowerTitle, "antigravity") {
		return "antigravity", "Antigravity"
	}
	if base == "cursor" || strings.Contains(base, "cursor") {
		return "cursor", "Cursor"
	}
	if base == "claude" || strings.Contains(base, "claude") {
		return "claude-desktop", "Claude 桌面端"
	}

	isTerminal := base == "windowsterminal" ||
		base == "wt" ||
		base == "powershell" ||
		base == "pwsh" ||
		base == "cmd" ||
		base == "mintty" ||
		base == "wezterm-gui" ||
		base == "alacritty" ||
		base == "warp" ||
		base == "hyper" ||
		base == "conemu64" ||
		base == "tabby"

	if isTerminal {
		if strings.Contains(lowerTitle, "claude") {
			return "claude-code", "Claude Code"
		}
		return "terminal", "终端"
	}

	cleanName := strings.TrimSuffix(rawBase, ".exe")
	if cleanName == "" {
		cleanName = "Window"
	}
	return "generic", cleanName
}

// DetectWindowTaskState infers a lightweight task state from window title signals.
func DetectWindowTaskState(title string) (state string, confidence string, reason string) {
	lower := strings.ToLower(title)
	if strings.Contains(lower, "approval") || strings.Contains(lower, "waiting") || strings.Contains(title, "等待确认") {
		return "awaiting-approval", "strong", "窗口标题提示待审批"
	}
	spinners := []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}
	for _, s := range spinners {
		if strings.Contains(title, s) {
			return "running", "strong", "标题显示运行中"
		}
	}
	if strings.Contains(lower, "running") || strings.Contains(lower, "thinking") {
		return "running", "strong", "标题显示运行中"
	}
	if strings.Contains(lower, "?") || strings.Contains(lower, "question") {
		return "asking", "weak", "疑似等待回复"
	}
	return "idle-unknown", "weak", ""
}
