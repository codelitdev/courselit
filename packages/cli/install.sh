#!/usr/bin/env bash
# Gets a Linux server ready for CourseLit, then starts the installer:
#
#   curl -fsSL https://raw.githubusercontent.com/codelitdev/courselit/platform-based-rewrite/packages/cli/install.sh | bash
#
# It installs what's missing (Docker, Docker Compose 2.20 or later, Node.js 24
# or later), then runs `npx courselit@next install`. Arguments are passed on to
# the installer: `curl … | bash -s -- --local-certs`.
#
# Everything runs from main(), called on the last line, so a download cut short
# never runs half a script.
set -euo pipefail

CLI_PACKAGE="${COURSELIT_CLI_PACKAGE:-courselit@next}"
NODE_MIN_MAJOR=24
COMPOSE_MIN="2.20.0"
MEM_MIN_GB=2

if [ -t 2 ]; then
  BOLD=$'\033[1m' DIM=$'\033[2m' CYAN=$'\033[36m' GREEN=$'\033[32m' YELLOW=$'\033[33m' RED=$'\033[31m' RESET=$'\033[0m'
else
  BOLD="" DIM="" CYAN="" GREEN="" YELLOW="" RED="" RESET=""
fi

info() { printf '%s▸%s %s\n' "$CYAN" "$RESET" "$1" >&2; }
ok() { printf '%s✓%s %s\n' "$GREEN" "$RESET" "$1" >&2; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$RESET" "$1" >&2; }
fail() {
  printf '%s✗ %s%s\n' "$RED" "$1" "$RESET" >&2
  exit 1
}
has() { command -v "$1" >/dev/null 2>&1; }

# sudo only when not root.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

# ── Platform ─────────────────────────────────────────────────

detect_platform() {
  [ "$(uname -s)" = "Linux" ] ||
    fail "This script sets up a Linux server. On other systems, install Docker and Node.js 24, then run: npx $CLI_PACKAGE install"

  case "$(uname -m)" in
    x86_64 | amd64) ARCH="x86_64" NODE_ARCH="x64" ;;
    aarch64 | arm64) ARCH="aarch64" NODE_ARCH="arm64" ;;
    *) fail "CourseLit runs on x86_64 and arm64 servers; this one is $(uname -m)." ;;
  esac

  DISTRO="" DISTRO_NAME="Linux"
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    DISTRO="${ID:-}" DISTRO_NAME="${PRETTY_NAME:-Linux}"
  fi

  PKG=""
  for candidate in apt-get dnf yum zypper apk; do
    if has "$candidate"; then
      PKG="$candidate"
      break
    fi
  done

  if [ "$(id -u)" -ne 0 ] && ! has sudo; then
    fail "Run this as root, or install sudo first."
  fi

  # Alpine's packages have Node.js 24 from 3.23 on, and nodejs.org's builds
  # need glibc, which Alpine doesn't have.
  if [ "$DISTRO" = alpine ] && ! version_at_least "${VERSION_ID:-0}" "3.23.0"; then
    fail "On Alpine, CourseLit needs 3.23 or later, whose packages have Node.js $NODE_MIN_MAJOR. This server runs ${VERSION_ID:-an unknown version}."
  fi

  # On smaller servers the package manager itself gets killed for lack of
  # memory, and CourseLit wouldn't run anyway. Servers sold as 2 GB report a
  # little less. In a container (some VPSes are), /proc/meminfo can show the
  # host's memory, so a lower cgroup limit wins ("max" means none).
  local mem_kb limit
  mem_kb="$(awk '/^MemTotal:/ { print $2 }' /proc/meminfo 2>/dev/null || true)"
  for limit in /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory/memory.limit_in_bytes; do
    limit="$(cat "$limit" 2>/dev/null || true)"
    case "$limit" in
      '' | max | *[!0-9]*) ;;
      *) if [ -z "$mem_kb" ] || [ $((limit / 1024)) -lt "$mem_kb" ]; then mem_kb=$((limit / 1024)); fi ;;
    esac
  done
  if [ -n "$mem_kb" ] && [ "$mem_kb" -lt $((MEM_MIN_GB * 1024 * 1024 * 9 / 10)) ]; then
    fail "This server has $((mem_kb / 1024)) MB of memory, too little to set it up. CourseLit needs at least 4 GB; use a bigger server."
  fi
}

