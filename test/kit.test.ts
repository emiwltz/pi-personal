// The extensions that ship with Pi-Personal (kit/), through `pp ext` and through `pp remote <agent> -- ext` as a channel
// calls it: listed off, checked before anything changes, turned on with what they need, turned off without losing the
// person's files, as pi's own packages and as channels; one extension's own words (`ext <name> [words...]`): how it is,
// its program's commands and the rules a phone puts on them; and an installation whose kit is gone. The kit here is
// test/kit/example (copied) and extensions written below: `needy` (it needs the example, brings a skill to pi and
// runs a channel), `side` (a channel only), and others written by the tests that use them.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as port from "../core/port.ts";
import { type Env, installation, ROOT, setup, sleep } from "./helpers.ts";

let t: Env;
let inst: ReturnType<typeof installation>;
const WORD = "sesame-91x-word";
const folder = () => path.join(t.dir, "agents", "main");
const P = () => t.portOf("main");
const priv = (...p: string[]) => path.join(t.home, "agents", "main", ...p);
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const settings = () => read(path.join(folder(), "pi-personal.json")) + read(path.join(folder(), ".pi", "settings.json"));
const pp = (...args: string[]) => inst.cli(args);
/** As a channel runs it for its owner: `pp remote`, with the channel's name and its request's id in its environment. */
const phone = (words: string[], opts: { input?: string; channel?: string } = {}) =>
	inst.cli(["remote", "main", "--", ...words], { input: opts.input, env: { PI_PERSONAL_CHANNEL: opts.channel ?? "fake", PI_PERSONAL_REMOTE_ID: "fake-req-7" } });
const rows = async () => JSON.parse((await pp("ext", "main", "--json")).stdout) as { name: string; kind: string; on: boolean; pi?: { on: boolean }; channel?: { on: boolean } }[];
const row = async (name: string) => (await rows()).find((x) => x.name === name);
const until = async (pred: () => boolean, ms = 30_000) => {
	for (const end = Date.now() + ms; !pred(); await sleep(200)) if (Date.now() > end) throw new Error("timed out");
};
/** A live terminal of Herdr Core runs this channel. */
const runs = (channel: string) => (t.hc("ls", "--label", `pi-personal.channel=${channel}`).terminals ?? []).some((x: { state: string }) => x.state === "live");
/** The tools pi declared to the model for this message, in a fresh conversation. */
async function toolsAfterNew(text: string): Promise<string[]> {
	const n = await pp("new", "main");
	assert.equal(n.code, 0, n.stdout + n.stderr);
	const r = await pp("send", "main", text, "--wait", "--timeout", "60");
	assert.match(r.stdout, new RegExp(`echo: ${text}`), r.stderr);
	return t.model.requests.findLast((q) => q.users.at(-1) === text)!.tools;
}

// A channel program for the kit: it writes what it was given to its state folder, for its check and for its run.
const CHANNEL = `import * as fs from "node:fs";
import * as path from "node:path";
const e = process.env;
const seen = { channel: e.PI_PERSONAL_CHANNEL, settings: JSON.parse(e.PI_PERSONAL_SETTINGS ?? "null"), remoteId: e.PI_PERSONAL_REMOTE_ID ?? null, cwd: process.cwd() };
if (process.argv[2] === "check") {
	fs.writeFileSync(path.join(e.PI_PERSONAL_STATE, "check.json"), JSON.stringify(seen));
	console.log("ok    ready");
	process.exit(0);
}
if (process.argv[2] === "who") {
	console.log("who: " + JSON.stringify(seen));
	process.exit(0);
}
fs.writeFileSync(path.join(e.PI_PERSONAL_STATE, "run.json"), JSON.stringify({ ...seen, pid: process.pid }));
setInterval(() => {}, 1 << 30);
`;
const write = (file: string, text: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
};

before(async () => {
	t = await setup("kit");
	inst = installation(t, [path.join(ROOT, "test", "kit", "example")]);
	const kit = path.join(inst.root, "kit");
	write(path.join(kit, "needy", "package.json"), JSON.stringify({ name: "needy", private: true, type: "module", description: "Needs the example", pi: { skills: ["./skills"] }, "pi-personal": { needs: ["example"], channel: true } }));
	write(path.join(kit, "needy", "skills", "needy-note", "SKILL.md"), "---\nname: needy-note\ndescription: Note what is needed\n---\nWrite it down.\n");
	write(path.join(kit, "needy", "needy.ts"), CHANNEL);
	write(path.join(kit, "side", "package.json"), JSON.stringify({ name: "side", private: true, type: "module", description: "A side channel", "pi-personal": { channel: true } }));
	write(path.join(kit, "side", "side.ts"), CHANNEL);
	const init = await pp("init", "main", folder(), "--model", "fake/echo-1");
	assert.equal(init.code, 0, init.stdout + init.stderr);
	const r = await pp("start", "main");
	assert.equal(r.code, 0, r.stdout + r.stderr);
});
after(async () => t?.close());

