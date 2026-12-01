// pp ext: what pi loads for an agent (the extensions in its folder, its packages, its skills), turned off and on again as
// `pi config` does, and packages added and removed with pi's own commands. The home screen runs these same commands.
// Turned off (or removed), then on again (or added again) and the agent restarted, their tools come back in the same
// conversation; a tool the owner turned off with pi's own means while its extension was loaded stays off.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as port from "../core/port.ts";
import { type Env, lastStart, setup, sleep } from "./helpers.ts";

let t: Env;
const folder = () => path.join(t.dir, "agents", "main");
const write = (file: string, text: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
};
// Only what this test made: pi also lists the skills of the person's own ~/.agents/skills, for every agent.
const ours = ["broken", "note", "demo-pkg"];
const listed = async () =>
	JSON.parse((await t.cli("ext", "main", "--json")).stdout)
		.filter((x: { name: string }) => ours.includes(x.name))
		.map((x: { name: string; kind: string; on: boolean }) => `${x.kind} ${x.name} ${x.on ? "on" : "off"}`);

// A second agent, `tools`, for the tools that come back (main has an extension that throws on purpose): an extension of
// its folder (`flip`), a local package (`kit-voice`, two tools), `chooser`, which turns off the tool named in a marker
// file just before a request, with pi's own means, once (only the conversation keeps the choice afterwards), and
// `stall`, which holds the next run between its start and pi saving what it declares, once, when asked by a file.
const tools = () => path.join(t.dir, "agents", "tools");
const voice = () => path.join(t.dir, "kit-voice");
const marker = () => path.join(tools(), "turn-off.txt");
const stall = () => path.join(tools(), "stall.txt");
const stalling = () => path.join(tools(), "stalling.txt");
const tool = (name: string) =>
	`\tpi.registerTool({ name: "${name}", label: "${name}", description: "A trial tool", parameters: { type: "object", properties: {} }, async execute() { return { content: [{ type: "text", text: "ok" }], details: undefined }; } });\n`;
const chooser = () => `import * as fs from "node:fs";
export default function (pi) {
	pi.on("before_agent_start", async () => {
		let name;
		try {
			name = fs.readFileSync(${JSON.stringify(marker())}, "utf8").trim();
			fs.rmSync(${JSON.stringify(marker())});
		} catch {
			return;
		}
		pi.setActiveTools(pi.getActiveTools().filter((n) => n !== name));
	});
}
`;
// pi saves the tools a run declares after every extension's agent_start and turn_start handlers.
const staller = () => `import * as fs from "node:fs";
export default function (pi) {
	pi.on("turn_start", async () => {
		try {
			fs.rmSync(${JSON.stringify(stall())});
		} catch {
			return;
		}
		fs.writeFileSync(${JSON.stringify(stalling())}, "");
		await new Promise((r) => setTimeout(r, 60_000));
	});
}
`;
// A tool that registers a moment after the start, as an MCP server's does, and waits while a file says so.
const lateReady = () => path.join(tools(), "late-ready.txt");
const lateHold = () => path.join(tools(), "late-hold.txt");
const late = () => `import * as fs from "node:fs";
export default function (pi) {
	pi.on("session_start", async () => {
		const register = () => {
			if (fs.existsSync(${JSON.stringify(lateHold())})) return void setTimeout(register, 200);
${tool("trial_late")}			fs.writeFileSync(${JSON.stringify(lateReady())}, "");
		};
		setTimeout(register, 1500);
	});
}
`;
const until = async (ok: () => boolean, what: string) => {
	for (const end = Date.now() + 30_000; !ok(); await sleep(200)) if (Date.now() > end) assert.fail(`waited too long for ${what}`);
};
const restart = async () => {
	const from = port.end(t.portOf("tools"));
	const r = await t.cli("restart", "tools");
	assert.equal(r.code, 0, r.stdout + r.stderr);
	await t.waitEvent("tools", from, (e) => e.type === "started" && !e.channel, 60_000);
};
/** Sends a message and waits for its reply: the trial tools the model was given with it, sorted. */
const declared = async (text: string) => {
	const r = await t.cli("send", "tools", text, "--wait", "--timeout", "60");
	assert.equal(r.code, 0, r.stdout + r.stderr);
	return t.model.requests.findLast((q) => q.users.at(-1) === text)!.tools.filter((n) => n.startsWith("trial_")).sort();
};
/** The bridge's entries about tools in the agent's sessions, in order, names sorted. */
const toolMarks = () =>
	(fs.readdirSync(path.join(t.home, "agents", "tools", "sessions"), { recursive: true }) as string[])
		.filter((f) => f.endsWith(".jsonl"))
		.flatMap((f) => fs.readFileSync(path.join(t.home, "agents", "tools", "sessions", f), "utf8").trim().split("\n").map((l) => JSON.parse(l)))
		.filter((e) => e.type === "custom" && /^pi-personal\.tools-/.test(e.customType))
		.map((e) => ({ type: e.customType, ...(e.data?.names ? { names: [...e.data.names].sort() } : {}) }));
