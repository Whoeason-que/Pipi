#!/usr/bin/env bash
# Run the browser suite of the Pipi benchmark in an isolated home.
# Requires a Linux graphical session and the repository's Vite fixture server.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != Linux || -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
  echo "The browser benchmark needs a Linux graphical session." >&2
  exit 1
fi

tasks=${PIPI_BENCH_TASKS:-benchmarks/tasks/browser.json}
source_home=${PIPI_BENCH_SOURCE_HOME:-${PIPI_HOME:-$HOME/.pipi}}
source_agent=${PIPI_BENCH_SOURCE_AGENT:-Pipi}
target_dir=${PIPI_BENCH_TARGET_DIR:-target/pipi-desktop}
stamp=$(date +%Y%m%d-%H%M%S)
results=${PIPI_BENCH_RESULTS:-benchmarks/results/$stamp-browser}
eval_root=$(mktemp -d -t pipi-browser-bench.XXXXXX)
vite_pid=

cleanup() {
  if [[ -n "$vite_pid" ]]; then
    kill "$vite_pid" 2>/dev/null || true
    wait "$vite_pid" 2>/dev/null || true
  fi
  rm -f "$eval_root/home/settings.json"
  if [[ "${PIPI_BENCH_KEEP:-0}" == "1" ]]; then
    echo "kept evaluation home: $eval_root" >&2
  else
    rm -rf "$eval_root"
  fi
}
trap cleanup EXIT

mkdir -p "$eval_root/home" "$eval_root/workspace" "$eval_root/results"
install -m 600 "$source_home/settings.json" "$eval_root/home/settings.json"
[[ -f "$source_home/agents/$source_agent/agent.json" ]] || {
  echo "missing source agent: $source_home/agents/$source_agent/agent.json" >&2
  exit 1
}

if curl -fsS http://127.0.0.1:1420/ui-tests/browser-eval/ >/dev/null 2>&1; then
  echo "reusing the fixture server already listening on 1420"
else
  log_file="$eval_root/vite.log"
  (cd apps/tauri && exec ./node_modules/.bin/vite --host 127.0.0.1 --port 1420 --strictPort >"$log_file" 2>&1) &
  vite_pid=$!
  ready=false
  for _ in {1..60}; do
    if ! kill -0 "$vite_pid" 2>/dev/null; then
      cat "$log_file" >&2
      exit 1
    fi
    if curl -fsS http://127.0.0.1:1420/ui-tests/browser-eval/ >/dev/null 2>&1; then
      ready=true
      break
    fi
    sleep 0.2
  done
  [[ "$ready" == true ]] || { cat "$log_file" >&2; exit 1; }
fi

echo "tasks: $tasks"
echo "results: $results"
export PIPI_HOME="$eval_root/home"
export PIPI_EVAL_TASKS="$tasks"
export PIPI_EVAL_OUTPUT="$eval_root/results"
export PIPI_EVAL_WORKSPACE="$eval_root/workspace"
export PIPI_EVAL_MODEL_SOURCE="$source_home/agents/$source_agent/agent.json"
CARGO_TARGET_DIR="$target_dir" cargo run --manifest-path apps/tauri/Cargo.toml -p pipi --example browser_agent_eval --offline

mkdir -p "$results"
cp -r "$eval_root/results/." "$results"/
python3 benchmarks/grade_browser.py --tasks "$tasks" --results "$results"
