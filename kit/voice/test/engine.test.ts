// voice on this machine, with a fake engine fetched from fake sources beside the test: `/ext voice here` answers at
// once while the fetch goes on by itself, its progress shown; a note meanwhile is told to wait; every file checked
// against its hash, a wrong one taken again, a cut one resumed; then a note read by a process of its own, which an
// interrupt or pi's death ends; too long a note, too little memory; a reader killed by the system, an engine that
// fails (notes then wait for it, never online), a damaged note (the engine stays ready), a reader or a fetch that
// cannot be started, a full disk, an engine that does not run here (the online way named); and `/ext voice online`
// frees the engine.
// The fake engine has the layout and the calls of sherpa-onnx-node 2.0.3 (its OfflineRecognizer) and opus-decoder
// 0.7.12 (its bundle), as they were run on a Pi 5: its recogniser blocks while it decodes a piece, as the real one does.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as port from "../../../core/port.ts";
import { vmStatBytes } from "../voice.ts";
import { CLI, type Env, lastStart, ROOT, setup, sleep } from "../../../test/helpers.ts";
import { type FakeGroq, fakeGroq } from "./fake-groq.ts";

let t: Env;
let groq: FakeGroq;
let src: Sources;
const P = () => t.portOf("main");
const folder = () => path.join(t.dir, "agents", "main");
const priv = (...p: string[]) => path.join(t.home, "agents", "main", ...p);
const ENGINE = () => priv("extensions", "voice", "engine");
const TONE = path.join(ROOT, "kit", "voice", "test", "tone.ogg");
const OWNER = { name: "Sam", id: "Telegram user 4242", owner: true };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pv-src-"));
const LIST = path.join(scratch, "sources.json");
/** While this file exists, the fake engine's native part refuses to load, however often it is fetched. */
const REFUSED = path.join(scratch, "native-part-refused");
let n = 0;

// ---- the fake engine, as tarballs and model files -----------------------------------------------------------

const RECOGNISER = `const fs = require("fs");
const path = require("path");
// Blocks while it decodes a piece, as the real one does; how long: the file "slow" beside it (ms), set by the test.
// The file "crash" beside it makes it fail, "oom" makes the system kill it (as the out-of-memory guard does).
class OfflineRecognizer {
	constructor(c) {
		for (const f of [c.modelConfig.transducer.encoder, c.modelConfig.transducer.decoder, c.modelConfig.transducer.joiner, c.modelConfig.tokens]) fs.accessSync(f);
		require("sherpa-onnx-${process.platform}-${process.arch}/addon.js");
	}
	createStream() { const s = { n: 0, acceptWaveform(w) { if (w.sampleRate !== 48000) throw new Error("rate"); s.n += w.samples.length; } }; return s; }
	decode(s) {
		if (fs.existsSync(path.join(__dirname, "crash"))) throw new Error("the engine broke");
		if (fs.existsSync(path.join(__dirname, "oom"))) process.kill(process.pid, "SIGKILL");
		const f = path.join(__dirname, "slow"); const end = Date.now() + (fs.existsSync(f) ? Number(fs.readFileSync(f, "utf8")) : 0); while (Date.now() < end); }
	getResult(s) { return { text: s.n > 30 * 48000 ? " too long a piece" : s.n > 47000 ? " Bonjour." : "" }; }
}
module.exports = { OfflineRecognizer };
`;
// One second of samples per packet: the 1 s tone becomes 51 s of silence, read in three pieces of about 20 s (the
// quietest place between 20 and 30 s is the first).
const DECODER = "exports.OpusDecoder = class { constructor() { this.ready = Promise.resolve(); } decodeFrame(f) { if (f.length > 3840) throw new RangeError('offset is out of bounds'); return { channelData: [new Float32Array(48000)] }; } };";