test("a shipped extension is listed off, with the line written for the person", async () => {
	const r = await pp("ext", "main");
	assert.equal(r.code, 0, r.stderr);
	const lines = r.stdout.split("\n");
	assert.deepEqual(lines.slice(0, 3), ["off  example  An example: your agent can say a word you chose", "off  needy  Needs the example", "off  side  A side channel"]);
	// An installation that never had a kit lists none.
	const bare = installation(t, undefined, "bare");
	const none = JSON.parse((await bare.cli(["ext", "main", "--json"])).stdout);
	assert.ok(!none.some((x: { kind: string }) => x.kind === "shipped"));
});

test("one of the person's own that shares a shipped one's name is still theirs to turn off and on, by its path", async () => {
	// A person who already had an extension called "example" before one of that name shipped.
	const own = path.join(folder(), ".pi", "extensions", "example.ts");
	write(own, "export default function () {}\n");
	const both = (await rows()).filter((x) => x.name === "example") as { kind: string; on: boolean; path?: string }[];
	assert.deepEqual(both.map((x) => [x.kind, x.on]), [["shipped", false], ["extension", true]]);
	const theirs = both[1].path!;
	const off = await pp("ext", "off", "main", theirs);
	assert.equal(off.code, 0, off.stderr);
	assert.match(off.stdout, /^example is off for main/);
	assert.deepEqual((await rows()).filter((x) => x.name === "example").map((x) => [x.kind, x.on]), [["shipped", false], ["extension", false]], "theirs is off, the shipped one untouched");
	assert.equal((await pp("ext", "on", "main", theirs)).code, 0);
	// By the name alone, it is the shipped one that answers.
	assert.match((await pp("ext", "main", "example")).stdout, /^example is off: An example/);
	fs.rmSync(own);
});

test("a check that fails changes nothing and says what to do, at the machine and from the phone", async () => {
	const before = settings();
	for (const r of [await pp("ext", "on", "main", "example"), await phone(["ext", "on", "example"])]) {
		assert.equal(r.code, 1, r.stdout + r.stderr);
		assert.equal(r.stdout, "example stays off; nothing was changed:\n  no word yet: send one with /secret example-word <word>\n");
	}
	// Through what needs it, too: nothing of needy is plugged either.
	const needy = await pp("ext", "on", "main", "needy");
	assert.equal(needy.code, 1);
	assert.match(needy.stdout, /^example stays off \(needy needs it\); nothing was changed:/);
	assert.equal(settings(), before);
	assert.ok(!fs.existsSync(priv("channels", "needy", "check.json")), "needy is checked after what it needs");
});

test("on turns on what it needs first and says so, plugs both parts, and off of a needed one is refused, naming who needs it", async () => {
	assert.equal((await inst.cli(["secret", "set", "main", "example-word"], { input: `${WORD}\n` })).code, 0);
	const on = await pp("ext", "on", "main", "needy");
	assert.equal(on.code, 0, on.stdout + on.stderr);
	assert.equal(on.stdout, "needy is on: Needs the example\n  first example: needy needs it\n  ask your agent to say the word\nmain takes it at its next start (pp restart main)\n");
	const needy = (await row("needy"))!;
	assert.deepEqual({ on: needy.on, pi: needy.pi, channel: needy.channel }, { on: true, pi: { on: true }, channel: { on: true } });
	// Its pi part is a package of this agent, as pi's own `install -l` writes it.
	assert.deepEqual(JSON.parse(read(path.join(folder(), ".pi", "settings.json"))).packages.map((p: string) => path.basename(p)).sort(), ["example", "needy"]);
	assert.equal((await row("example"))!.on, true);
	// Its channel started at once, the agent running, with its channel's environment (checked before it was plugged).
	await until(() => fs.existsSync(priv("channels", "needy", "run.json")));
	assert.ok(runs("needy"));
	assert.deepEqual(JSON.parse(read(priv("channels", "needy", "check.json"))).settings, { enabled: true });
	assert.deepEqual(JSON.parse(read(path.join(folder(), "pi-personal.json"))).channels, { needy: { enabled: true } });
	const kept = settings();
	const refused = await pp("ext", "off", "main", "example");
	assert.equal(refused.code, 1);
	assert.match(refused.stderr, /needy needs example: turn needy off first/);
	assert.equal(settings(), kept);
	const again = await pp("ext", "on", "main", "needy");
	assert.equal(again.stdout, "needy is already on: Needs the example\n", "harmless, and said in one line");
	const off = await pp("ext", "off", "main", "needy");
	assert.equal(off.code, 0, off.stderr);
	assert.equal(off.stdout, "needy is off; what it keeps stays, for when it is on again\nmain takes it at its next start (pp restart main)\n");
	await until(() => !runs("needy"));
	assert.equal((await pp("ext", "off", "main", "example")).code, 0);
	assert.deepEqual((await rows()).filter((x) => x.kind === "shipped").map((x) => `${x.name} ${x.on}`), ["example false", "needy false", "side false"]);
	assert.deepEqual(JSON.parse(read(path.join(folder(), ".pi", "settings.json"))).packages, []);
});

