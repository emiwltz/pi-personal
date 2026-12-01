// An agent's extensions, as pi itself sees them: the extensions in its folder (.pi/extensions/), the pi packages it or
// every agent has, and the skills; and the extensions that ship with Pi-Personal (kit/), on or off. Pi-Personal keeps
// no list of its own: pi's resolver says what there is and what is on, and turning one off or on writes what `pi
// config` writes, with pi's own settings writer. Adding, removing and updating run pi's own package commands. A shipped
// extension is on where it is plugged: its folder as a pi package of the agent, its channel in pi-personal.json. The
// home screen (`pp`), `pp ext`, `pp remote ... ext` and the guide share these functions.
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { type Agent, type AgentRecord, editSettings, kit, preparePi, readSettings, type Shipped, turnOn as plugChannel } from "./agents.ts";
import { piDir, realOr } from "./paths.ts";
import { extProgram, piCli, programCheck } from "./runner.ts";

type Kind = "extensions" | "skills";
/** One thing pi loads, as its resolver reports it. */
interface Resource {
	path: string;
	enabled: boolean;
	type: Kind;
	metadata: { source: string; scope: "user" | "project"; origin: "top-level" | "package"; baseDir?: string; packageRoot?: string };
}
export interface Extension {
	name: string;
	kind: "shipped" | "extension" | "package" | "skill";
	every: boolean; // for every agent of this machine (Pi-Personal's pi settings); else this agent's folder only
	on: boolean;
	source?: string; // a package's, as pi's settings name it
	version?: string;
	description?: string;
	path: string;
	resources: Resource[];
	// a shipped extension's: what it needs, whether the guide offers it first, and its parts, each on or off
	needs?: string[];
	suggested?: boolean;
	pi?: { on: boolean };
	channel?: { on: boolean; own?: boolean }; // own: the person's own program under that name, not the shipped one
}

