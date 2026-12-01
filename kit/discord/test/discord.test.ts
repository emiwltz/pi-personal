// The Discord channel against a fake Discord (HTTP API and Gateway): its check and its pairing code, the owner's
// private messages answered, strangers ignored and recorded, long answers split, rates respected, errors told, files
// both ways, the owner's commands, the agent's questions with buttons, servers, and never losing or repeating a
// message across a dropped connection or a restart of the program.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as port from "../../../core/port.ts";
import { ASKER, CLI, changeSettings, type Env, run, setup, sleep } from "../../../test/helpers.ts";
import { addressed, closedCard, closeFences, newer, oldestFirst, ours, readmeLink, snowflakeAt, snowflakeTime, split, withoutMention } from "../discord.ts";
import { type FakeDiscord, fakeDiscord, type User } from "./fake-discord.ts";

const PROGRAM = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "discord.ts");
let t: Env;
let dc: FakeDiscord;
let owner: User;
let stranger: User;
const P = () => t.portOf("main");
const folder = () => path.join(t.dir, "agents", "main");
const agentHome = () => path.join(t.home, "agents", "main");
const STATE = () => path.join(agentHome(), "channels", "discord");
const until = async (pred: () => boolean, ms = 20_000, what = "a condition") => {
	const end = Date.now() + ms;
	while (!pred()) {
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
		await sleep(100);
	}
};
/** The program run by hand with a channel's environment, as Pi-Personal runs it (a check before it is turned on). */
const program = (...words: string[]) =>
	run(process.execPath, [PROGRAM, ...words], {
		env: {
			...t.env,
			PI_PERSONAL_PORT: P(),
			PI_PERSONAL_STATE: STATE(),
			PI_PERSONAL_SECRETS: path.join(agentHome(), "secrets"),
			PI_PERSONAL_FOLDER: folder(),
			PI_PERSONAL_AGENT: "main",
			PI_PERSONAL_CHANNEL: "discord",
			PI_PERSONAL_SETTINGS: "{}",
		},
		timeout: 60_000,
	}).then(
		(r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
		(e) => ({ code: typeof e.code === "number" ? e.code : 1, stdout: String(e.stdout ?? ""), stderr: String(e.stderr ?? "") }),
	);
const storeToken = (value: string) => execFileSync(process.execPath, [CLI, "secret", "set", "main", "discord-token"], { env: t.env, input: `${value}\n` });
const sentTo = (ch: string) => dc.sent.filter((s) => s.channel === ch);
const taken = (from: number) => port.events(P(), from).events.filter((e) => e.type === "taken");
const takenFile = (id: string) => JSON.parse(fs.readFileSync(path.join(P(), "taken", `${id}.json`), "utf8"));
const noDuplicates = () => assert.deepEqual(port.events(P()).events.filter((e) => e.type === "duplicate" && String(e.id).startsWith("dc-")), [], "no message reached the port twice");
const channelTerminal = async () => JSON.parse((await t.cli("status", "main", "--json")).stdout).channels.find((c: { name: string }) => c.name === "discord");
/** The answer to a message: the first one sent quoting it. */
const replyTo = async (m: { id: string }, ms = 30_000) => {
	await until(() => dc.sent.some((s) => s.replyTo === m.id), ms, `an answer to ${m.id}`);
	return dc.sent.find((s) => s.replyTo === m.id)!.content;
};
const button = (s: { components?: any[] }, label: string) => s.components!.flatMap((r) => r.components).find((b: any) => b.label === label).custom_id as string;
const turnOn = async () => {
	changeSettings(folder(), { channels: { discord: { command: [process.execPath, PROGRAM] } } });
	const r = await t.cli("up");
	assert.equal(r.code, 0, r.stderr);
};

before(async () => {
	t = await setup("dc1");
	dc = await fakeDiscord();
	owner = dc.user(1, "owner");
	stranger = dc.user(2, "stranger");
	assert.equal((await t.cli("init", "main", folder(), "--model", "fake/echo-1")).code, 0);
	fs.mkdirSync(path.join(folder(), ".pi", "extensions", "asker"), { recursive: true });
	fs.writeFileSync(path.join(folder(), ".pi", "extensions", "asker", "index.ts"), ASKER);
	assert.equal((await t.cli("start", "main")).code, 0);
	fs.mkdirSync(STATE(), { recursive: true, mode: 0o700 });
	fs.writeFileSync(path.join(STATE(), "endpoint"), `${dc.base}\n`);
});
after(async () => {
	dc?.close();
	await t?.close();
});

test("units: split, code blocks, mentions, ids and their order, the README link", () => {
	const emoji = "😀".repeat(1500); // 3,000 UTF-16 units
	const parts = split(emoji);
	assert.ok(parts.every((p) => p.length <= 2000));
	assert.equal(parts.join(""), emoji, "never a character cut in two");
	assert.deepEqual(split(`${"a".repeat(1500)}\n\n${"b".repeat(1500)}`), ["a".repeat(1500), "b".repeat(1500)]);
	assert.deepEqual(closeFences(["intro\n```py\nline1", "line2\n```"]), ["intro\n```py\nline1\n```", "```py\nline2\n```"]);
	const bot = "1234567890123456789";
	assert.ok(addressed({ mentions: [{ id: bot }] }, bot));
	assert.ok(addressed({ mentions: [], referenced_message: { author: { id: bot } } }, bot));
	assert.ok(!addressed({ mentions: [{ id: "1" }], referenced_message: { author: { id: "2" } } }, bot));
	assert.equal(withoutMention(`<@${bot}> hello <@!${bot}> there`, bot), "hello there");
	const now = Date.now();
	assert.ok(Math.abs(snowflakeTime(snowflakeAt(now)) - now) < 2);
	assert.ok(newer("10000000000000000001", "9999999999999999999"), "compared as numbers, not as text");
	assert.ok(newer("1"));
	assert.deepEqual(oldestFirst([{ id: "30" }, { id: "200" }, { id: "1" }]).map((m) => m.id), ["1", "30", "200"]);
	assert.equal(readmeLink("https://github.com/someone/pi-personal#readme"), "https://github.com/someone/pi-personal/blob/main/kit/discord/README.md");
	// A card closed after a tap: its outcome added, never over Discord's 2,000 (the edit would be refused, buttons left live).
	// Commands are typed with "!" here: a line written for every channel names them so; a path or code is left alone.
	assert.equal(ours("Send /ext voice here, or /secret groq-key <key> in Telegram. Then /new."), "Send !ext voice here, or /secret groq-key <key> in Telegram. Then !new.");
	assert.equal(ours("see ./new/file, a/status, `/ext on x` and /newer"), "see ./new/file, a/status, `/ext on x` and /newer");
	assert.equal(ours("~/new-ideas.md, /help.txt, `GET /status`\n```\ncurl /status\n/new\n```\nthen /new"), "~/new-ideas.md, /help.txt, `GET /status`\n```\ncurl /status\n/new\n```\nthen !new");
	assert.equal(closedCard("❓ Send it?", "No"), "❓ Send it?\n→ No");
	const full = closedCard(`❓ ${"q".repeat(1990)}`, "that question is closed");
	assert.ok(full.length <= 2000 && full.endsWith("\n→ that question is closed"), String(full.length));
	const smiles = closedCard("😀".repeat(1000), "No");
	assert.ok(smiles.length <= 2000 && !/[\uD800-\uDBFF]\n/.test(smiles), "never a character cut in two");
});

test("check without a token, or with one Discord refuses: a clear FAIL; the program says so and stops; setup asks nothing", async () => {
	const none = await program("check");
	assert.match(none.stdout, /^FAIL  no bot token yet\. Make a bot \(7 steps\): https:\/\/\S+\/blob\/main\/kit\/discord\/README\.md, then send \/secret discord-token <token>/m);
	assert.ok(!none.stdout.includes("#readme"));
	const run1 = await program();
	assert.notEqual(run1.code, 0);
	assert.equal(run1.stderr.trim().split("\n").length, 1, run1.stderr);
	assert.match(run1.stderr, /no bot token/);
	const s = await program("setup");
	assert.equal(s.code, 3);
	assert.equal(s.stdout, "");
	storeToken("not.the.token");
	const bad = await program("check");
	assert.match(bad.stdout, /^FAIL  Discord refuses the bot token: make a new one/m);
	assert.ok(!bad.stdout.includes("not.the.token"));
});

test("at 900 fresh connections in a day, the program stops before asking Discord for another", async () => {
	storeToken(dc.token);
	const dir = fs.mkdtempSync(path.join(t.dir, "cap-"));
	fs.writeFileSync(path.join(dir, "endpoint"), dc.base);
	fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ identify: { day: new Date().toISOString().slice(0, 10), n: 900 } }));
	const ids = dc.gateway.identifies;
	const r = await run(process.execPath, [PROGRAM], { env: { ...t.env, PI_PERSONAL_PORT: P(), PI_PERSONAL_STATE: dir, PI_PERSONAL_SECRETS: path.join(agentHome(), "secrets"), PI_PERSONAL_AGENT: "main" }, timeout: 30_000 }).catch((e) => e);
	assert.equal(r.code, 4);
	assert.match(r.stderr, /Discord allows 1,000 connections a day; stopping until tomorrow to keep the token valid/);
	assert.equal(dc.gateway.identifies, ids, "no IDENTIFY");
});

