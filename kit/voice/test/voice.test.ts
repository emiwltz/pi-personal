// voice, online with Groq (a fake one beside the test): turned on from the phone with the two ways said; a voice note
// reaches the model as the words that were said, in the same run and with one model request, and the sender sees
// them quoted first; failures told in plain words, a guest's without the owner's fixes; an interrupt drops Groq's
// request and says nothing; never read twice across a restart (read again only when pi died before Groq answered);
// other files untouched; turned off, voice notes arrive as files again.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, before, test } from "node:test";
import * as port from "../../../core/port.ts";
import { CLI, type Env, lastStart, ROOT, setup } from "../../../test/helpers.ts";
import { type FakeTelegram, fakeTelegram } from "../../../test/fake-telegram.ts";
import { type FakeGroq, fakeGroq } from "./fake-groq.ts";

let t: Env;
let groq: FakeGroq;
let tg: FakeTelegram;
const TG_OWNER = 1001;
const P = () => t.portOf("main");
const folder = () => path.join(t.dir, "agents", "main");
const priv = (...p: string[]) => path.join(t.home, "agents", "main", ...p);
const VOICE = () => priv("extensions", "voice");
const TONE = path.join(ROOT, "kit", "voice", "test", "tone.ogg");
const OWNER = { name: "Sam", id: "Telegram user 4242", owner: true };
const GUEST = { name: "Kim", id: "Telegram user 99", owner: false };
let n = 0;

/** A voice note as a channel saves it (its own name, the bytes of a Telegram voice note). */
const note = () => {
	const f = path.join(t.dir, `files-${++n}-voice.oga`);
	fs.copyFileSync(TONE, f);
	return f;
};
/** A command as a channel runs it for its owner (`pp remote main -- <words>`). */
const phone = (words: string[], input = "") =>
	new Promise<{ code: number; out: string }>((resolve) => {
		const child = spawn(process.execPath, [CLI, "remote", "main", "--", ...words], { env: { ...t.env, PI_PERSONAL_CHANNEL: "telegram", PI_PERSONAL_REMOTE_ID: `voice-${Date.now()}` } });
		let out = "";
		child.stdout.on("data", (b) => (out += b));
		child.stderr.on("data", (b) => (out += b));
		child.stdin.end(input);
		child.on("close", (code) => resolve({ code: code ?? 1, out }));
	});
/** voice's program, with the environment the core gives it (`extProgram`). */
const program = (words: string[], more: NodeJS.ProcessEnv = {}) =>
	new Promise<{ code: number; out: string }>((resolve) => {
		const env = { ...t.env, ...more, PI_PERSONAL_AGENT: "main", PI_PERSONAL_PORT: P(), PI_PERSONAL_SECRETS: priv("secrets"), PI_PERSONAL_STATE: priv("extensions"), PI_PERSONAL_FOLDER: folder() };
		const child = spawn(process.execPath, [path.join(ROOT, "kit", "voice", "voice.ts"), ...words], { env, cwd: folder() });
		let out = "";
		child.stdout.on("data", (b) => (out += b));
		child.stderr.on("data", (b) => (out += b));
		child.on("close", (code) => {
			assert.ok(!out.includes(t.home), `no path of the private area: ${out}`);
			resolve({ code: code ?? 1, out });
		});
	});
const setKey = (key: string) => {
	fs.mkdirSync(priv("secrets"), { recursive: true, mode: 0o700 });
	fs.writeFileSync(priv("secrets", "groq-key"), `${key}\n`, { mode: 0o600 });
};
const refsOf = (e: port.Seen) => (e.refs as port.Ref[] | undefined) ?? [];
const names = (e: port.Seen, id: string) => refsOf(e).some((r) => r.id === id);

/** Send a port message as a Telegram channel does, and wait for its settled: what was said meanwhile, in order. */
async function send(id: string, attachments: string[], sender: port.Sender = OWNER, conversation = "test:4242", text = "") {
	const from = port.end(P());
	const asked = t.model.requests.length;
	port.submit(P(), { id, text, attachments, from: { message: 77 }, conversation, sender } as port.Message);
	const settled = await t.waitEvent("main", from, (e) => e.type === "settled" && names(e, id), 120_000);
	const events = port.events(P(), from).events;
	return {
		settled,
		events,
		requests: t.model.requests.slice(asked),
		lines: events.filter((e) => e.type === "message" && names(e, `${id}.voice`)),
		answers: events.filter((e) => e.type === "message" && names(e, id)).map((e) => String(e.text)),
	};
}