# Package managers' progress goes to /dev/null; their errors still show.
pkg_install() {
  case "$PKG" in
    apt-get) as_root apt-get update -qq >/dev/null && as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null ;;
    dnf) as_root dnf install -y -q "$@" >/dev/null ;;
    yum) as_root yum install -y -q "$@" >/dev/null ;;
    zypper) as_root zypper --non-interactive --quiet install "$@" >/dev/null ;;
    apk) as_root apk add --no-cache --quiet "$@" >/dev/null ;;
    *) return 1 ;;
  esac
}

ensure_tools() {
  local missing=()
  has curl || missing+=(curl)
  has tar || missing+=(tar)
  has gzip || missing+=(gzip)
  [ ${#missing[@]} -eq 0 ] && return
  info "Installing ${missing[*]}..."
  pkg_install "${missing[@]}" || fail "Couldn't install ${missing[*]}. Install them, then run this again."
}

sha256_of() {
  if has sha256sum; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# Downloads $1 to $2 and checks it against the SHA-256 checksum $3.
download_checked() {
  curl -fsSL "$1" -o "$2" || fail "Couldn't download $1."
  local actual
  actual=$(sha256_of "$2")
  if [ -z "$3" ] || [ "$actual" != "$3" ]; then
    fail "The download from $1 doesn't match its checksum (expected ${3:-none}, got $actual). Nothing was installed."
  fi
}

# 0 when version $1 is at least $2 (both x.y.z).
version_at_least() {
  local IFS=.
  # shellcheck disable=SC2086
  set -- $1 $2
  local a1=${1:-0} a2=${2:-0} a3=${3%%[!0-9]*}
  shift 3 2>/dev/null || set --
  local b1=${1:-0} b2=${2:-0} b3=${3:-0}
  a3=${a3:-0}
  [ "$a1" -gt "$b1" ] || { [ "$a1" -eq "$b1" ] && { [ "$a2" -gt "$b2" ] || { [ "$a2" -eq "$b2" ] && [ "$a3" -ge "$b3" ]; }; }; }
}

# ── Docker ───────────────────────────────────────────────────

# Distributions Docker's own install script handles.
docker_script_supports() {
  case "$DISTRO" in
    ubuntu | debian | raspbian | fedora) return 0 ;;
    *) return 1 ;;
  esac
}

install_docker() {
  case "$DISTRO" in
    amzn)
      # Docker's install script doesn't support Amazon Linux; its own package
      # has the engine, and Compose comes from ensure_compose.
      info "Installing Docker from Amazon Linux's packages..."
      pkg_install docker
      ;;
    alpine)
      info "Installing Docker from Alpine's packages..."
      pkg_install docker docker-cli-compose
      ;;
    rhel | centos | rocky | almalinux | ol)
      info "Installing Docker from Docker's repository..."
      local repo=centos
      [ "$DISTRO" = rhel ] && repo=rhel
      pkg_install dnf-plugins-core
      as_root dnf config-manager --add-repo "https://download.docker.com/linux/$repo/docker-ce.repo"
      pkg_install docker-ce docker-ce-cli containerd.io docker-compose-plugin
      ;;
    *)
      if ! docker_script_supports; then
        fail "This script can't install Docker on $DISTRO_NAME. Install Docker Engine (https://docs.docker.com/engine/install/), then run this again."
      fi
      info "Installing Docker with Docker's install script (get.docker.com)..."
      curl -fsSL https://get.docker.com | as_root sh
      ;;
  esac
}

