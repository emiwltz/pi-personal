// Discord turned on and off as its owner does it: `ext` through `pp remote`, as a channel calls it for a person on
// their phone, and `pp ext` at the machine. The token asked for first, the link and the code said, the owner by that
// code, no code in doctor, the owner kept when it is turned off, a new code only while nobody owns the bot.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { CLI, type Env, setup, sleep } from "../../../test/helpers.ts";
import { type FakeDiscord, fakeDiscord, type User } from "./fake-discord.ts";

let t: Env;
let dc: FakeDiscord;
let owner: User;
const folder = () => path.join(t.dir, "agents", "main");
const STATE = () => path.join(t.home, "agents", "main", "channels", "discord");
const settings = () => JSON.parse(fs.readFileSync(path.join(folder(), "pi-personal.json"), "utf8"));
const until = async (pred: () => boolean, ms = 30_000, what = "a condition") => {
	for (const end = Date.now() + ms; !pred(); await sleep(100)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
};
/** A command as a channel runs it for its owner (`pp remote main -- <words>`), `input` on its standard input. */
const phone = (words: string[], input = "", channel = "telegram") =>
	new Promise<{ code: number; out: string }>((resolve) => {
		const child = spawn(process.execPath, [CLI, "remote", "main", "--", ...words], { env: { ...t.env, PI_PERSONAL_CHANNEL: channel, PI_PERSONAL_REMOTE_ID: `turn-on-${Date.now()}` } });
		let out = "";
		child.stdout.on("data", (b) => (out += b));
		child.stderr.on("data", (b) => (out += b));
		child.stdin.end(input);
		child.on("close", (code) => resolve({ code: code ?? 1, out }));
	});
const codeIn = (text: string) => /within 15 minutes: (\d{6})$/m.exec(text)?.[1];
const terminal = async () => JSON.parse((await t.cli("status", "main", "--json")).stdout).channels.find((c: { name: string }) => c.name === "discord");

before(async () => {
	t = await setup("dc2");
	dc = await fakeDiscord();
	owner = dc.user(1, "owner");
	assert.equal((await t.cli("init", "main", folder(), "--model", "fake/echo-1")).code, 0);
	assert.equal((await t.cli("start", "main")).code, 0);
	fs.mkdirSync(STATE(), { recursive: true, mode: 0o700 });
	fs.writeFileSync(path.join(STATE(), "endpoint"), `${dc.base}\n`);
});
after(async () => {
	dc?.close();
	await t?.close();
});

test("from the phone: listed off; without its token it stays off and says what to send; with it, on at once, with the link and the code", async () => {
	const list = await phone(["ext"]);
	assert.equal(list.code, 0, list.out);
	assert.match(list.out, /^off  discord  Talk to your agent from Discord$/m);
	const none = await phone(["ext", "on", "discord"]);
	assert.equal(none.code, 1);
	assert.match(none.out, /^discord stays off; nothing was changed:$/m);
	assert.match(none.out, /no bot token yet\. Make a bot \(7 steps\): \S+, then send \/secret discord-token <token>/);
	assert.equal(settings().channels?.discord, undefined, "nothing was changed");
	// The token, as /secret gives it from another channel: on standard input, never in the words.
	assert.equal((await phone(["secret", "set", "discord-token"], `${dc.token}\n`)).code, 0);
	// Discord out of reach while it is being turned on: it stays off, rather than on with no link and no code.
	fs.writeFileSync(path.join(STATE(), "endpoint"), "http://127.0.0.1:1\n");
	const away = await phone(["ext", "on", "discord"]);
	assert.equal(away.code, 1, away.out);
	assert.match(away.out, /^discord stays off; nothing was changed:\n  Discord could not be reached \(.*\): try again in a minute$/m);
	assert.equal(settings().channels?.discord, undefined);
	fs.writeFileSync(path.join(STATE(), "endpoint"), `${dc.base}\n`);
	const from = dc.gateway.identifies;
	const on = await phone(["ext", "on", "discord"]);
	assert.equal(on.code, 0, on.out);
	assert.match(on.out, /^discord is on: /m);
	assert.match(on.out, new RegExp(`add it to your server: https://discord\\.com/oauth2/authorize\\?client_id=${dc.bot.id}&scope=bot&permissions=101376$`, "m"));
	assert.ok(codeIn(on.out), on.out);
	assert.ok(!on.out.includes(dc.token), "never the token");
	assert.ok(!/restarted/.test(on.out), "a channel alone: the agent is not restarted");
	assert.deepEqual(settings().channels.discord, { enabled: true }, "plugged where channels are, with no command of its own");
	await until(() => dc.gateway.identifies > from, 30_000, "the channel to connect");
	assert.equal((await terminal()).state, "running");
	assert.match((await phone(["ext"])).out, /^on   discord  /m);

	// On already: one line, no check, so no new code.
	const again = await phone(["ext", "on", "discord"]);
	assert.equal(again.code, 0, again.out);
	assert.ok(!codeIn(again.out), again.out);
	assert.equal(JSON.parse(fs.readFileSync(path.join(STATE(), "pairing.json"), "utf8")).code, codeIn(on.out), "the code said is still the one that works");

	// Doctor runs the check of a shipped channel that is on: it names the bot, and shows no code.
	const doctor = await t.cli("doctor");
	assert.match(doctor.stdout, /bot @pi_test_bot answers/);
	assert.ok(!doctor.stdout.includes(codeIn(on.out)!) && !codeIn(doctor.stdout), "no code in doctor");

	// The code, written to the bot in private, makes its sender the owner; then they are answered.
	const dm = dc.dmChannel(owner);
	const m = dc.dm(owner, codeIn(on.out)!);
	await until(() => dc.sent.some((s) => s.channel === dm && s.replyTo === m.id), 30_000, "the welcome");
	assert.equal(fs.readFileSync(path.join(STATE(), "owner"), "utf8").trim(), owner.id);
	const hello = dc.dm(owner, "hello from Discord");
	await until(() => dc.sent.some((s) => s.replyTo === hello.id && s.content === "echo: hello from Discord"), 60_000, "the agent's answer");
});

test("off keeps the owner and the guest list; on again gives no code; Discord cannot turn itself off; the old ways point to pp ext", async () => {
	// From Discord itself, off is refused: the person would be left with no way back from there.
	const self = await phone(["ext", "off", "discord"], "", "discord");
	assert.equal(self.code, 1, self.out);
	assert.equal(settings().channels.discord.enabled, true);
	assert.equal((await terminal()).state, "running");
	const gone = await t.cli("channel", "remove", "main", "discord");
	assert.notEqual(gone.code, 0);
	assert.match(gone.stderr, /pp ext off/);

	// Its own commands from a phone: who wrote, let in and out; the owner is changed at the machine only; refusals in
	// phone words, on standard output.
	const how = await phone(["ext", "discord"]);
	assert.match(how.out, /^discord is on: Talk to your agent from Discord\n {2}bot @pi_test_bot answers\n {2}owner set; 1 allowed$/m);
	assert.match((await phone(["ext", "discord", "who"])).out, new RegExp(`Allowed: ${owner.id}\nOwner: ${owner.id}`));
	assert.match((await phone(["ext", "discord", "allow", "4242"])).out, /^Allowed: \d+, 4242 \(it applies at once\)$/m);
	assert.match((await phone(["ext", "discord", "deny", "4242"])).out, new RegExp(`^Allowed: ${owner.id} \\(it applies at once\\)$`, "m"));
	assert.equal((await phone(["ext", "discord", "allow"])).out, "Say whom: /ext discord allow <the id of a Discord user or server channel> (/ext discord who lists who wrote)\n");
	assert.equal((await phone(["ext", "discord", "owner", "4242"])).out, "The owner is changed at the machine only: pp channel discord owner <id>\n");
	assert.match((await phone(["ext", "discord", "deny", owner.id])).out, /^That is you, this bot's owner: taken out, you could not come back from here\./);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(STATE(), "allow.json"), "utf8")).allow, [owner.id], "the owner is still let in");
	assert.equal(fs.readFileSync(path.join(STATE(), "owner"), "utf8").trim(), owner.id);
	assert.equal((await phone(["ext", "discord", "dance"])).out, 'Discord has no command "dance": /ext discord who, /ext discord allow <id>, /ext discord deny <id>\n');
	const off = await t.cli("ext", "off", "main", "discord");
	assert.equal(off.code, 0, off.stderr);
	assert.deepEqual(settings().channels.discord, { enabled: false });
	for (const end = Date.now() + 30_000; (await terminal())?.state === "running"; await sleep(200)) assert.ok(Date.now() < end, "its program stops");
	assert.equal(fs.readFileSync(path.join(STATE(), "owner"), "utf8").trim(), owner.id, "the owner stays");
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(STATE(), "allow.json"), "utf8")).allow, [owner.id]);

	// What the owner wrote meanwhile is answered once Discord is back, and nobody is offered a code.
	const meanwhile = dc.dm(owner, "written while it was off");
	const on = await t.cli("ext", "on", "main", "discord");
	assert.equal(on.code, 0, on.stderr);
	assert.ok(!codeIn(on.stdout), on.stdout);
	assert.ok(!fs.existsSync(path.join(STATE(), "pairing.json")));
	await until(() => dc.sent.some((s) => s.replyTo === meanwhile.id && s.content === "echo: written while it was off"), 60_000, "the answer to what was written meanwhile");
});
