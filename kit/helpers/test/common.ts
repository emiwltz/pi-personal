// What the helpers tests share: an agent "main" on the fake model, in an isolated Herdr Core, with fakes of Claude Code
// and Codex on its PATH; the phone (a command as a channel runs it); messages as Telegram writes them; waiting for a
// condition; and the sessions' reports that reached the agent's port.
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as port from "../../../core/port.ts";
import { CLI, type Env, setup, sleep } from "../../../test/helpers.ts";
import { install } from "./fake-agent.ts";

export const until = async (pred: () => boolean, ms = 30_000, what = "a condition") => {
	for (const end = Date.now() + ms; !pred(); await sleep(100)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
};

/** The test's own Herdr Core, asked directly. */
export function hc(t: Env, args: string[]): any {
	if (!t.env.HC_SESSION?.startsWith("pt")) throw new Error("refusing to call hc outside an isolated Herdr Core");
	const sep = args.indexOf("--");
	const full = sep < 0 ? [...args, "--json"] : [...args.slice(0, sep), "--json", ...args.slice(sep)];
	const out = execFileSync("hc", full, { env: t.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 }).trim();
	return out ? JSON.parse(out) : {};
}
/** The live terminals of this agent's sessions, by name. */
export const sessions = (t: Env): { name: string; address: string; status?: { state?: string } }[] => (hc(t, ["ls"]).terminals ?? []).filter((x: { name?: string }) => x.name?.startsWith("main-"));
export const terminal = (t: Env, name: string) => hc(t, ["get", `main-${name}`]);

/** The sessions' reports since `from`, as written into the port (taken/ or still in inbox/). */
export function reports(P: string, from: number): { id: string; text: string; conversation?: string; from?: unknown }[] {
	const taken = port.events(P, from).events.filter((e) => e.type === "taken" && String(e.id).startsWith("helper-")).map((e) => String(e.id));
	const waiting = fs.readdirSync(path.join(P, "inbox")).filter((f) => f.startsWith("helper-")).map((f) => f.replace(/\.json$/, ""));
	return [...new Set([...taken, ...waiting])].map((id) => {
		for (const d of ["taken", "inbox"])
			try {
				return JSON.parse(fs.readFileSync(path.join(P, d, `${id}.json`), "utf8"));
			} catch {}
		return { id, text: "" };
	});
}

export const OWNER = { name: "Sam", id: "Telegram user 4242", owner: true };
const has = (e: port.Seen, id: string) => ((e.refs as port.Ref[] | undefined) ?? []).some((r) => r.id === id);
/** The agent's message that calls these tools, for the fake model. */
export const calls = (...cs: [string, object][]) => `calls: ${JSON.stringify(cs)}`;

export interface Agent {
	t: Env;
	P: () => string;
	folder: string;
	bin: string; // where the fakes are, and their calls.jsonl
	phone: (words: string[]) => Promise<{ code: number; out: string }>;
	/** A message as Telegram writes it (the owner's by default); what was said in answer, and how long it took. */
	ask: (text: string, opts?: { conversation?: string; message?: number; sender?: object | null }) => Promise<{ id: string; said: string; ms: number }>;
	/** The one report whose id ends with `key` for session `name`, once it is there and nothing else came for 3 s. */
	report: (from: number, name: string, key: string, ms?: number) => Promise<{ id: string; text: string; conversation?: string; from?: unknown }>;
}

/** An isolated Herdr Core with an agent "main" on the fake model, helpers turned on from the phone. `mb` is the memory a
 * session needs (PI_PERSONAL_HELPERS_MB): set before the core starts, since the agent gets the core's environment. */
export async function agent(name: string, opts: { mb?: string; before?: (folder: string) => void } = {}): Promise<Agent> {
	process.env.PI_PERSONAL_HELPERS_MB = opts.mb ?? "1";
	let t: Env;
	try {
		t = await setup(name);
	} finally {
		delete process.env.PI_PERSONAL_HELPERS_MB;
	}
	const folder = path.join(t.dir, "agents", "main");
	const bin = path.join(t.dir, "bin");
	install(bin);
	t.env.PATH = `${bin}:${t.env.PATH}`; // the agent's PATH (pp passes it on), which its sessions get
	const P = () => t.portOf("main");
	if ((await t.cli("init", "main", folder, "--model", "fake/echo-1")).code !== 0) throw new Error("init failed");
	opts.before?.(folder);
	if ((await t.cli("start", "main")).code !== 0) throw new Error("start failed");
	const phone = (words: string[]) =>
		new Promise<{ code: number; out: string }>((resolve) => {
			const child = spawn(process.execPath, [CLI, "remote", "main", "--", ...words], { env: { ...t.env, PI_PERSONAL_CHANNEL: "telegram", PI_PERSONAL_REMOTE_ID: `h-${Date.now()}` } });
			let out = "";
			child.stdout.on("data", (b) => (out += b));
			child.stderr.on("data", (b) => (out += b));
			child.stdin.end();
			child.on("close", (code) => resolve({ code: code ?? 1, out }));
		});
	const on = await phone(["ext", "on", "helpers"]);
	if (on.code !== 0) throw new Error(`ext on helpers failed: ${on.out}`);
	let n = 0;
	const ask: Agent["ask"] = async (text, o = {}) => {
		const id = `tg-${++n}`;
		const from = port.end(P());
		const t0 = Date.now();
		const sender = o.sender === undefined ? OWNER : o.sender;
		port.submit(P(), { id, text, conversation: o.conversation ?? "telegram:4242", from: { message: o.message ?? 77 }, ...(sender ? { sender } : {}) } as port.Message);
		await t.waitEvent("main", from, (e) => e.type === "settled" && has(e, id), 60_000);
		const said = port.events(P(), from).events.filter((e) => e.type === "message" && has(e, id)).map((e) => String(e.text));
		return { id, said: said.join("\n"), ms: Date.now() - t0 };
	};
	const report: Agent["report"] = async (from, name, key, ms = 60_000) => {
		const mine = () => reports(P(), from).filter((r) => r.id.startsWith(`helper-${name}-`));
		await until(() => mine().some((r) => r.id.endsWith(`-${key}`)), ms, `the report ${key} of ${name}`);
		await sleep(3000);
		if (mine().length !== 1) throw new Error(`${mine().length} reports of ${name}: ${JSON.stringify(mine())}`);
		return mine()[0];
	};
	return { t, P, folder, bin, phone, ask, report };
}