start_docker() {
  if has systemctl && [ -d /run/systemd/system ]; then
    as_root systemctl enable --now docker >/dev/null 2>&1 ||
      warn "Couldn't start Docker with systemctl. Start it with: sudo systemctl start docker"
  elif has rc-service; then
    as_root rc-update add docker default >/dev/null 2>&1 || true
    as_root rc-service docker start >/dev/null 2>&1 ||
      warn "Couldn't start Docker with rc-service. Start it with: sudo rc-service docker start"
  fi
}

ensure_docker() {
  if has docker; then
    ok "Docker is installed: $(docker --version 2>/dev/null | head -1)"
  else
    install_docker
    has docker || fail "Docker didn't install. Install Docker Engine (https://docs.docker.com/engine/install/), then run this again."
    ok "Docker installed"
  fi

  # A server where Docker is installed but stopped gets it started.
  if ! docker_cmd info >/dev/null 2>&1; then
    start_docker
  fi

  if [ "$(id -u)" -ne 0 ] && [[ " $(id -nG) " != *" docker "* ]]; then
    local user
    user="$(id -un)"
    warn "Adding $user to the docker group, so the installer can use Docker without sudo. Members of this group can control Docker, which amounts to root access on this server."
    if has usermod; then
      as_root usermod -aG docker "$user"
    else
      as_root addgroup "$user" docker
    fi
    DOCKER_GROUP_ADDED=true
  fi

  docker_cmd info >/dev/null 2>&1 ||
    fail "Docker is installed, but it isn't running. Start it (usually: sudo systemctl start docker), then run this again."
  ok "Docker is running"
}

# Docker as this user; right after joining the docker group, through sudo
# until the next sign-in.
docker_cmd() {
  if [ "$DOCKER_GROUP_ADDED" = true ]; then
    as_root docker "$@"
  else
    docker "$@" 2>/dev/null || as_root docker "$@"
  fi
}

# ── Docker Compose ───────────────────────────────────────────

compose_version() {
  docker_cmd compose version --short 2>/dev/null | sed 's/^v//' || true
}

# Docker's Compose plugin from its GitHub releases, checked against the
# checksum published next to it.
install_compose_binary() {
  local base="https://github.com/docker/compose/releases/latest/download"
  local file="docker-compose-linux-$ARCH"
  local work expected
  work=$(mktemp -d)
  expected=$(curl -fsSL "$base/$file.sha256" | awk '{print $1}') ||
    fail "Couldn't download Docker Compose's checksum."
  download_checked "$base/$file" "$work/$file" "$expected"
  # Docker looks here before the distribution's own plugin folders.
  as_root mkdir -p /usr/local/lib/docker/cli-plugins
  as_root install -m 755 "$work/$file" /usr/local/lib/docker/cli-plugins/docker-compose
  rm -rf "$work"
}

ensure_compose() {
  local version
  version=$(compose_version)
  if [ -n "$version" ] && version_at_least "$version" "$COMPOSE_MIN"; then
    ok "Docker Compose $version"
    return
  fi
  if [ -n "$version" ]; then
    info "Docker Compose $version is older than $COMPOSE_MIN. Installing a newer one..."
  else
    info "Installing Docker Compose..."
  fi
  install_compose_binary
  version=$(compose_version)
  if [ -z "$version" ] || ! version_at_least "$version" "$COMPOSE_MIN"; then
    fail "Docker Compose still doesn't work after installing it (found: ${version:-none}). See https://docs.docker.com/compose/install/linux/"
  fi
  ok "Docker Compose $version installed"
}

# ── Node.js ──────────────────────────────────────────────────

node_major() {
  local major
  major=$(node --version 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/') || true
  case "$major" in
    '' | *[!0-9]*) echo 0 ;;
    *) echo "$major" ;;
  esac
}

