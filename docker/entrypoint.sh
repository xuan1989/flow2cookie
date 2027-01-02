#!/usr/bin/env bash
set -euo pipefail

export DISPLAY="${DISPLAY:-:99}"

if [ "${ENABLE_NOVNC:-false}" = "true" ]; then
  SCREEN_GEOM="${VNC_RESOLUTION:-1280x800x24}"
  NOVNC_PORT="${NOVNC_INTERNAL_PORT:-6080}"
  VNC_PORT="${VNC_INTERNAL_PORT:-5900}"

  rm -f /tmp/.X99-lock /tmp/.X11-unix/X99

  echo "[entrypoint] Starting Xvfb on ${DISPLAY} (${SCREEN_GEOM})..."
  Xvfb "${DISPLAY}" -screen 0 "${SCREEN_GEOM}" -ac +extension GLX +render -noreset >/tmp/xvfb.log 2>&1 &
  sleep 1

  echo "[entrypoint] Starting fluxbox window manager..."
  fluxbox >/tmp/fluxbox.log 2>&1 &

  VNC_AUTH_ARGS="-nopw"
  if [ -n "${NOVNC_PASSWORD:-}" ]; then
    x11vnc -storepasswd "${NOVNC_PASSWORD}" /tmp/x11vnc.pass >/dev/null 2>&1
    VNC_AUTH_ARGS="-rfbauth /tmp/x11vnc.pass"
  else
    echo "[entrypoint] WARNING: NOVNC_PASSWORD is empty. Bind port 6080 to 127.0.0.1 or set NOVNC_PASSWORD."
  fi

  echo "[entrypoint] Starting x11vnc on localhost:${VNC_PORT}..."
  # shellcheck disable=SC2086
  x11vnc -display "${DISPLAY}" -forever -shared -rfbport "${VNC_PORT}" -localhost ${VNC_AUTH_ARGS} >/tmp/x11vnc.log 2>&1 &

  echo "[entrypoint] Starting noVNC websockify on :${NOVNC_PORT}..."
  websockify --web=/usr/share/novnc "${NOVNC_PORT}" "127.0.0.1:${VNC_PORT}" >/tmp/websockify.log 2>&1 &
fi

exec "$@"