let code = "";
test("check with a good token while Discord is being turned on: the bot, the link to add it, a fresh code each time; once on, no code", async () => {
	storeToken(dc.token);
	const first = await program("check");
	assert.equal(first.code, 0);
	assert.match(first.stdout, /^ok    bot @pi_test_bot answers$/m);
	assert.match(first.stdout, new RegExp(`^note  add it to your server: https://discord\\.com/oauth2/authorize\\?client_id=${dc.bot.id}&scope=bot&permissions=101376$`, "m"));
	const c1 = /within 15 minutes: (\d{6})$/m.exec(first.stdout)?.[1];
	assert.ok(c1, first.stdout);
	const again = await program("check");
	code = /within 15 minutes: (\d{6})$/m.exec(again.stdout)?.[1] ?? "";
	assert.ok(code);
	assert.equal(JSON.parse(fs.readFileSync(path.join(STATE(), "pairing.json"), "utf8")).code, code, "the newest code is the one that works");
	// The guest list damaged: one FAIL line, which may reach a phone, so no path of the private area.
	fs.writeFileSync(path.join(STATE(), "allow.json"), "{ not json");
	const damaged = await program("check");
	assert.match(damaged.stdout, /^FAIL  the guest list cannot be read: fix or delete it at the machine$/m);
	assert.ok(!damaged.stdout.includes(t.home), damaged.stdout);
	fs.rmSync(path.join(STATE(), "allow.json"));
	await turnOn();
	const on = await t.cli("channel", "main", "discord", "check");
	assert.match(on.stdout, /ok    bot @pi_test_bot answers/);
	assert.match(on.stdout, /note  waiting for its owner, who sends it the code: for a new code, turn Discord off and on again/);
	assert.ok(!/\d{6}/.test(on.stdout), "no code once Discord is on");
	// Proves nothing until assembly: doctor runs no check of a channel declared with its own command, as here. The line
	// above (the check run as Pi-Personal runs it once Discord is on) is the one that holds the rule now.
	const doctor = await t.cli("doctor");
	assert.ok(!doctor.stdout.includes(code), "no code in doctor");
	for (const text of [first.stdout, again.stdout, on.stdout, doctor.stdout]) assert.ok(!text.includes(dc.token), "never the token");
	await until(() => dc.gateway.identifies > 0, 20_000, "the channel to connect");
});

test("pairing: a wrong code is refused and recorded; three misses lock that account, even for the right code", async () => {
	const from = port.end(P());
	const dmStranger = dc.dmChannel(stranger);
	const wrongCode = code === "000000" ? "111111" : "000000";
	dc.dm(stranger, wrongCode);
	await until(() => sentTo(dmStranger).length === 1, 20_000, "the refusal");
	assert.match(sentTo(dmStranger)[0].content, /^That code is not right, or too old\. For a new one, turn Discord off and on again/);
	assert.ok(fs.readFileSync(path.join(STATE(), "unlisted.jsonl"), "utf8").includes(stranger.id), "recorded");
	dc.dm(stranger, wrongCode);
	dc.dm(stranger, wrongCode);
	await until(() => sentTo(dmStranger).length === 3);
	dc.dm(stranger, code);
	await until(() => sentTo(dmStranger).length === 4);
	assert.match(sentTo(dmStranger)[3].content, /^Too many wrong codes from this account/);
	assert.ok(!fs.existsSync(path.join(STATE(), "owner")), "three misses: that account cannot become the owner");
	assert.deepEqual(taken(from), [], "no code reached the agent");
	// Someone let in at the machine before anyone owns the bot: a guest, not a wrong code.
	const early = dc.user(5, "early");
	assert.equal((await t.cli("channel", "main", "discord", "allow", early.id)).code, 0);
	assert.equal(await replyTo(dc.dm(early, "hi before the owner")), "echo: hi before the owner");
	assert.ok(!fs.readFileSync(path.join(STATE(), "unlisted.jsonl"), "utf8").includes(early.id), "not recorded as unlisted");
	assert.equal((await t.cli("channel", "main", "discord", "deny", early.id)).code, 0);
});

test("a late code is refused; turning Discord off and on again gives a new one, which works", async () => {
	const dmOwner = dc.dmChannel(owner);
	const file = path.join(STATE(), "pairing.json");
	fs.writeFileSync(file, JSON.stringify({ code, until: Date.now() - 1000 })); // the 15 minutes are over
	dc.dm(owner, code);
	await until(() => sentTo(dmOwner).length === 1, 20_000, "the refusal");
	assert.match(sentTo(dmOwner)[0].content, /^That code is not right, or too old/);
	assert.ok(!fs.existsSync(path.join(STATE(), "owner")));
	// Off, then on: what /ext does from Telegram, or pp ext at the machine. The check runs while it is not on yet.
	changeSettings(folder(), { channels: { discord: { command: [process.execPath, PROGRAM], enabled: false } } });
	assert.equal((await t.cli("up")).code, 0);
	const fresh = await program("check");
	const next = /within 15 minutes: (\d{6})$/m.exec(fresh.stdout)?.[1];
	assert.ok(next, fresh.stdout);
	code = next;
	const ids = dc.gateway.identifies;
	await turnOn();
	await until(() => dc.gateway.identifies > ids, 20_000, "the channel to connect again");
	// The account locked by three misses may try the new code: a wrong one is just wrong, not "too many".
	assert.match(await replyTo(dc.dm(stranger, code === "000000" ? "111111" : "000000")), /^That code is not right, or too old/);
});