const conversation = () => fs.readFileSync(path.join(t.home, "agents", "tools", "session"), "utf8");
/** Never noted: the tool the owner turned off while it was loaded. */
const quietNeverNoted = () => assert.ok(!toolMarks().some((m) => m.names?.includes("trial_quiet")), JSON.stringify(toolMarks()));
let first = ""; // the conversation of `tools`: the same from start to end

before(async () => {
	t = await setup("ext");
	assert.equal((await t.cli("init", "main", folder(), "--model", "fake/echo-1")).code, 0);
	write(path.join(folder(), ".pi", "extensions", "broken", "index.ts"), 'throw new Error("broken on purpose");\n');
	write(path.join(folder(), ".pi", "skills", "note", "SKILL.md"), "---\nname: note\ndescription: Take a note\n---\nWrite it down.\n");

	assert.equal((await t.cli("init", "tools", tools(), "--model", "fake/echo-1")).code, 0);
	write(path.join(tools(), ".pi", "extensions", "flip", "index.ts"), `export default function (pi) {\n${tool("trial_flip")}}\n`);
	write(path.join(tools(), ".pi", "extensions", "chooser", "index.ts"), chooser());
	write(path.join(tools(), ".pi", "extensions", "stall", "index.ts"), staller());
	write(path.join(voice(), "package.json"), JSON.stringify({ name: "kit-voice", version: "0.1.0", keywords: ["pi-package"], pi: { extensions: ["./extensions"] } }));
	write(path.join(voice(), "extensions", "voice.ts"), `export default function (pi) {\n${tool("trial_voice")}${tool("trial_quiet")}}\n`);
	const added = await t.cli("ext", "add", "tools", voice());
	assert.equal(added.code, 0, added.stdout + added.stderr);
	const from = port.end(t.portOf("tools"));
	assert.equal((await t.cli("start", "tools")).code, 0);
	await t.waitEvent("tools", from, (e) => e.type === "started" && !e.channel, 60_000);
	assert.deepEqual(await declared("hello"), ["trial_flip", "trial_quiet", "trial_voice"]);
	// The owner turns trial_quiet off with pi's own means: pi records it as removed, and keeps it off.
	write(marker(), "trial_quiet");
	assert.deepEqual(await declared("quiet, please"), ["trial_flip", "trial_voice"]);
	first = conversation();
});
after(async () => t?.close());

test("an extension turned off is not loaded by pi, and on again it is; an unknown name is refused", async () => {
	assert.deepEqual(await listed(), ["extension broken on", "skill note on"]);
	assert.equal((await t.cli("ext", "check", "main")).code, 1, "the broken extension keeps pi from starting");
	const off = await t.cli("ext", "off", "main", "broken");
	assert.equal(off.code, 0, off.stderr);
	assert.match(off.stdout, /^broken is off for main; main takes it at its next start \(pp restart main\)$/m);
	assert.deepEqual(await listed(), ["extension broken off", "skill note on"]);
	assert.equal((await t.cli("ext", "check", "main")).code, 0, "pi starts without it");
	assert.equal((await t.cli("ext", "on", "main", "broken")).code, 0);
	assert.equal((await t.cli("ext", "check", "main")).code, 1, "on again: pi loads it");
	const none = await t.cli("ext", "off", "main", "nowhere");
	assert.equal(none.code, 2);
	assert.match(none.stderr, /main has no extension "nowhere"/);
});