test("from the phone, on and off apply at once: the agent restarts, a fresh conversation has the tool, then has it no more; the person's files stay", async () => {
	const from = port.end(P());
	const began = Date.now();
	const on = await phone(["ext", "on", "example"]);
	assert.equal(on.code, 0, on.stdout + on.stderr);
	assert.equal(on.stdout, "example is on: An example: your agent can say a word you chose\n  ask your agent to say the word\nmain: restarted to load it; pi is ready\n");
	assert.ok(Date.now() - began < 60_000, `it took ${Date.now() - began} ms`);
	assert.ok(port.events(P(), from).events.some((e) => e.type === "restarted" && !e.channel));
	assert.ok((await toolsAfterNew("which tools now")).includes("example_word"));
	assert.ok(fs.existsSync(priv("extensions", "example", "loaded")), "its pi part keeps its files in its own folder");
	for (const text of [on.stdout, on.stderr, read(priv("log.txt"))]) assert.ok(!text.includes(WORD), "the secret is never shown");
	const off = await phone(["ext", "off", "example"]);
	assert.equal(off.code, 0, off.stdout + off.stderr);
	assert.equal(off.stdout, "example is off; what it keeps stays, for when it is on again\nmain: restarted without it; pi is ready\n");
	assert.ok(!(await toolsAfterNew("and which tools now")).includes("example_word"));
	assert.deepEqual(JSON.parse(read(path.join(folder(), ".pi", "settings.json"))).packages, []);
	assert.equal(read(priv("secrets", "example-word")), `${WORD}\n`);
	assert.ok(fs.existsSync(priv("extensions", "example", "loaded")));
});

test("a shipped channel: on writes no command and starts it, off stops it and keeps its settings, and the agent never restarts", async () => {
	const from = port.end(P());
	const on = await phone(["ext", "on", "side"]);
	assert.equal(on.code, 0, on.stdout + on.stderr);
	assert.equal(on.stdout, "side is on: A side channel\n");
	assert.deepEqual(JSON.parse(read(path.join(folder(), "pi-personal.json"))).channels.side, { enabled: true });
	await until(() => fs.existsSync(priv("channels", "side", "run.json")));
	const ran = JSON.parse(read(priv("channels", "side", "run.json")));
	assert.equal(ran.channel, "side");
	assert.equal(ran.cwd, fs.realpathSync(priv("channels", "side")));
	const checked = JSON.parse(read(priv("channels", "side", "check.json")));
	assert.equal(checked.channel, "side", "its check ran with its channel's environment");
	assert.equal(checked.remoteId, null, "not with the id of the request that turned it on");
	// Turned off from the very channel: refused, it would cut its own answer.
	const self = await phone(["ext", "off", "side"], { channel: "side" });
	assert.equal(self.code, 1);
	assert.match(self.stderr, /side is the channel you are writing from: turn it off from another channel, or at the machine/);
	const off = await phone(["ext", "off", "side"]);
	assert.equal(off.code, 0, off.stdout + off.stderr);
	await until(() => !runs("side"));
	// A setting of its own, set by hand, stays through off and on: the check sees it.
	const file = path.join(folder(), "pi-personal.json");
	const s = JSON.parse(read(file));
	s.channels.side.colour = "green";
	fs.writeFileSync(file, JSON.stringify(s));
	assert.equal((await phone(["ext", "on", "side"])).code, 0);
	assert.deepEqual(JSON.parse(read(priv("channels", "side", "check.json"))).settings, { enabled: true, colour: "green" });
	assert.ok(!port.events(P(), from).events.some((e) => e.type === "restarted" && !e.channel), "a channel alone never restarts the agent");
	// While it is on, doctor runs its check, as it does for any channel that ships.
	assert.match((await pp("doctor")).stdout, /agent main: channel side: ready/);
	// One door: pp channel add and remove point to pp ext; an explicit command still declares it by hand.
	for (const verb of ["add", "remove"]) {
		const r = await pp("channel", verb, "main", "side");
		assert.equal(r.code, 2);
		assert.match(r.stderr, new RegExp(`side ships with Pi-Personal as an extension: pp ext ${verb === "add" ? "on" : "off"} main side`));
	}
	assert.equal((await phone(["ext", "off", "side"])).code, 0);
	assert.equal(JSON.parse(read(file)).channels.side.colour, "green");
	// With an explicit command, pp channel add still declares a channel of that name (a program of one's own), and pp
	// channel remove removes it.
	const own = await pp("channel", "add", "main", "side", "--", process.execPath, path.join(inst.root, "kit", "side", "side.ts"));
	assert.equal(own.code, 0, own.stdout + own.stderr);
	assert.match(own.stdout, /channel side added and started/);
	// It is the person's own: listed as the shipped one that is off, and pp ext neither turns it off nor checks it.
	assert.equal((await row("side"))!.on, false);
	const before = read(priv("channels", "side", "check.json"));
	for (const r of [await pp("ext", "off", "main", "side"), await phone(["ext", "on", "side"])]) {
		assert.equal(r.code, 1, r.stdout + r.stderr);
		assert.match(r.stderr, /side is a channel of your own here, with its own command/);
	}
	assert.equal(read(priv("channels", "side", "check.json")), before, "its program was not run as a check");
	assert.ok(runs("side"), "and it still runs");
	const gone = await pp("channel", "remove", "main", "side");
	assert.equal(gone.code, 0, gone.stdout + gone.stderr);
	await until(() => !runs("side"));
	assert.equal(JSON.parse(read(file)).channels.side, undefined);
});