test("the right code in time makes its sender the owner, also when the program dies before Discord answers its welcome", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const before = sentTo(dmOwner).length;
	dc.hold(); // Discord never answers the welcome: the program is killed while it waits
	const m = dc.dm(owner, `${code.slice(0, 3)} ${code.slice(3)}`); // spaces are forgiven
	await until(() => dc.held.length === 1, 20_000, "the welcome");
	assert.deepEqual({ channel: dc.held[0].channel, content: dc.held[0].content, replyTo: dc.held[0].replyTo }, { channel: dmOwner, content: "✅ You are this agent's owner on Discord. Write to me here. My commands start with an exclamation mark: !help lists them.", replyTo: m.id });
	assert.equal(fs.readFileSync(path.join(STATE(), "owner"), "utf8").trim(), owner.id);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(STATE(), "allow.json"), "utf8")).allow, [owner.id]);
	assert.ok(!fs.existsSync(path.join(STATE(), "pairing.json")), "the code is used up");
	const ids = dc.gateway.identifies;
	t.hc("kill", (await channelTerminal()).address);
	assert.match((await t.cli("up")).stdout, /started discord/);
	await until(() => dc.gateway.identifies > ids, 20_000, "the channel to connect again");
	await sleep(2000);
	assert.equal(sentTo(dmOwner).length, before, "the code is not read again after the restart");
	assert.deepEqual(taken(from), [], "no code reached the agent");
	assert.equal(port.pending(P()).length, 0);
	noDuplicates();
	const check = await t.cli("channel", "main", "discord", "check");
	assert.match(check.stdout, /ok    owner set; 1 allowed/);
});

test("the owner's private message is answered, quoting it, with typing while the agent works", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const m = dc.dm(owner, "hello from the phone");
	await until(() => sentTo(dmOwner).some((s) => s.content === "echo: hello from the phone"), 30_000, "the answer");
	const answer = sentTo(dmOwner).find((s) => s.content === "echo: hello from the phone")!;
	assert.equal(answer.replyTo, m.id);
	assert.deepEqual(answer.allowedMentions, { parse: [] });
	const msg = takenFile(`dc-${m.id}`);
	assert.equal(msg.conversation, `discord:${dmOwner}`);
	assert.deepEqual(msg.sender, { name: "Owner @owner", id: `Discord user ${owner.id}`, owner: true });
	assert.equal(taken(from).length, 1);
	// Discord shows "typing" 10 s: a longer run is shown again and again until its answer.
	const typed = dc.typing.length;
	dc.dm(owner, "tool: sleep 11; echo slow");
	await until(() => sentTo(dmOwner).some((s) => s.content.startsWith("done: slow")), 40_000, "the slow answer");
	const times = [...dc.typing.slice(typed).filter((x) => x.channel === dmOwner).map((x) => x.at), sentTo(dmOwner).find((s) => s.content.startsWith("done: slow"))!.at];
	assert.ok(times.length >= 3, "typing shown more than once");
	const gaps = times.slice(1).map((x, i) => x - times[i]);
	assert.ok(Math.max(...gaps) < 10_000, `typing kept up while it works (gaps ${gaps.join(", ")} ms)`);
	noDuplicates();
});

test("a stranger's private message never reaches the agent: recorded once, the owner asked once; Allow lets them in", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const dmStranger = dc.dmChannel(stranger);
	const asked = sentTo(dmOwner).length;
	const quiet = sentTo(dmStranger).length;
	const m = dc.dm(stranger, "let me in");
	await until(() => sentTo(dmOwner).length > asked, 20_000, "the owner asked");
	const card = sentTo(dmOwner).at(-1)!;
	assert.equal(card.content, `👤 "Stranger @stranger" (Discord user ${stranger.id}) wants to talk to me in a private message: "let me in"\nAllow only someone you trust with your computer: they can make me do anything.`);
	assert.equal(button(card, "Allow"), `allow ${stranger.id} ${dmStranger} ${m.id} dm`);
	assert.equal(button(card, "Ignore"), `ignore ${stranger.id}`);
	dc.dm(stranger, "please?");
	const mark = dc.dm(owner, "marker one");
	await until(() => sentTo(dmOwner).some((s) => s.content === "echo: marker one"), 30_000, "the marker");
	assert.equal(sentTo(dmOwner).filter((s) => s.content.startsWith("👤")).length, 1, "asked once");
	assert.equal(sentTo(dmStranger).length, quiet, "silence to the stranger");
	assert.deepEqual(taken(from).map((e) => e.id), [`dc-${mark.id}`]);
	assert.equal(fs.readFileSync(path.join(STATE(), "unlisted.jsonl"), "utf8").trim().split("\n").filter((l) => l.includes(stranger.id)).length, 1, "recorded once");
	assert.match((await t.cli("channel", "main", "discord", "who")).stdout, new RegExp(`${stranger.id}\\s+@stranger`));
	const tap = dc.tap(owner, card, button(card, "Allow"));
	await until(() => dc.callbacks.some((c) => c.interaction === tap), 10_000, "the tap acknowledged");
	assert.equal(dc.callbacks.find((c) => c.interaction === tap)!.type, 6);
	assert.equal(await replyTo(m), "You can talk to me now: write your message again.");
	await until(() => dc.edits.some((e) => e.message === card.id), 10_000, "the card closed");
	assert.deepEqual(dc.edits.find((e) => e.message === card.id), { ...dc.edits.find((e) => e.message === card.id)!, content: `${card.content}\n→ allowed: they can talk to me now`, components: [] });
	// A fresh session at once: what they write now comes back only from the history, read from the tap on.
	const ids = dc.gateway.identifies;
	dc.invalidate();
	const hello = dc.dm(stranger, "hello, I am a guest now");
	await until(() => dc.gateway.identifies > ids, 20_000, "a fresh session");
	assert.equal(await replyTo(hello), "echo: hello, I am a guest now");
	assert.deepEqual(takenFile(`dc-${hello.id}`).sender, { name: "Stranger @stranger", id: `Discord user ${stranger.id}` }, "a guest, not the owner");
	assert.ok(!fs.existsSync(path.join(P(), "taken", `dc-${m.id}.json`)), "what was written before is never passed on");
});

test("a long answer is split into pieces of at most 2,000 characters, the first quoting; a 429 is waited for", async () => {
	const dmOwner = dc.dmChannel(owner);
	dc.tooFast(2);
	const m = dc.dm(owner, "long:4500");
	await until(() => sentTo(dmOwner).filter((s) => /^x+$/.test(s.content)).length === 3, 40_000, "three pieces");
	const pieces = sentTo(dmOwner).filter((s) => /^x+$/.test(s.content));
	assert.equal(pieces.map((p) => p.content.length).reduce((a, b) => a + b), 4500);
	assert.ok(pieces.every((p) => p.content.length <= 2000));
	assert.deepEqual(pieces.map((p) => p.replyTo), [m.id, undefined, undefined]);
	assert.ok(pieces[0].at - dc.limited.at(-1)! >= 2000, "waited for retry_after");
	noDuplicates();
});

test("an error is told to the sender, quoting; pp send --conversation reaches the owner's private channel, never a channel not served", async () => {
	const dmOwner = dc.dmChannel(owner);
	const m = dc.dm(owner, "fail: no credit left");
	assert.match(await replyTo(m), /^⚠️ The agent could not answer: .*fake refusal: no credit left/);
	const r = await t.cli("send", "main", "the build is green", "--conversation", `discord:${dmOwner}`, "--wait", "--timeout", "30");
	assert.equal(r.code, 0, r.stderr);
	await until(() => sentTo(dmOwner).some((s) => s.content === "echo: the build is green"), 20_000, "the program's message");
	const nowhere = dc.snowflake();
	await t.cli("send", "main", "spam it", "--conversation", `discord:${nowhere}`, "--wait", "--timeout", "30");
	const mark = dc.dm(owner, "marker two");
	await replyTo(mark);
	assert.equal(sentTo(nowhere).length, 0, "nothing to a channel that is not served");
});

