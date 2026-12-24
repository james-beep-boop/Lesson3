#!/usr/bin/env bash
# Sourced by install.sh, update.sh and go-back.sh before they change anything. The caller defines die.
#
# Lesson3 needs `docker compose config --no-env-resolution` (Docker Compose 2.24, which comes with
# Ubuntu 24.04). Docker Compose 2.18 does not have it, and update.sh used to find that out near the
# end, after the new version was already open (#1166). This asks the server's own Compose whether it
# works, rather than comparing version numbers.

# $1: a Compose file of this installation or release bundle, which must exist.
require_compose_no_env_resolution() {
  command -v docker >/dev/null 2>&1 || die "'docker' is required"
  if ! docker compose -f "$1" config --no-env-resolution --images >/dev/null 2>&1; then
    die "This server's Docker Compose is too old. Content Manager needs Ubuntu 24.04 or later with Docker Compose 2.24 or newer."
  fi
}