test("a package is added with pi's own command, listed with its name and version, turned off, then removed", async () => {
	const pkg = path.join(t.dir, "demo-pkg");
	write(path.join(pkg, "package.json"), JSON.stringify({ name: "demo-pkg", version: "1.2.0", keywords: ["pi-package"], pi: { extensions: ["./extensions"] } }));
	write(path.join(pkg, "extensions", "demo.ts"), "export default function () {}\n");
	const added = await t.cli("ext", "add", "main", pkg);
	assert.equal(added.code, 0, added.stdout + added.stderr);
	assert.match(added.stdout, /^added .*demo-pkg for main; main takes it at its next start/m);
	const row = JSON.parse((await t.cli("ext", "main", "--json")).stdout).find((x: { name: string }) => x.name === "demo-pkg");
	assert.deepEqual({ kind: row.kind, version: row.version, every: row.every, on: row.on }, { kind: "package", version: "1.2.0", every: false, on: true });
	assert.equal((await t.cli("ext", "off", "main", "demo-pkg")).code, 0);
	assert.ok((await listed()).includes("package demo-pkg off"));
	assert.match((await t.cli("ext", "rm", "main", "note")).stderr, /note is not a package but a skill/);
	const removed = await t.cli("ext", "rm", "main", "demo-pkg");
	assert.equal(removed.code, 0, removed.stdout + removed.stderr);
	assert.ok(!(await listed()).some((x: string) => x.includes("demo-pkg")));
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder(), ".pi", "settings.json"), "utf8")).packages, []);
});

test("an extension and a package turned off, then on again, give their tools back in the same conversation; a tool the owner turned off stays off", async () => {
	const seen = toolMarks().length;
	for (const name of ["flip", "kit-voice"]) assert.equal((await t.cli("ext", "off", "tools", name)).code, 0);
	await restart();
	assert.deepEqual(await declared("both off"), []);

	for (const name of ["flip", "kit-voice"]) assert.equal((await t.cli("ext", "on", "tools", name)).code, 0);
	await restart();
	assert.deepEqual(await declared("both on again"), ["trial_flip", "trial_voice"]);
	// And they stay: pi recorded them as added again.
	await restart();
	assert.deepEqual(await declared("one more start"), ["trial_flip", "trial_voice"]);
	assert.deepEqual(toolMarks().slice(seen), [{ type: "pi-personal.tools-off", names: ["trial_flip", "trial_voice"] }, { type: "pi-personal.tools-on" }]);
	quietNeverNoted();
	assert.equal(conversation(), first, "the same conversation");
});

test("a package removed, then added again, gives its tools back in the same conversation", async () => {
	const removed = await t.cli("ext", "rm", "tools", "kit-voice");
	assert.equal(removed.code, 0, removed.stdout + removed.stderr);
	await restart();
	assert.ok(!(await declared("removed")).includes("trial_voice"));

	const added = await t.cli("ext", "add", "tools", voice());
	assert.equal(added.code, 0, added.stdout + added.stderr);
	await restart();
	assert.ok((await declared("added again")).includes("trial_voice"));
	await restart();
	assert.deepEqual(await declared("one more start after adding"), ["trial_flip", "trial_voice"]);
	assert.deepEqual(toolMarks().slice(-2), [{ type: "pi-personal.tools-off", names: ["trial_voice"] }, { type: "pi-personal.tools-on" }]);
	quietNeverNoted();
	assert.equal(conversation(), first, "the same conversation");
});

test("an extension of the folder removed by hand, then put back, gives its tools back in the same conversation", async () => {
	const flip = path.join(tools(), ".pi", "extensions", "flip");
	const away = path.join(t.dir, "flip-away");
	fs.renameSync(flip, away);
	await restart();
	assert.deepEqual(await declared("flip removed by hand"), ["trial_voice"]);

	fs.renameSync(away, flip);
	await restart();
	assert.deepEqual(await declared("flip put back"), ["trial_flip", "trial_voice"]);
	assert.deepEqual(toolMarks().slice(-2), [{ type: "pi-personal.tools-off", names: ["trial_flip"] }, { type: "pi-personal.tools-on" }]);
	quietNeverNoted();
	assert.equal(conversation(), first, "the same conversation");
});

