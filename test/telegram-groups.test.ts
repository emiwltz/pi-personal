// The Telegram channel in groups, against a fake Bot API: the owner asked about a group and about people, with two
// buttons; only what addresses the bot (a mention, a reply to it, a command to it) from someone allowed in an allowed
// group reaches the port; another bot named first is not us; answers, errors and files in the group or its forum
// topic, quoting; albums as one message; commands refused there, keys deleted; a group denied or leaving the list.
import { type ChildProcess, spawn } from "node:child_process";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { addressed, afterHandles, decisionOf, groupWait, placeOf, showsKey, whereOf, withoutMention } from "../channels/telegram/groups.ts";
import * as port from "../core/port.ts";
import { type FakeTelegram, fakeTelegram } from "./fake-telegram.ts";
import { ASKER, type Env, ROOT, setup, sleep } from "./helpers.ts";

let t: Env;
let tg: FakeTelegram;
let other: ChildProcess | undefined;
const BOT = "pi_personal_test_bot";
const OWNER = 1001;
const owner = { id: OWNER, first_name: "Owner", username: "u1001" };
const lea = { id: 2002, first_name: "Léa", username: "lea" };
const FAMILY = { id: -100555, type: "supergroup", title: "Family" };
const P = () => t.portOf("main");
const folder = () => path.join(t.dir, "agents", "main");
const stateDir = () => path.join(t.home, "agents", "main", "channels", "telegram");
const allowList = () => JSON.parse(fs.readFileSync(path.join(stateDir(), "allow.json"), "utf8")).allow as string[];
const until = async (pred: () => boolean, ms = 30_000) => {
	const end = Date.now() + ms;
	while (!pred()) {
		if (Date.now() > end) throw new Error("timed out");
		await sleep(100);
	}
};
/** Entities as Telegram marks them: each @handle a mention, a leading /command (with its @bot) a bot_command. */
const entitiesOf = (text: string) =>
	[...text.matchAll(/(?<![\w/])@\w+|^\/\w+(?:@\w+)?/g)].map((m) => ({ type: m[0].startsWith("/") ? "bot_command" : "mention", offset: m.index!, length: m[0].length }));
const said = (from: object, chat: object, text: string, extra: Record<string, unknown> = {}) => tg.push({ from, chat, text, entities: entitiesOf(text), ...extra });
const dm = (from: { id: number }, text: string) => tg.push({ from, chat: { id: from.id, type: "private" }, text });
const reached = (id: string, dir = P()) => fs.existsSync(path.join(dir, "inbox", `${id}.json`)) || fs.existsSync(path.join(dir, "taken", `${id}.json`));
const takenMsg = (id: string) => JSON.parse(fs.readFileSync(path.join(P(), "taken", `${id}.json`), "utf8"));
let markers = 0;
/** Updates are handled in order: once the owner's next private message reached the port, every earlier one was handled. */
async function marker(): Promise<number> {
	const id = dm(owner, `marker ${++markers}`);
	await until(() => reached(`tg-${id}`));
	return id;
}
const card = (prefix: string) => tg.sent.filter((s) => s.text.startsWith(prefix));
const messageIdOf = (s: { text: string }) => tg.sent.findIndex((x) => x === s) + 1; // the fake's message ids count from 1
const answerTo = async (id: number, chat = String(FAMILY.id), ms = 60_000) => {
	await until(() => tg.sent.some((s) => s.chat === chat && s.replyTo === id), ms);
	return tg.sent.find((s) => s.chat === chat && s.replyTo === id)!;
};
const REMINDER = "\nAllow only someone you trust with your computer: they can make me do anything.";
/** One photo of an album (`media_group_id`), the caption (with its mention entities) on the one that has it. */
const photo = (n: number, chat: object, album: string, caption?: string) => ({
	from: owner,
	chat,
	media_group_id: album,
	photo: [{ file_id: `p${n}` }],
	...(caption ? { caption, caption_entities: entitiesOf(caption) } : {}),
});
/** The channel's terminal, to stop it as a crash would (t.hc("kill", ...)): the keeper starts it again only at the
 * next `pp up`. */
const channelAt = async (): Promise<string> => JSON.parse((await t.cli("status", "main", "--json")).stdout).channels.find((c: { name: string }) => c.name === "telegram").address;

before(async () => {
	t = await setup("tgg");
	tg = await fakeTelegram();
	// Privacy mode off, as its owner sets it at BotFather for a bot that must see plain @mentions; the last test is a
	// new bot's, with privacy mode on.
	tg.privacy(false);
	assert.equal((await t.cli("init", "main", folder(), "--model", "fake/echo-1")).code, 0);
	const file = path.join(folder(), "pi-personal.json");
	fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), channels: { telegram: { apiBase: tg.base } } }, null, 2));
	fs.mkdirSync(path.join(folder(), ".pi", "extensions", "asker"), { recursive: true });
	fs.writeFileSync(path.join(folder(), ".pi", "extensions", "asker", "index.ts"), ASKER);
	const { execFileSync } = await import("node:child_process");
	execFileSync(process.execPath, [path.join(ROOT, "core", "cli.ts"), "secret", "set", "main", "telegram-token"], { env: t.env, input: `${tg.token}\n` });
	assert.equal((await t.cli("channel", "main", "telegram", "allow", String(OWNER))).code, 0);
	assert.equal((await t.cli("channel", "main", "telegram", "owner", String(OWNER))).code, 0);
	assert.match((await t.cli("start", "main")).stdout, /started channel telegram/);
	await until(() => tg.polls.length > 0);
});
after(async () => {
	other?.kill();
	tg?.close();
	await t?.close();
});

