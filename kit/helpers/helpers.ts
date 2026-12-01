// The helpers extension's program, run by `pp ext on` (`check`), and the small pieces its pi part shares with it. No
// program of ours wraps a helper session: the agent's extension follows it through Herdr Core (extension.ts).
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

export type Kind = "pi" | "claude" | "codex";
export const KINDS: Record<Kind, string> = { pi: "pi", claude: "Claude Code", codex: "Codex" };

/** A session opens only when the machine has this much memory free: 1 GB for everything else, and half a GB for it. */
export const neededMB = () => Number(process.env.PI_PERSONAL_HELPERS_MB) || 1536;

/** A command's absolute path on this PATH, or nothing. */
export function onPath(command: string, PATH = process.env.PATH ?? ""): string | undefined {
	for (const dir of PATH.split(path.delimiter).filter(Boolean)) {
		const p = path.join(dir, command);
		try {
			fs.accessSync(p, fs.constants.X_OK);
			if (fs.statSync(p).isFile()) return p;
		} catch {}
	}
	return undefined;
}

/**
 * The memory a new program could use, in MB. On Linux Node's freemem is MemAvailable. On macOS it counts free pages
 * only, which would refuse nearly every session: vm_stat's free, inactive and purgeable pages are what the system gives
 * back when asked ("Mach Virtual Memory Statistics: (page size of 16384 bytes)", then "Pages free:  12345." lines).
 */
export function freeMB(): number {
	if (process.platform === "darwin")
		try {
			const text = execFileSync("vm_stat", { encoding: "utf8", timeout: 3000 });
			const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 4096);
			const pages = (label: string) => Number(new RegExp(`^Pages ${label}:\\s+(\\d+)\\.`, "m").exec(text)?.[1] ?? 0);
			return Math.floor(((pages("free") + pages("inactive") + pages("purgeable")) * page) / 2 ** 20);
		} catch {}
	return Math.floor(os.freemem() / 2 ** 20);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
	if (process.argv[2] === "check") {
		const kinds = ["pi", ...(["claude", "codex"] as const).filter((k) => onPath(k)).map((k) => KINDS[k])];
		console.log(`ok    helper sessions can run: ${kinds.join(", ")}`);
		console.log(`note  try: "open a session to build a small web page for my club"`);
	} else {
		console.log(`helpers has nothing to do here: ask your agent "how are my sessions doing?"`);
		process.exit(2);
	}
}
