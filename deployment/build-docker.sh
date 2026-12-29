#!/usr/bin/env bash
# build-docker.sh — Build (and optionally push or run) the ready-to-go Webspinner Docker image
# Includes: embedded PostgreSQL (AdventureWorksLT schema & sample data), bundled Gemini AI Assistant
# with a guided setup page (/ai-setup), and the AdventureWorksLT sample webbase.
#
# Usage:
#   ./build-docker.sh [--push] [--run] [--port <port>] [--tag <vX.Y.Z|latest>]
#                     [--node <major>] [--platforms <list>] [--no-cache]
# Defaults:
#   --tag       git exact tag if present, else latest
#   --node      26
#   --platforms local arch for --load (linux/amd64 or linux/arm64);
#               linux/amd64,linux/arm64 for --push
#   --port      8080 (used with --run)
#   ASSISTANT_CONTEXT selects the Assistant build context (default: ../assistant).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

IMAGE="ghcr.io/spintheweb/webspinner"
PUSH=false
RUN=false
NO_CACHE=false
TAG=""
NODE_VER="26"
PLATFORMS=""
HOST_PORT="8080"
CONTAINER_NAME="webspinner-adventureworks"
VOLUME_NAME="webspinner-data"

usage() {
  cat <<EOF
Usage: $0 [options]

Options:
  --push                Push image to GHCR (defaults to linux/amd64,linux/arm64)
  --run                 Start the built container locally on 127.0.0.1:<port>
  --port <port>         Host port to bind when using --run (default: 8080)
  --tag <vX.Y.Z|latest> Image tag (default: exact git tag if present, else latest)
  --node <major>        Node.js base image major version (default: 26)
  --platforms <list>    Target platform(s) (comma-separated for --push only)
  --no-cache            Build without using Docker build cache
  -h, --help            Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --push) PUSH=true ;;
    --run) RUN=true ;;
    --no-cache) NO_CACHE=true ;;
    --port)
      [[ $# -ge 2 ]] || { echo "Error: --port requires a value" >&2; exit 1; }
      HOST_PORT="$2"; shift ;;
    --tag)
      [[ $# -ge 2 ]] || { echo "Error: --tag requires a value" >&2; exit 1; }
      TAG="$2"; shift ;;
    --node)
      [[ $# -ge 2 ]] || { echo "Error: --node requires a value" >&2; exit 1; }
      NODE_VER="$2"; shift ;;
    --platforms)
      [[ $# -ge 2 ]] || { echo "Error: --platforms requires a value" >&2; exit 1; }
      PLATFORMS="$2"; shift ;;
    -h|--help)
      usage; exit 0 ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1 ;;
  esac
  shift
done

# Validate port when --run is requested
if [[ "$RUN" == true && ! "$HOST_PORT" =~ ^[0-9]+$ ]]; then
  echo "Error: --port must be a numeric TCP port (got '$HOST_PORT')" >&2
  exit 1
fi

# Resolve default platforms cleanly for --load vs --push
if [[ -z "$PLATFORMS" ]]; then
  if [[ "$PUSH" == true ]]; then
    PLATFORMS="linux/amd64,linux/arm64"
  else
    case "$(uname -m)" in
      x86_64|amd64) PLATFORMS="linux/amd64" ;;
      aarch64|arm64) PLATFORMS="linux/arm64" ;;
      *) PLATFORMS="linux/amd64" ;;
    esac
  fi
fi

# Fail fast if multi-platform build is requested without --push
if [[ "$PUSH" == false && "$PLATFORMS" == *,* ]]; then
  echo "Error: --load only supports a single platform (got '$PLATFORMS'). Pass --push for multi-arch builds or select one platform with --platforms." >&2
  exit 1
fi

# Determine tag from git if not provided
if [[ -z "$TAG" ]]; then
  if git describe --tags --exact-match >/dev/null 2>&1; then
    TAG="$(git describe --tags --exact-match)"
  else
    TAG="latest"
  fi
fi

# Resolve and validate ASSISTANT_CONTEXT
ASSISTANT_CTX="${ASSISTANT_CONTEXT:-../assistant}"
case "$ASSISTANT_CTX" in
  http://*|https://*|git@*) ;;
  *)
    if [[ ! -d "$ASSISTANT_CTX" ]]; then
      echo "Error: ASSISTANT_CONTEXT directory not found: $ASSISTANT_CTX" >&2
      echo "Set ASSISTANT_CONTEXT to your assistant checkout or Git URL." >&2
      exit 1
    fi
    ;;
esac

# Ensure buildx is available
if ! docker buildx version >/dev/null 2>&1; then
  echo "docker buildx is required. Install Docker Buildx or Docker Desktop." >&2
  exit 1
fi

# Create and use a builder if none is active
if ! docker buildx inspect >/dev/null 2>&1; then
  docker buildx create --use --name webspinner_builder || true
fi

echo "Building ready-to-go Webspinner image (AdventureWorksLT + PostgreSQL + Gemini AI)..."
echo "  Tag:       $IMAGE:$TAG"
echo "  Node.js:   $NODE_VER"
echo "  Platforms: $PLATFORMS"
echo "  Assistant: $ASSISTANT_CTX"

BUILD_ARGS=(
  --platform "$PLATFORMS"
  -f deployment/Dockerfile
  --build-arg "NODE_VERSION=$NODE_VER"
  --build-context "assistant=$ASSISTANT_CTX"
  -t "$IMAGE:$TAG"
  -t "$IMAGE:latest"
)

if [[ "$NO_CACHE" == true ]]; then
  BUILD_ARGS+=(--no-cache)
fi

BUILD_ARGS+=(.)

if [[ "$PUSH" == true ]]; then
  docker buildx build "${BUILD_ARGS[@]}" --push
else
  docker buildx build "${BUILD_ARGS[@]}" --load
fi

echo ""
echo "Done. Built $IMAGE:$TAG"

if [[ "$RUN" == true ]]; then
  if [[ "$PUSH" == true ]]; then
    echo "Note: --run skipped because --push does not load the image locally."
    exit 0
  fi
  echo "Starting container '$CONTAINER_NAME' on http://localhost:$HOST_PORT ..."
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  docker run -d \
    --name "$CONTAINER_NAME" \
    --restart unless-stopped \
    -p "127.0.0.1:${HOST_PORT}:8080" \
    -v "${VOLUME_NAME}:/app/.data" \
    "$IMAGE:$TAG" >/dev/null
  echo "Container '$CONTAINER_NAME' is starting."
else
  cat <<EOF

Start the ready-to-go container with:
  docker run -d \\
    --name $CONTAINER_NAME \\
    --restart unless-stopped \\
    -p 127.0.0.1:${HOST_PORT}:8080 \\
    -v ${VOLUME_NAME}:/app/.data \\
    $IMAGE:$TAG
EOF
fi

cat <<EOF

Ready-to-go URLs (once healthy):
  Webspinner portal:      http://localhost:${HOST_PORT}
  Gemini AI setup guide:  http://localhost:${HOST_PORT}/ai-setup
  Admin configuration:    http://localhost:${HOST_PORT}/stwc/admin/configuration

Demo accounts (all use password: password):
  Starter (.data): root / john.a / john.h / john.d / john
  AdventureWorksLT (.sample): root / admin / leaddev / dev / employee / customer

Security notice:
  Change or remove demo accounts and disable ALLOW_ROOT before exposing externally.
EOF