test("from the phone, a program that is not a channel gets neither the channel's name nor its request; a long answer is cut for the phone; one pi cannot add leaves what was turned on before it on, said and running", async () => {
	const kit = path.join(inst.root, "kit");
	// plain: no channel; its check writes what it was given, and says a lot.
	write(path.join(kit, "plain", "package.json"), JSON.stringify({ name: "plain", private: true, type: "module", description: "Plain", pi: { skills: ["./skills"] } }));
	write(path.join(kit, "plain", "skills", "plain-note", "SKILL.md"), "---\nname: plain-note\ndescription: A plain note\n---\nNote it.\n");
	write(path.join(kit, "plain", "plain.ts"), `${CHANNEL.split("if (process.argv")[0]}fs.writeFileSync(path.join(e.PI_PERSONAL_STATE, "plain-check.json"), JSON.stringify(seen));
for (let i = 0; i < 200; i++) console.log(\`note  line \${i} of a long note\`);
`);
	const on = await phone(["ext", "on", "plain"]);
	assert.equal(on.code, 0, on.stdout + on.stderr);
	assert.match(on.stdout, /^plain is on: Plain\n {2}line 0 of a long note\n[^]*\n…\nmain: restarted to load it; pi is ready\n$/);
	assert.ok(on.stdout.length < 3600, `${on.stdout.length} characters`);
	const seen = JSON.parse(read(priv("extensions", "plain-check.json")));
	assert.deepEqual({ channel: seen.channel ?? null, settings: seen.settings, remoteId: seen.remoteId }, { channel: null, settings: null, remoteId: null });
	assert.equal((await pp("ext", "off", "main", "plain")).code, 0);
	// A check that crashes: nothing is turned on, and the phone reads where to look, never the crash (it may name a path).
	write(path.join(kit, "plain", "plain.ts"), `throw new Error("cannot open " + process.env.PI_PERSONAL_STATE);\n`);
	const crashed = await phone(["ext", "on", "plain"]);
	assert.equal(crashed.code, 1);
	assert.equal(crashed.stdout, "plain stays off; nothing was changed:\n  its check stopped with an error (exit code 1): at the machine, the same command shows why\n");
	assert.ok(!(crashed.stdout + crashed.stderr).includes(t.home), "no path of the private area");
	assert.equal((await row("plain"))!.on, false);
	fs.rmSync(path.join(kit, "plain"), { recursive: true });
	// brittle needs side; its check takes its own folder away, so pi cannot add it once side is on.
	write(path.join(kit, "brittle", "package.json"), JSON.stringify({ name: "brittle", private: true, type: "module", description: "Brittle", pi: { skills: ["./skills"] }, "pi-personal": { needs: ["side"] } }));
	write(path.join(kit, "brittle", "skills", "brittle-note", "SKILL.md"), "---\nname: brittle-note\ndescription: A brittle note\n---\nNote it.\n");
	write(path.join(kit, "brittle", "brittle.ts"), `import * as fs from "node:fs";
import * as path from "node:path";
const dir = path.dirname(new URL(import.meta.url).pathname);
fs.renameSync(dir, path.join(path.dirname(dir), ".brittle-away"));
console.log("ok    ready");
`);
	const from = port.end(P());
	const r = await phone(["ext", "on", "brittle"]);
	assert.equal(r.code, 1, r.stdout + r.stderr);
	assert.match(r.stdout, /^pi could not add brittle: .+\n {2}side is on now, though\n$/);
	await until(() => runs("side"));
	assert.equal((await row("side"))!.on, true);
	assert.ok(!port.events(P(), from).events.some((e) => e.type === "restarted" && !e.channel), "nothing of pi changed");
	assert.equal((await phone(["ext", "off", "side"])).code, 0);
	await until(() => !runs("side"));
	fs.rmSync(path.join(kit, ".brittle-away"), { recursive: true });
});

test("from the phone: short plain lines, no command to type at the machine, and only list, on, off and an extension's own words", async () => {
	const list = await phone(["ext"]);
	assert.equal(list.code, 0, list.stderr);
	assert.ok(list.stdout.length < 3500);
	assert.match(list.stdout, /^off {2}example {2}An example/m);
	for (const words of [["ext", "rm", "example"], ["ext", "update"], ["ext", "add", "npm:x"], ["ext", "on"], ["ext", "check"], ["ext", "check", "example"], ["ext", "search", "x"], ["ext", "on", "example", "x"]]) {
		const r = await phone(words);
		assert.equal(r.code, 2, words.join(" "));
		assert.match(r.stderr, /is not a command here/);
	}
	const unknown = await phone(["ext", "on", "nowhere"]);
	assert.equal(unknown.stderr, 'main has no extension "nowhere"\n');
	for (const said of [list.stdout, unknown.stderr]) assert.doesNotMatch(said, /\bpp /, "a phone cannot type a command at the machine");
	for (const verb of ["rm", "update"]) {
		const r = await pp("ext", verb, "main", "example");
		assert.equal(r.code, 2);
		assert.match(r.stderr, /example ships with Pi-Personal: turn it off instead \(pp ext off main example\)/);
	}
});