before(async () => {
	groq = await fakeGroq();
	// Before the isolated Herdr Core starts: the agent's terminal gets the core's environment, never the real Groq.
	process.env.PI_PERSONAL_VOICE_GROQ = groq.base;
	t = await setup("voice");
	tg = await fakeTelegram();
	assert.equal((await t.cli("init", "main", folder(), "--model", "fake/echo-1")).code, 0);
	// The real Telegram channel, against a fake Bot API, for a voice note sent as a person sends one.
	const file = path.join(folder(), "pi-personal.json");
	fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), channels: { telegram: { apiBase: tg.base } } }, null, 2));
	fs.mkdirSync(priv("secrets"), { recursive: true, mode: 0o700 });
	fs.writeFileSync(priv("secrets", "telegram-token"), `${tg.token}\n`, { mode: 0o600 });
	assert.equal((await t.cli("start", "main")).code, 0);
	assert.equal((await t.cli("channel", "main", "telegram", "allow", String(TG_OWNER))).code, 0);
	assert.equal((await t.cli("send", "main", "hello", "--wait", "--timeout", "60")).code, 0);
});
after(async () => {
	tg?.close();
	groq?.close();
	await t?.close();
});

test("from the phone, /ext on voice: on at once, with the two ways side by side; the check says what is set up", async () => {
	const on = await phone(["ext", "on", "voice"]);
	assert.equal(on.code, 0, on.out);
	assert.match(on.out, /^voice is on: Talk to your agent with voice notes\n  Voice notes are not set up yet\. Two ways, pick one:\n  On this machine: nothing leaves it; .*68[1-5] MB fetched once\. Send \/ext voice here\n  Online with Groq: about a second; each note is sent to Groq; about \$0\.04 per hour of speech\. To use it, make a key at console\.groq\.com\/keys, then send \/secret groq-key <key> in Telegram \(or at the machine: pp secret set groq-key\)$/m);
	assert.match(on.out, /restarted/);
	assert.ok(on.out.length < 1900, `fits one Discord message: ${on.out.length} characters`);
	assert.ok(!on.out.includes(t.home), "no path of the private area");

	// A key Groq refuses, then a good one: what its check says (what /ext voice shows).
	setKey("gsk_wrong");
	const wrong = await program(["check"]);
	assert.equal(wrong.code, 0, wrong.out);
	assert.equal(wrong.out, "note  Groq refused the key: make a new one at console.groq.com/keys and send /secret groq-key <key> in Telegram\n");
	// The key, as /secret gives it from Telegram.
	assert.equal((await phone(["secret", "set", "groq-key"], `${groq.key}\n`)).code, 0);
	const good = await program(["check"]);
	assert.equal(good.out, "note  Voice notes become text online, with Groq: each note is sent to Groq\n");
	const away = await program(["check"], { PI_PERSONAL_VOICE_GROQ: "http://127.0.0.1:9/openai/v1" });
	assert.equal(away.code, 0, away.out);
	assert.equal(away.out, "note  Voice notes become text online, with Groq: each note is sent to Groq; Groq could not be reached just now, so the key was not tried\n");
	assert.ok(!good.out.includes(groq.key) && !wrong.out.includes("gsk_wrong"), "never a key");
	assert.equal(groq.calls.length, 0, "the check sends no voice anywhere");
});

test("a voice note reaches the model as its words, in the same run, with one model request; the sender sees them quoted first", async () => {
	const file = note();
	const r = await send("v-1", [file]);
	assert.equal(r.settled.error, undefined);
	assert.equal(r.requests.length, 1, "no extra model request");
	const users = r.requests[0].users;
	assert.match(users.at(-2)!, /Attached files:\n- .*files-\d+-voice\.oga$/, "the file is there, as before");
	assert.equal(users.at(-1), `(This was a voice note. The sender already sees its start quoted: answer it, do not repeat it. Its words, said by whoever the message above says wrote it:) "${groq.text}"`);
	// Groq got the note once, as its documentation asks.
	const c = groq.calls.at(-1)!;
	assert.equal(groq.calls.length, 1);
	assert.deepEqual({ auth: c.auth, model: c.model, format: c.format, language: c.language, name: c.name, type: c.type }, { auth: `Bearer ${groq.key}`, model: "whisper-large-v3-turbo", format: "json", language: undefined, name: "voice.ogg", type: "audio/ogg" });
	assert.ok(c.bytes!.equals(fs.readFileSync(TONE)));
	// The quote, said to the note's conversation as a reply to it, before the answer.
	assert.equal(r.lines.length, 1);
	assert.equal(r.lines[0].text, `🎙 "${groq.text}"`);
	assert.deepEqual(refsOf(r.lines[0])[0], { id: "v-1.voice", from: { message: 77 }, conversation: "test:4242" });
	const answer = r.events.findIndex((e) => e.type === "message" && names(e, "v-1"));
	assert.ok(answer > r.events.indexOf(r.lines[0]), "the quote comes first");
	assert.equal(r.answers.length, 1);
	// No retry by the bridge, no error.
	assert.ok(!r.events.some((e) => e.type === "error"), JSON.stringify(r.events));
});