test("the group rules, on their own: addressed or not, the text without the mention, topics, buttons, the group rate", () => {
	const bot = { id: 1, username: BOT };
	const msg = (text: string, extra: Record<string, unknown> = {}) => ({ text, entities: entitiesOf(text), chat: FAMILY, ...extra });
	assert.equal(addressed(msg(`@${BOT} hi`), bot), "mention");
	assert.equal(addressed(msg("@PI_Personal_Test_Bot hi"), bot), "mention", "a handle's case does not matter");
	assert.equal(addressed(msg("😀😀 hey @pi_personal_test_bot"), bot), "mention", "offsets in UTF-16 units");
	assert.equal(addressed(msg("hi everyone"), bot), undefined);
	assert.equal(addressed(msg("@other_bot do x"), bot), undefined, "another bot first: not us");
	assert.equal(addressed(msg(`@other_bot, @${BOT}: both`), bot), "mention", "us among the first handles");
	assert.equal(addressed(msg(`@lea @${BOT} look`), bot), "mention", "a person first is not a bot");
	assert.equal(addressed(msg(`@other_bot then @${BOT}`), bot), undefined);
	assert.equal(addressed(msg(`/stop@${BOT}`), bot), "command");
	assert.equal(addressed(msg("/stop@other_bot"), bot), undefined);
	assert.equal(addressed({ text: "Pi, hello", entities: [{ type: "text_mention", offset: 0, length: 2, user: { id: 1 } }], chat: FAMILY }, bot), "mention");
	assert.equal(addressed(msg("sure", { reply_to_message: { message_id: 5, from: { id: 1 } } }), bot), "reply");
	assert.equal(addressed(msg("in a topic", { is_topic_message: true, message_thread_id: 5, reply_to_message: { message_id: 5, from: { id: 1 } } }), bot), undefined, "a topic's first message is not a reply");
	assert.equal(addressed({ caption: `@${BOT} look`, caption_entities: entitiesOf(`@${BOT} look`), photo: [{}], chat: FAMILY }, bot), "mention", "a caption counts");
	assert.equal(withoutMention(msg(`@${BOT}, what is on the list?`), bot), "what is on the list?");
	assert.equal(withoutMention(msg(`so @${BOT} what now`), bot), "so what now");
	assert.equal(withoutMention(msg(`😀 thanks @${BOT}`), bot), "😀 thanks");
	assert.equal(withoutMention(msg(`@${BOT}`), bot), `@${BOT}`, "kept whole when nothing else remains");
	assert.equal(whereOf({ chat: FAMILY, is_topic_message: true, message_thread_id: 7 }), "-100555:7");
	assert.equal(whereOf({ chat: FAMILY, message_thread_id: 7 }), "-100555", "a reply thread outside a forum is not a topic");
	assert.deepEqual(placeOf("-100555:7"), { chat: "-100555", thread: 7 });
	assert.deepEqual(placeOf("1001"), { chat: "1001" });
	assert.deepEqual(decisionOf("allow -100555"), { allow: true, id: "-100555" });
	assert.deepEqual(decisionOf("allow 2002 -1001234567890 4242"), { allow: true, id: "2002", chat: "-1001234567890", message: 4242 });
	assert.deepEqual(decisionOf("allow 2002 -100555:7 4242"), { allow: true, id: "2002", chat: "-100555:7", message: 4242 }, "a forum topic");
	assert.deepEqual(decisionOf("ignore 2002"), { allow: false, id: "2002" });
	assert.equal(decisionOf("/thinking high"), undefined);
	assert.ok(Buffer.byteLength("allow 9999999999 -1009999999999:9999999999 9999999999") <= 64, "fits in a button");
	// A key shown to the group, addressed to this bot or to none: whatever handles come first, unless another bot's alone.
	assert.equal(showsKey(msg("/secret token v"), bot), true, "to no bot in particular");
	assert.equal(showsKey(msg(`/login@${BOT} openai sk-x`), bot), true);
	assert.equal(showsKey(msg(`@other_bot @${BOT} /login openai sk-x`), bot), true, "after both handles");
	assert.equal(showsKey(msg(`@lea /login openai sk-x`), bot), true, "a person named first");
	assert.equal(showsKey(msg("/login@other_bot openai sk-x"), bot), false, "another bot's");
	assert.equal(showsKey(msg("@other_bot /login openai sk-x"), bot), false, "another bot's alone");
	assert.equal(showsKey(msg("how do I /login here?"), bot), false);
	assert.equal(showsKey({ caption: "/secret a b", photo: [{}], chat: FAMILY }, bot), true, "a caption counts");
	assert.equal(afterHandles("@other_bot, @lea: /stop"), "/stop");
	const t0 = 1_000_000;
	const times = Array.from({ length: 20 }, (_x, i) => t0 + i * 100); // 20 sends, two topics alike: one group
	assert.equal(groupWait(times.slice(0, 19), t0 + 2000), 0);
	assert.equal(groupWait(times, t0 + 2000), 58_000, "the 21st waits for the first one's minute");
	assert.equal(groupWait(times, t0 + 59_950), 50);
	assert.equal(groupWait(times, t0 + 60_000), 0, "a minute after the first, the 21st goes");
});

