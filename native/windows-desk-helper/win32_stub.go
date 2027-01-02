//go:build !windows

package main

import "errors"

type stubBackend struct{}

func newPlatformBackend() HelperBackend { return &stubBackend{} }

func (s *stubBackend) ListDisplays() ([]DisplayItem, error) { return nil, nil }
func (s *stubBackend) ListWindows() ([]WindowItem, error)   { return nil, nil }
func (s *stubBackend) FocusWindow(string) error             { return errors.New("windows_only") }
func (s *stubBackend) MoveMouse(int, int) error             { return errors.New("windows_only") }
func (s *stubBackend) MouseButton(bool, int, int, int) error {
	return errors.New("windows_only")
}
func (s *stubBackend) MouseWheel(int, int, bool) error { return errors.New("windows_only") }
func (s *stubBackend) KeyEvent(string, bool, []string) error {
	return errors.New("windows_only")
}
func (s *stubBackend) InjectText(string, string, bool) error { return errors.New("windows_only") }
func (s *stubBackend) AdjustZoom(string, string) error       { return errors.New("windows_only") }
func (s *stubBackend) PasteClipboard(string) error           { return errors.New("windows_only") }
func (s *stubBackend) ExecuteApproval(string, string) error  { return errors.New("windows_only") }