test("a tool the owner turns off just after it came back stays off", async () => {
	assert.equal((await t.cli("ext", "off", "tools", "flip")).code, 0);
	await restart();
	assert.deepEqual(await declared("flip off"), ["trial_voice"]);

	// On again, and turned off by its owner at once, before any request declares it.
	assert.equal((await t.cli("ext", "on", "tools", "flip")).code, 0);
	write(marker(), "trial_flip");
	await restart();
	assert.deepEqual(await declared("flip on, then off by choice"), ["trial_voice"]);
	await restart();
	assert.deepEqual(await declared("flip still off by choice"), ["trial_voice"]);
	assert.deepEqual(toolMarks().slice(-2), [{ type: "pi-personal.tools-off", names: ["trial_flip"] }, { type: "pi-personal.tools-on" }]);
	quietNeverNoted();
	assert.equal(conversation(), first, "the same conversation");
});

test("pi killed as a run starts, before it saves that a tool is declared again: the tool still comes back", async () => {
	// trial_flip is off by its owner's choice since the test above: the package's tool is the one that comes back.
	assert.equal((await t.cli("ext", "off", "tools", "kit-voice")).code, 0);
	await restart();
	assert.deepEqual(await declared("voice off"), []);

	assert.equal((await t.cli("ext", "on", "tools", "kit-voice")).code, 0);
	await restart();
	write(stall(), "");
	const pid = Number(lastStart(t.portOf("tools")).pid);
	const from = port.end(t.portOf("tools"));
	assert.equal((await t.cli("send", "tools", "cut before it is saved")).code, 0);
	await until(() => fs.existsSync(stalling()), "the run to start");
	process.kill(pid, "SIGKILL"); // a crash (the pid Pi-Personal reported)
	await t.waitEvent("tools", from, (e) => e.type === "started" && !e.channel && e.pid !== pid, 60_000);
	assert.deepEqual(await declared("after the crash"), ["trial_voice"]);
	assert.deepEqual(toolMarks().slice(-2), [{ type: "pi-personal.tools-off", names: ["trial_voice"] }, { type: "pi-personal.tools-on" }]);
	quietNeverNoted();
	assert.equal(conversation(), first, "the same conversation");
});

test("a tool that registers late, as an MCP server's: not noted when it is there by the time of a run; noted while it is not, and on again once it is", async () => {
	write(path.join(tools(), ".pi", "extensions", "late", "index.ts"), late());
	const start = async () => {
		fs.rmSync(lateReady(), { force: true });
		await restart();
	};
	await start();
	await until(() => fs.existsSync(lateReady()), "the late tool");
	assert.deepEqual(await declared("late is there"), ["trial_late", "trial_voice"]);
	const seen = toolMarks().length;
	await start();
	await until(() => fs.existsSync(lateReady()), "the late tool");
	assert.deepEqual(await declared("late is there again"), ["trial_late", "trial_voice"]);
	assert.equal(toolMarks().length, seen, "not there at the start, there by the run: never noted");

	write(lateHold(), "");
	await start();
	assert.deepEqual(await declared("late is not there yet"), ["trial_voice"]);
	assert.deepEqual(toolMarks().slice(seen), [{ type: "pi-personal.tools-off", names: ["trial_late"] }]);
	fs.rmSync(lateHold());
	await until(() => fs.existsSync(lateReady()), "the late tool");
	assert.deepEqual(await declared("late is there at last"), ["trial_late", "trial_voice"]);
	assert.deepEqual(toolMarks().slice(seen), [{ type: "pi-personal.tools-off", names: ["trial_late"] }, { type: "pi-personal.tools-on" }]);
	assert.equal(conversation(), first, "the same conversation");
	await t.cli("stop", "tools");
});