# The official Node.js build for this server, checked against nodejs.org's
# checksums and unpacked into /usr/local.
install_node_binary() {
  local dist="https://nodejs.org/dist/latest-v${NODE_MIN_MAJOR}.x"
  local work tarball expected
  work=$(mktemp -d)
  curl -fsSL "$dist/SHASUMS256.txt" -o "$work/SHASUMS256.txt" ||
    fail "Couldn't download Node.js's checksums from nodejs.org."
  tarball=$(awk -v suffix="-linux-${NODE_ARCH}.tar.gz" \
    'substr($2, length($2) - length(suffix) + 1) == suffix { print $2; exit }' "$work/SHASUMS256.txt")
  [ -n "$tarball" ] || fail "nodejs.org has no Node.js $NODE_MIN_MAJOR for linux-$NODE_ARCH."
  expected=$(awk -v f="$tarball" '$2 == f { print $1; exit }' "$work/SHASUMS256.txt")
  info "Downloading $tarball from nodejs.org..."
  download_checked "$dist/$tarball" "$work/$tarball" "$expected"
  as_root tar -xzf "$work/$tarball" -C /usr/local --strip-components=1 --no-same-owner
  rm -rf "$work"
  export PATH="/usr/local/bin:$PATH"
  hash -r
}

ensure_node() {
  if [ "$(node_major)" -ge "$NODE_MIN_MAJOR" ] && has npx; then
    ok "Node.js $(node --version)"
    return
  fi
  if has node; then
    info "Node.js $(node --version) is older than $NODE_MIN_MAJOR. Installing Node.js $NODE_MIN_MAJOR..."
  else
    info "Installing Node.js $NODE_MIN_MAJOR..."
  fi
  if [ "$DISTRO" = alpine ]; then
    # nodejs.org's builds need glibc; Alpine uses musl.
    pkg_install nodejs npm
  else
    install_node_binary
  fi
  if [ "$(node_major)" -lt "$NODE_MIN_MAJOR" ] || ! has npx; then
    fail "Node.js ${NODE_MIN_MAJOR} isn't first on PATH after installing it (found $(node --version 2>/dev/null || echo none)). Remove the older one or fix PATH, then run this again."
  fi
  ok "Node.js $(node --version) installed"
}

# ── Launch ───────────────────────────────────────────────────

launch() {
  local cmd
  cmd="npx --yes $(printf '%q' "$CLI_PACKAGE") install"
  if [ $# -gt 0 ]; then
    cmd="$cmd $(printf '%q ' "$@")"
  fi

  if [ "${COURSELIT_INSTALL_SKIP_LAUNCH:-}" = 1 ]; then
    ok "Ready. Skipping: $cmd"
    return
  fi

  # The installer asks questions. Under `curl | bash` stdin is the script, so
  # it reads from the terminal instead; with none, print what to run.
  if [ ! -t 0 ]; then
    if (exec </dev/tty) 2>/dev/null; then
      cmd="$cmd </dev/tty"
    else
      warn "There's no terminal to ask questions on, so the installer wasn't started."
      printf '  Run it from a terminal: npx %s install\n' "$CLI_PACKAGE" >&2
      printf '  For scripts, every answer is a flag; see: npx %s install --help\n' "$CLI_PACKAGE" >&2
      if [ "$DOCKER_GROUP_ADDED" = true ]; then
        warn "Sign out and back in first, so that you can use Docker."
      fi
      exit 0
    fi
  fi

  printf '\n%sStarting the CourseLit installer...%s\n\n' "$BOLD" "$RESET" >&2
  if [ "$DOCKER_GROUP_ADDED" = true ]; then
    # The new group applies from the next sign-in; sg applies it now.
    warn "Sign out and back in before you use Docker yourself; the installer gets the docker group now."
    exec sg docker -c "$cmd"
  fi
  exec bash -c "$cmd"
}

main() {
  DOCKER_GROUP_ADDED=false
  detect_platform
  printf '\n%sCourseLit server setup%s %s(%s, %s)%s\n\n' "$BOLD" "$RESET" "$DIM" "$DISTRO_NAME" "$ARCH" "$RESET" >&2
  ensure_tools
  ensure_docker
  ensure_compose
  ensure_node
  launch "$@"
}

main "$@"