interface Sources {
	files: Map<string, Buffer>;
	got: { path: string; range?: string }[];
	rate: number; // bytes a second for the model's files; 0: at once
	cutOnce?: string; // the path whose next answer is cut after half of it
	hold?: boolean; // the model's files stop coming while set (a server that stalls)
	base: string;
	close: () => void;
}
async function sources(): Promise<Sources> {
	const s: Sources = { files: new Map(), got: [], rate: 0, base: "", close: () => server.close() };
	const server = http.createServer(async (req, res) => {
		const p = req.url ?? "";
		s.got.push({ path: p, range: req.headers.range });
		const body = s.files.get(p);
		if (!body) return void res.writeHead(404).end();
		const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
		res.writeHead(from ? 206 : 200, { "content-length": body.length - from, ...(from ? { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
		const rest = body.subarray(from);
		const cut = s.cutOnce === p;
		if (cut) s.cutOnce = undefined;
		const step = 64 * 1024;
		for (let i = 0; i < rest.length; i += step) {
			if (cut && i >= rest.length / 2) return void res.destroy();
			await new Promise((ok) => res.write(rest.subarray(i, i + step), ok)); // handed to the system: a cut keeps what was sent
			if (s.rate && p.startsWith("/model/")) await sleep((step / s.rate) * 1000);
			while (s.hold && p.startsWith("/model/") && !res.destroyed) await sleep(50);
			if (res.destroyed) return;
		}
		res.end();
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	s.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return s;
}
const sri = (b: Buffer, algo = "sha512") => `${algo}-${crypto.createHash(algo).update(b).digest("base64")}`;
/** A package as npm packs it: its files under package/, gzipped. */
function tarball(name: string, files: Record<string, string>): Buffer {
	const dir = fs.mkdtempSync(path.join(scratch, "pkg-"));
	for (const [f, text] of Object.entries({ "package.json": JSON.stringify({ name, version: "1.0.0", main: "index.js" }), ...files })) {
		fs.mkdirSync(path.dirname(path.join(dir, "package", f)), { recursive: true });
		fs.writeFileSync(path.join(dir, "package", f), text);
	}
	execFileSync("tar", ["-czf", path.join(dir, "p.tgz"), "-C", dir, "package"]);
	return fs.readFileSync(path.join(dir, "p.tgz"));
}
/** Write the engine's list for the program and the pi part (they read it each time), from what the server serves. */
function list(change: (sources: { url: string; pin: string; size: number; into: string; unpack?: boolean }[]) => void = () => {}) {
	const native = `sherpa-onnx-${process.platform}-${process.arch}`;
	const parts: [string, string, Buffer, boolean][] = [
		["/npm/sherpa-onnx-node.tgz", "node_modules/sherpa-onnx-node", tarball("sherpa-onnx-node", { "index.js": RECOGNISER }), true],
		[`/npm/${native}.tgz`, `node_modules/${native}`, tarball(native, { "addon.js": `if (require("fs").existsSync(${JSON.stringify(REFUSED)})) throw new Error("addon.node: cannot open shared object file");\nmodule.exports = {};` }), true],
		["/npm/opus-decoder.tgz", "node_modules/opus-decoder", tarball("opus-decoder", { "dist/opus-decoder.min.js": DECODER }), true],
		["/model/encoder.int8.onnx", "model/encoder.int8.onnx", crypto.randomBytes(1_500_000), false],
		["/model/decoder.int8.onnx", "model/decoder.int8.onnx", Buffer.from("decoder"), false],
		["/model/joiner.int8.onnx", "model/joiner.int8.onnx", Buffer.from("joiner"), false],
		["/model/tokens.txt", "model/tokens.txt", Buffer.from("<blk> 0\n"), false],
	];
	const out = parts.map(([p, into, body, unpack]) => {
		if (!src.files.has(p)) src.files.set(p, body);
		const b = src.files.get(p)!;
		return { url: `${src.base}${p}`, pin: unpack ? sri(b) : sri(b, "sha256"), size: b.length, into, ...(unpack ? { unpack } : {}) };
	});
	change(out);
	fs.writeFileSync(LIST, JSON.stringify({ sources: out, total: 1e9, free: 1e6, disk: 10e6 }));
}

// ---- helpers ------------------------------------------------------------------------------------------------

/** voice's program, as `/ext voice <words>` runs it from a phone (the environment `extProgram` gives, and the
 * request's id a channel sets). */
const program = (...words: string[]) => programWith({}, ...words);
const programWith = (more: NodeJS.ProcessEnv, ...words: string[]) =>
	new Promise<{ code: number; out: string; ms: number }>((resolve) => {
		const t0 = Date.now();
		const env = { ...t.env, ...more, PI_PERSONAL_AGENT: "main", PI_PERSONAL_PORT: P(), PI_PERSONAL_SECRETS: priv("secrets"), PI_PERSONAL_STATE: priv("extensions"), PI_PERSONAL_FOLDER: folder(), PI_PERSONAL_REMOTE_ID: `voice-${Date.now()}` };
		const child = spawn(process.execPath, [path.join(ROOT, "kit", "voice", "voice.ts"), ...words], { env, cwd: folder(), stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		child.stdout.on("data", (b) => (out += b));
		child.stderr.on("data", (b) => (out += b));
		child.on("close", (code) => {
			assert.ok(!out.includes(t.home), `no path of the private area: ${out}`);
			resolve({ code: code ?? 1, out, ms: Date.now() - t0 });
		});
	});
/** A command as a channel runs it for its owner (`pp remote main -- <words>`). */
const phone = (words: string[]) =>
	new Promise<{ code: number; out: string; ms: number }>((resolve) => {
		const t0 = Date.now();
		const child = spawn(process.execPath, [CLI, "remote", "main", "--", ...words], { env: { ...t.env, PI_PERSONAL_CHANNEL: "telegram", PI_PERSONAL_REMOTE_ID: `voice-${Date.now()}` } });
		let out = "";
		child.stdout.on("data", (b) => (out += b));
		child.stderr.on("data", (b) => (out += b));
		child.stdin.end();
		child.on("close", (code) => {
			assert.ok(!out.includes(t.home), `no path of the private area: ${out}`);
			resolve({ code: code ?? 1, out, ms: Date.now() - t0 });
		});
	});
const until = async (pred: () => boolean, ms = 60_000, what = "a condition") => {
	for (const end = Date.now() + ms; !pred(); await sleep(100)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
};
/** The fetch ended well: `ready` written, then its progress removed (a moment later, by the fetch's own process). */
const fetched = () => fs.existsSync(path.join(ENGINE(), "ready")) && !fs.existsSync(priv("extensions", "voice", "fetch.json"));
const fetchState = () => JSON.parse(fs.readFileSync(priv("extensions", "voice", "fetch.json"), "utf8"));
const names = (e: port.Seen, id: string) => ((e.refs as port.Ref[] | undefined) ?? []).some((r) => r.id === id);
/** A voice note; `seconds`: the length its last page says (its granule position), the audio staying 1 s. */
function note(seconds?: number): string {
	const f = path.join(t.dir, `note-${++n}-voice.oga`);
	const b = fs.readFileSync(TONE);
	if (seconds) b.writeBigInt64LE(BigInt(seconds * 48000 + 312), b.lastIndexOf("OggS") + 6);
	fs.writeFileSync(f, b);
	return f;
}
/** The processes reading this note (`voice.ts read <note>`). */
const readers = (file: string) =>
	execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" })
		.split("\n")
		.filter((l) => l.includes("voice.ts read") && l.includes(file))
		.map((l) => Number(l.trim().split(" ")[0]));
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
async function send(id: string, file: string | string[], wait = true) {
	const from = port.end(P());
	const asked = t.model.requests.length;
	port.submit(P(), { id, text: "", attachments: [file].flat(), from: { message: 9 }, conversation: "telegram:4242", sender: OWNER } as port.Message);
	if (!wait) return { from };
	const settled = await t.waitEvent("main", from, (e) => e.type === "settled" && names(e, id), 120_000);
	const events = port.events(P(), from).events;
	return {
		from,
		settled,
		requests: t.model.requests.slice(asked),
		lines: events.filter((e) => e.type === "message" && (names(e, `${id}.voice`) || names(e, `${id}.listening`))).map((e) => String(e.text)),
		answers: events.filter((e) => e.type === "message" && names(e, id)).length,
	};
}
const slow = (ms: number) => fs.writeFileSync(path.join(ENGINE(), "node_modules", "sherpa-onnx-node", "slow"), String(ms));
/** Make the fake engine fail ("crash") or be killed by the system ("oom") on its next piece, or stop that. */
const mark = (name: "crash" | "oom", on: boolean) => {
	const f = path.join(ENGINE(), "node_modules", "sherpa-onnx-node", name);
	if (on) fs.writeFileSync(f, "");
	else fs.rmSync(f, { force: true });
};
/** The kernel's out-of-memory score a process asked for (Linux). */
const oomScore = (pid: number) => fs.readFileSync(`/proc/${pid}/oom_score_adj`, "utf8").trim();
/** The fetches running now (`voice.ts fetch`, this copy's). */
const fetchers = () =>
	execFileSync("ps", ["-ww", "-eo", "pid=,args="], { encoding: "utf8" })
		.split("\n")
		.filter((l) => l.includes(path.join(ROOT, "kit", "voice", "voice.ts")) && l.trim().endsWith(" fetch"))
		.map((l) => Number(l.trim().split(" ")[0]));
const setKey = (key?: string) => {
	fs.mkdirSync(priv("secrets"), { recursive: true, mode: 0o700 });
	if (key) fs.writeFileSync(priv("secrets", "groq-key"), `${key}\n`, { mode: 0o600 });
	else fs.rmSync(priv("secrets", "groq-key"), { force: true });
};

before(async () => {
	groq = await fakeGroq();
	src = await sources();
	list();
	// Before the isolated Herdr Core starts: the agent's terminal gets the core's environment.
	process.env.PI_PERSONAL_VOICE_GROQ = groq.base;
	process.env.PI_PERSONAL_VOICE_SOURCES = LIST;
	t = await setup("vlocal");
	assert.equal((await t.cli("init", "main", folder(), "--model", "fake/echo-1")).code, 0);
	assert.equal((await t.cli("start", "main")).code, 0);
	const on = await t.cli("ext", "on", "main", "voice");
	assert.equal(on.code, 0, on.stdout + on.stderr);
	assert.equal((await t.cli("restart", "main")).code, 0); // at the machine, pi takes it at its next start
	assert.equal((await t.cli("send", "main", "hello", "--wait", "--timeout", "60")).code, 0);
});
after(async () => {
	groq?.close();
	src?.close();
	await t?.close();
	fs.rmSync(scratch, { recursive: true, force: true });
});

test("/ext voice here answers at once; the fetch goes on by itself and can be followed; a note meanwhile is told to wait; then notes are read here", async () => {
	src.rate = 300_000; // the model's 1.5 MB in about 5 s
	const here = await program("here");
	assert.equal(here.code, 0, here.out);
	assert.ok(here.ms < 2000, `answered in ${here.ms} ms`);
	assert.equal(here.out, "Fetching the engine for this machine: 2 MB. Your voice notes are read here once it is done; /ext voice says how far it is.\n");
	await until(() => fs.existsSync(priv("extensions", "voice", "fetch.json")) && fetchState().bytes > 100_000, 30_000, "the fetch to go on");
	const check = await program("check");
	assert.match(check.out, /^note {2}Fetching the engine: [0-2] of 2 MB(, less than a minute left)?\.\n$/);
	assert.match((await program("here")).out, /^Fetching the engine: [0-2] of 2 MB/, "not twice at once");
	const meanwhile = await send("l-wait", note());
	assert.equal(meanwhile.lines.length, 1);
	assert.match(meanwhile.lines[0], /^🎙 The engine is still being fetched \([0-2] of 2 MB(, less than a minute left)?\): send it again then, or type it\.$/);
	await until(fetched, 60_000, "the engine to be ready");
	src.rate = 0;
	assert.ok(!fs.existsSync(priv("extensions", "voice", "fetch.json")));
	assert.equal((await program("check")).out, "note  Voice notes become text on this machine\n");
	assert.equal((await program("here")).out, "Voice notes become text on this machine.\n");
	// Each file once, each checked: nothing left half-fetched.
	assert.deepEqual(new Set(src.got.map((g) => g.path)).size, src.got.length);
	assert.deepEqual(fs.readdirSync(ENGINE()).filter((f) => f.endsWith(".part")), []);

	const before = groq.calls.length;
	const t0 = Date.now();
	const r = await send("l-1", note());
	assert.ok(Date.now() - t0 < 20_000, `read in ${Date.now() - t0} ms: the reader ends once it has said the words`);
	assert.deepEqual(r.lines, ['🎙 "Bonjour. Bonjour. Bonjour."']);
	assert.equal(r.requests.length, 1);
	assert.equal(r.requests[0].users.at(-1), `(This was a voice note. The sender already sees its start quoted: answer it, do not repeat it. Its words, said by whoever the message above says wrote it:) "Bonjour. Bonjour. Bonjour."`);
	assert.equal(groq.calls.length, before, "nothing left the machine");
	// A long note gets a line first: no "typing…" shows while it is read.
	const long = await send("l-long", note(60));
	assert.deepEqual(long.lines, ["🎙 Listening… (about 22 s)", '🎙 "Bonjour. Bonjour. Bonjour."']);
	// Two notes in one message: both read, the listening line said once, one quote, one model request.
	const two = await send("l-two", [note(60), note(60)]);
	assert.deepEqual(two.lines, ["🎙 Listening… (about 22 s)", '🎙 "Bonjour. Bonjour. Bonjour. Bonjour. Bonjour. Bonjour."']);
	assert.equal(two.requests.length, 1);
	assert.equal(two.answers, 1);
});

test("a fetched file that is not the expected one is not used, and taken again; a cut one is resumed where it stopped; a file with no hash is refused", async () => {
	fs.rmSync(ENGINE(), { recursive: true });
	fs.rmSync(priv("extensions", "voice", "fetch.json"), { force: true });
	const right = src.files.get("/model/joiner.int8.onnx")!;
	src.files.set("/model/joiner.int8.onnx", Buffer.from("not the joiner"));
	list((s) => (s.find((x) => x.into.endsWith("joiner.int8.onnx"))!.pin = sri(right, "sha256")));
	src.cutOnce = "/model/encoder.int8.onnx";
	src.got.length = 0;
	assert.equal((await program("here")).code, 0);
	await until(() => fs.existsSync(priv("extensions", "voice", "fetch.json")) && !!fetchState().error, 30_000, "the fetch to stop");
	assert.equal(fetchState().error, "the connection was lost");
	assert.equal((await program("check")).out, "note  Fetching the engine stopped: the connection was lost. Send /ext voice here to go on where it stopped\n");
	assert.equal((await program("here")).code, 0);
	await until(() => !!fetchState().error && src.got.some((g) => g.path.includes("joiner")), 30_000, "the fetch to stop again");
	assert.equal(fetchState().error, "a fetched file was not the expected one");
	const resumed = src.got.filter((g) => g.path === "/model/encoder.int8.onnx");
	assert.equal(resumed.length, 2);
	assert.match(resumed[1].range ?? "", /^bytes=[1-9]\d*-$/, "resumed, not fetched again");
	assert.ok(!fs.existsSync(path.join(ENGINE(), "ready")) && !fs.existsSync(path.join(ENGINE(), "model", "joiner.int8.onnx")), "nothing of it used");
	const none = await send("l-broken", note());
	assert.deepEqual(none.lines, ["🎙 Fetching the engine stopped: a fetched file was not the expected one. Send /ext voice here to go on, or type it."]);

	src.files.set("/model/joiner.int8.onnx", right);
	src.got.length = 0;
	assert.equal((await program("here")).code, 0);
	await until(fetched, 30_000, "the engine to be ready");
	assert.deepEqual(src.got.map((g) => g.path), ["/model/joiner.int8.onnx", "/model/tokens.txt"], "what was checked already is not fetched again");

	list((s) => (s[2].pin = ""));
	fs.rmSync(ENGINE(), { recursive: true });
	const refused = await program("here");
	assert.equal(refused.out, "This version of voice cannot fetch its engine (its list of files is broken): use the online way. To use Groq, make a key at console.groq.com/keys, then send /secret groq-key <key> in Telegram (or at the machine: pp secret set groq-key)\n");
	assert.ok(!fs.existsSync(path.join(ENGINE(), "ready")));
	list();
	assert.equal((await program("here")).code, 0);
	await until(fetched, 30_000, "the engine to be ready");
});

test("/ext voice here refuses before fetching anything when the machine has too little memory or room, and names the other way", async () => {
	const ready = path.join(ENGINE(), "ready");
	const was = fs.readFileSync(ready, "utf8");
	fs.rmSync(ready);
	const asked = src.got.length;
	const write = (patch: Record<string, number>) => fs.writeFileSync(LIST, JSON.stringify({ ...JSON.parse(fs.readFileSync(LIST, "utf8")), ...patch }));
	const groqWay = "Online with Groq: about a second; each note is sent to Groq; about $0.04 per hour of speech. To use it, make a key at console.groq.com/keys, then send /secret groq-key <key> in Telegram (or at the machine: pp secret set groq-key)";
	// Nothing chosen yet: this machine's way is offered where it can run, with the size its fetch says (2 MB), and not
	// where the machine has too little memory.
	const aside = `${ENGINE()}-aside`;
	fs.renameSync(ENGINE(), aside);
	try {
		assert.equal((await program("check")).out, `note  Voice notes are not set up yet. Two ways, pick one:\nnote  On this machine: nothing leaves it; a short note takes about 10 seconds, a 2-minute one about 40; 2 MB fetched once. Send /ext voice here\nnote  ${groqWay}\n`);
		write({ total: 64e9 * 1000 });
		assert.equal((await program("check")).out, `note  Voice notes are not set up yet. They can be read online:\nnote  ${groqWay}\n`);
		assert.deepEqual((await send("l-no-here", note())).lines, ["🎙 Voice notes are not set up yet: send /secret groq-key <key> in Telegram."]);
	} finally {
		fs.renameSync(aside, ENGINE());
	}
	assert.equal((await program("here")).out, "This machine has too little memory to read voice notes (it needs a machine with 64000 GB of memory): use the online way. To use Groq, make a key at console.groq.com/keys, then send /secret groq-key <key> in Telegram (or at the machine: pp secret set groq-key)\n");
	write({ total: 1e9, disk: 1e18 });
	assert.match((await program("here")).out, /^Not enough room on this machine: the engine needs \d+ MB free, \d+ MB are free\. Free some space, then send \/ext voice here again\n$/);
	assert.equal(src.got.length, asked, "nothing fetched");
	assert.ok(!fs.existsSync(priv("extensions", "voice", "fetch.json")));
	list();
	fs.writeFileSync(ready, was);
});

test("the words for voice itself are refused from a phone", async () => {
	for (const w of [["fetch"], ["read", TONE]]) {
		const r = await program(...w);
		assert.equal(r.code, 2);
		assert.equal(r.out, "That word is for voice itself: send /ext voice here, or /ext voice online\n");
	}
});

test("an interrupt during a reading: no line, the run stopped, the reader gone", async () => {
	slow(4000);
	const file = note();
	const { from } = await send("l-stop", file, false);
	await until(() => readers(file).length > 0, 30_000, "the reader");
	const [pid] = readers(file);
	// Seen by ps as soon as it is started, before Node has run voice.ts: its score is asked for a moment later.
	if (process.platform === "linux") await until(() => oomScore(pid) === "1000", 5000, "the reader to ask to be taken first in a squeeze, not pi");
	const stop = await t.cli("interrupt", "main");
	assert.equal(stop.code, 0, stop.stdout + stop.stderr);
	const settled = await t.waitEvent("main", from, (e) => e.type === "settled" && names(e, "l-stop"), 60_000);
	assert.ok(settled.error, "the run says it stopped");
	await until(() => !alive(pid), 5000, "the reader to be gone");
	assert.ok(!port.events(P(), from).events.some((e) => e.type === "message" && names(e, "l-stop.voice")));
	slow(0);
});

test("pi killed during a reading: the reader is gone within 5 s; the note is read once it is back, and answered once", async () => {
	slow(1500);
	const file = note();
	const { from } = await send("l-kill", file, false);
	await until(() => readers(file).length > 0, 30_000, "the reader");
	const [reader] = readers(file);
	const pi = Number(lastStart(P()).pid);
	process.kill(pi, "SIGKILL");
	await until(() => !alive(reader), 5000, "the reader to be gone");
	await t.waitEvent("main", from, (e) => e.type === "settled" && names(e, "l-kill"), 120_000);
	const events = port.events(P(), from).events;
	assert.deepEqual(events.filter((e) => e.type === "message" && names(e, "l-kill.voice")).map((e) => e.text), ['🎙 "Bonjour. Bonjour. Bonjour."']);
	assert.equal(events.filter((e) => e.type === "message" && names(e, "l-kill")).length, 1);
	slow(0);
});

test("too long a note, and too little free memory: plain lines, nothing read", async () => {
	const long = await send("l-34", note(34 * 60));
	assert.deepEqual(long.lines, ["🎙 This voice note is 34 minutes long; on this machine I read notes up to 10 minutes. Send a shorter one, or type it."]);
	const ready = path.join(ENGINE(), "ready");
	const was = fs.readFileSync(ready, "utf8");
	fs.writeFileSync(ready, JSON.stringify({ ...JSON.parse(was), free: 1e15 }));
	const tight = await send("l-mem", note());
	fs.writeFileSync(ready, was);
	assert.deepEqual(tight.lines, ["🎙 I could not turn this voice note into text: this machine has not enough free memory right now. Send it again later, or switch: /ext voice online."]);
	assert.equal(tight.answers, 1);

	// A damaged note (bytes after its last page; a file cut inside its header; a header too short): its own fault, said as such; the engine
	// stays ready, so anyone's next note is read.
	const tail = note();
	fs.appendFileSync(tail, Buffer.alloc(40));
	const cut = path.join(t.dir, "cut-voice.oga");
	const head = Buffer.alloc(36);
	head.write("OggS", 0, "latin1");
	head[26] = 1;
	head[27] = 8;
	head.write("OpusHead", 28, "latin1");
	fs.writeFileSync(cut, head);
	// Whole pages, a length of 1 s, but an Opus header of 8 bytes (19 at least): it passes every check but the decoder's.
	const short = path.join(t.dir, "short-head-voice.oga");
	const page = (granule: number, body: Buffer) => {
		const h = Buffer.alloc(28);
		h.write("OggS", 0, "latin1");
		h.writeBigInt64LE(BigInt(granule), 6);
		h[26] = 1;
		h[27] = body.length;
		return Buffer.concat([h, body]);
	};
	fs.writeFileSync(short, Buffer.concat([page(0, Buffer.from("OpusHead")), page(0, Buffer.concat([Buffer.from("OpusTags"), Buffer.alloc(12)])), page(48000, Buffer.from([0xf8, 0xff, 0xfe]))]));
	// A sound packet of 4,000 bytes under a good header: the real decoder takes 3,840 at most and throws (seen with
	// opus-decoder 0.7.12); the fake decoder has the same limit.
	const big = path.join(t.dir, "big-packet-voice.oga");
	const opusHead = Buffer.concat([Buffer.from("OpusHead"), Buffer.from([1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0])]); // 19 bytes, pre-skip 312
	const lacing = [...Array(15).fill(255), 175];
	const wide = Buffer.alloc(27 + lacing.length);
	wide.write("OggS", 0, "latin1");
	wide.writeBigInt64LE(48312n, 6);
	wide[26] = lacing.length;
	Buffer.from(lacing).copy(wide, 27);
	const sound = Buffer.alloc(4000);
	sound[0] = 0xf8;
	fs.writeFileSync(big, Buffer.concat([page(0, opusHead), page(0, Buffer.concat([Buffer.from("OpusTags"), Buffer.alloc(12)])), wide, sound]));
	// A note that says it lasts 1 s but holds 765 packets (the fake decoder makes 1 s of each): far longer than 10
	// minutes, stopped while it is decoded instead of filling the memory.
	const liar = path.join(t.dir, "liar-voice.oga");
	const tiny = () => {
		const h = Buffer.alloc(27 + 255);
		h.write("OggS", 0, "latin1");
		h.writeBigInt64LE(48312n, 6);
		h[26] = 255;
		h.fill(1, 27);
		return Buffer.concat([h, Buffer.alloc(255, 0xf8)]);
	};
	fs.writeFileSync(liar, Buffer.concat([page(0, opusHead), page(0, Buffer.concat([Buffer.from("OpusTags"), Buffer.alloc(12)])), tiny(), tiny(), tiny()]));
	for (const [id, file] of [["l-tail", tail], ["l-cut", cut], ["l-short-head", short], ["l-big-packet", big], ["l-liar", liar]]) {
		const bad = await send(id, file);
		assert.deepEqual(bad.lines, ["🎙 I could not turn this voice note into text: its file is damaged. Send it again, or type it."], id);
		assert.equal(bad.answers, 1, id);
		assert.ok(fs.existsSync(ready), `${id}: a damaged note is not a broken engine`);
	}
	assert.deepEqual((await send("l-after-bad", note())).lines, ['🎙 "Bonjour. Bonjour. Bonjour."']);
	assert.match(fs.readFileSync(priv("extensions", "voice", "log"), "utf8"), /cannot be decoded: longer than it says/);
});

test("a reader that cannot be started (no more processes, or no more open files, allowed for pi): a plain line, pi goes on, the engine stays ready", { skip: process.platform !== "linux" && "prlimit is Linux's" }, async () => {
	const pi = Number(lastStart(P()).pid);
	// pi itself may start no process, or open only 4 more files (a reader needs 8), now; others are not touched. Its
	// reader's spawn then fails as Node reports each: an event after the call (EAGAIN), or with no pipes at all (EMFILE).
	const fourFree = () => {
		const open = new Set(fs.readdirSync(`/proc/${pi}/fd`).map(Number));
		let limit = 0;
		for (let free = 0; free < 4; limit++) if (!open.has(limit)) free++;
		return limit;
	};
	for (const [id, limit] of [["nproc", () => 1], ["nofile", fourFree]] as const) {
		const soft = execFileSync("prlimit", ["--pid", String(pi), `--${id}`, "--output", "SOFT", "--noheadings"], { encoding: "utf8" }).trim();
		execFileSync("prlimit", ["--pid", String(pi), `--${id}=${limit()}:`]);
		let r;
		try {
			r = await send(`l-${id}`, note());
		} finally {
			if (alive(pi)) execFileSync("prlimit", ["--pid", String(pi), `--${id}=${soft}:`]); // else pi ended: asserted below
		}
		assert.ok(alive(pi), `${id}: pi was not ended`);
		assert.deepEqual(r.lines, ["🎙 I could not turn this voice note into text: the engine of this machine could not be started just now. Send it again in a minute, or type it."], id);
		assert.equal(r.answers, 1, id);
		assert.equal(Number(lastStart(P()).pid), pi, `${id}: pi was not started again`);
		assert.ok(fs.existsSync(path.join(ENGINE(), "ready")), id);
		assert.deepEqual((await send(`l-${id}-after`, note())).lines, ['🎙 "Bonjour. Bonjour. Bonjour."'], id);
	}
});

test("killed by the system while reading: the memory line, the engine kept; the engine failing: a plain line, then notes wait for it (never online) until /ext voice here checks it again, fetching nothing", async () => {
	mark("oom", true);
	const oom = await send("l-oom", note());
	mark("oom", false);
	assert.deepEqual(oom.lines, ["🎙 I could not turn this voice note into text: this machine has not enough free memory right now. Send it again later, or switch: /ext voice online."]);
	assert.equal(oom.answers, 1);
	assert.ok(fs.existsSync(path.join(ENGINE(), "ready")), "a squeeze is not a broken engine");

	setKey(groq.key); // a key from before: still, a note never goes online behind the choice of this machine
	const before = groq.calls.length;
	mark("crash", true);
	const broke = await send("l-broke", note());
	mark("crash", false);
	assert.deepEqual(broke.lines, ["🎙 I could not turn this voice note into text: the engine of this machine failed. Send /ext voice here to check it again, or type it."]);
	assert.match(fs.readFileSync(priv("extensions", "voice", "log"), "utf8"), /the engine of this machine failed: exit 1: .*the engine broke/);
	const waits = await send("l-waits", note());
	assert.deepEqual(waits.lines, ["🎙 The engine of this machine failed on a note: send /ext voice here to check it again, or type it."]);
	assert.match(waits.requests![0].users.at(-1)!, /^\(The sender sent a voice note, which could not be turned into text: .*Do not guess/);
	assert.equal(groq.calls.length, before, "nothing left the machine");
	assert.equal((await program("check")).out, "note  The engine of this machine failed on a note: send /ext voice here to check it again\n");

	src.got.length = 0;
	const again = await program("here");
	assert.equal(again.out, "Checking the engine of this machine again: /ext voice says when it is ready.\n");
	assert.ok(again.ms < 2000, `answered in ${again.ms} ms`);
	await until(fetched, 30_000, "the engine to be ready");
	assert.deepEqual(src.got, [], "nothing fetched again");
	assert.deepEqual((await send("l-back", note())).lines, ['🎙 "Bonjour. Bonjour. Bonjour."']);

	// Files of the engine gone since it was fetched (a disk cleaned up, a backup restored in part: seen in a real
	// trial): the check finds it no longer reads, fetches the whole of it once more, and notes are read here again.
	// The decoder is the part a reading of silence alone would not miss.
	fs.rmSync(path.join(ENGINE(), "node_modules", "opus-decoder"), { recursive: true });
	fs.rmSync(path.join(ENGINE(), "ready"));
	src.got.length = 0;
	assert.equal((await program("here")).out, "Checking the engine of this machine again: /ext voice says when it is ready.\n");
	await until(fetched, 60_000, "the engine to be ready again");
	assert.ok(src.got.length > 0, "its files were fetched again");
	assert.deepEqual((await send("l-refetched", note())).lines, ['🎙 "Bonjour. Bonjour. Bonjour."']);
	setKey();
});

test("a fetch that cannot end says why: an engine that does not run here names the online way; a fetch that cannot be started; a full disk", async () => {
	const fetchJson = priv("extensions", "voice", "fetch.json");
	// Its native part refused when loaded (as a macOS that blocks it, or a library missing on this system): fetched
	// whole once more in case its files were damaged, and only then said not to run here.
	fs.writeFileSync(REFUSED, "");
	fs.rmSync(path.join(ENGINE(), "ready"));
	src.got.length = 0;
	assert.equal((await program("here")).out, "Checking the engine of this machine again: /ext voice says when it is ready.\n");
	await until(() => fs.existsSync(fetchJson) && !!fetchState().error, 60_000, "the trial reading to fail");
	assert.equal(fetchState().error, "the engine does not run on this machine");
	assert.ok(src.got.length > 0, "fetched once more before giving up");
	// Asked again after that: the trial reading alone, nothing fetched a third time, and the same line.
	src.got.length = 0;
	fs.rmSync(priv("extensions", "voice", "log"), { force: true });
	assert.equal((await program("here")).out, "Checking the engine of this machine again: /ext voice says when it is ready.\n");
	await until(() => fs.existsSync(priv("extensions", "voice", "log")) && /trial reading: /.test(fs.readFileSync(priv("extensions", "voice", "log"), "utf8")), 30_000, "the second trial reading to fail");
	await until(() => !!fetchState().error, 10_000, "its error to be written");
	assert.equal(fetchState().error, "the engine does not run on this machine");
	assert.deepEqual(src.got, [], "not fetched a third time");
	const other = "Use the online way: make a key at console.groq.com/keys, then send /secret groq-key <key> in Telegram (or at the machine: pp secret set groq-key), then send /ext voice online";
	assert.equal((await program("check")).out, `note  Fetching the engine stopped: the engine does not run on this machine. ${other}\n`);
	assert.deepEqual((await send("l-norun", note())).lines, [`🎙 Fetching the engine stopped: the engine does not run on this machine. ${other}, or type it.`]);
	assert.match(fs.readFileSync(priv("extensions", "voice", "log"), "utf8"), /trial reading: .*cannot open shared object file/);

	// The fetch's own process cannot be started (Node replaced on disk meanwhile): said at once, not "Fetching…".
	const gone = path.join(scratch, "node-gone.cjs");
	fs.writeFileSync(gone, 'process.execPath = "/nonexistent/node";');
	const refused = await programWith({ NODE_OPTIONS: `--require=${gone}` }, "here");
	assert.equal(refused.out, "The fetch could not be started just now: send /ext voice here again in a minute.\n");
	assert.equal(refused.code, 0);
	assert.equal((await program("check")).out, "note  Fetching the engine stopped: it could not be started. Send /ext voice here to go on where it stopped\n");

	// Back: the trial reading asks the kernel to take it first if memory runs out, as a note's reading does.
	fs.rmSync(REFUSED);
	slow(3000);
	assert.equal((await program("here")).code, 0);
	if (process.platform === "linux")
		await until(() => fetchers().some((p) => { try { return oomScore(p) === "1000"; } catch { return false; } }), 20_000, "the trial reading to ask to be taken first");
	await until(fetched, 30_000, "the engine to be ready");
	slow(0);
});

test("a full disk while a file comes in: said as such, the fetch's process not ended unheard", { skip: !fs.existsSync("/dev/full") && "needs /dev/full (Linux) to fill a disk" }, async () => {
	const fetchJson = priv("extensions", "voice", "fetch.json");
	fs.rmSync(ENGINE(), { recursive: true });
	fs.mkdirSync(ENGINE());
	fs.symlinkSync("/dev/full", path.join(ENGINE(), "encoder.int8.onnx.part"));
	assert.equal((await program("here")).code, 0);
	await until(() => fs.existsSync(fetchJson) && !!fetchState().error, 30_000, "the fetch to stop");
	assert.equal(fetchState().error, "this machine ran out of room");
	assert.equal((await program("check")).out, "note  Fetching the engine stopped: this machine ran out of room. Send /ext voice here to go on where it stopped\n");
	await until(() => !fs.existsSync(priv("extensions", "voice", "fetch.lock")), 5000, "the fetch to let go of its lock");
	fs.rmSync(path.join(ENGINE(), "encoder.int8.onnx.part"));
	assert.equal((await program("here")).code, 0);
	await until(fetched, 30_000, "the engine to be ready");
});

test("/ext voice online frees the engine and says how much; the next note goes to Groq", async () => {
	const no = await program("online");
	assert.equal(no.out, "To use Groq, make a key at console.groq.com/keys, then send /secret groq-key <key> in Telegram (or at the machine: pp secret set groq-key). Nothing was changed.\n");
	assert.ok(fs.existsSync(path.join(ENGINE(), "ready")));
	setKey(groq.key);
	const on = await program("online");
	assert.match(on.out, /^Voice notes now go to Groq\. The engine for this machine was removed: 2 MB freed \(\/ext voice here fetches it again\)\.\n$/);
	assert.ok(!fs.existsSync(ENGINE()));
	const before = groq.calls.length;
	const r = await send("l-online", note());
	assert.equal(groq.calls.length - before, 1);
	assert.deepEqual(r.lines, [`🎙 "${groq.text}"`]);
});

test("two /ext voice here at once fetch the engine once; /ext voice online stops a fetch, and here sent just after fetches it again cleanly", async () => {
	const lock = priv("extensions", "voice", "fetch.lock");
	assert.ok(!fs.existsSync(ENGINE()));
	src.rate = 300_000; // the model's 1.5 MB in about 5 s
	src.got.length = 0;
	const twice = await Promise.all([program("here"), program("here")]);
	for (const r of twice) assert.equal(r.code, 0, r.out), assert.ok(r.ms < 2000, `answered in ${r.ms} ms`);
	// Two `here` at the very same moment both start a fetch: the second one, started while the first runs, ends at once.
	await until(() => fs.existsSync(priv("extensions", "voice", "fetch.json")) && fetchState().bytes > 100_000, 30_000, "the fetch to go on");
	assert.equal(fetchers().length, 1);
	const { PI_PERSONAL_REMOTE_ID: _, ...env } = { ...t.env, PI_PERSONAL_STATE: priv("extensions"), PI_PERSONAL_SECRETS: priv("secrets") };
	const second = spawn(process.execPath, [path.join(ROOT, "kit", "voice", "voice.ts"), "fetch"], { env, cwd: folder(), stdio: "ignore" });
	const ended = await Promise.race([new Promise<number | null>((ok) => second.on("close", ok)), sleep(3000).then(() => "running" as const)]);
	second.kill("SIGKILL");
	assert.equal(ended, 0, "the second fetch ends at once, leaving the first one");
	assert.equal(fetchers().length, 1);
	await until(fetched, 60_000, "the engine to be ready");
	assert.equal(new Set(src.got.map((g) => g.path)).size, src.got.length, "each file fetched once");
	assert.equal(src.got.length, 7);
	await until(() => fetchers().length === 0 && !fs.existsSync(lock), 5000, "the fetch to end and let go of its lock");

	// online during a fetch, then here at once: the first fetch is stopped, never writes into the new folder.
	const online = await program("online");
	assert.match(online.out, /^Voice notes now go to Groq\. The engine for this machine was removed: 2 MB freed/);
	assert.equal((await program("here")).code, 0);
	await until(() => fs.existsSync(priv("extensions", "voice", "fetch.json")) && fetchState().bytes > 100_000, 30_000, "the fetch to go on");
	const [first] = fetchers();
	assert.ok(first, "a fetch runs");
	src.hold = true; // a server that stalls: the fetch would only see after 60 s that its folder is gone
	await sleep(1000);
	src.got.length = 0;
	const stop = await program("online");
	assert.equal(stop.code, 0, stop.out);
	await until(() => !alive(first), 2000, "online to stop the fetch");
	src.hold = false;
	assert.ok(!fs.existsSync(ENGINE()) && !fs.existsSync(lock));
	assert.equal((await program("here")).code, 0);
	await until(fetched, 60_000, "the engine to be ready");
	assert.equal(new Set(src.got.map((g) => g.path)).size, src.got.length, "each file fetched once");
	assert.ok(!fs.existsSync(priv("extensions", "voice", "fetch.json")), "the fetch ended well");
	src.rate = 0;
	setKey();
	assert.deepEqual((await send("l-again", note())).lines, ['🎙 "Bonjour. Bonjour. Bonjour."']);
});

// The trunk's `ext <name> [words...]` (an extension's own commands from a phone) is built beside this extension: until
// both are together, this test is skipped.
const phoneWords = fs.readFileSync(CLI, "utf8").includes("ext <name> [words...]");
test("from a phone, /ext voice here answers well within the phone's 20 s while the fetch goes on after it, and /ext voice follows it", { skip: !phoneWords && "needs pp remote's ext <name> [words...]" }, async () => {
	fs.rmSync(ENGINE(), { recursive: true, force: true });
	fs.rmSync(priv("extensions", "voice", "fetch.json"), { force: true });
	src.rate = 300_000; // the model's 1.5 MB in about 5 s
	const here = await phone(["ext", "voice", "here"]);
	assert.equal(here.code, 0, here.out);
	assert.ok(here.ms < 10_000, `answered in ${here.ms} ms`);
	assert.ok(!fetched(), "answered before the fetch ends: it holds nothing of the command");
	assert.equal(here.out, "Fetching the engine for this machine: 2 MB. Your voice notes are read here once it is done; /ext voice says how far it is.\n");
	await until(() => fs.existsSync(priv("extensions", "voice", "fetch.json")) && fetchState().bytes > 100_000, 30_000, "the fetch to go on after the command");
	const how = await phone(["ext", "voice"]);
	assert.equal(how.code, 0, how.out);
	assert.match(how.out, /^voice is on: Talk to your agent with voice notes\n {2}Fetching the engine: [0-2] of 2 MB(, less than a minute left)?\.\n$/);
	const inner = await phone(["ext", "voice", "fetch"]);
	assert.equal(inner.out, "That word is for voice itself: send /ext voice here, or /ext voice online\n");
	await until(fetched, 60_000, "the engine to be ready");
	src.rate = 0;
	assert.equal((await phone(["ext", "voice"])).out, "voice is on: Talk to your agent with voice notes\n  Voice notes become text on this machine\n");
	assert.deepEqual((await send("l-phone", note())).lines, ['🎙 "Bonjour. Bonjour. Bonjour."']);
});

test("free memory on macOS is vm_stat's free, inactive and purgeable pages (Node's own counts the free ones only)", () => {
	// vm_stat's output as macOS prints it (an Apple silicon Mac: pages of 16 KB).
	const sample = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3000.
Pages active:                            250000.
Pages inactive:                          120000.
Pages speculative:                         9000.
Pages throttled:                              0.
Pages wired down:                         90000.
Pages purgeable:                           5000.
"Translation faults":                 123456789.
Pages copy-on-write:                    1234567.
`;
	assert.equal(vmStatBytes(sample), (3000 + 120000 + 5000) * 16384);
	assert.equal(vmStatBytes(sample.replace("16384", "4096")), (3000 + 120000 + 5000) * 4096);
});