// An extension with commands of its own (kit/README.md): each word does one thing a test needs, and leaves a mark in
// its state folder (`talk/`) that says it ran.
const TALK = `import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
const e = process.env;
const [cmd, ...rest] = process.argv.slice(2);
const dir = path.join(e.PI_PERSONAL_STATE, "talk");
fs.mkdirSync(dir, { recursive: true });
const mark = (name, text = "") => fs.writeFileSync(path.join(dir, name), text);
const seen = { argv: process.argv.slice(2), channel: e.PI_PERSONAL_CHANNEL ?? null, settings: e.PI_PERSONAL_SETTINGS ?? null, remoteId: e.PI_PERSONAL_REMOTE_ID ?? null, agent: e.PI_PERSONAL_AGENT, state: e.PI_PERSONAL_STATE, cwd: process.cwd() };
// A child that marks its end after a while: detached, it outlives this program.
const later = (name, opts) => spawn(process.execPath, ["-e", "setTimeout(() => require('fs').writeFileSync(process.argv[1], 'done'), 4000)", path.join(dir, name)], opts);
if (cmd === "check") {
	mark("checked");
	if (fs.existsSync(path.join(dir, "crashing"))) throw new Error("cannot read " + e.PI_PERSONAL_STATE);
	console.log("ok    ready");
	if (fs.existsSync(path.join(dir, "broken"))) {
		console.log("FAIL  the engine is missing: send /ext talk fetch");
		process.exit(1);
	}
	console.log("note  2 things waiting");
} else if (cmd === "hello") {
	mark("hello.json", JSON.stringify(seen));
	console.log("Hello " + rest.join("+"));
} else if (cmd === "ask") {
	let got = "";
	process.stdin.on("data", (b) => (got += b));
	process.stdin.on("end", () => { console.log("input: [" + got + "]"); process.exit(0); });
	setTimeout(() => { console.log("still waiting for input"); process.exit(4); }, 5000);
} else if (cmd === "setup") {
	mark("setup");
	process.exit(3);
} else if (cmd === "crash") {
	throw new Error("cannot open " + e.PI_PERSONAL_STATE);
} else if (cmd === "refuse") {
	console.log("Not now: the plain reason, and the one thing to do.");
	console.error("the detail is in " + e.PI_PERSONAL_STATE);
	process.exit(1);
} else if (cmd === "long") {
	for (let i = 0; i < 300; i++) console.log("line " + i + " of a long table");
} else if (cmd === "wide") {
	console.log("w".repeat(5000));
} else if (cmd === "sleepy") {
	console.log("working on it");
	for (let i = 0; i < 300; i++) console.log("step " + i + " of a long piece of work");
	setTimeout(() => {}, 30_000);
} else if (cmd === "big") {
	process.stdout.write("b".repeat(80) + "\\n" + ("x".repeat(99) + "\\n").repeat(20_000));
} else if (cmd === "holder") {
	// Not detached: the child keeps this program's output open after it ends.
	spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" }).unref();
	console.log("started, not detached");
} else if (cmd === "bg" || cmd === "bgslow") {
	later(cmd, { detached: true, stdio: "ignore" }).unref();
	mark(cmd + "-started");
	console.log("Started in the background: /ext talk says how it goes");
	if (cmd === "bgslow") setTimeout(() => {}, 60_000);
} else {
	console.error("unknown word " + cmd);
	process.exit(2);
}
`;