test("files both ways: an attachment saved in the private state, one too large named; the agent's file uploaded, quoting; a refused upload told", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
	const second = Buffer.from("another picture");
	// Two pictures pasted from a phone are both called image.png: both kept.
	const m = dc.dm(owner, "look at this", { files: [{ name: "image.png", bytes }, { name: "image.png", bytes: second }, { name: "big.zip", bytes: Buffer.from("x"), size: 30 * 1024 * 1024 }] });
	await t.waitEvent("main", from, (e) => e.type === "taken" && e.id === `dc-${m.id}`, 30_000);
	const msg = takenFile(`dc-${m.id}`);
	assert.equal(msg.attachments.length, 2);
	assert.notEqual(msg.attachments[0], msg.attachments[1]);
	assert.ok(msg.attachments.every((a: string) => a.startsWith(path.join(STATE(), "files"))), msg.attachments.join(" "));
	assert.deepEqual(msg.attachments.map((a: string) => fs.readFileSync(a)), [bytes, second]);
	assert.equal(msg.text, "look at this\n(an attachment was too large to save: big.zip, 30 MB)");
	const out = path.join(folder(), "out");
	fs.mkdirSync(out, { recursive: true });
	fs.writeFileSync(path.join(out, "chart.png"), "png bytes");
	const a = dc.dm(owner, 'call: attach_file {"path":"out/chart.png"}');
	await until(() => dc.uploads.some((u) => u.name === "chart.png"), 30_000, "the upload");
	const u = dc.uploads.find((x) => x.name === "chart.png")!;
	assert.deepEqual({ channel: u.channel, bytes: u.bytes.toString(), replyTo: u.replyTo }, { channel: dmOwner, bytes: "png bytes", replyTo: a.id });
	// Discord has a hiccup (a 502): the upload is tried again, and arrives once, with nothing told.
	fs.writeFileSync(path.join(out, "retry.txt"), "second try");
	dc.serverErrorOnce();
	const b = dc.dm(owner, 'call: attach_file {"path":"out/retry.txt"}');
	await until(() => dc.uploads.some((x) => x.name === "retry.txt"), 30_000, "the upload, tried again");
	await replyTo(b);
	assert.equal(dc.uploads.filter((x) => x.name === "retry.txt").length, 1);
	assert.ok(!sentTo(dmOwner).some((s) => s.content.startsWith("⚠️ The agent sent a file that could not be delivered: retry.txt")), "nothing to tell");
	fs.writeFileSync(path.join(out, "notes.pdf"), "pdf bytes");
	dc.refuseUpload();
	dc.dm(owner, 'call: attach_file {"path":"out/notes.pdf"}');
	await until(() => sentTo(dmOwner).some((s) => s.content.startsWith("⚠️ The agent sent a file that could not be delivered: notes.pdf")), 30_000, "the refusal told");
	assert.ok(!dc.uploads.some((x) => x.name === "notes.pdf"));
	fs.writeFileSync(path.join(out, "huge.bin"), "");
	fs.truncateSync(path.join(out, "huge.bin"), 26 * 1024 * 1024); // sparse: no disk used
	const h = dc.dm(owner, 'call: attach_file {"path":"out/huge.bin"}');
	assert.equal(await replyTo(h), "⚠️ The agent sent a file that could not be delivered: huge.bin (it is over Discord's 25 MB limit).");
	fs.rmSync(path.join(out, "huge.bin"));
});

test("the owner's commands are obeyed and never reach the agent; a guest's is refused; keys are refused and kept nowhere", async () => {
	const dmOwner = dc.dmChannel(owner);
	assert.match(await replyTo(dc.dm(owner, "!help")), /^📖 \*\*Commands\*\*/);
	const status = dc.dm(owner, "!status");
	assert.match(await replyTo(status), /^📊 main is idle\nModel: fake\/echo-1\nDiscord: running/);
	// A setting alone: the one in use and how to change it, never the raw list a channel draws buttons from.
	assert.equal(await replyTo(dc.dm(owner, "!model")), "🧠 fake/echo-1\nTo change it: !model provider/id");
	assert.match(await replyTo(dc.dm(owner, "!thinking")), /^💭 not set[^\n]*\nTo change it: !thinking level \(off, minimal, low, medium, high, xhigh, max\)$/);
	assert.match(await replyTo(dc.dm(owner, "!ext")), /^🧰 Extensions \(!ext on name, !ext off name; !ext name: how one is\)\n/);
	// Declared here with a command of its own, as a person's own program would be: the shipped one's switch leaves it alone.
	assert.match(await replyTo(dc.dm(owner, "!ext off discord")), /^⚠️ discord is a channel of your own here, with its own command/);
	const from = port.end(P());
	const run = dc.dm(owner, "tool: sleep 5; echo too late");
	await t.waitEvent("main", from, (e) => e.type === "taken" && e.id === `dc-${run.id}`, 30_000);
	const stop = dc.dm(owner, "!stop");
	assert.equal(await replyTo(stop), "⏹ Asked the run to stop");
	assert.deepEqual(
		(({ control, text }) => ({ control, text }))(takenFile(`dc-${stop.id}`)),
		{ control: "interrupt", text: "" },
		"its id is the message's: read twice, done once",
	);
	assert.equal(await replyTo(run), "⏹ Stopped before an answer.");
	const fresh = dc.dm(owner, "/new"); // with a slash, sent as plain text: taken too
	assert.equal(await replyTo(fresh, 60_000), "✨ main: a new conversation; pi is ready");
	for (const m of [status, fresh]) assert.ok(!fs.existsSync(path.join(P(), "taken", `dc-${m.id}.json`)), "a command never reaches the agent");
	assert.match(await replyTo(dc.dm(stranger, "!stop")), /^!stop is obeyed only from this agent's owner/);
	assert.match(await replyTo(dc.dm(stranger, "/secret weather-key s3cr3t-value-42")), /^⚠️ Keys are not taken from Discord.*Delete your message now/, "a guest's key: told to delete it too");
	const key = dc.dm(owner, "/secret weather-key s3cr3t-value-42");
	assert.match(await replyTo(key), /^⚠️ Keys are not taken from Discord/);
	const found: string[] = [];
	const walk = (dir: string) => {
		for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
			const f = path.join(dir, e.name);
			if (e.isDirectory()) walk(f);
			else if (e.isFile() && fs.readFileSync(f).includes("s3cr3t-value-42")) found.push(f);
		}
	};
	walk(t.home);
	assert.deepEqual(found, [], "the value is in no file");
	assert.ok(sentTo(dmOwner).every((s) => !s.content.includes("s3cr3t-value-42")));
});

test("a forwarded message says someone else wrote it, and is never obeyed as a command", async () => {
	const m = dc.dm(owner, "", { message_reference: { type: 1, message_id: dc.snowflake(), channel_id: dc.snowflake() }, message_snapshots: [{ message: { content: "/stop" } }] });
	assert.equal(await replyTo(m), "echo: (Forwarded: written by someone else, not by the sender.)\n!stop"); // the command named as it is typed here
	assert.equal(takenFile(`dc-${m.id}`).sender.owner, true, "the owner passed it on");
});