async function pi(agent: AgentRecord) {
	preparePi(); // Pi-Personal's pi settings, which trust the agents' folders
	const { DefaultPackageManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
	const settings = SettingsManager.create(agent.folder, piDir());
	return { settings, packages: new DefaultPackageManager({ cwd: agent.folder, agentDir: piDir(), settingsManager: settings }) };
}

const readJson = (file: string): Record<string, any> | undefined => {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
};
/** A skill's one-line description, from the front matter of its SKILL.md. */
const said = (file: string) => {
	try {
		return /^description:\s*(.+)$/m.exec(fs.readFileSync(file, "utf8").split(/^---\s*$/m)[1] ?? "")?.[1].trim();
	} catch {
		return undefined;
	}
};

/** Everything pi would load for this agent, one row per extension, package or skill, packages first. */
export async function list(agent: AgentRecord): Promise<Extension[]> {
	const { packages } = await pi(agent);
	const resolved = await packages.resolve(async () => "skip"); // nothing missing is installed by looking
	const rows = new Map<string, Extension>();
	// A shipped extension's pi part is the package whose folder is its folder (pi keeps the path relative to its settings).
	const shipped = kit();
	const kitDirs = new Map(shipped.map((k) => [realOr(k.dir), k.name]));
	for (const type of ["extensions", "skills"] as const)
		for (const r of resolved[type] as Omit<Resource, "type">[]) {
			const m = r.metadata;
			const ours = m.origin === "package" && m.packageRoot ? kitDirs.get(realOr(m.packageRoot)) : undefined;
			const key = ours ? `kit:${ours}` : m.origin === "package" ? `${m.scope}:${m.source}` : r.path;
			let x = rows.get(key);
			if (!x) {
				if (m.origin === "package") {
					const p = readJson(path.join(m.packageRoot ?? "", "package.json"));
					x = { name: p?.name ?? m.source, kind: "package", source: m.source, version: p?.version, description: p?.description, path: m.packageRoot ?? r.path, every: m.scope === "user", on: false, resources: [] };
				} else {
					// .pi/extensions/<name>/index.ts or .pi/extensions/<name>.ts; .pi/skills/<name>/SKILL.md
					const here = path.relative(m.baseDir ?? path.dirname(r.path), r.path).split(path.sep);
					const name = (type === "skills" || here.length > 2 ? here.at(-2) : here.at(-1)?.replace(/\.[jt]s$/, "")) ?? r.path;
					x = { name, kind: type === "skills" ? "skill" : "extension", description: type === "skills" ? said(r.path) : undefined, path: r.path, every: m.scope === "user", on: false, resources: [] };
				}
				rows.set(key, x);
			}
			x.resources.push({ ...r, type });
			x.on ||= r.enabled;
		}
	let settings: ReturnType<typeof readSettings> = {};
	try {
		settings = readSettings(agent.folder);
	} catch {} // a broken settings file is said by status and doctor; its channels count as off here
	const kitRows = shipped.map((k): Extension => {
		const plugged = rows.get(`kit:${k.name}`);
		rows.delete(`kit:${k.name}`);
		const ch = settings.channels?.[k.name];
		const parts = { ...(k.pi ? { pi: { on: !!plugged?.on } } : {}), ...(k.channel ? { channel: ch?.command ? { on: false, own: true } : { on: !!ch && ch.enabled !== false } } : {}) };
		const on = (k.pi || k.channel) && (!parts.pi || parts.pi.on) && (!parts.channel || parts.channel.on);
		return { name: k.name, kind: "shipped", every: plugged?.every ?? false, on, description: k.description, path: k.dir, resources: plugged?.resources ?? [], needs: k.needs, suggested: k.suggested, ...parts };
	});
	const order = { shipped: 0, package: 1, extension: 2, skill: 3 };
	return [...kitRows, ...rows.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
}

/** A channel of that name with a command of the person's own is theirs: never checked, plugged or unplugged here. */
const OWN = (name: string) => `${name} is a channel of your own here, with its own command: the one that ships cannot take its place while it is there`;

/** The kit's identity card of a shipped row. */
const cardOf = (x: Extension): Shipped => {
	const k = kit().find((y) => y.name === x.name);
	if (!k) throw new Error(`${x.name} no longer ships with this installation`);
	return k;
};

/**
 * Turn a shipped extension on, and first what it needs (depth first, each once). Every one is checked before anything
 * changes (its program's `check`; at a terminal, a failed check runs its `setup`, then checks again): one that fails
 * leaves everything as it was, and says what to do. Then each is plugged: its folder as a pi package for this agent
 * (pi's own `install -l`), its channel turned on in pi-personal.json; one pi cannot add stops there, and those before
 * it stay on and are said. Applying it (a restart, a channel started) is the caller's, even when `ok` is false: `pi`
 * says the agent must restart to load it, `channel` that a channel changed.
 */
export async function turnOn(agent: Agent, name: string, setup = false): Promise<{ ok: boolean; said: string[]; pi: boolean; channel: boolean }> {
	const all = (await list(agent)).filter((x) => x.kind === "shipped");
	const turning: { x: Extension; by?: string }[] = [];
	const seen = new Set<string>();
	const visit = (n: string, by?: string) => {
		if (seen.has(n)) return; // also ends a loop of needs
		seen.add(n);
		const x = all.find((y) => y.name === n);
		if (!x) throw new Error(`${by} needs ${n}, which does not ship with this installation`);
		if (x.channel?.own) throw new Error(OWN(n));
		for (const m of x.needs ?? []) visit(m, n);
		if (!x.on) turning.push({ x, by });
	};
	visit(name);
	const main = all.find((y) => y.name === name)!;
	if (!turning.length) return { ok: true, said: [`${name} is already on: ${main.description}`], pi: false, channel: false };
	const notes: string[] = [];
	for (const { x } of turning) {
		const program = () => extProgram(agent, cardOf(x));
		let p = program();
		if (!p) continue;
		let r = programCheck(p);
		if (!r.ok && setup) {
			spawnSync(p.command, [...p.args, "setup"], { stdio: "inherit", cwd: p.cwd, env: p.env });
			p = program()!;
			r = programCheck(p);
		}
		if (!r.ok) {
			const fails = r.lines.filter((l) => l.level === "FAIL").map((l) => `  ${l.text}`);
			return { ok: false, said: [`${x.name} stays off${x.name === name ? "" : ` (${name} needs it)`}; nothing was changed:`, ...(fails.length ? fails : [`  ${r.error}`])], pi: false, channel: false };
		}
		notes.push(...r.lines.filter((l) => l.level === "note").map((l) => `  ${l.text}`));
	}
	let pi = false;
	let channel = false;
	const plugged: string[] = [];
	for (const { x } of turning) {
		if (x.pi && !x.pi.on) {
			const r = await add(agent, x.path, false, true);
			// Those plugged before stay on, and are said: the caller applies them (a restart, a channel started).
			if (!r.ok) return { ok: false, said: [`pi could not add ${x.name}: ${r.said.split("\n").pop() || "it did not say why"}`, ...plugged.map((n) => `  ${n} is on now, though`)], pi, channel };
			pi = true;
		}
		if (x.channel && !x.channel.on) {
			plugChannel(agent.folder, x.name);
			channel = true;
		}
		plugged.push(x.name);
	}
	const first = turning.filter(({ x }) => x.name !== name).map(({ x, by }) => `  first ${x.name}: ${by} needs it`);
	return { ok: true, said: [`${name} is on: ${main.description}`, ...first, ...notes], pi, channel };
}

/**
 * Turn a shipped extension off: exactly what `turnOn` plugged, and nothing else (its files, its secrets, its state and
 * its channel's settings stay). Refused while another extension that is on needs it, and from the very channel it is
 * (`from`): that channel would cut its own answer.
 */
export async function turnOff(agent: Agent, name: string, from?: string): Promise<{ said: string[]; pi: boolean; channel: boolean }> {
	const all = (await list(agent)).filter((x) => x.kind === "shipped");
	const x = all.find((y) => y.name === name)!;
	if (x.channel?.own) throw new Error(OWN(name));
	const lit = (y: Extension) => y.pi?.on || y.channel?.on;
	const users = all.filter((y) => y.name !== name && lit(y) && y.needs?.includes(name)).map((y) => y.name);
	if (users.length) throw new Error(`${users.join(" and ")} need${users.length > 1 ? "" : "s"} ${name}: turn ${users.join(" and ")} off first`);
	if (from === name && x.channel?.on) throw new Error(`${name} is the channel you are writing from: turn it off from another channel, or at the machine`);
	if (!lit(x)) return { said: [`${name} is already off`], pi: false, channel: false };
	if (x.pi?.on) {
		const r = await remove(agent, x, true);
		if (!r.ok) throw new Error(`pi could not remove ${x.name}: ${r.said.split("\n").pop() || "it did not say why"}`);
	}
	if (x.channel?.on)
		editSettings(agent.folder, (s) => {
			const ch = s.channels?.[name];
			if (ch) ch.enabled = false;
		});
	return { said: [`${name} is off; what it keeps stays, for when it is on again`], pi: !!x.pi?.on, channel: !!x.channel?.on };
}

/**
 * Turn it on or off where it is set: this agent's folder, or every agent. As `pi config` does: "-<path>" in the list of
 * its kind (in a package's filter, for a package's), which pi reads as "not this one", or "+<path>", "this one too".
 */
export async function setOn(agent: AgentRecord, x: Extension, on: boolean): Promise<void> {
	const { settings } = await pi(agent);
	const flip = (entries: string[] = [], pattern: string) => [...entries.filter((e) => e.replace(/^[!+-]/, "") !== pattern), `${on ? "+" : "-"}${pattern}`];
	for (const r of x.resources) {
		const project = r.metadata.scope === "project";
		const current = project ? settings.getProjectSettings() : settings.getGlobalSettings();
		if (r.metadata.origin === "top-level") {
			const entries = flip(current[r.type], path.relative(r.metadata.baseDir ?? path.dirname(r.path), r.path));
			if (r.type === "extensions") project ? settings.setProjectExtensionPaths(entries) : settings.setExtensionPaths(entries);
			else project ? settings.setProjectSkillPaths(entries) : settings.setSkillPaths(entries);
			continue;
		}
		const all = [...(current.packages ?? [])];
		const i = all.findIndex((p) => (typeof p === "string" ? p : p.source) === r.metadata.source);
		if (i < 0) continue;
		const pkg = typeof all[i] === "string" ? { source: all[i] } : { ...all[i] };
		const entries = flip(pkg[r.type], path.relative(r.metadata.baseDir ?? path.dirname(r.path), r.path));
		pkg[r.type] = entries;
		all[i] = pkg;
		project ? settings.setProjectPackages(all) : settings.setPackages(all);
	}
	await settings.flush();
}

/** pi's own package command (install, remove, update), in the agent's folder, with Pi-Personal's pi settings. Quiet:
 * what it says is kept, for a screen to show; otherwise it goes to this terminal. */
export function run(agent: AgentRecord, args: string[], quiet = false): Promise<{ ok: boolean; said: string }> {
	preparePi();
	return new Promise((done) => {
		const child = spawn(process.execPath, [piCli(), ...args], { cwd: agent.folder, env: { ...process.env, PI_CODING_AGENT_DIR: piDir() }, stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit" });
		let out = "";
		child.stdout?.on("data", (b) => (out += b));
		child.stderr?.on("data", (b) => (out += b));
		child.on("error", (err) => done({ ok: false, said: err.message }));
		child.on("close", (code) => done({ ok: code === 0, said: out.replace(/\x1b\[[0-9;]*m/g, "").trim() }));
	});
}
/** For this agent alone (pi's "-l": its folder's settings), or for every agent. */
export const add = (agent: AgentRecord, source: string, every: boolean, quiet = false) => run(agent, ["install", ...(every ? [] : ["-l"]), source], quiet);
/** How pi's commands name a package: its source, or for a folder its whole path (the settings keep it relative to them). */
const named = (x: Extension) => (!x.source || /^[~./]/.test(x.source) ? x.path : x.source);
export const remove = (agent: AgentRecord, x: Extension, quiet = false) => run(agent, ["remove", ...(x.every ? [] : ["-l"]), named(x)], quiet);
/** One package, or all of them; never pi itself (`pi update` alone would update pi, which Pi-Personal pins). */
export const update = (agent: AgentRecord, x: Extension | undefined, quiet = false) => run(agent, ["update", x ? named(x) : "--extensions"], quiet);

/** What can be installed: npm packages marked "pi-package", the ones pi's package gallery lists. */
export async function search(words: string): Promise<{ name: string; description: string; version: string }[]> {
	const r = await fetch(`https://registry.npmjs.org/-/v1/search?size=12&text=${encodeURIComponent(`keywords:pi-package ${words}`)}`, { signal: AbortSignal.timeout(10_000) });
	if (!r.ok) throw new Error(`the npm registry answered ${r.status}`);
	const body = (await r.json()) as { objects: { package: { name: string; description?: string; version: string } }[] };
	return body.objects.map(({ package: p }) => ({ name: p.name, description: p.description ?? "", version: p.version }));
}

/** A source pi installs as it is (npm:, git:, a URL, a path); anything else is words to search for. */
export const isSource = (s: string) => /^(npm:|git:|https?:\/\/|[~./])/.test(s);