test("an extension's own words, alone: off, how to turn it on, and nothing of it runs; on, its line and its check's lines, a failing one said once", async () => {
	const kit = path.join(inst.root, "kit");
	write(path.join(kit, "talk", "package.json"), JSON.stringify({ name: "talk", private: true, type: "module", description: "Talks back", pi: { skills: ["./skills"] } }));
	write(path.join(kit, "talk", "skills", "talk-note", "SKILL.md"), "---\nname: talk-note\ndescription: A talk note\n---\nTalk.\n");
	write(path.join(kit, "talk", "talk.ts"), TALK);
	write(path.join(kit, "mute", "package.json"), JSON.stringify({ name: "mute", private: true, type: "module", description: "Has no program", pi: { skills: ["./skills"] } }));
	write(path.join(kit, "mute", "skills", "mute-note", "SKILL.md"), "---\nname: mute-note\ndescription: A mute note\n---\nHush.\n");
	const off = await phone(["ext", "talk"]);
	assert.equal(off.code, 0, off.stderr);
	assert.equal(off.stdout, "talk is off: Talks back\n  turn it on: /ext on talk\n");
	for (const r of [await pp("ext", "main", "talk"), await pp("ext", "talk")]) assert.equal(r.stdout, "talk is off: Talks back\n  turn it on: pp ext on main talk\n", r.stderr);
	const words = await phone(["ext", "talk", "hello", "there"]);
	assert.equal(words.code, 2);
	assert.equal(words.stderr, "talk is off: turn it on first with /ext on talk\n");
	assert.equal((await pp("ext", "talk", "hello")).stderr, "pp: talk is off: turn it on first with pp ext on main talk\n");
	assert.ok(!fs.existsSync(priv("extensions", "talk")), "off, nothing of it ran: neither its check nor its words");
	// Off with a channel's: its check does not run either (it could write a pairing code no stopped channel takes).
	const checked = read(priv("channels", "side", "check.json"));
	assert.equal((await phone(["ext", "side"])).stdout, "side is off: A side channel\n  turn it on: /ext on side\n");
	assert.equal(read(priv("channels", "side", "check.json")), checked);

	assert.equal((await pp("ext", "on", "main", "talk")).code, 0);
	assert.equal((await pp("ext", "on", "main", "mute")).code, 0);
	fs.rmSync(priv("extensions", "talk", "checked"));
	const on = await phone(["ext", "talk"]);
	assert.equal(on.code, 0, on.stderr);
	assert.equal(on.stdout, "talk is on: Talks back\n  ready\n  2 things waiting\n");
	assert.ok(fs.existsSync(priv("extensions", "talk", "checked")), "its check ran");
	for (const r of [await pp("ext", "main", "talk"), await pp("ext", "talk")]) assert.equal(r.stdout, on.stdout);
	write(priv("extensions", "talk", "broken"), "");
	const failing = await phone(["ext", "talk"]);
	assert.equal(failing.code, 1);
	assert.equal(failing.stdout, "talk is on: Talks back\n  ready\n  the engine is missing: send /ext talk fetch\n");
	fs.rmSync(priv("extensions", "talk", "broken"));
	// A check that crashes, with no FAIL line: a phone gets a phone action, never "at the machine".
	write(priv("extensions", "talk", "crashing"), "");
	const crashing = await phone(["ext", "talk"]);
	assert.equal(crashing.code, 1);
	assert.equal(crashing.stdout, "talk is on: Talks back\n  its check failed: send it again; if it keeps failing, /ext off talk\n");
	assert.ok(!(crashing.stdout + crashing.stderr).includes(t.home), "no path of the private area reaches the phone");
	assert.match((await pp("ext", "talk")).stdout, /^ {2}its check stopped with an error \(exit code 1\)/m, "at the machine, its own error");
	fs.rmSync(priv("extensions", "talk", "crashing"));
	// A blank word is no command: the line and the check, as alone.
	assert.equal((await phone(["ext", "talk", ""])).stdout, on.stdout);
	assert.equal((await phone(["ext", "mute"])).stdout, "mute is on: Has no program\n");
	const nowhere = await phone(["ext", "nowhere"]);
	assert.equal(nowhere.code, 2);
	assert.equal(nowhere.stderr, 'main has no extension "nowhere"\n');
});

test("an extension's own words: run with the environment of its check and the request's id; from a phone with no input, at the machine with the terminal's", async () => {
	const r = await phone(["ext", "talk", "hello", "a", "b"]);
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stdout, "Hello a+b\n");
	const seen = JSON.parse(read(priv("extensions", "talk", "hello.json")));
	assert.deepEqual(seen, { argv: ["hello", "a", "b"], channel: null, settings: null, remoteId: "fake-req-7", agent: "main", state: priv("extensions"), cwd: fs.realpathSync(folder()) });
	const ask = await phone(["ext", "talk", "ask"], { input: "typed" });
	assert.equal(ask.stdout, "input: []\n", "its input ends at once, even when the channel's has something: nobody can answer it");
	// A channel that sets no request id: the core sets one, the program's sign that the word comes from a phone.
	const bare = await inst.cli(["remote", "main", "--", "ext", "talk", "hello", "", "c"], { env: { PI_PERSONAL_CHANNEL: "fake" } });
	assert.equal(bare.stdout, "Hello c\n", "a blank word is dropped");
	assert.equal(JSON.parse(read(priv("extensions", "talk", "hello.json"))).remoteId, "remote");
	const m = await pp("ext", "main", "talk", "hello", "x");
	assert.equal(m.stdout, "Hello x\n");
	assert.equal(JSON.parse(read(priv("extensions", "talk", "hello.json"))).remoteId, null);
	assert.equal((await inst.cli(["ext", "talk", "ask"], { input: "typed" })).stdout, "input: [typed]\n");
	for (const r of [await pp("ext", "main", "talk", "hello", "a", "--", "--x"), await pp("ext", "talk", "hello", "--", "a", "--x")]) assert.equal(r.stdout, "Hello a+--x\n", r.stderr);
	for (const r of [await phone(["ext", "mute", "x"]), await pp("ext", "mute", "x")]) {
		assert.equal(r.code, 2);
		assert.match(r.stderr, /^(pp: )?mute has no commands of its own: only on and off\n$/);
	}
});

