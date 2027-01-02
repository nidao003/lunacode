package main

// VKMapping maps a DOM KeyboardEvent.code to a Windows virtual-key code and
// indicates whether KEYEVENTF_EXTENDEDKEY should be set on SendInput.
type VKMapping struct {
	VK       uint16
	Extended bool
}

const (
	vkBack      uint16 = 0x08
	vkTab       uint16 = 0x09
	vkReturn    uint16 = 0x0D
	vkShift     uint16 = 0x10
	vkControl   uint16 = 0x11
	vkMenu      uint16 = 0x12 // Alt
	vkPause     uint16 = 0x13
	vkCapital   uint16 = 0x14
	vkEscape    uint16 = 0x1B
	vkSpace     uint16 = 0x20
	vkPrior     uint16 = 0x21 // PageUp
	vkNext      uint16 = 0x22 // PageDown
	vkEnd       uint16 = 0x23
	vkHome      uint16 = 0x24
	vkLeft      uint16 = 0x25
	vkUp        uint16 = 0x26
	vkRight     uint16 = 0x27
	vkDown      uint16 = 0x28
	vkSnapshot  uint16 = 0x2C
	vkInsert    uint16 = 0x2D
	vkDelete    uint16 = 0x2E
	vkLWin      uint16 = 0x5B
	vkRWin      uint16 = 0x5C
	vkNumpad0   uint16 = 0x60
	vkF1        uint16 = 0x70
	vkLShift    uint16 = 0xA0
	vkRShift    uint16 = 0xA1
	vkLControl  uint16 = 0xA2
	vkRControl  uint16 = 0xA3
	vkLMenu     uint16 = 0xA4
	vkRMenu     uint16 = 0xA5
	vkOem1      uint16 = 0xBA // ;:
	vkOemPlus   uint16 = 0xBB // =+
	vkOemComma  uint16 = 0xBC // ,<
	vkOemMinus  uint16 = 0xBD // -_
	vkOemPeriod uint16 = 0xBE // .>
	vkOem2      uint16 = 0xBF // /?
	vkOem3      uint16 = 0xC0 // `~
	vkOem4      uint16 = 0xDB // [{
	vkOem5      uint16 = 0xDC // \|
	vkOem6      uint16 = 0xDD // ]}
	vkOem7      uint16 = 0xDE // '"
)

var domCodeToVK = map[string]VKMapping{
	"Backspace":      {VK: vkBack},
	"Tab":            {VK: vkTab},
	"Enter":          {VK: vkReturn},
	"NumpadEnter":    {VK: vkReturn, Extended: true},
	"Escape":         {VK: vkEscape},
	"Space":          {VK: vkSpace},
	"CapsLock":       {VK: vkCapital},
	"Pause":          {VK: vkPause},
	"PrintScreen":    {VK: vkSnapshot, Extended: true},
	"Insert":         {VK: vkInsert, Extended: true},
	"Delete":         {VK: vkDelete, Extended: true},
	"Home":           {VK: vkHome, Extended: true},
	"End":            {VK: vkEnd, Extended: true},
	"PageUp":         {VK: vkPrior, Extended: true},
	"PageDown":       {VK: vkNext, Extended: true},
	"ArrowLeft":      {VK: vkLeft, Extended: true},
	"ArrowUp":        {VK: vkUp, Extended: true},
	"ArrowRight":     {VK: vkRight, Extended: true},
	"ArrowDown":      {VK: vkDown, Extended: true},
	"ShiftLeft":      {VK: vkLShift},
	"ShiftRight":     {VK: vkRShift, Extended: true},
	"ControlLeft":    {VK: vkLControl},
	"ControlRight":   {VK: vkRControl, Extended: true},
	"AltLeft":        {VK: vkLMenu},
	"AltRight":       {VK: vkRMenu, Extended: true},
	"MetaLeft":       {VK: vkLWin, Extended: true},
	"MetaRight":      {VK: vkRWin, Extended: true},
	"Minus":          {VK: vkOemMinus},
	"Equal":          {VK: vkOemPlus},
	"BracketLeft":    {VK: vkOem4},
	"BracketRight":   {VK: vkOem6},
	"Backslash":      {VK: vkOem5},
	"Semicolon":      {VK: vkOem1},
	"Quote":          {VK: vkOem7},
	"Backquote":      {VK: vkOem3},
	"Comma":          {VK: vkOemComma},
	"Period":         {VK: vkOemPeriod},
	"Slash":          {VK: vkOem2},
	"NumpadAdd":      {VK: 0x6B},
	"NumpadSubtract": {VK: 0x6D},
	"NumpadMultiply": {VK: 0x6A},
	"NumpadDivide":   {VK: 0x6F, Extended: true},
	"NumpadDecimal":  {VK: 0x6E},
}

// ResolveDomCode maps a DOM KeyboardEvent.code (e.g. "KeyA", "Digit3", "ArrowUp", "F5")
// into a Windows virtual-key mapping.
func ResolveDomCode(code string) (VKMapping, bool) {
	if mapped, ok := domCodeToVK[code]; ok {
		return mapped, true
	}
	if len(code) == 4 && code[:3] == "Key" {
		ch := code[3]
		if ch >= 'A' && ch <= 'Z' {
			return VKMapping{VK: uint16(ch)}, true
		}
		if ch >= 'a' && ch <= 'z' {
			return VKMapping{VK: uint16(ch - 'a' + 'A')}, true
		}
	}
	if len(code) == 6 && code[:5] == "Digit" {
		ch := code[5]
		if ch >= '0' && ch <= '9' {
			return VKMapping{VK: uint16(ch)}, true
		}
	}
	if len(code) == 7 && code[:6] == "Numpad" {
		ch := code[6]
		if ch >= '0' && ch <= '9' {
			return VKMapping{VK: vkNumpad0 + uint16(ch-'0')}, true
		}
	}
	if len(code) >= 2 && len(code) <= 3 && code[0] == 'F' {
		n := 0
		valid := true
		for i := 1; i < len(code); i++ {
			c := code[i]
			if c < '0' || c > '9' {
				valid = false
				break
			}
			n = n*10 + int(c-'0')
		}
		if valid && n >= 1 && n <= 24 {
			return VKMapping{VK: vkF1 + uint16(n-1)}, true
		}
	}
	return VKMapping{}, false
}

// NormalizeVirtualDesktopCoord converts a pixel point in Windows virtual desktop coordinates
// (which can be negative on multi-monitor setups) into SendInput's [0, 65535] absolute range.
func NormalizeVirtualDesktopCoord(x, y, vx, vy, vw, vh int) (int32, int32) {
	if vw <= 1 {
		vw = 1
	}
	if vh <= 1 {
		vh = 1
	}
	nx := ((x - vx) * 65535) / (vw - 1)
	ny := ((y - vy) * 65535) / (vh - 1)
	if nx < 0 {
		nx = 0
	} else if nx > 65535 {
		nx = 65535
	}
	if ny < 0 {
		ny = 0
	} else if ny > 65535 {
		ny = 65535
	}
	return int32(nx), int32(ny)
}
