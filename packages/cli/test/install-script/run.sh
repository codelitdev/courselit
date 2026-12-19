#!/usr/bin/env bash
# Runs install.sh in fresh containers of each supported distribution, then
# checks that Docker, Compose and Node.js work and that the installer starts.
# The containers use this machine's Docker daemon through its socket, so no
# daemon runs inside them. Slow (it installs real packages), so it isn't part
# of `bun test`:
#
#   packages/cli/test/install-script/run.sh [image ...]
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/../../install.sh"
images=("$@")
[ ${#images[@]} -gt 0 ] || images=(ubuntu:24.04 debian:12 amazonlinux:2023 fedora:41 rockylinux:9 alpine:3.23)

# Expanded inside the container.
# shellcheck disable=SC2016
check='
set -e
export PATH="/usr/local/bin:$PATH"
docker compose version --short
node --version
npx --yes "${COURSELIT_CLI_PACKAGE:-courselit@next}" --version
'

failed=()
for image in "${images[@]}"; do
  echo "=== $image"
  if docker run --rm -i \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$script:/install.sh:ro" \
    -e COURSELIT_INSTALL_SKIP_LAUNCH=1 \
    "$image" sh -c "command -v bash >/dev/null || apk add -q --no-cache bash curl >/dev/null; bash -c 'bash /install.sh' && bash -c '$check'" </dev/null; then
    echo "=== $image: passed"
  else
    echo "=== $image: FAILED"
    failed+=("$image")
  fi
done

# A user with sudo instead of root: joins the docker group.
echo "=== ubuntu:24.04 as a sudo user"
if docker run --rm -i \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$script:/install.sh:ro" \
  -e COURSELIT_INSTALL_SKIP_LAUNCH=1 \
  ubuntu:24.04 bash -c '
    set -e
    apt-get update -qq && apt-get install -y -qq sudo >/dev/null
    useradd -m -s /bin/bash admin
    echo "admin ALL=(ALL) NOPASSWD:ALL" >/etc/sudoers.d/admin
    su admin -c "bash /install.sh"
    id -nG admin | grep -qw docker
    echo "admin is in the docker group"
  ' </dev/null; then
  echo "=== sudo user: passed"
else
  echo "=== sudo user: FAILED"
  failed+=("ubuntu:24.04 (sudo user)")
fi

# Too little memory: stops before installing anything.
echo "=== ubuntu:24.04 with 512 MB"
if out="$(docker run --rm --memory 512m -v "$script:/install.sh:ro" ubuntu:24.04 bash /install.sh 2>&1 </dev/null)"; then
  echo "=== 512 MB: FAILED (the script went on)"
  failed+=("ubuntu:24.04 (512 MB)")
elif grep -q "too little to set it up" <<<"$out" && ! grep -q "Installing" <<<"$out"; then
  echo "=== 512 MB: passed"
else
  echo "$out"
  echo "=== 512 MB: FAILED"
  failed+=("ubuntu:24.04 (512 MB)")
fi

if [ ${#failed[@]} -gt 0 ]; then
  echo "Failed: ${failed[*]}"
  exit 1
fi
echo "All passed."
