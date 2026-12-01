// A stand-in for Claude Code and Codex in a terminal, started through a small shell file of that name. It says its
// state to Herdr Core as they were seen to (OSC 7501: working, done, blocked with kind "permission" and the question,
// Claude Code's folder-trust question included: a permission "trust this folder"), and records how it was started in
// calls.jsonl beside it. Each message is one turn: "ask" in it asks a permission first (it prints the key that answered), "slow" makes the
// turn last 4 s unless Escape stops it; it prints "did: <the message's first line>" at the end. "trust me" in Claude
// Code's first message opens the trust question first; Down then Enter says yes, Escape says no and ends it.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main();

async function main() {
	const [self, ...args] = process.argv.slice(2);
	const name = path.basename(self);
	const dash = args.indexOf("--");
	const first = dash >= 0 ? args[dash + 1] : undefined;
	fs.appendFileSync(path.join(path.dirname(self), "calls.jsonl"), `${JSON.stringify({ name, args, cwd: process.cwd() })}\n`);
	const emit = (state: string, more: Record<string, string> = {}) => {
		const fields = [`state=${state}`, "app=fake", ...Object.entries(more).map(([k, v]) => `${k}=${k === "msg" ? Buffer.from(v).toString("base64") : v}`)];
		process.stdout.write(`\x1b]7501;${fields.join(":")}\x1b\\`);
	};
	const say = (line: string) => process.stdout.write(`${line}\r\n`);
	// Keys go to whoever waits for one; otherwise they are typed text, a message at each Enter.
	let waiting: ((k: string) => void) | undefined;
	let typed = "";
	const queue: string[] = [];
	let wake: (() => void) | undefined;
	const key = () => new Promise<string>((r) => (waiting = r));
	process.stdin.setRawMode?.(true);
	process.stdin.setEncoding("utf8");
	process.stdin.on("data", (d: string) => {
		if (waiting) {
			const w = waiting;
			waiting = undefined;
			return w(d);
		}
		for (const ch of d.replace(/\x1b\[20[01]~/g, "")) {
			if (ch !== "\r" && ch !== "\n") typed += ch;
			else if (typed.trim()) {
				queue.push(typed);
				typed = "";
				wake?.();
			}
		}
	});

	say(`fake ${name} ready${args.includes("-c") || args.includes("resume") ? ", resumed the last conversation" : ""}`);
	if (name === "claude" && first?.includes("trust me")) {
		say("Do you trust the files in this folder?");
		emit("blocked", { kind: "permission", msg: "trust this folder" });
		let k = "";
		while (!k.includes("\r") && k !== "\x1b") k += await key();
		if (k === "\x1b" || !/\x1b[[O]B/.test(k)) {
			say("not trusted");
			process.exit(1);
		}
		say("trusted");
	}
	emit("idle");
	if (first) queue.push(first);
	for (;;) {
		const text = queue.shift();
		if (text === undefined) {
			await new Promise<void>((r) => (wake = r));
			continue;
		}
		const line = text.split("\n")[0];
		emit("working");
		say(`working on: ${line}`);
		if (/\bask\b/.test(text)) {
			emit("blocked", { kind: "permission", msg: "approve Bash: touch x" });
			const k = await key();
			emit("working");
			say(k === "\x1b" ? "refused" : `allowed (${JSON.stringify(k)})`);
		}
		if (text.includes("slow")) {
			const k = await Promise.race([key(), new Promise<string>((r) => setTimeout(() => r(""), 4000))]);
			waiting = undefined;
			if (k === "\x1b") {
				say("interrupted");
				emit("done");
				continue;
			}
		} else await new Promise((r) => setTimeout(r, 300));
		say(`did: ${line}`);
		emit("done");
	}
}

/** Make the shell files `claude` and `codex` in `dir`, which run this fake with the node that runs the tests. */
export function install(dir: string): void {
	fs.mkdirSync(dir, { recursive: true });
	for (const name of ["claude", "codex"])
		fs.writeFileSync(path.join(dir, name), `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(import.meta.url)}" "$0" "$@"\n`, { mode: 0o755 });
}

/** How the fakes were started, in order. */
export const calls = (dir: string): { name: string; args: string[]; cwd: string }[] =>
	fs.existsSync(path.join(dir, "calls.jsonl")) ? fs.readFileSync(path.join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
