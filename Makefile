.PHONY: install build test run dev-web dev-api
install:
	go mod download
	cd web && npm ci
build:
	cd web && npm run build
	mkdir -p bin
	go build -o bin/ai-dialogue ./cmd/server
test:
	go test -race ./...
	cd web && npm test
	cd web && npm run build
run:
	go run ./cmd/server
dev-api:
	go run ./cmd/server
dev-web:
	cd web && npm run dev
