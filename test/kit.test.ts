// The extensions that ship with Pi-Personal (kit/), through `pp ext` and through `pp remote <agent> -- ext` as a channel
// calls it: listed off, checked before anything changes, turned on with what they need, turned off without losing the
// person's files, as pi's own packages and as channels; and an installation whose kit is gone. The kit here is
// test/kit/example (copied) and two extensions written below: `needy` (it needs the example, brings a skill to pi and
// runs a channel) and `side` (a channel only).
import assert from "node:assert/strict";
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

test("from the phone: short plain lines, no command to type at the machine, and only list, on and off", async () => {
	const list = await phone(["ext"]);
	assert.equal(list.code, 0, list.stderr);
	assert.ok(list.stdout.length < 3500);
	assert.match(list.stdout, /^off {2}example {2}An example/m);
	for (const words of [["ext", "rm", "example"], ["ext", "update"], ["ext", "add", "npm:x"], ["ext", "on"]]) {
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