test("added to a group by the owner: asked in private with two buttons; before the yes, a mention reaches nothing", async () => {
	const before = tg.sent.length;
	tg.member(FAMILY, owner, "member", "left");
	await until(() => card("👥").length > 0);
	const q = card("👥")[0];
	assert.equal(q.chat, String(OWNER));
	assert.equal(q.text, '👥 "Owner @u1001" (Telegram user 1001) added me to the group "Family". Should I answer there?');
	assert.deepEqual(q.buttons, [[{ text: "Yes", data: "allow -100555" }, { text: "No", data: "ignore -100555" }]]);
	const id = said(owner, FAMILY, `@${BOT} are you there?`);
	await marker();
	assert.equal(reached(`tg-${id}`), false);
	assert.equal(card("👥").length, 1, "asked once");
	assert.deepEqual(tg.sent.slice(before).filter((s) => s.chat === String(FAMILY.id)), [], "silence in the group");
});

test("yes: one agent, one memory, said once; a mention is answered in the group, quoting it; the agent reads who and where", async () => {
	const q = card("👥")[0];
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(q), "allow -100555");
	await until(() => card("✅ I answer there now").length > 0);
	const yes = card("✅ I answer there now")[0];
	assert.equal(yes.text, "✅ I answer there now when someone you allowed mentions me or replies to me. What I know may be said there: I am one agent with one memory.");
	assert.equal(yes.replyTo, messageIdOf(q));
	assert.ok(tg.unbuttoned.includes(messageIdOf(q)), "its buttons go");
	assert.ok(allowList().includes("-100555"));
	const id = said(owner, FAMILY, `@${BOT}, what is on the list?`);
	const reply = await answerTo(id);
	assert.equal(reply.text, 'echo: (In the Telegram group "Family": everyone there reads your answer.)\nwhat is on the list?');
	const msg = takenMsg(`tg-${id}`);
	assert.equal(msg.conversation, "telegram:-100555");
	assert.deepEqual(msg.sender, { name: "Owner @u1001", id: "Telegram user 1001", owner: true });
	const raw = t.model.requests.filter((r) => r.raw.includes("what is on the list?")).at(-1)!.raw;
	assert.match(raw, /^From: the owner, "Owner @u1001" \(Telegram user 1001\) · telegram:-100555\nSent: [^\n]+\n\n\(In the Telegram group "Family": everyone there reads your answer\.\)\nwhat is on the list\?$/);
});

test("what does not address it never reaches the port: chatter, another bot first, a bot's message, a message sent as the group", async () => {
	// The bot is on the list, so only its being a bot keeps it out.
	assert.equal((await t.cli("channel", "main", "telegram", "allow", "77")).code, 0);
	const ids = [
		said(owner, FAMILY, "just chatting about dinner"),
		said(owner, FAMILY, "@other_bot do x"),
		said(owner, FAMILY, `@other_bot then @${BOT} too`),
		said({ id: 77, is_bot: true, first_name: "Helper", username: "helper_bot" }, FAMILY, `@${BOT} hello from a bot`),
		said(owner, FAMILY, `@${BOT} as the group`, { sender_chat: { id: FAMILY.id, type: "supergroup", title: "Family" } }),
	];
	await marker();
	for (const id of ids) assert.equal(reached(`tg-${id}`), false, String(id));
	assert.equal((await t.cli("channel", "main", "telegram", "deny", "77")).code, 0);
});

test("a reply to one of its messages is taken without a mention", async () => {
	const mine = tg.sent.findLast((s) => s.chat === String(FAMILY.id))!;
	const id = said(owner, FAMILY, "and the bread?", { reply_to_message: { message_id: messageIdOf(mine), from: { id: 1, is_bot: true, username: BOT }, chat: FAMILY } });
	assert.match((await answerTo(id)).text, /\nand the bread\?$/);
});

test("a photo with a mention in its caption arrives as an attachment", async () => {
	const caption = `@${BOT} look at this`;
	const id = tg.push({ from: owner, chat: FAMILY, photo: [{ file_id: "small" }, { file_id: "big" }], caption, caption_entities: entitiesOf(caption) });
	await answerTo(id);
	const msg = takenMsg(`tg-${id}`);
	assert.match(msg.text, /\nlook at this$/);
	assert.equal(msg.attachments.length, 1);
	assert.ok(fs.existsSync(msg.attachments[0]));
});