test("a voice note sent in Telegram: its words quoted as a reply to it, then the answer", async () => {
	tg.serve("voice-file-1", fs.readFileSync(TONE));
	const sent = tg.sent.length;
	const id = tg.push({ from: { id: TG_OWNER, first_name: "Sam", username: "sam" }, chat: { id: TG_OWNER, type: "private" }, voice: { file_id: "voice-file-1", duration: 1, mime_type: "audio/ogg" } });
	const said = () => tg.sent.slice(sent).filter((s) => s.chat === String(TG_OWNER));
	for (const end = Date.now() + 60_000; said().length < 2; await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, JSON.stringify(said()));
	const [quote, answer] = said();
	assert.deepEqual({ text: quote.text, replyTo: quote.replyTo }, { text: `🎙 "${groq.text}"`, replyTo: id });
	assert.match(answer.text, /^echo: \(This was a voice note\./);
	assert.ok(groq.calls.at(-1)!.bytes!.equals(fs.readFileSync(TONE)), "the bytes Telegram gave");
});

test("a forwarded voice note in Telegram: the model reads who wrote it, and its words are never given as the sender's own", async () => {
	tg.serve("voice-file-fwd", fs.readFileSync(TONE));
	const asked = t.model.requests.length;
	const sent = tg.sent.length;
	tg.push({ from: { id: TG_OWNER, first_name: "Sam", username: "sam" }, chat: { id: TG_OWNER, type: "private" }, forward_origin: { type: "user", sender_user: { id: 5555, first_name: "Mallory" } }, voice: { file_id: "voice-file-fwd", duration: 1, mime_type: "audio/ogg" } });
	for (const end = Date.now() + 60_000; tg.sent.slice(sent).filter((s) => s.chat === String(TG_OWNER)).length < 2; await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, "the quote and the answer");
	const users = t.model.requests.slice(asked).at(-1)!.users;
	assert.match(users.at(-2)!, /^\(Forwarded: written by "Mallory", not by the sender\.\)\n/);
	assert.equal(users.at(-1), `(This was a voice note. The sender already sees its start quoted: answer it, do not repeat it. Its words, said by whoever the message above says wrote it:) "${groq.text}"`);
});

test("a long note: the quote is cut at 200 characters, the model gets every word; Groq slower than the bridge's retry: one request, one answer", async () => {
	const long = Array.from({ length: 40 }, (_, i) => `mot${i}`).join(" ") + " la fin du message.";
	groq.text = long;
	groq.next({ delayMs: 15_000 });
	const before = groq.calls.length;
	const r = await send("v-long", [note()]);
	groq.text = "Rappelle-moi le dentiste demain à 10 h.";
	assert.equal(groq.calls.length - before, 1);
	assert.equal(r.requests.length, 1);
	assert.ok(r.requests[0].users.at(-1)!.endsWith(`"${long}"`));
	const quoted = String(r.lines[0].text);
	assert.equal([...quoted].length, 200 + 4, quoted); // 🎙, a space, the quotes around 200 characters ending in …
	assert.ok(quoted.endsWith(`…"`) && !quoted.includes("la fin"), quoted);
	assert.equal(r.lines.length, 1);
	assert.equal(r.answers.length, 1);
	assert.ok(!r.events.some((e) => e.type === "error"), JSON.stringify(r.events.filter((e) => e.type === "error")));
});

test("Groq refuses the key, is cut off, or has no more for today: the sender reads why in plain words, the model is told not to guess; one request each", async () => {
	const cases: [string, Parameters<FakeGroq["next"]>[0], string][] = [
		["v-401", { status: 401, body: { error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" } } }, "🎙 I could not turn this voice note into text: Groq refused the key. Make a new one at console.groq.com/keys and send /secret groq-key <key> in Telegram, or type it."],
		["v-cut", { cut: true }, "🎙 I could not turn this voice note into text: Groq could not be reached. Send it again in a minute, or type it."],
		["v-429", { status: 429, headers: { "retry-after": "3600" }, body: { error: { message: "Rate limit reached for model `whisper-large-v3-turbo`", type: "tokens", code: "rate_limit_exceeded" } } }, "🎙 I could not turn this voice note into text: Groq's limit for today is reached. Type it, or send /ext voice here to read notes on this machine."],
		["v-busy", { status: 429, headers: { "retry-after": "7" }, body: { error: { message: "Rate limit reached", type: "tokens", code: "rate_limit_exceeded" } } }, "🎙 I could not turn this voice note into text: Groq is busy. Send it again in a minute, or type it."],
		["v-413", { status: 413, body: { error: { message: "Request Entity Too Large", type: "invalid_request_error" } } }, "🎙 I could not turn this voice note into text: it is too large for Groq (25 MB at most). Send a shorter one, or type it."],
		["v-503", { status: 503, body: { error: { message: "Service Unavailable", type: "internal_server_error" } } }, "🎙 I could not turn this voice note into text: Groq is unavailable right now. Send it again in a minute, or type it."],
	];
	for (const [id, answer, line] of cases) {
		const before = groq.calls.length;
		groq.next(answer);
		const r = await send(id, [note()]);
		assert.equal(groq.calls.length - before, 1, id);
		assert.deepEqual(r.lines.map((e) => e.text), [line], id);
		assert.equal(r.requests.length, 1, id);
		assert.match(r.requests[0].users.at(-1)!, /^\(The sender sent a voice note, which could not be turned into text: .*\. They were told so\. Do not guess what it says: answer in one short sentence\.\)$/, id);
		assert.equal(r.answers.length, 1, id);
	}
	// What Groq said is kept for the owner at the machine, never sent to the phone.
	assert.match(fs.readFileSync(path.join(VOICE(), "log"), "utf8"), /Groq refused the key: HTTP 401 .*Invalid API Key/);
});

test("an interrupt while Groq reads a note: nothing said, the run stopped, Groq's request dropped", async () => {
	groq.next({ delayMs: 20_000 });
	const before = groq.calls.length;
	const from = port.end(P());
	port.submit(P(), { id: "v-stop", text: "", attachments: [note()], from: { message: 79 }, conversation: "test:4242", sender: OWNER } as port.Message);
	for (const end = Date.now() + 30_000; groq.calls.length === before; await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, "Groq asked");
	const stop = await t.cli("interrupt", "main");
	assert.equal(stop.code, 0, stop.stdout + stop.stderr);
	const settled = await t.waitEvent("main", from, (e) => e.type === "settled" && names(e, "v-stop"), 30_000);
	assert.ok(settled.error, "the run says it stopped");
	for (const end = Date.now() + 5000; !groq.calls.at(-1)!.dropped; await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, "Groq's request dropped");
	const events = port.events(P(), from).events;
	assert.ok(!events.some((e) => e.type === "message" && names(e, "v-stop.voice")), JSON.stringify(events));
	assert.equal(groq.calls.length - before, 1);
});

test("a guest's voice note: quoted in the guest's conversation; a failure names no fix of the owner's", async () => {
	const ok = await send("v-guest", [note()], GUEST, "test:99");
	assert.equal(ok.lines.length, 1);
	assert.equal(refsOf(ok.lines[0])[0].conversation, "test:99");
	assert.match(ok.requests[0].users.at(-1)!, /Its words, said by whoever the message above says wrote it:\) "/);
	groq.next({ status: 401, body: { error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" } } });
	const bad = await send("v-guest-2", [note()], GUEST, "test:99");
	assert.deepEqual(bad.lines.map((e) => e.text), ["🎙 I could not turn this voice note into text: Groq refused the key. Type it, please."]);
	// What voice keeps: no recording, and no transcript once the conversation holds its message.
	await t.cli("send", "main", "after the notes", "--wait", "--timeout", "60"); // a next run tidies
	const kept = fs.readdirSync(VOICE(), { recursive: true }).map(String);
	assert.ok(!kept.some((f) => /\.(ogg|oga|opus)$/.test(f)), kept.join(", "));
	assert.deepEqual(fs.readdirSync(path.join(VOICE(), "pending")), []);
});

test("an mp3 and a photo pass as files, as before: Groq is not asked", async () => {
	const mp3 = path.join(t.dir, "song.mp3");
	fs.writeFileSync(mp3, Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00 not a voice note", "latin1"));
	const jpg = path.join(t.dir, "photo.jpg");
	fs.writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
	const before = groq.calls.length;
	const r = await send("v-files", [mp3, jpg], OWNER, "test:4242", "look");
	assert.equal(groq.calls.length, before);
	assert.equal(r.lines.length, 0);
	assert.equal(r.requests.length, 1);
	assert.match(r.requests[0].users.at(-1)!, /^look\n\nAttached files:\n- .*song\.mp3\n- .*photo\.jpg$/);
});

test("pi killed just after the quote, in a fresh conversation: the note is not read again, the quote is said once, one answer", async () => {
	assert.equal((await t.cli("new", "main")).code, 0);
	const from = port.end(P());
	const before = groq.calls.length;
	const pid = Number(lastStart(P()).pid);
	port.submit(P(), { id: "v-crash", text: "", attachments: [note()], from: { message: 78 }, conversation: "test:4242", sender: OWNER } as port.Message);
	await t.waitEvent("main", from, (e) => e.type === "message" && names(e, "v-crash.voice"), 60_000);
	process.kill(pid, "SIGKILL");
	await t.waitEvent("main", from, (e) => e.type === "started" && !e.channel && e.pid !== pid, 60_000);
	await t.waitEvent("main", from, (e) => e.type === "settled" && names(e, "v-crash"), 120_000);
	const events = port.events(P(), from).events;
	assert.equal(groq.calls.length - before, 1, "read once");
	assert.equal(events.filter((e) => e.type === "message" && names(e, "v-crash.voice")).length, 1, "quoted once");
	assert.equal(events.filter((e) => e.type === "message" && names(e, "v-crash")).length, 1, "answered once");
	assert.ok(t.model.requests.at(-1)!.users.at(-1)!.endsWith(`"${groq.text}"`), "the words came from what was kept");
});

test("pi killed while Groq reads a note: nothing was kept yet, so the note is read again once pi is back; quoted once, one answer", async () => {
	const from = port.end(P());
	const before = groq.calls.length;
	const pid = Number(lastStart(P()).pid);
	groq.next({ delayMs: 20_000 });
	port.submit(P(), { id: "v-crash-groq", text: "", attachments: [note()], from: { message: 80 }, conversation: "test:4242", sender: OWNER } as port.Message);
	for (const end = Date.now() + 30_000; groq.calls.length === before; await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, "Groq asked");
	process.kill(pid, "SIGKILL");
	await t.waitEvent("main", from, (e) => e.type === "started" && !e.channel && e.pid !== pid, 60_000);
	await t.waitEvent("main", from, (e) => e.type === "settled" && names(e, "v-crash-groq"), 120_000);
	const events = port.events(P(), from).events;
	assert.equal(groq.calls.length - before, 2, "asked again: the first answer never came");
	assert.ok(groq.calls.at(-2)!.dropped, "the first request went with pi");
	assert.equal(events.filter((e) => e.type === "message" && names(e, "v-crash-groq.voice")).length, 1, "quoted once");
	assert.equal(events.filter((e) => e.type === "message" && names(e, "v-crash-groq")).length, 1, "answered once");
});

test("without a key: one plain line, what to send; turned off, a voice note arrives as a file and Groq is not asked; its files stay", async () => {
	fs.rmSync(priv("secrets", "groq-key"));
	const none = await send("v-none", [note()]);
	assert.deepEqual(none.lines.map((e) => e.text), ["🎙 Voice notes are not set up yet: send /ext voice here, or /secret groq-key <key> in Telegram."]);
	assert.equal(none.answers.length, 1);
	const guest = await send("v-none-guest", [note()], GUEST, "test:99");
	assert.deepEqual(guest.lines.map((e) => e.text), ["🎙 I cannot read voice notes yet: type it, please."]);

	setKey(groq.key);
	const off = await phone(["ext", "off", "voice"]);
	assert.equal(off.code, 0, off.out);
	assert.match(off.out, /restarted/);
	const before = groq.calls.length;
	const r = await send("v-off", [note()]);
	assert.equal(groq.calls.length, before);
	assert.equal(r.lines.length, 0);
	assert.match(r.requests.at(-1)!.users.at(-1)!, /^Attached files:\n- .*voice\.oga$/);
	assert.ok(fs.existsSync(path.join(VOICE(), "log")), "its files stay");
});
