package main

import (
	"bufio"
	"os"
)

func main() {
	backend := newPlatformBackend()
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	writer := bufio.NewWriter(os.Stdout)

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		resp := HandleRequestLine(line, backend)
		_, _ = writer.Write(resp)
		_ = writer.WriteByte('\n')
		_ = writer.Flush()
	}
}