test("someone not allowed: silence in the group, one question to the owner; allowed, told to mention again; then answered", async () => {
	const before = tg.sent.length;
	const first = said(lea, FAMILY, `@${BOT} can you help me?`);
	await until(() => card("👤").length > 0);
	const q = card("👤")[0];
	assert.equal(q.chat, String(OWNER));
	assert.equal(q.text, `👤 "Léa @lea" (Telegram user 2002) wants to talk to me in "Family": "can you help me?"${REMINDER}`);
	assert.deepEqual(q.buttons, [[{ text: "Allow", data: `allow 2002 -100555 ${first}` }, { text: "Ignore", data: "ignore 2002" }]]);
	const second = said(lea, FAMILY, `@${BOT} hello?`);
	await marker();
	assert.equal(card("👤").length, 1, "asked once");
	assert.equal(reached(`tg-${first}`) || reached(`tg-${second}`), false);
	assert.deepEqual(tg.sent.slice(before).filter((s) => s.chat === String(FAMILY.id)), []);
	assert.match((await t.cli("channel", "main", "telegram", "who")).stdout, /2002\s+@lea\s+Léa/);
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(q), q.buttons![0][0].data);
	const told = await answerTo(first);
	assert.equal(told.text, "You can talk to me now: mention me again.");
	assert.ok(card("✅ Allowed").some((s) => s.replyTo === messageIdOf(q)));
	// The same tap fetched again (a restart before it was confirmed): nothing added, only the owner's line again.
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(q), q.buttons![0][0].data);
	await until(() => card("✅ Allowed").length === 2);
	await marker();
	assert.equal(allowList().filter((i) => i === "2002").length, 1);
	assert.equal(tg.sent.filter((s) => s.text === "You can talk to me now: mention me again.").length, 1);
	const next = said(lea, FAMILY, `@${BOT} thanks!`);
	assert.equal((await answerTo(next)).text, 'echo: (In the Telegram group "Family": everyone there reads your answer.)\nthanks!');
	assert.deepEqual(takenMsg(`tg-${next}`).sender, { name: "Léa @lea", id: "Telegram user 2002" });
	// A guest's command in the group: the same one line as the owner's.
	const stop = said(lea, FAMILY, `/stop@${BOT}`);
	assert.equal((await answerTo(stop)).text, "Commands work only in my private chat.");
	assert.equal(reached(`tg-${stop}`), false);
});

test("in private too: a stranger's message asks the owner once; ignored, never asked again, in a group either; allowed, told to send it again", async () => {
	const sam = { id: 3003, first_name: "Sam", username: "sam" };
	const id = dm(sam, "hi, I'm Sam");
	await until(() => card('👤 "Sam').length > 0);
	const q = card('👤 "Sam')[0];
	assert.equal(q.text, `👤 "Sam @sam" (Telegram user 3003) wants to talk to me in private: "hi, I'm Sam"${REMINDER}`);
	assert.deepEqual(q.buttons, [[{ text: "Allow", data: `allow 3003 3003 ${id}` }, { text: "Ignore", data: "ignore 3003" }]]);
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(q), "ignore 3003");
	await until(() => card("🔇 Ignored").length > 0);
	const later = said(sam, FAMILY, `@${BOT} it's Sam again`);
	await marker();
	assert.equal(card('👤 "Sam').length, 1, "never asked again");
	assert.equal(reached(`tg-${id}`) || reached(`tg-${later}`), false);
	assert.equal(allowList().includes("3003"), false);
	// Another one, allowed: told in their own chat, quoting the message that was not kept.
	const pat = { id: 3004, first_name: "Pat" };
	const hers = dm(pat, "hello?");
	await until(() => card('👤 "Pat"').length > 0);
	const qp = card('👤 "Pat"')[0];
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(qp), qp.buttons![0][0].data);
	assert.equal((await answerTo(hers, "3004")).text, "You can talk to me now: send your message again.");
	const again = dm(pat, "hello again");
	assert.equal((await answerTo(again, "3004")).text, "echo: hello again");
	// The question could not be sent (Telegram refused it): not marked as asked, so the next message asks.
	const kim = { id: 3005, first_name: "Kim" };
	tg.refuseSend((chat, text) => chat === String(OWNER) && text.startsWith('👤 "Kim"'));
	dm(kim, "first try");
	await marker();
	assert.equal(card('👤 "Kim"').length, 0);
	dm(kim, "second try");
	await until(() => card('👤 "Kim"').length > 0);
	assert.equal(card('👤 "Kim"')[0].text, `👤 "Kim" (Telegram user 3005) wants to talk to me in private: "second try"${REMINDER}`);
});

test("added by someone not allowed: no question, however often; the owner mentions it there: asked once; after no, added again by the owner: asked again", async () => {
	const club = { id: -100777, type: "group", title: "Club" };
	const max = { id: 4004, first_name: "Max" };
	tg.member(club, max, "member", "left");
	tg.member(club, max, "left", "member");
	tg.member(club, max, "member", "left");
	said(max, club, "@pi_personal_test_bot are you there?");
	await marker();
	const asked = () => card("👥").filter((s) => s.text.includes('"Club"'));
	assert.deepEqual(asked(), [], "a stranger's group, and a stranger's mention there, ask the owner nothing");
	assert.match((await t.cli("channel", "main", "telegram", "who")).stdout, /-100777\s+group "Club"/, "who lists it");
	said(owner, club, "@pi_personal_test_bot are you there?");
	said(owner, club, "@pi_personal_test_bot hello?");
	await marker();
	assert.deepEqual(asked().map((s) => s.text), ['👥 Someone mentioned me in the group "Club". Should I answer there?']);
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(asked()[0]), "ignore -100777");
	await until(() => card("🔇 I stay silent there").length > 0);
	tg.member(club, owner, "member", "left");
	await until(() => asked().length === 2);
	assert.equal(allowList().includes("-100777"), false);
	// Yes to the second question, then No to the first, still on screen: the last word wins, silence.
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(asked()[1]), "allow -100777");
	await until(() => allowList().includes("-100777"));
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(asked()[0]), "ignore -100777");
	await until(() => !allowList().includes("-100777"));
});