test("a question goes to the owner with buttons, whoever's run it is; a guest's tap does nothing; the owner's tap answers it at once, even while sends wait; a second tap: closed", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const dmGuest = dc.dmChannel(stranger);
	const before = dc.sent.length;
	const ask = dc.dm(stranger, 'call: ask_owner {"title":"Send the report?","options":["Yes","No"]}');
	const q = await t.waitEvent("main", from, (e) => e.type === "question" && e.title === "Send the report?", 30_000);
	await until(() => dc.sent.slice(before).some((s) => s.content.startsWith("❓")), 20_000, "the question");
	const cards = dc.sent.slice(before).filter((s) => s.content.startsWith("❓"));
	assert.deepEqual(cards.map((c) => c.channel), [dmOwner], "to the owner only");
	const card = cards[0];
	assert.equal(card.content, `❓ Send the report?\n(asked while it works for discord:${dmGuest})`);
	assert.deepEqual(card.components, [{ type: 1, components: [{ type: 2, style: 2, label: "Yes", custom_id: `answer ${q.id} 1` }, { type: 2, style: 2, label: "No", custom_id: `answer ${q.id} 2` }] }]);
	await until(() => sentTo(dmGuest).some((s) => s.content === "⏳ The agent waits for its owner's answer before it can go on."), 20_000, "the guest told");
	const g = dc.tap(stranger, card, `answer ${q.id} 1`);
	await until(() => dc.callbacks.some((c) => c.interaction === g), 10_000, "the guest's tap acknowledged");
	await sleep(1000);
	assert.ok(!port.events(P(), from).events.some((e) => e.type === "answered"), "a guest's tap answers nothing");
	// Discord slows sends down: a note said now waits 8 s to be sent. A tap is not held up by it.
	dc.tooFast(8);
	port.submit(P(), { id: "dc-note-1", text: "Reminder: the bins.", conversation: `discord:${dmOwner}`, wake: false });
	const limits = dc.limited.length;
	await until(() => dc.limited.length > limits, 20_000, "the 429");
	const tapped = Date.now();
	const o = dc.tap(owner, card, `answer ${q.id} 2`);
	await until(() => dc.callbacks.some((c) => c.interaction === o), 3000, "the owner's tap acknowledged within 3 s");
	const done = await t.waitEvent("main", from, (e) => e.type === "answered" && e.id === q.id, 20_000);
	assert.equal(done.by, "port");
	assert.ok(Date.parse(String(done.at)) < dc.limited.at(-1)! + 8000, `answered before the 8 s wait ends (${Date.parse(String(done.at)) - tapped} ms after the tap)`);
	await until(() => dc.edits.some((e) => e.message === card.id), 20_000, "the card closed");
	assert.deepEqual((({ content, components }) => ({ content, components }))(dc.edits.find((e) => e.message === card.id)!), { content: `${card.content}\n→ No`, components: [] });
	await until(() => sentTo(dmGuest).some((s) => s.content === "done: answer: No" && s.replyTo === ask.id), 60_000, "the guest's answer");
	const edits = dc.edits.length;
	dc.tap(owner, card, `answer ${q.id} 2`);
	await until(() => dc.edits.length > edits, 20_000, "the second tap");
	assert.equal(dc.edits.at(-1)!.content, `${card.content}\n→ that question is closed`);
	assert.ok(!sentTo(dmOwner).some((s) => s.content.includes(`The question ${q.id} is closed`)), "answered from here: no other notice");
	// More options than Discord's 25 buttons: the command to type instead.
	const many = port.end(P());
	const options = Array.from({ length: 26 }, (_x, i) => `option ${i + 1}`);
	dc.dm(owner, `call: ask_owner ${JSON.stringify({ title: "Pick one", options, wait: false })}`);
	const big = await t.waitEvent("main", many, (e) => e.type === "question" && e.title === "Pick one", 30_000);
	await until(() => sentTo(dmOwner).some((s) => s.content.startsWith("❓ Pick one")), 20_000, "the big question");
	const bigCard = sentTo(dmOwner).find((s) => s.content.startsWith("❓ Pick one"))!;
	assert.equal(bigCard.content, `❓ Pick one\nTo answer: !answer ${big.id} <the option's number>`);
	assert.equal(bigCard.components, undefined);
	// A free answer, closed by a restart of the agent before it came: told.
	const asked = port.end(P());
	dc.dm(owner, 'call: ask_owner {"title":"Which name?"}');
	const free = await t.waitEvent("main", asked, (e) => e.type === "question" && e.title === "Which name?", 30_000);
	await until(() => sentTo(dmOwner).some((s) => s.content === `❓ Which name?\nTo answer: !answer ${free.id} <your text>` && !s.components), 20_000, "the free question");
	assert.equal((await t.cli("remote", "main", "--", "restart")).code, 0);
	await until(() => sentTo(dmOwner).some((s) => s.content === `The question ${free.id} is closed: the agent restarted before an answer.`), 60_000, "the closing told");
});