test("an extension's own words from a phone: setup refused, a crash told without its detail, a refusal kept, a long answer cut at a line", async () => {
	const said: string[] = [];
	const setup = await phone(["ext", "talk", "setup"]);
	assert.equal(setup.code, 2);
	assert.equal(setup.stderr, "setup is for a terminal: /ext talk says what it still needs\n");
	assert.ok(!fs.existsSync(priv("extensions", "talk", "setup")), "setup never ran from a phone");
	assert.equal((await pp("ext", "talk", "setup")).code, 3);
	assert.ok(fs.existsSync(priv("extensions", "talk", "setup")), "at the machine it runs");
	const crash = await phone(["ext", "talk", "crash"]);
	assert.equal(crash.code, 1);
	assert.equal(crash.stdout, "talk failed (exit code 1): send it again; if it keeps failing, /ext off talk\n");
	assert.match((await pp("ext", "talk", "crash")).stderr, /cannot open/, "at the machine, the crash in full");
	const refuse = await phone(["ext", "talk", "refuse"]);
	assert.equal(refuse.code, 1);
	assert.equal(refuse.stdout, "Not now: the plain reason, and the one thing to do.\n");
	const long = await phone(["ext", "talk", "long"]);
	assert.equal(long.code, 0);
	assert.ok(long.stdout.length < 3600, `${long.stdout.length} characters`);
	assert.match(long.stdout, /^line 0 of a long table\n[^]*of a long table\n…\n$/);
	const wide = await phone(["ext", "talk", "wide"]);
	assert.equal(wide.stdout, `${"w".repeat(3490)}\n…\n`, "one very long line is cut too");
	// More than a pipe holds (2 MB): stopped there, what it said is cut as any long answer, and the command ends.
	const big = await phone(["ext", "talk", "big"]);
	assert.equal(big.code, 1);
	assert.ok(big.stdout.length < 3600 && big.stdout.startsWith("b".repeat(80)) && big.stdout.endsWith("\n…\n"), `${big.stdout.length} characters`);
	said.push(...[setup, crash, refuse, long, wide, big].flatMap((r) => [r.stdout, r.stderr]));
	// The example, the model an author copies, answers a word it does not know on standard output, for a phone.
	const unknown = spawnSync(process.execPath, [path.join(ROOT, "test", "kit", "example", "example.ts"), "hi"], { encoding: "utf8" });
	assert.equal(unknown.status, 2);
	assert.equal(unknown.stdout, 'The example has no command "hi": /ext example says how it is\n');
	for (const text of said) assert.ok(!text.includes(t.home), "no path of the private area reaches the phone");
});

test("an extension's own words from a phone get 20 s: what it said, then that it was stopped; also with a child that holds its output", async () => {
	for (const word of ["sleepy", "holder"]) {
		const began = Date.now();
		const r = await phone(["ext", "talk", word]);
		const took = Date.now() - began;
		assert.equal(r.code, 1, word);
		const stopped = "talk did not answer within 20 s and was stopped: if it keeps happening, /ext off talk\n";
		if (word === "holder") assert.equal(r.stdout, `started, not detached\n${stopped}`);
		else {
			// A long answer, then the stop: the answer is cut so that the stop is said whole within a phone's 3,500.
			assert.ok(r.stdout.startsWith("working on it\nstep 0 of") && r.stdout.endsWith(`of a long piece of work\n…\n${stopped}`), r.stdout.slice(-300));
			assert.ok(r.stdout.trim().length <= 3500, `${r.stdout.length} characters`);
		}
		assert.ok(took >= 19_000 && took < 25_000, `${word} took ${took} ms`);
	}
});

test("long work goes on detached: the answer comes at once, and the work outlives a channel killing the command", async () => {
	const began = Date.now();
	const bg = await phone(["ext", "talk", "bg"]);
	const took = Date.now() - began;
	assert.equal(bg.stdout, "Started in the background: /ext talk says how it goes\n");
	assert.ok(took < 3500, `took ${took} ms`);
	// As Telegram and Discord run a command that takes too long: in a group of its own, killed whole.
	const child = spawn(process.execPath, [path.join(inst.root, "core", "cli.ts"), "remote", "main", "--", "ext", "talk", "bgslow"], { env: { ...t.env, PI_PERSONAL_CHANNEL: "fake", PI_PERSONAL_REMOTE_ID: "fake-req-8" }, stdio: ["pipe", "pipe", "pipe"], detached: true });
	child.stdin.end("");
	await until(() => fs.existsSync(priv("extensions", "talk", "bgslow-started")));
	process.kill(-child.pid!, "SIGKILL");
	await new Promise((done) => child.on("close", done));
	await until(() => fs.existsSync(priv("extensions", "talk", "bg")) && fs.existsSync(priv("extensions", "talk", "bgslow")), 15_000);
});

