import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rmdir, unlink } from "node:fs/promises";
import { constants } from "node:os";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Keep this script fixed. Every path and preview argument arrives separately as Bash arguments.
const launchInWsl = `
bundle="$1"
node_override="$2"
shift 2

supports_node() {
  local version
  [[ -x "$1" ]] || return 1
  version="$("$1" --version 2>/dev/null)" || return 1
  [[ "$version" =~ ^v([0-9]+)\\. ]] && (( BASH_REMATCH[1] >= 22 ))
}

if [[ -n "$node_override" ]]; then
  if [[ "$node_override" != /* ]] || ! supports_node "$node_override"; then
    printf '%s\\n' 'ROUTERLM_WSL_NODE must point to an absolute Linux path for Node.js 22 or newer.' >&2
    exit 1
  fi
  node_program="$node_override"
else
  node_program="$(type -P node)"
  if ! supports_node "$node_program"; then
    node_program=""
    for candidate in "\${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/node; do
      if supports_node "$candidate"; then
        node_program="$candidate"
        break
      fi
    done
  fi
  if [[ -z "$node_program" ]]; then
    printf '%s\\n' 'Node.js 22 or newer was not found in WSL. Set ROUTERLM_WSL_NODE to its Linux path.' >&2
    exit 1
  fi
fi

normalize_input_path() {
  case "$1" in
    -|/*) input_path="$1" ;;
    [A-Za-z]:*|\\\\*) input_path="$(wslpath -a -u "$1")" || exit 1 ;;
    *) input_path="\${1//\\\\//}" ;;
  esac
}

preview_args=()
while (( $# )); do
  case "$1" in
    --)
      preview_args+=("$@")
      break
      ;;
    --file)
      preview_args+=("$1")
      shift
      if (( $# )); then
        normalize_input_path "$1"
        preview_args+=("$input_path")
        shift
      fi
      ;;
    --file=*)
      normalize_input_path "\${1#--file=}"
      preview_args+=("--file=$input_path")
      shift
      ;;
    *)
      preview_args+=("$1")
      shift
      ;;
  esac
done

if [[ -f .env.local ]]; then
  exec "$node_program" --env-file=.env.local "$bundle" "\${preview_args[@]}"
fi
exec "$node_program" "$bundle" "\${preview_args[@]}"
`;

function invokeWsl(repo: string, bundle: string, args: readonly string[]): Promise<number> {
  const distro = process.env.ROUTERLM_WSL_DISTRO?.trim() || "Ubuntu";
  const node = process.env.ROUTERLM_WSL_NODE?.trim() || "";
  const wsl = join(process.env.SystemRoot || "C:\\Windows", "System32", "wsl.exe");
  return new Promise((resolve, reject) => {
    const child = spawn(wsl, [
      "--distribution", distro, "--exec", "/bin/bash", "-lc", launchInWsl,
      "routerlm-preview-wsl", bundle, node, ...args,
    ], { cwd: repo, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    child.once("close", (code, signal) => resolve(code ?? (signal ? 128 + constants.signals[signal] : 1)));
  });
}

async function main(): Promise<number> {
  if (process.platform !== "win32") {
    throw new Error("Run the WSL preview launcher from Windows. Inside Linux, use pnpm routerlm:preview.");
  }
  const repo = fileURLToPath(new URL("../", import.meta.url));
  const exports = join(repo, "training", "data", "exports", "routerlm-catalog-preview");
  await mkdir(exports, { recursive: true });
  const invocation = await mkdtemp(join(exports, "wsl-"));
  const bundle = join(invocation, "preview.mjs");
  try {
    await build({
      absWorkingDir: repo,
      entryPoints: ["scripts/routerlm-preview.ts"],
      outfile: bundle,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      external: ["yaml"],
    });
    const linuxBundle = relative(repo, bundle).split(sep).join("/");
    return await invokeWsl(repo, linuxBundle, process.argv.slice(2));
  } finally {
    try {
      await unlink(bundle);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rmdir(invocation);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not run the RouterLM preview in WSL.");
  process.exitCode = 1;
}