test("two bots in one group: each takes only what addresses it, and answers with its own token", async () => {
	const token = "456:OTHER";
	tg.addBot(token, "other_bot", 2);
	tg.privacy(false, token);
	const dir = path.join(t.dir, "other-bot");
	const env = { port: path.join(dir, "port"), state: path.join(dir, "state"), secrets: path.join(dir, "secrets") };
	for (const d of [path.join(env.port, "inbox"), env.state, env.secrets]) fs.mkdirSync(d, { recursive: true });
	fs.writeFileSync(path.join(env.state, "allow.json"), JSON.stringify({ allow: [String(OWNER), String(FAMILY.id)] }));
	fs.writeFileSync(path.join(env.state, "owner"), `${OWNER}\n`);
	fs.writeFileSync(path.join(env.secrets, "telegram-token"), `${token}\n`);
	other = spawn(process.execPath, [path.join(ROOT, "channels", "telegram", "telegram.ts")], {
		env: { ...process.env, PI_PERSONAL_PORT: env.port, PI_PERSONAL_STATE: env.state, PI_PERSONAL_SECRETS: env.secrets, PI_PERSONAL_AGENT: "other", PI_PERSONAL_SETTINGS: JSON.stringify({ apiBase: tg.base }) },
		stdio: "ignore",
	});
	await until(() => tg.polls.some((p) => p.token === token));
	const forOther = said(owner, FAMILY, "@other_bot do x");
	const forBoth = said(owner, FAMILY, `@other_bot @${BOT} both of you`);
	const forUs = said(owner, FAMILY, `@${BOT} only you`);
	await answerTo(forUs);
	await answerTo(forBoth);
	await until(() => reached(`tg-${forOther}`, env.port) && reached(`tg-${forBoth}`, env.port));
	await until(() => tg.polls.some((p) => p.token === token && p.offset > forUs));
	await marker();
	assert.equal(reached(`tg-${forOther}`), false);
	assert.equal(reached(`tg-${forUs}`, env.port), false);
	assert.ok(tg.sent.filter((s) => s.chat === String(FAMILY.id) && [forUs, forBoth].includes(s.replyTo!)).every((s) => s.token === tg.token));
	// The other agent answers: its channel sends with its own token, quoting.
	const refs = [{ id: `tg-${forBoth}`, from: { message: forBoth }, conversation: `telegram:${FAMILY.id}` }];
	fs.appendFileSync(path.join(env.port, "events.jsonl"), `${JSON.stringify({ type: "message", text: "other here", refs })}\n`);
	await until(() => tg.sent.some((s) => s.text === "other here"));
	assert.deepEqual(
		tg.sent.filter((s) => s.text === "other here").map((s) => ({ token: s.token, chat: s.chat, replyTo: s.replyTo })),
		[{ token, chat: String(FAMILY.id), replyTo: forBoth }],
	);
	other.kill();
	other = undefined;
});

test("a forum topic: the answer, every piece of a long one, typing and the waiting notice go to the topic; topics of one group share its pace", async () => {
	const topic = (n: number) => ({ is_topic_message: true, message_thread_id: n });
	const from = port.end(P());
	const acts = tg.actions.length;
	const before = tg.sent.length;
	const slow = said(owner, FAMILY, `@${BOT} tool: sleep 2; echo topic`, topic(7));
	const long = said(owner, FAMILY, `@${BOT} long:5000`, topic(8));
	await answerTo(slow);
	await until(() => tg.sent.slice(before).filter((s) => /^x+$/.test(s.text)).length === 2, 60_000);
	assert.equal(takenMsg(`tg-${slow}`).conversation, "telegram:-100555:7");
	assert.equal((await answerTo(slow)).thread, 7);
	assert.ok(tg.actions.slice(acts).some((a) => a.chat === String(FAMILY.id) && a.thread === 7 && a.action === "typing"));
	assert.deepEqual(tg.sent.slice(before).filter((s) => /^x+$/.test(s.text)).map((s) => s.thread), [8, 8]);
	assert.equal(tg.sent.find((s) => s.replyTo === long)!.thread, 8);
	const group = tg.sent.slice(before).filter((s) => s.chat === String(FAMILY.id));
	for (let i = 1; i < group.length; i++) assert.ok(group[i].at - group[i - 1].at >= 1000, "one message a second in the group, all topics together");
	// The agent asks its owner during a topic's run: the topic is told it waits.
	const ask = said(owner, FAMILY, `@${BOT} call: ask_owner {"title":"Topic question?","options":["A","B"]}`, topic(9));
	const q = await t.waitEvent("main", from, (e) => e.type === "question" && e.title === "Topic question?");
	await until(() => tg.sent.some((s) => s.chat === String(FAMILY.id) && s.text.startsWith("⏳")));
	assert.equal(tg.sent.find((s) => s.chat === String(FAMILY.id) && s.text.startsWith("⏳"))!.thread, 9);
	assert.ok(tg.sent.some((s) => s.chat === String(OWNER) && s.text === "❓ Topic question?\n(asked while it works for telegram:-100555:9)"));
	dm(owner, `/answer_${q.id}_1`);
	const done = await answerTo(ask);
	assert.deepEqual({ text: done.text, thread: done.thread }, { text: "done: answer: A", thread: 9 });
	// A file the agent sends goes to the topic too.
	fs.mkdirSync(path.join(folder(), "out"), { recursive: true });
	fs.writeFileSync(path.join(folder(), "out", "topic.pdf"), "pdf bytes");
	const file = said(owner, FAMILY, `@${BOT} call: attach_file {"path":"out/topic.pdf"}`, topic(7));
	await until(() => tg.uploads.some((u) => u.name === "topic.pdf"), 30_000);
	const u = tg.uploads.find((x) => x.name === "topic.pdf")!;
	assert.deepEqual({ chat: u.chat, thread: u.thread, replyTo: u.replyTo }, { chat: String(FAMILY.id), thread: 7, replyTo: file });
});