test("a channel's own words: alone, its check and never the channel; with words, its program with the channel's environment", async () => {
	fs.rmSync(priv("channels", "side", "run.json"), { force: true }); // left by an earlier run
	assert.equal((await phone(["ext", "on", "side"])).code, 0);
	await until(() => fs.existsSync(priv("channels", "side", "run.json")));
	const ran = read(priv("channels", "side", "run.json"));
	const bare = await phone(["ext", "side"]);
	assert.equal(bare.stdout, "side is on: A side channel\n  ready\n");
	// A channel splitting "/ext side  who" on single spaces sends a blank word: it is dropped, never the channel.
	assert.equal((await phone(["ext", "side", ""])).stdout, bare.stdout);
	assert.match((await phone(["ext", "side", "", "who"])).stdout, /^who: /);
	const who = await phone(["ext", "side", "who"]);
	assert.equal(who.code, 0, who.stderr);
	const seen = JSON.parse(who.stdout.replace(/^who: /, ""));
	assert.deepEqual(seen, { channel: "side", settings: { enabled: true }, remoteId: "fake-req-7", cwd: fs.realpathSync(priv("channels", "side")) });
	assert.equal(read(priv("channels", "side", "run.json")), ran, "the channel itself never ran a second time");
	assert.equal((await phone(["ext", "off", "side"])).code, 0);
	await until(() => !runs("side"));
});

test("in safe mode, an extension with a pi part reads as off for now; a channel does not", async () => {
	assert.equal((await phone(["ext", "on", "side"])).code, 0);
	const wrecked = path.join(folder(), ".pi", "extensions", "wrecked.ts");
	write(wrecked, 'throw new Error("broken on purpose");\nexport default function () {}\n');
	const safe = async () => JSON.parse((await pp("status", "main", "--json")).stdout).safeMode;
	try {
		await pp("restart", "main");
		for (const end = Date.now() + 90_000; !(await safe()); await sleep(500)) if (Date.now() > end) throw new Error("no safe mode");
		const r = await phone(["ext", "talk"]);
		assert.equal(r.stdout, "talk is on: Talks back\n  off for now: main runs in safe mode; /status says why\n  ready\n  2 things waiting\n");
		assert.match((await pp("ext", "talk")).stdout, /^ {2}off for now: main runs in safe mode; pp status main says why$/m);
		assert.equal((await phone(["ext", "side"])).stdout, "side is on: A side channel\n  ready\n");
	} finally {
		fs.rmSync(wrecked, { force: true });
		await pp("restart", "main");
	}
	for (const end = Date.now() + 90_000; await safe(); await sleep(500)) if (Date.now() > end) throw new Error("still in safe mode");
	assert.equal((await phone(["ext", "talk"])).stdout, "talk is on: Talks back\n  ready\n  2 things waiting\n");
	assert.equal((await phone(["ext", "off", "side"])).code, 0);
	await until(() => !runs("side"));
});

test("pp ext check of an extension that ships: its pi part loads, or fails; a channel alone has nothing for pi to load", async () => {
	const kit = path.join(inst.root, "kit");
	write(path.join(kit, "faulty", "package.json"), JSON.stringify({ name: "faulty", private: true, type: "module", description: "Faulty", pi: { extensions: ["./extension.ts"] } }));
	write(path.join(kit, "faulty", "extension.ts"), 'throw new Error("boom while loading");\n');
	try {
		const ok = await pp("ext", "check", "main", "example");
		assert.equal(ok.code, 0, ok.stdout + ok.stderr);
		assert.equal(ok.stdout, "example: loads\n");
		const bad = await pp("ext", "check", "main", "faulty");
		assert.equal(bad.code, 1, bad.stdout + bad.stderr);
		assert.match(bad.stdout, /^faulty: FAILS: /);
		const side = await pp("ext", "check", "main", "side");
		assert.equal(side.code, 0, side.stderr);
		assert.equal(side.stdout, "side: nothing for pi to load\n");
	} finally {
		fs.rmSync(path.join(kit, "faulty"), { recursive: true, force: true });
	}
	for (const x of ["talk", "mute"]) assert.equal((await pp("ext", "off", "main", x)).code, 0);
});

test("a kit removed after use leaves a core that behaves as if it never shipped", async () => {
	assert.equal((await pp("ext", "on", "main", "example")).code, 0);
	assert.equal((await pp("ext", "on", "main", "side")).code, 0);
	fs.rmSync(path.join(inst.root, "kit"), { recursive: true });
	const r = await pp("restart", "main");
	assert.equal(r.code, 0, r.stdout + r.stderr);
	const status = JSON.parse((await pp("status", "main", "--json")).stdout);
	assert.equal(status.safeMode, null);
	const ok = await pp("send", "main", "still here", "--wait", "--timeout", "60");
	assert.match(ok.stdout, /echo: still here/);
	assert.ok(!(await rows()).some((x) => x.kind === "shipped"));
	// Its status says of side what a core that never shipped it says of that setting.
	const said = (out: string) => out.split("\n").find((l) => l.includes('channel "side"'));
	const now = said((await pp("status", "main")).stdout);
	assert.match(now ?? "", /SETTINGS: .*channel "side" has no command and does not ship with Pi-Personal; this channel is not started/);
	assert.equal(said((await installation(t, undefined, "never").cli(["status", "main"])).stdout), now);
});