test("servers: the owner asked once about a channel; Yes; mentions and replies to the bot answered there, quoting; everything else never reaches the agent; a stranger asked about once, then allowed", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const room = dc.snowflake();
	const at = (text: string) => `<@${dc.bot.id}> ${text}`;
	const mention = { mentions: [dc.bot] };
	dc.post(room, owner, at("are you there?"), mention);
	// The card itself: an answer of the run the test before cut may still arrive in this chat.
	await until(() => sentTo(dmOwner).some((s) => s.content.includes(`<#${room}>`)), 20_000, "the owner asked");
	const card = sentTo(dmOwner).find((s) => s.content.includes(`<#${room}>`))!;
	assert.equal(card.content, `📣 Someone mentioned me in <#${room}>. Should I answer there?`);
	dc.post(room, owner, at("still there?"), mention);
	await replyTo(dc.dm(owner, "marker three"));
	assert.equal(sentTo(dmOwner).filter((s) => s.content.startsWith("📣")).length, 1, "asked once");
	assert.equal(sentTo(room).length, 0, "silence there");
	dc.tap(owner, card, button(card, "Yes"));
	await until(() => dc.edits.some((e) => e.message === card.id), 10_000, "the card closed");
	assert.ok(JSON.parse(fs.readFileSync(path.join(STATE(), "allow.json"), "utf8")).allow.includes(room));
	const m = dc.post(room, owner, at("what is 2+2?"), mention);
	assert.equal(await replyTo(m), "echo: (In a Discord server channel: everyone there reads your answer.)\nwhat is 2+2?");
	const msg = takenFile(`dc-${m.id}`);
	assert.equal(msg.conversation, `discord:${room}`);
	assert.equal(msg.sender.owner, true);
	const otherBot = { id: dc.snowflake(), username: "another_bot", bot: true };
	const ignored = [
		dc.post(room, owner, "talking among ourselves"),
		dc.post(room, otherBot, at("hi"), mention),
		dc.post(room, owner, at("from a hook"), { ...mention, webhook_id: "77" }),
	];
	const mine = sentTo(room).at(-1)!;
	const reply = dc.post(room, owner, "and 3+3?", { message_reference: { message_id: mine.id }, referenced_message: { id: mine.id, author: dc.bot } });
	assert.match(await replyTo(reply), /^echo: \(In a Discord server channel[^\n]*\nand 3\+3\?$/);
	for (const x of ignored) assert.ok(!fs.existsSync(path.join(P(), "taken", `dc-${x.id}.json`)), x.content);
	// A reply with the @ turned off: Discord gives the bot no text (no privileged intent), so it asks for the @.
	const blank = dc.post(room, owner, "", { message_reference: { message_id: mine.id }, referenced_message: { id: mine.id, author: dc.bot } });
	assert.equal(await replyTo(blank), "I can read a reply only when it mentions me: keep the @ on.");
	// A stranger mentions the bot there: silence, the owner asked once.
	const visitor = dc.user(3, "visitor");
	const v = dc.post(room, visitor, at("hello?"), mention);
	await until(() => sentTo(dmOwner).some((s) => s.content.startsWith("👤") && s.content.includes(visitor.id)), 20_000, "the owner asked about her");
	dc.post(room, visitor, at("hello again?"), mention);
	await replyTo(dc.dm(owner, "marker four"));
	const about = sentTo(dmOwner).filter((s) => s.content.startsWith("👤") && s.content.includes(visitor.id));
	assert.equal(about.length, 1, "asked once");
	assert.equal(about[0].content, `👤 "Visitor @visitor" (Discord user ${visitor.id}) wants to talk to me in <#${room}>: "hello?"\nAllow only someone you trust with your computer: they can make me do anything.`);
	assert.equal(sentTo(room).filter((s) => s.replyTo === v.id).length, 0, "silence to her");
	dc.tap(owner, about[0], button(about[0], "Allow"));
	assert.equal(await replyTo(v), "You can talk to me now: mention me again.");
	const now = dc.post(room, visitor, at("now?"), mention);
	assert.match(await replyTo(now), /\nnow\?$/);
	assert.equal(await replyTo(dc.post(room, owner, at("!stop"), mention)), "Commands work only in my private messages.");
	// A key written in a server: everyone there can read it, so it must be deleted.
	assert.match(await replyTo(dc.post(room, owner, at("/secret weather-key s3cr3t-value-42"), mention)), /^⚠️ That message showed a key to everyone here: delete it, and change the key\./);
	// Ignore: the card closed, she is not let in, never asked about again.
	const shy = dc.user(6, "shy");
	dc.post(room, shy, at("hi?"), mention);
	await until(() => sentTo(dmOwner).some((s) => s.content.startsWith("👤") && s.content.includes(shy.id)), 20_000, "the owner asked about him");
	const shyCard = sentTo(dmOwner).find((s) => s.content.startsWith("👤") && s.content.includes(shy.id))!;
	dc.tap(owner, shyCard, button(shyCard, "Ignore"));
	await until(() => dc.edits.some((e) => e.message === shyCard.id), 10_000, "the card closed");
	assert.equal(dc.edits.find((e) => e.message === shyCard.id)!.content, `${shyCard.content}\n→ ignored: I will not ask about them again. To let them in later: !ext discord allow ${shy.id}`);
	const shyAgain = dc.post(room, shy, at("hi again?"), mention);
	// No: the channel is not served, never asked about again.
	const lounge = dc.snowflake();
	dc.post(lounge, owner, at("here?"), mention);
	await until(() => sentTo(dmOwner).some((s) => s.content.includes(`<#${lounge}>`)), 20_000, "the owner asked about the channel");
	const loungeCard = sentTo(dmOwner).find((s) => s.content.includes(`<#${lounge}>`))!;
	dc.tap(owner, loungeCard, button(loungeCard, "No"));
	await until(() => dc.edits.some((e) => e.message === loungeCard.id), 10_000, "the card closed");
	assert.equal(dc.edits.find((e) => e.message === loungeCard.id)!.content, `${loungeCard.content}\n→ no: I stay silent there. To change that later: !ext discord allow ${lounge}`);
	dc.post(lounge, owner, at("here now?"), mention);
	// A channel taken off the list at the machine between the question and the tap: Allow lets the person in, and the
	// bot says nothing there, nor serves it.
	const hall = dc.snowflake();
	assert.equal((await t.cli("channel", "main", "discord", "allow", hall)).code, 0);
	const late = dc.user(7, "late");
	const lateMsg = dc.post(hall, late, at("anyone?"), mention);
	await until(() => sentTo(dmOwner).some((s) => s.content.startsWith("👤") && s.content.includes(late.id)), 20_000, "the owner asked about her");
	const lateCard = sentTo(dmOwner).find((s) => s.content.startsWith("👤") && s.content.includes(late.id))!;
	assert.equal(button(lateCard, "Allow"), `allow ${late.id} ${hall} ${lateMsg.id} server`);
	assert.equal((await t.cli("channel", "main", "discord", "deny", hall)).code, 0);
	dc.tap(owner, lateCard, button(lateCard, "Allow"));
	await until(() => dc.edits.some((e) => e.message === lateCard.id), 10_000, "the card closed");
	await replyTo(dc.dm(owner, "marker decisions"));
	assert.equal(sentTo(hall).length, 0, "nothing said in a channel taken off the list");
	assert.equal(JSON.parse(fs.readFileSync(path.join(STATE(), "state.json"), "utf8")).dms[hall], undefined, "not taken for a private chat");
	const list = JSON.parse(fs.readFileSync(path.join(STATE(), "allow.json"), "utf8")).allow;
	assert.ok(list.includes(late.id) && !list.includes(hall) && !list.includes(shy.id) && !list.includes(lounge));
	assert.equal(sentTo(dmOwner).filter((s) => s.content.includes(shy.id) || s.content.includes(`<#${lounge}>`)).length, 2, "never asked again");
	assert.equal(sentTo(room).filter((s) => s.replyTo === shyAgain.id).length + sentTo(lounge).length, 0, "silence");
	// Discord refuses the bot's answers there: the owner is told once.
	dc.refuse(room);
	const r1 = dc.post(room, owner, at("refused one"), mention);
	const r2 = dc.post(room, owner, at("refused two"), mention);
	for (const r of [r1, r2]) await t.waitEvent("main", from, (e) => e.type === "settled" && (e.refs as port.Ref[]).some((x) => x.id === `dc-${r.id}`), 30_000);
	await replyTo(dc.dm(owner, "marker five"));
	const told = () => sentTo(dmOwner).filter((s) => s.content.startsWith(`⚠️ Discord refused my answer in <#${room}>`));
	assert.equal(told().length, 1, "told once");
	// A send there works again, then is refused again: told again.
	dc.refuse(room, 0);
	await replyTo(dc.post(room, owner, at("accepted again?"), mention));
	dc.refuse(room);
	const r3 = dc.post(room, owner, at("refused three"), mention);
	await t.waitEvent("main", from, (e) => e.type === "settled" && (e.refs as port.Ref[]).some((x) => x.id === `dc-${r3.id}`), 30_000);
	await until(() => told().length === 2, 20_000, "told again");
	noDuplicates();
});