test("an album is one message with every file, in private and in a group; fetched again in part after a restart, it is not sent twice", async () => {
	const item = photo;
	const mine = { id: OWNER, type: "private" };
	const first = tg.push(item(1, mine, "alb1", "our holiday"));
	said(owner, FAMILY, "chatter between two photos");
	const second = tg.push(item(2, mine, "alb1"));
	const third = tg.push(item(3, mine, "alb1"));
	await answerTo(first, String(OWNER));
	const msg = takenMsg("tg-1001-alb1");
	assert.equal(msg.text, "our holiday");
	assert.equal(msg.attachments.length, 3);
	assert.equal(reached(`tg-${first}`) || reached(`tg-${second}`) || reached(`tg-${third}`), false, "the album's own id only");
	// In a group, the item with the caption decides, wherever it is in the album.
	const g1 = tg.push(item(4, FAMILY, "alb2"));
	const g2 = tg.push(item(5, FAMILY, "alb2", `@${BOT} the new kitchen`));
	tg.push(item(6, FAMILY, "alb2"));
	await answerTo(g2);
	const group = takenMsg("tg--100555-alb2");
	assert.equal(group.attachments.length, 3);
	assert.match(group.text, /\nthe new kitchen$/);
	assert.ok(g1 < g2);
	// Killed after the album reached the port, before its last items were confirmed: Telegram gives them again.
	t.hc("kill", await channelAt());
	await sleep(500);
	const stateFile = path.join(stateDir(), "state.json");
	fs.writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(stateFile, "utf8")), offset: first + 1 }));
	const from = port.end(P());
	tg.again({ update_id: second, message: { message_id: second, date: 0, ...item(2, mine, "alb1") } });
	tg.again({ update_id: third, message: { message_id: third, date: 0, ...item(3, mine, "alb1") } });
	assert.match((await t.cli("up")).stdout, /started telegram/);
	await until(() => tg.polls.some((p) => p.token === tg.token && p.offset > third));
	const m = await marker();
	await t.waitEvent("main", from, (e) => e.type === "taken" && e.id === `tg-${m}`);
	assert.deepEqual(port.events(P(), from).events.filter((e) => e.type === "taken").map((e) => e.id), [`tg-${m}`], "only the marker");
});

test("an album waits for its later photos, even with another chat's message after the first; killed while it waits, it comes whole, once", async () => {
	const mine = { id: OWNER, type: "private" };
	const mainPolls = () => tg.polls.filter((p) => p.token === tg.token);
	// The first photo alone, another chat's message after it: fetched, and held without being confirmed.
	let seen = mainPolls().length;
	const first = tg.push(photo(7, mine, "alb3", "the late ones"));
	said(owner, FAMILY, "chatter after the first photo");
	await until(() => mainPolls().length > seen);
	assert.ok(mainPolls()[seen].offset <= first, "the album is held, not confirmed");
	tg.push(photo(8, mine, "alb3"));
	tg.push(photo(9, mine, "alb3"));
	await answerTo(first, String(OWNER));
	assert.equal(takenMsg("tg-1001-alb3").attachments.length, 3, "the photos that came later are in it");
	// Killed while an album is held: nothing was confirmed, so after the restart it comes whole, once.
	const address = await channelAt();
	seen = mainPolls().length;
	const k1 = tg.push(photo(10, mine, "alb4", "while it was down"));
	await until(() => mainPolls().length > seen);
	tg.push(photo(11, mine, "alb4"));
	t.hc("kill", address);
	await sleep(1500);
	assert.equal(reached("tg-1001-alb4"), false, "killed before the album was passed on");
	tg.push(photo(12, mine, "alb4"));
	const from = port.end(P());
	assert.match((await t.cli("up")).stdout, /started telegram/);
	await answerTo(k1, String(OWNER));
	const m = await marker();
	await t.waitEvent("main", from, (e) => e.type === "taken" && e.id === `tg-${m}`);
	assert.deepEqual(port.events(P(), from).events.filter((e) => e.type === "taken").map((e) => e.id), ["tg-1001-alb4", `tg-${m}`]);
	assert.equal(takenMsg("tg-1001-alb4").attachments.length, 3);
});

test("a run that fails is said in the group, quoting the message", async () => {
	const id = said(owner, FAMILY, `@${BOT} fail: no credit left`);
	const note = await answerTo(id);
	assert.match(note.text, /could not answer: .*fake refusal: no credit left/);
});

