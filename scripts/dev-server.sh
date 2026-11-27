#!/usr/bin/env bash
# 后台启动 / 停止本仓库的 Docusaurus 开发服务。
# 由 make dev / make stop 调用。只结束本仓库拉起的进程。
# make dev 若发现本仓库服务已在运行，会先停掉再启动，且不打开浏览器。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

PORT="${DEV_PORT:-3000}"
RUN_DIR="$ROOT/.dev"
PID_FILE="$RUN_DIR/docusaurus.pid"
LOG_FILE="$RUN_DIR/docusaurus.log"

listener_pids() {
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null || true
}

process_cwd() {
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1 || true
}

process_args() {
  ps -o args= -p "$1" 2>/dev/null || true
}

pgid_of() {
  ps -o pgid= -p "$1" 2>/dev/null | tr -d '[:space:]' || true
}

ppid_of() {
  ps -o ppid= -p "$1" 2>/dev/null | tr -d '[:space:]' || true
}

is_alive() {
  kill -0 "$1" 2>/dev/null
}

is_ours() {
  local cwd
  cwd="$(process_cwd "$1")"
  [[ "$cwd" == "$ROOT" || "$cwd" == "$ROOT"/* ]]
}

# 结束 pid 及其子进程。不按进程组杀，避免误伤前台启动时的登录 shell。
kill_tree() {
  local pid="$1" child children
  children="$(pgrep -P "$pid" 2>/dev/null || true)"
  for child in $children; do
    kill_tree "$child"
  done
  kill -TERM "$pid" 2>/dev/null || true
}

wait_dead() {
  local pid="$1" i
  for i in $(seq 1 25); do
    is_alive "$pid" || return 0
    sleep 0.2
  done
  return 1
}

force_kill() {
  local pid="$1"
  kill -KILL "$pid" 2>/dev/null || true
  local child children
  children="$(pgrep -P "$pid" 2>/dev/null || true)"
  for child in $children; do
    force_kill "$child"
  done
}

# 我们用 setsid 拉起时，pid 就是进程组组长，可以整组结束。
# 用户在终端里直接 yarn start 时，组长可能是 shell，只结束 yarn/node 树。
stop_pid() {
  local pid="$1" pgid
  is_alive "$pid" || return 0
  pgid="$(pgid_of "$pid")"
  if [[ -n "$pgid" && "$pid" == "$pgid" ]]; then
    kill -TERM -"$pgid" 2>/dev/null || kill_tree "$pid"
  else
    kill_tree "$pid"
  fi
  if ! wait_dead "$pid"; then
    if [[ -n "$pgid" && "$pid" == "$pgid" ]]; then
      kill -KILL -"$pgid" 2>/dev/null || true
    fi
    force_kill "$pid"
  fi
}

# 从监听进程往上找到本仓库的 yarn / docusaurus，停在 shell 之前。
stop_listener() {
  local pid="$1" current parent args
  current="$pid"
  while [[ -n "$current" && "$current" != "0" && "$current" != "1" ]]; do
    parent="$(ppid_of "$current")"
    args="$(process_args "$parent")"
    case "$args" in
      *yarn*|*docusaurus*)
        if is_ours "$parent"; then
          current="$parent"
          continue
        fi
        ;;
    esac
    break
  done
  stop_pid "$current"
}

server_ready() {
  curl -gfs -o /dev/null --max-time 2 "http://[::1]:${PORT}/" 2>/dev/null \
    || curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:${PORT}/" 2>/dev/null
}

wait_port_free() {
  local i busy
  for i in $(seq 1 50); do
    busy="$(listener_pids | head -1 || true)"
    if [[ -z "$busy" ]]; then
      return 0
    fi
    sleep 0.2
  done
  return 1
}

cmd_start() {
  mkdir -p "$RUN_DIR"

  local old="" busy="" restart=0
  if [[ -f "$PID_FILE" ]]; then
    old="$(tr -d '[:space:]' <"$PID_FILE" || true)"
    if [[ -n "$old" ]] && is_alive "$old"; then
      restart=1
    else
      rm -f "$PID_FILE"
    fi
  fi

  busy="$(listener_pids | head -1 || true)"
  if [[ -n "$busy" ]]; then
    if is_ours "$busy"; then
      restart=1
    else
      echo "端口 ${PORT} 已被其他进程占用 pid ${busy}"
      exit 1
    fi
  fi

  if [[ "$restart" -eq 1 ]]; then
    echo "开发服务已在运行，先停止再启动"
    cmd_stop
    if ! wait_port_free; then
      busy="$(listener_pids | head -1 || true)"
      echo "停止后端口 ${PORT} 仍被占用 pid ${busy}"
      exit 1
    fi
  fi

  python3 - "$PORT" "$PID_FILE" "$LOG_FILE" <<'PY'
import os
import subprocess
import sys

port, pidfile, logfile = sys.argv[1:]
env = os.environ.copy()
env["BROWSER"] = "none"
log = open(logfile, "wb", buffering=0)
proc = subprocess.Popen(
    ["yarn", "start", "--port", port, "--no-open"],
    stdin=subprocess.DEVNULL,
    stdout=log,
    stderr=subprocess.STDOUT,
    start_new_session=True,
    env=env,
)
with open(pidfile, "w") as fh:
    fh.write(str(proc.pid))
PY

  local pid i
  pid="$(cat "$PID_FILE")"
  echo "正在启动开发服务 pid ${pid}"
  echo "日志 ${LOG_FILE}"

  trap 'echo; echo "启动被中断"; stop_pid "$pid"; rm -f "$PID_FILE"; exit 130' INT TERM

  for i in $(seq 1 180); do
    if server_ready; then
      trap - INT TERM
      echo "开发服务已就绪 http://localhost:${PORT}"
      exit 0
    fi
    if ! is_alive "$pid"; then
      echo "开发服务启动失败，日志末尾："
      tail -40 "$LOG_FILE" || true
      exit 1
    fi
    if (( i % 15 == 0 )); then
      echo "仍在启动... (${i}s)"
    fi
    sleep 1
  done

  echo "等待开发服务超时，请查看 ${LOG_FILE}"
  exit 1
}

cmd_stop() {
  local stopped=0 pid listen
  if [[ -f "$PID_FILE" ]]; then
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "${pid}" ]] && is_alive "$pid"; then
      stop_pid "$pid"
      stopped=1
    fi
    rm -f "$PID_FILE"
  fi

  for listen in $(listener_pids); do
    if is_ours "$listen"; then
      stop_listener "$listen"
      stopped=1
    fi
  done

  if [[ "$stopped" -eq 1 ]]; then
    echo "开发服务已停止"
  else
    echo "开发服务未在运行"
  fi
}

case "${1:-}" in
  start) cmd_start ;;
  stop) cmd_stop ;;
  *)
    echo "usage: $0 start|stop" >&2
    exit 1
    ;;
esac