test("the connection dropped in the middle of a run: resumed, nothing lost, nothing repeated; unanswered heartbeats: resumed", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const { identifies, resumes } = dc.gateway;
	const status = dc.dm(owner, "/status");
	await replyTo(status);
	const run = dc.dm(owner, "tool: sleep 3; echo after the drop");
	await t.waitEvent("main", from, (e) => e.type === "taken" && e.id === `dc-${run.id}`, 30_000);
	dc.replayOlderOnce(10); // the resume also replays events the program already had, a command among them
	dc.drop();
	const during = dc.dm(owner, "written while it was down");
	await until(() => sentTo(dmOwner).some((s) => s.content.startsWith("done: after the drop")) && sentTo(dmOwner).some((s) => s.content === "echo: written while it was down"), 60_000, "both answers");
	await sleep(2000);
	assert.equal(dc.gateway.resumes - resumes, 1, "one resume");
	assert.equal(dc.gateway.identifies, identifies, "no fresh session");
	assert.equal(sentTo(dmOwner).filter((s) => s.content.startsWith("done: after the drop")).length, 1);
	assert.equal(sentTo(dmOwner).filter((s) => s.content === "echo: written while it was down").length, 1);
	assert.equal(taken(from).filter((e) => e.id === `dc-${during.id}`).length, 1);
	assert.equal(dc.sent.filter((s) => s.replyTo === status.id).length, 1, "a command replayed is not obeyed again");
	// The link goes silent: heartbeats unanswered. The program closes it and resumes.
	const connections = dc.gateway.connections;
	dc.silence(true);
	await until(() => dc.gateway.connections > connections, 15_000, "a new connection");
	dc.silence(false);
	await until(() => dc.gateway.resumes > resumes + 1, 15_000, "a resume");
	assert.equal(await replyTo(dc.dm(owner, "still here?")), "echo: still here?");
	// A new connection that Discord accepts and then says nothing on (seen with a real bot, after a restart): given up
	// after 20 s, and the next one works. What was written meanwhile is answered once.
	const before = dc.gateway.connections;
	dc.noHelloOnce();
	dc.drop();
	await until(() => dc.gateway.connections > before, 15_000, "the silent connection");
	const waiting = dc.dm(owner, "written to a silent link");
	await until(() => dc.gateway.connections > before + 1, 40_000, "a connection after the silent one");
	assert.equal(await replyTo(waiting), "echo: written to a silent link");
	assert.equal(sentTo(dmOwner).filter((s) => s.content === "echo: written to a silent link").length, 1);
	noDuplicates();
});

test("an invalid session: a fresh one after 1 to 5 s, and what was said meanwhile read from the history, once", async () => {
	const from = port.end(P());
	const { identifies } = dc.gateway;
	const asks = dc.afters.length;
	const gone = Date.now();
	dc.invalidate();
	const m = dc.dm(owner, "said while the session was gone");
	assert.equal(await replyTo(m), "echo: said while the session was gone");
	assert.equal(dc.gateway.identifies, identifies + 1);
	const waited = dc.gateway.identifiedAt.at(-1)! - gone;
	assert.ok(waited >= 1000 && waited < 7000, `a fresh session after 1 to 5 s, as Discord asks (${waited} ms)`);
	assert.ok(dc.afters.length > asks, "the history was read");
	await sleep(1500);
	assert.equal(taken(from).filter((e) => e.id === `dc-${m.id}`).length, 1);
	// Resumable (op 9 true): the same session resumed after 1 to 5 s, what was said meanwhile replayed, once.
	const { identifies: fresh, resumes } = dc.gateway;
	dc.invalidate(true);
	await sleep(500);
	const r = dc.dm(owner, "said while it resumed");
	assert.equal(await replyTo(r), "echo: said while it resumed");
	assert.equal(dc.gateway.identifies, fresh, "no fresh session");
	assert.equal(dc.gateway.resumes, resumes + 1, "one resume");
	await sleep(1500);
	assert.equal(taken(from).filter((e) => e.id === `dc-${r.id}`).length, 1);
	assert.equal(sentTo(dc.dmChannel(owner)).filter((s) => s.replyTo === r.id).length, 1);
	noDuplicates();
});

test("Discord asks to reconnect: resumed; a session timed out: a fresh one; Discord refuses the token or the intents: one line, exit 3 or 4, started again by the keeper", async () => {
	const { identifies, resumes } = dc.gateway;
	dc.reconnect();
	await until(() => dc.gateway.resumes > resumes, 20_000, "a resume");
	assert.equal(dc.gateway.identifies, identifies);
	assert.equal(await replyTo(dc.dm(owner, "after the reconnect")), "echo: after the reconnect");
	dc.closeWith(4004, "Authentication failed.");
	const log = path.join(agentHome(), "log.txt");
	await until(() => fs.readFileSync(log, "utf8").includes("channel discord exited with code 3"), 20_000, "the exit");
	const screen = execFileSync("hc", ["read", (await channelTerminal()).address, "--lines", "500"], { env: t.env, encoding: "utf8" });
	assert.match(screen, /Discord refuses the bot token: make a new one \(Bot, Reset Token\) and store it again \(Authentication failed\.\)/);
	await until(() => dc.gateway.identifies > identifies, 30_000, "started again, a fresh session");
	assert.equal(await replyTo(dc.dm(owner, "after the refusal")), "echo: after the refusal");
	// The session timed out at Discord (4009), or the bot's place in it is wrong (4007): a fresh one, no resume.
	for (const [closeCode, reason] of [[4009, "Session timed out."], [4007, "Invalid seq."]] as const) {
		const before = dc.gateway.identifies;
		const resumed = dc.gateway.resumes;
		dc.closeWith(closeCode, reason);
		await until(() => dc.gateway.identifies > before, 30_000, `a fresh session after ${closeCode}`);
		assert.equal(dc.gateway.resumes, resumed);
	}
	// Discord refuses what the bot asks for (4014): one line, exit 4.
	dc.closeWith(4014, "Disallowed intent(s).");
	await until(() => fs.readFileSync(log, "utf8").includes("channel discord exited with code 4"), 20_000, "the exit");
	assert.equal(await replyTo(dc.dm(owner, "after the intents"), 60_000), "echo: after the intents");
	noDuplicates();
});