test("the owner's commands are refused in a group in one line; a key shown there is deleted, never quoted, never kept", async () => {
	const from = port.end(P());
	const stop = said(owner, FAMILY, `/stop@${BOT}`);
	assert.equal((await answerTo(stop)).text, "Commands work only in my private chat.");
	assert.equal(reached(`tg-${stop}`), false);
	const KEY = "sk-group-key-7f3a91";
	const before = tg.sent.length;
	const WORK = { id: -100888, type: "supergroup", title: "Work" }; // never approved
	const notOurs = said(owner, FAMILY, `/login@other_bot openai ${KEY}-e`); // handled before the others: updates go in order
	const keys = [
		said(owner, FAMILY, `/login@${BOT} openai ${KEY}-a`),
		said(owner, FAMILY, `/secret token ${KEY}-b`), // to no bot in particular
		said(owner, FAMILY, `@other_bot @${BOT} /login openai ${KEY}-c`), // another handle first
		said(owner, WORK, `/login@${BOT} openai ${KEY}-d`), // before any yes
	];
	const lines = () => tg.sent.slice(before).filter((s) => s.text.includes("held a key"));
	await until(() => lines().length === keys.length);
	for (const line of lines()) {
		assert.equal(line.text, "Commands work only in my private chat.\n⚠️ That message held a key everyone here could read: change it.");
		assert.equal(line.replyTo, undefined, "not quoting it");
	}
	assert.deepEqual(lines().map((s) => s.chat).sort(), [String(FAMILY.id), String(FAMILY.id), String(FAMILY.id), String(WORK.id)].sort());
	assert.deepEqual(tg.deleted.filter((d) => [...keys, notOurs].includes(d.message)).map((d) => d.message), keys, "another bot's key is that bot's to delete");
	assert.equal(card("👥").filter((s) => s.text.includes('"Work"')).length, 0, "a key is not a reason to ask about the group");
	assert.ok(!port.events(P(), from).events.some((e) => e.type === "taken" || e.type === "settled"), "nothing interrupted, nothing taken");
	assert.ok(!tg.sent.some((s) => s.raw.includes(KEY)));
	const grep = (dir: string): string[] =>
		fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
			const p = path.join(dir, d.name);
			if (d.isDirectory()) return grep(p);
			try {
				return d.isFile() && fs.readFileSync(p).includes(KEY) ? [p] : [];
			} catch {
				return [];
			}
		});
	assert.deepEqual(grep(t.dir), []);
	assert.ok(!t.model.requests.some((r) => r.raw.includes(KEY)));
});

test("a group denied at the terminal: nothing passes or is sent there; who lists it as a group", async () => {
	const r = await t.cli("channel", "main", "telegram", "deny", String(FAMILY.id));
	assert.equal(r.code, 0, r.stderr);
	assert.ok(!allowList().includes(String(FAMILY.id)));
	const before = tg.sent.length;
	const id = said(owner, FAMILY, `@${BOT} still there?`);
	await marker();
	assert.equal(reached(`tg-${id}`), false);
	await t.cli("send", "main", "to the group", "--conversation", `telegram:${FAMILY.id}`, "--wait", "--timeout", "30");
	await marker();
	assert.deepEqual(tg.sent.slice(before).filter((s) => s.chat === String(FAMILY.id)), []);
	assert.equal(card("👥").filter((s) => s.text.includes('"Family"')).length, 1, "not asked again: the owner's no stands until it is added again");
	assert.match((await t.cli("channel", "main", "telegram", "who")).stdout, /-100555\s+group "Family"/);
	assert.equal((await t.cli("channel", "main", "telegram", "allow", String(FAMILY.id))).code, 0);
});

test("a group gets at most 20 messages a minute; a line that waits for its turn there holds up nothing read after it", async () => {
	// This test's own sends: the channel restarted earlier in this file, and its count starts again with it.
	const before = tg.sent.length;
	const group = () => tg.sent.slice(before).filter((s) => s.chat === String(FAMILY.id) && s.token === tg.token);
	const long = said(owner, FAMILY, `@${BOT} long:100000`); // about 25 pieces
	// Wait until the pieces stop: the group had its 20 messages of the minute, and the next one waits for it.
	await until(() => group().length >= 15 && Date.now() - group().at(-1)!.at > 2500, 90_000);
	const stop = said(owner, FAMILY, `/stop@${BOT}`);
	const asked = Date.now();
	await marker();
	assert.ok(Date.now() - asked < 8_000, "the owner's next message is read at once");
	assert.equal(tg.sent.some((s) => s.replyTo === stop), false, "the line waits for the group's minute");
	await answerTo(stop, String(FAMILY.id), 90_000);
	await until(() => tg.sent.slice(before).filter((s) => /^x+$/.test(s.text)).reduce((n, s) => n + s.text.length, 0) === 100_000, 90_000);
	const times = group().map((s) => s.at);
	// Timed where the fake receives them: later than the channel's own clock, by up to a second on a busy machine.
	for (let i = 20; i < times.length; i++) assert.ok(times[i] - times[i - 20] >= 59_000, `21 messages within ${times[i] - times[i - 20]} ms`);
	assert.ok(tg.sent.some((s) => s.replyTo === long));
});

test("the bot removed from a group: off the list; a private chat blocked and unblocked changes nothing", async () => {
	tg.member(FAMILY, owner, "left", "member");
	await until(() => !allowList().includes(String(FAMILY.id)));
	tg.member({ id: OWNER, type: "private" }, owner, "kicked", "member");
	tg.member({ id: OWNER, type: "private" }, owner, "member", "kicked");
	await marker();
	assert.ok(allowList().includes(String(OWNER)));
});

// Last: the bot goes back to privacy mode, as a new bot's.
test("privacy mode on, as a new bot's: the yes says a plain mention will not come, a reply and a command do; an admin sees mentions; a group Telegram gives a new id keeps its yes", async () => {
	tg.privacy(true);
	const QUIET = { id: -4001, type: "group", title: "Quiet" };
	const SUPER = { id: -1004001, type: "supergroup", title: "Quiet" };
	const yes = (group: { id: number }) => tg.sent.filter((s) => s.chat === String(OWNER) && s.text.startsWith("✅ I answer there now"));
	tg.member(QUIET, owner, "member", "left");
	await until(() => card('👥 "Owner @u1001" (Telegram user 1001) added me to the group "Quiet"').length === 1);
	const before = yes(QUIET).length;
	tg.tap(owner, { id: OWNER, type: "private" }, messageIdOf(card('👥 "Owner @u1001" (Telegram user 1001) added me to the group "Quiet"')[0]), "allow -4001");
	await until(() => yes(QUIET).length > before);
	assert.equal(
		yes(QUIET).at(-1)!.text,
		"✅ I answer there now when someone you allowed replies to one of my messages. What I know may be said there: I am one agent with one memory.\n⚠️ Telegram does not show me a plain @mention in that group. To let me see them: make me an admin of the group. Or, for every group: turn off my privacy mode at @BotFather (/setprivacy, Disable), then remove me from the group and add me again.",
	);
	// Telegram shows it no plain mention; a command with its name, and a reply to its message, it gets.
	const unseen = said(owner, QUIET, `@${BOT} do you hear me?`);
	const command = said(owner, QUIET, `/status@${BOT}`);
	const refused = await answerTo(command, String(QUIET.id));
	assert.equal(refused.text, "Commands work only in my private chat.");
	assert.equal(reached(`tg-${unseen}`), false);
	const reply = said(owner, QUIET, "and when I reply to you?", { reply_to_message: { message_id: messageIdOf(refused), from: { id: 1, is_bot: true, username: BOT } } });
	assert.equal((await answerTo(reply, String(QUIET.id))).text, 'echo: (In the Telegram group "Quiet": everyone there reads your answer.)\nand when I reply to you?');

	// The owner makes it an admin, and Telegram turns the group into a supergroup with a new id: the news of joining
	// comes first, then the two notes, as seen with a real bot. One fetch: nothing is asked, the yes follows the group.
	const asked = card("👥").length;
	tg.member(SUPER, owner, "member", "left");
	tg.push({ from: { id: 1087968824, is_bot: true, username: "GroupAnonymousBot" }, sender_chat: SUPER, chat: SUPER, migrate_from_chat_id: QUIET.id });
	tg.push({ from: owner, chat: QUIET, migrate_to_chat_id: SUPER.id });
	tg.member(SUPER, owner, "administrator", "member");
	await until(() => allowList().includes(String(SUPER.id)));
	assert.equal(allowList().includes(String(QUIET.id)), false, "the old id is gone");
	const seen = said(owner, SUPER, `@${BOT} and now, as an admin?`);
	assert.equal((await answerTo(seen, String(SUPER.id))).text, 'echo: (In the Telegram group "Quiet": everyone there reads your answer.)\nand now, as an admin?');
	assert.equal(card("👥").length, asked, "no question about the same group under its new id");

	// As a real bot gets them: the news of joining alone, the notes a moment later. The channel waits for them: no question.
	const SOON = { id: -4003, type: "group", title: "Soon" };
	const SOON2 = { id: -1004003, type: "supergroup", title: "Soon" };
	assert.equal((await t.cli("channel", "main", "telegram", "allow", String(SOON.id))).code, 0);
	tg.member(SOON2, owner, "member", "left");
	await sleep(400);
	tg.push({ from: { id: 1087968824, is_bot: true, username: "GroupAnonymousBot" }, sender_chat: SOON2, chat: SOON2, migrate_from_chat_id: SOON.id });
	tg.push({ from: owner, chat: SOON, migrate_to_chat_id: SOON2.id });
	await until(() => allowList().includes(String(SOON2.id)));
	await marker();
	assert.equal(card("👥").length, asked, "no question");
	// The notes much later than the news of joining: the owner was asked meanwhile, and is told there is nothing to answer.
	const OLD = { id: -4002, type: "group", title: "Later" };
	const NEW = { id: -1004002, type: "supergroup", title: "Later" };
	assert.equal((await t.cli("channel", "main", "telegram", "allow", String(OLD.id))).code, 0);
	tg.member(NEW, owner, "member", "left");
	await until(() => card('👥 "Owner @u1001" (Telegram user 1001) added me to the group "Later"').length === 1);
	tg.push({ from: owner, chat: OLD, migrate_to_chat_id: NEW.id });
	await until(() => card('👥 The group "Later" I just asked you about is one you already said yes to').length === 1);
	assert.deepEqual([allowList().includes(String(NEW.id)), allowList().includes(String(OLD.id))], [true, false]);

	// A key in a group that another bot deleted first: gone is gone, the group is not told to delete it.
	const n = await marker();
	tg.deleted.push({ chat: String(SUPER.id), message: n + 1, at: Date.now() });
	const key = said(owner, SUPER, "/secret name value-nobody-should-keep");
	assert.equal(key, n + 1);
	await until(() => tg.sent.some((s) => s.chat === String(SUPER.id) && s.text.includes("held a key")));
	assert.equal(tg.sent.find((s) => s.chat === String(SUPER.id) && s.text.includes("held a key"))!.text, "Commands work only in my private chat.\n⚠️ That message held a key everyone here could read: change it.");
});