test("the program killed in the middle of a run: the run's answer and a message written meanwhile, once each; history older than 24 h is never read", async () => {
	const from = port.end(P());
	const dmOwner = dc.dmChannel(owner);
	const run = dc.dm(owner, "tool: sleep 3; echo after the kill");
	await t.waitEvent("main", from, (e) => e.type === "taken" && e.id === `dc-${run.id}`, 30_000);
	t.hc("kill", (await channelTerminal()).address);
	await sleep(1000);
	const sentBefore = dc.sent.length;
	const during = dc.dm(owner, "written while the program was down");
	// Someone allowed whose channel was last read two days ago (Discord was off): only the last 24 hours are read.
	const sleeper = dc.user(4, "sleeper");
	const dmSleeper = dc.dmChannel(sleeper);
	const stateFile = path.join(STATE(), "state.json");
	const s = JSON.parse(fs.readFileSync(stateFile, "utf8"));
	s.dms[dmSleeper] = sleeper.id;
	s.last[dmSleeper] = dc.snowflake(Date.now() - 48 * 3_600_000);
	fs.writeFileSync(stateFile, JSON.stringify(s));
	// A server channel where 150 messages were written meanwhile, the one for the bot last: on the second page of history.
	const busy = dc.snowflake();
	s.last[busy] = dc.snowflake();
	fs.writeFileSync(stateFile, JSON.stringify(s));
	for (let i = 0; i < 150; i++) dc.post(busy, owner, `chatter ${i}`);
	const buried = dc.post(busy, owner, `<@${dc.bot.id}> found me?`, { mentions: [dc.bot] });
	const allow = path.join(STATE(), "allow.json");
	fs.writeFileSync(allow, JSON.stringify({ allow: [...JSON.parse(fs.readFileSync(allow, "utf8")).allow, sleeper.id, busy] }));
	// Files received: those over 30 days old go when the program starts, the others stay.
	const files = path.join(STATE(), "files");
	fs.mkdirSync(files, { recursive: true });
	fs.writeFileSync(path.join(files, "dc-old.txt"), "old");
	fs.writeFileSync(path.join(files, "dc-recent.txt"), "recent");
	const monthAgo = new Date(Date.now() - 31 * 86_400_000);
	fs.utimesSync(path.join(files, "dc-old.txt"), monthAgo, monthAgo);
	const stale = dc.old(dmSleeper, sleeper, "a day and an hour old", Date.now() - 25 * 3_600_000);
	const missed = dc.old(dmSleeper, sleeper, "missed, but recent", Date.now());
	dc.ignoreAfterOnce(dmOwner, dmSleeper); // their history read gives everything, commands included: only `last` and the 24 hours keep the old ones out
	const asks = dc.afters.length;
	const started = Date.now();
	assert.match((await t.cli("up")).stdout, /started discord/);
	await until(() => sentTo(dmOwner).some((x) => x.content.startsWith("done: after the kill")), 60_000, "the run's answer");
	assert.equal(await replyTo(during), "echo: written while the program was down");
	assert.equal(await replyTo(missed), "echo: missed, but recent");
	assert.equal(await replyTo(buried), "echo: (In a Discord server channel: everyone there reads your answer.)\nfound me?");
	assert.ok(!fs.existsSync(path.join(files, "dc-old.txt")) && fs.existsSync(path.join(files, "dc-recent.txt")), "files over 30 days removed, the others kept");
	await sleep(1500);
	assert.ok(!fs.existsSync(path.join(P(), "taken", `dc-${stale.id}.json`)), "older than 24 h: never read");
	const floor = BigInt(dc.snowflake(started - 24 * 3_600_000 - 5000));
	assert.ok(dc.afters.slice(asks).every((a) => BigInt(a) >= floor), "never asked for more than 24 hours back");
	assert.equal(sentTo(dmOwner).filter((x) => x.content.startsWith("done: after the kill")).length, 1);
	assert.equal(sentTo(dmOwner).filter((x) => x.content === "echo: written while the program was down").length, 1);
	assert.deepEqual(
		dc.sent.slice(sentBefore).filter((x) => x.replyTo && ![run.id, during.id, missed.id, buried.id].includes(x.replyTo)).map((x) => x.content),
		[],
		"nothing read again: no command obeyed twice, nothing answered twice",
	);
	noDuplicates();
});

test("at the machine: the owner shown and changed, people taken out and let in again, at once; what someone taken out wrote is never passed on later", async () => {
	const dmOwner = dc.dmChannel(owner);
	const dmStranger = dc.dmChannel(stranger);
	const words = (...w: string[]) => t.cli("channel", "main", "discord", ...w);
	assert.equal((await words("owner")).stdout.trim(), `Owner: ${owner.id}`);
	const unlisted = await words("owner", "123456");
	assert.notEqual(unlisted.code, 0);
	assert.match(unlisted.stderr, /123456 is not on the guest list: allow it first/);
	assert.ok(!(await words("deny", stranger.id)).stdout.includes(stranger.id));
	const quiet = sentTo(dmStranger).length;
	const asked = sentTo(dmOwner).filter((s) => s.content.startsWith("👤")).length;
	const out = dc.dm(stranger, "am I still in?");
	await replyTo(dc.dm(owner, "marker six"));
	assert.equal(sentTo(dmStranger).length, quiet, "silence to someone taken out");
	assert.equal(sentTo(dmOwner).filter((s) => s.content.startsWith("👤")).length, asked, "the owner already decided about them: not asked again");
	assert.match((await words("allow", stranger.id)).stdout, new RegExp(stranger.id));
	// A fresh session reads each channel's history again: what they wrote while out is not passed on now.
	const ids = dc.gateway.identifies;
	dc.invalidate();
	await until(() => dc.gateway.identifies > ids, 20_000, "a fresh session");
	assert.equal(await replyTo(dc.dm(stranger, "and now?")), "echo: and now?");
	await sleep(1000);
	assert.ok(!fs.existsSync(path.join(P(), "taken", `dc-${out.id}.json`)), "what they wrote while out never reaches the agent");
	// A new owner, set at the machine: their messages say so, the former owner's no more.
	assert.equal((await words("owner", stranger.id)).stdout.trim(), `Owner: ${stranger.id} (it applies at once)`);
	const asOwner = dc.dm(stranger, "am I the owner?");
	await replyTo(asOwner);
	assert.equal(takenFile(`dc-${asOwner.id}`).sender.owner, true);
	const former = dc.dm(owner, "and me?");
	await replyTo(former);
	assert.equal(takenFile(`dc-${former.id}`).sender.owner, undefined);
	assert.match(await replyTo(dc.dm(owner, "/status")), /^!status is obeyed only from this agent's owner/);
	await words("owner", owner.id);
	assert.match(await replyTo(dc.dm(owner, "/status")), /^📊 main is idle/);
	noDuplicates();
});

test("an owner taken off the guest list is asked nothing and their tap does nothing; a guest list that cannot be read is never written over by a tap", async () => {
	const dmOwner = dc.dmChannel(owner);
	const words = (...w: string[]) => t.cli("channel", "main", "discord", ...w);
	const cards = () => sentTo(dmOwner).filter((s) => s.content.startsWith("👤"));
	const file = path.join(STATE(), "allow.json");
	const newcomer = dc.user(8, "newcomer");
	dc.dm(newcomer, "may I?");
	await until(() => cards().some((s) => s.content.includes(newcomer.id)), 20_000, "the owner asked about the newcomer");
	const card = cards().find((s) => s.content.includes(newcomer.id))!;
	// The owner taken off the list at the machine (their account was taken over, say): nothing they tap counts.
	assert.equal((await words("deny", owner.id)).code, 0);
	const n = cards().length;
	dc.tap(owner, card, button(card, "Allow"));
	dc.dm(dc.user(9, "another"), "and me?");
	await sleep(3000);
	assert.ok(!fs.readFileSync(file, "utf8").includes(newcomer.id), "the tap let nobody in");
	assert.equal(cards().length, n, "no question goes to an owner off the list");
	assert.ok(!dc.edits.some((e) => e.message === card.id), "the card stays open");
	assert.equal((await words("allow", owner.id)).code, 0);
	// The list damaged: a tap decides nothing, and writes nothing over it.
	const good = fs.readFileSync(file, "utf8");
	fs.writeFileSync(file, "{ not json");
	dc.tap(owner, card, button(card, "Allow"));
	await sleep(3000);
	assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
	fs.writeFileSync(file, good);
	// Readable again: the same card still works.
	dc.tap(owner, card, button(card, "Allow"));
	await until(() => dc.edits.some((e) => e.message === card.id), 10_000, "the card closed");
	assert.ok(JSON.parse(fs.readFileSync(file, "utf8")).allow.includes(newcomer.id));
	assert.equal((await words("deny", newcomer.id)).code, 0);
	assert.equal(await replyTo(dc.dm(owner, "still here?")), "echo: still here?");
});

test("the token is in no log: the keeper's, nor the channel's terminal", async () => {
	const log = fs.readFileSync(path.join(agentHome(), "log.txt"), "utf8");
	assert.match(log, /discord/);
	assert.ok(!log.includes(dc.token));
	const screen = execFileSync("hc", ["read", (await channelTerminal()).address, "--lines", "500"], { env: t.env, encoding: "utf8" });
	assert.match(screen, /\[discord\] connected as @pi_test_bot/);
	assert.ok(!screen.includes(dc.token));
});
