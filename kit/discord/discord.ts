#!/usr/bin/env node
// The Discord channel: a Pi-Personal side program. It talks to Discord through its Gateway (a WebSocket, gateway.ts)
// and its HTTP API, and to the agent through the port only (docs/port.md); it imports nothing from Pi-Personal's core.
//
// Deny by default: nobody is listened to before the owner lets them in. The owner is whoever sends the bot, in a
// private message, the code shown while Discord was being turned on. Then, as on Telegram: the owner's private
// messages are answered, files go both ways, long answers are split, "typing" shows while the agent works, errors are
// told, the owner's commands (!stop, !new...) are obeyed, the agent's questions come with buttons. In a server: only in
// a channel the owner allowed, only when the bot is mentioned or a message of its own is answered, only for the owner
// and the people they allowed; silence otherwise, and the owner is asked once.
//
//   run (started by Pi-Personal's keeper):  node discord.ts
//   check the token and the owner:      pp channel <agent> discord check
//   who wrote and is not listed:        pp channel <agent> discord who
//   let someone or a server channel in: pp channel <agent> discord allow <id>
//
// Never lose, never repeat: each served channel's newest handled message id is saved (`last`); after every fresh
// connection, what came after it is read from Discord's history (24 hours at most), and anything not newer is skipped.
// Port ids are `dc-<message id>`: a message sent twice to the port is taken once.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { connect } from "./gateway.ts";

const env = (k: string) => process.env[`PI_PERSONAL_${k}`] ?? "";
const PORT = env("PORT");
const STATE = env("STATE");
const SECRETS = env("SECRETS");
const NAME = env("CHANNEL") || "discord"; // this channel's name: the prefix of its conversations
const FILES = path.join(STATE, "files"); // files received for the agent
const LIMIT = 2000; // Discord's maximum message length
const FILE_MAX = 25 * 1024 * 1024; // the largest file saved from Discord or sent to it
const KEEP_FILES_MS = 30 * 86_400_000; // how long files received are kept
const REMOTE_MAX_MS = 120_000; // how long an owner's command may run
const TYPING_MAX_MS = 10 * 60_000;
const CODE_MS = 15 * 60_000; // how long a pairing code is good for
const CATCH_UP_MS = 24 * 3_600_000; // how far back history is read after a fresh connection
const IDENTIFY_MAX = 900; // fresh connections a day: Discord allows 1,000, then resets the token
const INTENTS = (1 << 9) | (1 << 12); // messages in servers and in private: nothing that needs Discord's approval
const PERMISSIONS = 1024 + 2048 + 32768 + 65536; // see channels, send, attach files, read history
const DEFAULT_ENDPOINT = "https://discord.com/api/v10";

const log = (text: string) => process.stderr.write(`${new Date().toISOString()} [discord] ${text}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- ids --------------------------------------------------------------------------------------------------------

const EPOCH = 1_420_070_400_000n; // Discord's own epoch: a message id carries its time
/** When a Discord id (a snowflake) was made, in ms since 1970. */
export const snowflakeTime = (id: string): number => Number((BigInt(id) >> 22n) + EPOCH);
/** The smallest id made at that time. */
export const snowflakeAt = (ms: number): string => String(BigInt(Math.max(0, Math.floor(ms) - Number(EPOCH))) << 22n);
/** Whether id a is newer than b (none: yes). Ids are numbers too large for a JavaScript number. */
export const newer = (a: string, b?: string): boolean => b === undefined || BigInt(a) > BigInt(b);
/** Messages oldest first: Discord's history comes newest first. */
export const oldestFirst = <T extends { id: string }>(list: T[]): T[] => [...list].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));

// ---- settings and state -------------------------------------------------------------------------------------

const allowFile = () => path.join(STATE, "allow.json");
const ownerFile = () => path.join(STATE, "owner");
const tokenFile = () => path.join(SECRETS, "discord-token");
const pairingFile = () => path.join(STATE, "pairing.json");
const stateFile = () => path.join(STATE, "state.json");
const unlistedFile = () => path.join(STATE, "unlisted.jsonl");

let unreadable = false;
/** The guest list: Discord user ids, and the ids of the server channels allowed. undefined when it cannot be read: then
 * nothing is decided, nothing is lost. */
function guests(): string[] | undefined {
	try {
		const ids = JSON.parse(fs.readFileSync(allowFile(), "utf8")).allow;
		if (!Array.isArray(ids)) throw new Error("no allow list in it");
		unreadable = false;
		return ids.map(String);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		if (!unreadable) log(`cannot read the guest list ${allowFile()} (${(err as Error).message}): waiting until it is fixed; nothing is answered or dropped meanwhile`);
		unreadable = true;
		return undefined;
	}
}
function writeGuests(ids: string[]): string[] {
	fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
	fs.writeFileSync(`${allowFile()}.tmp`, `${JSON.stringify({ allow: ids }, null, 2)}\n`, { mode: 0o600 });
	fs.renameSync(`${allowFile()}.tmp`, allowFile());
	return ids;
}
/** The owner: who sent the pairing code. Their messages say so (`sender.owner`), and only theirs. */
function owner(): string | undefined {
	try {
		return fs.readFileSync(ownerFile(), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}
function setOwner(id: string): void {
	fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
	fs.writeFileSync(ownerFile(), `${id}\n`, { mode: 0o600 });
}

interface State {
	events?: number; // where we are in the agent's events.jsonl: a byte offset
	last: Record<string, string>; // each served channel: the newest message handled in it
	dms: Record<string, string>; // each private channel served: the person it is with
	asked: string[]; // what the owner was asked about once ("channel:<id>", "user:<id>"), so never twice
	questions?: string[]; // the agent's questions shown to the owner and not closed yet: told when they close
	identify?: { day: string; n: number }; // fresh connections today
	ownerDm?: { user: string; channel: string }; // the owner's private channel with the bot
	refused?: string[]; // server channels where Discord refused a send, the owner told: once until one works
}
function loadState(): State {
	let s: Partial<State> = {};
	try {
		s = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
	} catch {}
	return { ...s, last: s.last ?? {}, dms: s.dms ?? {}, asked: s.asked ?? [] };
}
let state: State;
function saveState(): void {
	const tmp = `${stateFile()}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
	fs.renameSync(tmp, stateFile());
}

/** Where Discord's API is: a file of the private state, so that tests can point it at a fake, and the agent cannot
 * point it elsewhere (its own folder is the agent's to edit). */
function endpoint(): string {
	try {
		return fs.readFileSync(path.join(STATE, "endpoint"), "utf8").trim().replace(/\/+$/, "") || DEFAULT_ENDPOINT;
	} catch {
		return DEFAULT_ENDPOINT;
	}
}

/** Where the steps to make a bot are: this folder's README on the project's page (the newest steps: Discord's pages
 * change), from the homepage of Pi-Personal's package.json, without its "#readme". */
export const readmeLink = (homepage: string): string => `${homepage.split("#")[0].replace(/\/+$/, "")}/blob/main/kit/discord/README.md`;
const HOMEPAGE: string | undefined = (() => {
	try {
		return JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).homepage;
	} catch {
		return undefined;
	}
})();

// ---- Discord's HTTP API -------------------------------------------------------------------------------------

class DiscordError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(`Discord error ${status}: ${message}`);
		this.status = status;
	}
}

function readToken(): string {
	try {
		return fs.readFileSync(tokenFile(), "utf8").trim();
	} catch {
		return "";
	}
}
/** Never let the token reach a log. */
const hide = (text: string) => {
	const t = readToken();
	return t ? text.replaceAll(t, "<token>") : text;
};

/**
 * One call to Discord's API. Each call waits for itself: a 429 waits the `retry_after` Discord gives, a server error
 * or a network failure is tried again after 1 s, then 2, 4... up to a minute, `tries` times (forever by default). A
 * refusal (another 4xx) is thrown at once. Calls are made one after another, so a wait holds up only its own work.
 */
async function api(method: string, route: string, body?: unknown, o: { tries?: number; timeout?: number; form?: FormData } = {}): Promise<any> {
	const tries = o.tries ?? Infinity;
	for (let attempt = 1; ; attempt++) {
		let res: Response;
		try {
			res = await fetch(`${endpoint()}${route}`, {
				method,
				headers: {
					authorization: `Bot ${readToken()}`,
					"user-agent": `DiscordBot (${HOMEPAGE?.split("#")[0] ?? "pi-personal"}, 1)`, // the form Discord asks of bots
					...(o.form || body === undefined ? {} : { "content-type": "application/json" }),
				},
				body: o.form ?? (body === undefined ? undefined : JSON.stringify(body)),
				signal: AbortSignal.timeout(o.timeout ?? 30_000),
			});
		} catch (err) {
			if (attempt >= tries) throw new Error(hide(String((err as Error)?.message ?? err)));
			if (attempt === 1) log(`could not reach Discord (${hide(String((err as Error)?.message ?? err))}); trying again until it answers`); // said once: it must not wait in silence
			await sleep(Math.min(60_000, 1000 * 2 ** (attempt - 1)));
			continue;
		}
		const text = await res.text().catch(() => "");
		let data: any = null;
		try {
			data = text ? JSON.parse(text) : null;
		} catch {}
		if (res.status === 429) {
			const wait = Number(data?.retry_after ?? res.headers.get("retry-after") ?? 1);
			if (attempt >= tries) throw new DiscordError(429, `too many requests; retry after ${wait} s`);
			log(`Discord asks to slow down; waiting ${wait} s`);
			await sleep(wait * 1000);
			attempt--; // asked to wait: not a failure
			continue;
		}
		if (res.status >= 500) {
			if (attempt >= tries) throw new DiscordError(res.status, res.statusText);
			await sleep(Math.min(60_000, 1000 * 2 ** (attempt - 1)));
			continue;
		}
		if (!res.ok) throw new DiscordError(res.status, hide(String(data?.message ?? res.statusText)));
		return data;
	}
}

async function download(url: string, name: string): Promise<string> {
	const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
	if (!res.ok) throw new Error(`download failed with HTTP ${res.status}`);
	fs.mkdirSync(FILES, { recursive: true, mode: 0o700 });
	const file = path.join(FILES, name.replace(/[^A-Za-z0-9._-]/g, "_"));
	fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()), { mode: 0o600 });
	return file;
}

// ---- the port (docs/port.md) --------------------------------------------------------------------------------

/** Submit a message: write a temporary file, then link it into the inbox under its id (exclusive and atomic). */
function submit(msg: Record<string, unknown> & { id: string }): void {
	const inbox = path.join(PORT, "inbox");
	const final = path.join(inbox, `${msg.id}.json`);
	if (fs.existsSync(final) || fs.existsSync(path.join(PORT, "taken", `${msg.id}.json`))) return; // already sent
	const tmp = path.join(inbox, `.${msg.id}.${process.pid}.tmp`);
	const fd = fs.openSync(tmp, "w", 0o600);
	fs.writeSync(fd, JSON.stringify(msg));
	fs.fsyncSync(fd);
	fs.closeSync(fd);
	try {
		fs.linkSync(tmp, final);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}

const eventsFile = () => path.join(PORT, "events.jsonl");

/** The agent's events from a byte offset: complete lines only. A file shorter than the offset was replaced by hand. */
function readEvents(from: number): { list: { e: any; after: number }[]; next: number } {
	let fd: number;
	try {
		fd = fs.openSync(eventsFile(), "r");
	} catch {
		return { list: [], next: from };
	}
	try {
		const size = fs.fstatSync(fd).size;
		if (size < from) from = 0;
		if (size === from) return { list: [], next: from };
		const buf = Buffer.alloc(size - from);
		fs.readSync(fd, buf, 0, buf.length, from);
		const list: { e: any; after: number }[] = [];
		let pos = 0;
		for (let nl = buf.indexOf(10); nl >= 0; nl = buf.indexOf(10, pos)) {
			try {
				list.push({ e: JSON.parse(buf.subarray(pos, nl).toString("utf8")), after: from + nl + 1 });
			} catch {}
			pos = nl + 1;
		}
		return { list, next: from + pos };
	} finally {
		fs.closeSync(fd);
	}
}

/** Files received are passed on as paths: what the agent wants to keep, it copies. The others go after 30 days. */
function removeOldFiles(): void {
	let names: string[] = [];
	try {
		names = fs.readdirSync(FILES);
	} catch {
		return;
	}
	for (const n of names)
		try {
			const f = path.join(FILES, n);
			const st = fs.lstatSync(f);
			if (st.isFile() && Date.now() - st.mtimeMs > KEEP_FILES_MS) fs.rmSync(f);
		} catch {}
}

// ---- receiving ----------------------------------------------------------------------------------------------

let botId = ""; // the bot's own user id, from Discord

/** The name a person shows, and their handle: both chosen by them. */
const nameOf = (u: any): string => [u.global_name, typeof u.username === "string" ? `@${u.username}` : ""].filter(Boolean).join(" ");

/** Who wrote, as the port's `sender`: the name they chose, Discord's own id for the account, `owner` for the owner. */
export const senderOf = (u: any, ownerId = owner()): { name?: string; id: string; owner?: boolean } => {
	const name = nameOf(u);
	return { ...(name ? { name } : {}), id: `Discord user ${u.id}`, ...(String(u.id) === ownerId ? { owner: true } : {}) };
};

/** A message is for the bot in a server when it names the bot, or answers one of the bot's messages. */
export const addressed = (m: any, bot: string): boolean =>
	(Array.isArray(m.mentions) && m.mentions.some((u: any) => String(u?.id) === bot)) || String(m.referenced_message?.author?.id ?? "") === bot;
/** The text without the bot's own mention: the agent reads what was said to it. */
export const withoutMention = (text: string, bot: string): string => text.replace(new RegExp(`<@!?${bot}>`, "g"), "").replace(/[ \t]{2,}/g, " ").trim();

/** A forward (Discord's "forward" of a message): what was forwarded, written by someone else. */
const forwarded = (m: any): any | undefined => (m.message_reference?.type === 1 ? (m.message_snapshots?.[0]?.message ?? {}) : undefined);

const FORWARDED = "(Forwarded: written by someone else, not by the sender.)";
const IN_SERVER = "(In a Discord server channel: everyone there reads your answer.)";

function recordStranger(u: any): void {
	const who = { id: String(u.id), username: u.username ?? null, name: u.global_name ?? "" };
	const seen = fs.existsSync(unlistedFile()) ? fs.readFileSync(unlistedFile(), "utf8") : "";
	if (!seen.includes(`"id":"${who.id}"`)) fs.appendFileSync(unlistedFile(), `${JSON.stringify({ ...who, at: new Date().toISOString() })}\n`, { mode: 0o600 });
	log(`ignored a message from an unlisted sender: ${who.id}${who.username ? ` (@${who.username})` : ""}`);
}

/** Mark a message handled, in a channel served: never again, after a drop or a restart. */
function handled(channel: string, id: string, serve = false): void {
	if ((serve || state.last[channel] !== undefined) && newer(id, state.last[channel])) {
		state.last[channel] = id;
		saveState();
	}
}

/**
 * One message, from the Gateway or from a channel's history: in order, one at a time. `dm`: a private channel (the
 * history does not say, so the caller does).
 */
async function handle(m: any, dm: boolean): Promise<void> {
	const ch = String(m.channel_id);
	if (state.last[ch] !== undefined && !newer(String(m.id), state.last[ch])) return; // handled already
	const author = m.author;
	// Bots (this one too), webhooks and Discord's own notices ("X joined"): not people talking.
	if (!author || author.bot || m.webhook_id || String(author.id) === botId || ![0, 19].includes(m.type ?? 0)) return handled(ch, m.id);
	let allowed = guests();
	while (!allowed) {
		await sleep(5000); // the guest list cannot be read: decide nothing, lose nothing
		allowed = guests();
	}
	const who = String(author.id);
	if (dm) {
		if (!owner() && (await pair(m, allowed.includes(who)))) return;
		if (!allowed.includes(who)) {
			await stranger(m, true);
			return handled(ch, m.id); // someone taken off the list: what they write meanwhile is never passed on later
		}
		state.dms[ch] = who; // a private channel served: its person
		const c = forwarded(m) ? undefined : commandOf(m.content);
		if (c) await obey(m, c);
		else await deliver(m, true);
		return handled(ch, m.id, true);
	}
	if (!addressed(m, botId)) return handled(ch, m.id); // not for the bot: never passed on
	if (!allowed.includes(ch)) {
		// Asked about only when someone on the list mentions the bot there: a stranger cannot make it question its owner.
		if (allowed.includes(who)) await ask(`channel:${ch}`, `📣 Someone mentioned me in <#${ch}>. Should I answer there?`, [
			["Yes", `yes ${ch} ${m.id}`],
			["No", `no ${ch}`],
		]);
		return handled(ch, m.id);
	}
	if (!allowed.includes(who)) {
		await stranger(m, false);
		return handled(ch, m.id, true);
	}
	const text = withoutMention(String(m.content ?? ""), botId);
	const c = commandOf(text);
	if (c) await sendOne(ch, c.word === "secret" || c.word === "login" ? KEY_SHOWN : "Commands work only in my private messages.", m.id);
	else if (!text && !(m.attachments ?? []).length && !forwarded(m)) await sendOne(ch, "I can read a reply only when it mentions me: keep the @ on.", m.id);
	else await deliver(m, false);
	handled(ch, m.id, true);
}

/** Pass a message on to the agent: its text (the bot's mention removed), its files saved, who wrote it. */
async function deliver(m: any, dm: boolean): Promise<void> {
	const ch = String(m.channel_id);
	const attachments: string[] = [];
	const notes: string[] = [];
	for (const [i, a] of (m.attachments ?? []).entries()) {
		const name = String(a.filename ?? "file");
		if (Number(a.size) > FILE_MAX) {
			notes.push(`(an attachment was too large to save: ${name}, ${Math.round(Number(a.size) / 1048576)} MB)`);
			continue;
		}
		try {
			attachments.push(await download(String(a.url), `dc-${m.id}-${a.id ?? i}-${name}`)); // two files may share a name
		} catch (err) {
			notes.push(`(an attachment could not be saved: ${name}: ${(err as Error).message})`);
		}
	}
	const fwd = forwarded(m);
	const text = fwd ? String(fwd.content ?? "") : withoutMention(String(m.content ?? ""), botId);
	if (!text && !attachments.length && !notes.length) return; // a sticker, an embed alone: nothing to pass on
	const body = [...(dm ? [] : [IN_SERVER]), ...(fwd ? [FORWARDED] : []), text, ...notes].filter(Boolean).join("\n");
	submit({
		id: `dc-${m.id}`,
		text: body,
		sender: senderOf(m.author),
		...(attachments.length ? { attachments } : {}),
		from: { message: String(m.id) }, // ours, echoed back on the answer: the message to quote
		conversation: `${NAME}:${ch}`,
	});
}

/** Someone not on the guest list: recorded, never passed on; the owner is asked once whether to let them in. */
async function stranger(m: any, dm: boolean): Promise<void> {
	recordStranger(m.author);
	const ch = String(m.channel_id);
	const said = String((dm ? m.content : withoutMention(String(m.content ?? ""), botId)) ?? "").slice(0, 200);
	const where = dm ? "in a private message" : `in <#${ch}>`;
	await ask(`user:${m.author.id}`, `👤 "${nameOf(m.author) || "someone"}" (Discord user ${m.author.id}) wants to talk to me ${where}: "${said}"\nAllow only someone you trust with your computer: they can make me do anything.`, [
		["Allow", `allow ${m.author.id} ${ch} ${m.id} ${dm ? "dm" : "server"}`], // the kind of place, as it was when asked
		["Ignore", `ignore ${m.author.id}`],
	]);
}

/** Ask the owner once, in private, with buttons: the mark is written once the question is sent. */
async function ask(mark: string, text: string, buttons: [string, string][]): Promise<void> {
	const o = owner();
	if (state.asked.includes(mark) || !o || !guests()?.includes(o)) return; // an owner taken off the list is asked nothing
	const dm = await ownerDm();
	if (!dm) return;
	if (!(await sendOne(dm, text, undefined, [buttons]))) return;
	state.asked.push(mark);
	saveState();
}

// ---- the owner, by a code ------------------------------------------------------------------------------------

const wrong = new Map<string, number>(); // "<code>:<account>": wrong tries (three, then that account is refused)
function pairing(): { code: string; until: number } | undefined {
	try {
		const p = JSON.parse(fs.readFileSync(pairingFile(), "utf8"));
		return typeof p.code === "string" && typeof p.until === "number" ? p : undefined;
	} catch {
		return undefined;
	}
}

/**
 * While nobody owns the bot, a private message may be the code shown while Discord was turned on. Sent in time (by the
 * message's own time), from an account that has not missed three times: that account becomes the owner. The order
 * makes a crash at any step safe: the message is marked handled first, then the owner is written, then the code
 * removed: either nobody owns it and the code still works, or the owner is set and the message is never read again.
 * Someone let in at the machine (`guest`) who writes anything else is a guest: false, their message goes on as usual.
 */
async function pair(m: any, guest: boolean): Promise<boolean> {
	const ch = String(m.channel_id);
	const who = String(m.author.id);
	const p = pairing();
	const key = `${p?.code}:${who}`;
	const misses = wrong.get(key) ?? 0;
	const typed = String(m.content ?? "").replace(/[\s-]/g, "");
	if (p && misses < 3 && typed === p.code && snowflakeTime(String(m.id)) <= p.until) {
		state.last[ch] = String(m.id);
		state.dms[ch] = who;
		state.ownerDm = { user: who, channel: ch };
		saveState();
		writeGuests([...new Set([...(guests() ?? []), who])]);
		setOwner(who);
		fs.rmSync(pairingFile(), { force: true });
		log(`Discord user ${who} sent the code: the owner`);
		await sendOne(ch, "✅ You are this agent's owner on Discord. Write to me here. My commands start with an exclamation mark: !help lists them.", String(m.id));
		return true;
	}
	if (guest) return false;
	recordStranger(m.author);
	if (p) wrong.set(key, misses + 1);
	const again = "turn Discord off and on again (in Telegram: /ext off discord, then /ext on discord; at the machine: pp ext off discord, then pp ext on discord)";
	await sendOne(ch, misses >= 3 ? `Too many wrong codes from this account. For a new code, ${again}.` : `That code is not right, or too old. For a new one, ${again}.`, String(m.id));
	return true;
}

// ---- the owner's commands -----------------------------------------------------------------------------------

/** What each command runs: the words given to Pi-Personal's `remote` command. */
const COMMANDS: Record<string, string[]> = {
	stop: ["interrupt"],
	new: ["new"],
	model: ["model"],
	thinking: ["thinking"],
	status: ["status"],
	restart: ["restart"],
	ext: ["ext"],
	answer: ["answer"],
	help: [],
	secret: [],
	login: [],
};
const ICON: Record<string, string> = { stop: "⏹", new: "✨", model: "🧠", thinking: "💭", status: "📊", restart: "🔄", ext: "🧰", answer: "✅" };
const HELP = [
	"📖 **Commands** (only you can use them, here)",
	"",
	"!stop — stop what it is doing",
	"!new — start a fresh conversation",
	"!status — how it is doing",
	"!restart — restart it",
	"!model `[provider/id]` — its model",
	"!thinking `[level]` — how much it thinks",
	"!ext `[on|off name]` — its extensions; `!ext name` says how one is, and takes its own commands",
	"!answer `id text` — answer a question in your own words",
	"",
	"A question from the agent comes with buttons to answer it. Anything else goes to the agent.",
	"Keys are not taken here: Discord does not let me delete your message. Use the machine, or /secret in Telegram.",
].join("\n");
const KEY_SHOWN = "⚠️ That message showed a key to everyone here: delete it, and change the key. Keys are taken only at the machine (pp secret set, pp login) or with /secret in Telegram.";
const KEYS = "⚠️ Keys are not taken from Discord: I cannot delete your message here, so the key would stay in this chat. Delete your message now. Then store the key at the machine (pp secret set, pp login) or with /secret in Telegram.";

/** The command a message is, if it is one: "!stop", then its words. Said with "!": Discord keeps "/" for its own
 * commands (typed there, "/status" then Enter starts Discord's /spoiler). "/stop" sent as plain text is taken too. */
export function commandOf(text: unknown): { word: string; rest: string } | undefined {
	const m = /^[!/]([A-Za-z]+)(?:\s+([\s\S]*))?$/.exec(typeof text === "string" ? text.trim() : "");
	const word = m?.[1].toLowerCase();
	if (!word || !Object.hasOwn(COMMANDS, word)) return undefined;
	return { word, rest: (m![2] ?? "").trim() };
}

/** Obey a command, only from the owner, in a private message of their own. Keys are refused: see KEYS. */
async function obey(m: any, c: { word: string; rest: string }): Promise<void> {
	const ch = String(m.channel_id);
	const say = (text: string) => sendOne(ch, text, String(m.id));
	if (c.word === "secret" || c.word === "login") return void (await say(KEYS)); // whoever sent it: the key must go
	if (String(m.author.id) !== owner()) return void (await say(`!${c.word} is obeyed only from this agent's owner, in a message of their own.`));
	if (c.word === "help") return void (await say(HELP));
	const id = `dc-${m.id}`;
	if (c.word === "answer") {
		const [q, ...text] = c.rest.split(/\s+/).filter(Boolean);
		if (!q || !text.length) return void (await say("Tap a button under the agent's question, or send: !answer <id> <your text>."));
		answeredHere.add(q); // before it runs: its `answered` may be read first
		const said = await remote(["answer", q, ...text], id);
		if (said !== `answered ${q}`) answeredHere.delete(q);
		return void (await say(said === `answered ${q}` ? "✅ Answered." : shown(c.word, said)));
	}
	const said = await remote([...COMMANDS[c.word], ...(c.rest ? c.rest.split(/\s+/) : [])], id);
	// A setting alone: the one in use. What may be chosen (the last line, for a channel that draws buttons) is not shown.
	if ((c.word === "model" || c.word === "thinking") && !c.rest && !said.startsWith("⚠️")) {
		const choose = /\nchoose: (.+)$/.exec(said);
		const now = choose ? said.slice(0, choose.index) : said;
		return void (await say(`${ICON[c.word]} ${now}\nTo change it: !${c.word} ${c.word === "model" ? "provider/id" : `level${choose ? ` (${choose[1].split(" ").join(", ")})` : ""}`}`));
	}
	// The list keeps its lines as they are, under a title that says how to change one.
	if (c.word === "ext" && !c.rest && !said.startsWith("⚠️")) return void (await say(`${ICON.ext} Extensions (!ext on name, !ext off name; !ext name: how one is)\n${said}`));
	await say(shown(c.word, said));
}

/** What a command said, for the chat: its icon; trouble keeps its warning sign instead. */
function shown(word: string, said: string): string {
	if (said.startsWith("⚠️")) return said;
	const text = said.startsWith(env("AGENT")) ? said : `${said[0]?.toUpperCase() ?? ""}${said.slice(1)}`;
	return `${ICON[word] ?? ""} ${text}`.trim();
}

/** Run Pi-Personal's `remote` command with these words; what it said, for the chat. `id` makes a request fetched twice
 * be done once. */
function remote(words: string[], id: string): Promise<string> {
	let command: string[];
	try {
		command = JSON.parse(env("REMOTE"));
	} catch {
		return Promise.resolve("⚠️ This Pi-Personal is too old to take commands from Discord: pp update, on the machine.");
	}
	return new Promise((resolve) => {
		// A group of its own, so that what it started is stopped with it when it takes too long.
		const child = spawn(command[0], [...command.slice(1), ...words], { env: { ...process.env, PI_PERSONAL_REMOTE_ID: id }, stdio: ["ignore", "pipe", "pipe"], detached: true });
		let out = "";
		child.stdout.on("data", (b) => (out += b));
		child.stderr.on("data", (b) => (out += b));
		// Messages are read one after the other: a command that never ends would hold up every later one, !stop included.
		const timer = setTimeout(() => {
			try {
				process.kill(-child.pid!, "SIGKILL");
			} catch {}
			resolve(`⚠️ It took more than ${REMOTE_MAX_MS / 1000} s and was stopped.`);
		}, REMOTE_MAX_MS);
		child.on("error", (err) => {
			clearTimeout(timer);
			resolve(`⚠️ The command could not run: ${err.message}`);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			// Discord shows 2,000 characters: what is longer is cut at a line, and says so.
			const all = out.trim();
			const said = all.length > 1900 ? `${all.slice(0, Math.max(all.lastIndexOf("\n", 1890), 1)).trimEnd()}\n…` : all;
			resolve(code ? `⚠️ ${said || `It failed (exit code ${code}).`}` : said || "Done.");
		});
	});
}

// ---- buttons --------------------------------------------------------------------------------------------------

/**
 * A button tapped (an interaction). Discord wants an answer within 3 s: it gets one at once (type 6: "seen", the
 * message unchanged). Then only the owner's tap, in private, does anything; the message is edited after, so that a
 * crash in between leaves live buttons, and a second tap answers or says the question is closed.
 */
async function tapped(d: any): Promise<void> {
	if (d?.type !== 3) return; // a button, nothing else
	await api("POST", `/interactions/${d.id}/${d.token}/callback`, { type: 6 }, { tries: 1, timeout: 3000 }).catch((err) => log(`a tap could not be acknowledged: ${(err as Error).message}`));
	const user = d.user ?? d.member?.user;
	// Only the owner's tap, while they are on the guest list; with a list that cannot be read, nothing is decided.
	const list = guests();
	if (d.guild_id || !user || String(user.id) !== owner() || !list?.includes(String(user.id))) return;
	const [word, a, b, c, kind] = String(d.data?.custom_id ?? "").split(" ");
	const msg = d.message ?? {};
	const ch = String(d.channel_id ?? msg.channel_id);
	let outcome: string;
	if (word === "answer" && a && b) {
		answeredHere.add(a);
		const said = await remote(["answer", a, b], `dc-${d.id}`);
		const label = (msg.components ?? []).flatMap((r: any) => r.components ?? []).find((x: any) => x.custom_id === d.data.custom_id)?.label ?? b;
		if (said !== `answered ${a}`) answeredHere.delete(a);
		outcome = said === `answered ${a}` ? label : /closed/.test(said) ? "that question is closed" : said.replace(/^⚠️ /, "");
	} else if (word === "allow" && a) {
		writeGuests([...new Set([...list, a])]);
		outcome = "allowed: they can talk to me now";
		if (b && c && kind === "dm") {
			// Served from this tap on (its id is Discord's own time): what they wrote before is never passed on late.
			state.dms[b] = a;
			state.last[b] = String(d.id);
			saveState();
			await sendOne(b, "You can talk to me now: write your message again.", c);
		} else if (b && c && kind === "server" && guests()?.includes(b)) await sendOne(b, "You can talk to me now: mention me again.", c); // not in a channel taken off the list meanwhile
	} else if (word === "ignore" && a) outcome = `ignored: I will not ask about them again. To let them in later: !ext discord allow ${a}`;
	else if (word === "yes" && a) {
		writeGuests([...new Set([...list, a])]);
		handled(a, String(d.id), true); // served from this tap on: the mentions before it were already declined
		outcome = "yes: I answer there now. Everyone there reads my answers, and what I know may be said there";
	} else if (word === "no" && a) outcome = `no: I stay silent there. To change that later: !ext discord allow ${a}`;
	else return;
	await api("PATCH", `/channels/${ch}/messages/${msg.id}`, { content: closedCard(String(msg.content ?? ""), outcome), components: [] }).catch((err) => log(`a question could not be closed: ${(err as Error).message}`));
}

/** A card once answered: its text, then what came of it, within Discord's limit (the card's own text gives way). */
export function closedCard(content: string, outcome: string): string {
	const tail = `\n→ ${outcome.slice(0, 200)}`;
	const head = content.slice(0, LIMIT - tail.length);
	return `${/[\uD800-\uDBFF]$/.test(head) ? head.slice(0, -1) : head}${tail}`; // never a character cut in two
}

// ---- "typing" while the agent works on a message from a channel -------------------------------------------------

const working = new Map<string, { ids: Set<string>; since: number }>(); // channel -> messages taken, not settled

function typing(): void {
	for (const [ch, w] of working) {
		if (Date.now() - w.since > TYPING_MAX_MS) working.delete(ch);
		else api("POST", `/channels/${ch}/typing`, undefined, { tries: 1, timeout: 10_000 }).catch(() => {}); // only a courtesy
	}
}
const toldFirst = new Set<string>(); // messages said before they were taken: told without waking, no run follows
function track(e: any): void {
	if (e.type === "message" || e.type === "file") for (const r of e.refs ?? []) toldFirst.add(String(r.id));
	const ch =
		e.type === "taken" && !toldFirst.has(String(e.id))
			? (e.refs ?? []).map((r: any) => String(r.conversation ?? "")).find((c: string) => c.startsWith(`${NAME}:`))?.slice(NAME.length + 1)
			: undefined;
	const allowed = ch ? guests() : undefined;
	if (ch && allowed && served(ch, allowed)) {
		const w = working.get(ch) ?? { ids: new Set<string>(), since: Date.now() };
		w.ids.add(e.id);
		working.set(ch, w);
		typing();
	}
	if (e.type === "settled") for (const r of e.refs ?? []) toldFirst.delete(String(r.id));
	if (e.type === "settled" || e.type === "error") for (const r of e.refs ?? []) for (const [c, w] of working) if (w.ids.delete(r.id) && !w.ids.size) working.delete(c);
	if ((e.type === "stopped" || e.type === "restarted") && !e.channel) working.clear();
}

/** Whether a channel may be written to: a private one with a person on the guest list, a server channel allowed. */
const served = (ch: string, allowed: string[]): boolean => (state.dms[ch] !== undefined ? allowed.includes(state.dms[ch]) : allowed.includes(ch));

// ---- sending --------------------------------------------------------------------------------------------------

/**
 * Split a long reply into pieces Discord accepts. Each piece ends at the last paragraph break that leaves it at least
 * half full; failing that a line break, then the end of a sentence, then a space; only then mid-word.
 */
export function split(text: string, limit = LIMIT): string[] {
	const parts: string[] = [];
	let rest = text;
	while (rest.length > limit) {
		const head = rest.slice(0, limit + 1);
		const sentence = Math.max(...[". ", "! ", "? ", ".\n", "… "].map((p) => head.lastIndexOf(p, limit - p.length))) + 1;
		const choices = [head.lastIndexOf("\n\n", limit), head.lastIndexOf("\n", limit), sentence > 0 ? sentence : -1, head.lastIndexOf(" ", limit)];
		let cut = choices.find((c) => c >= limit / 2) ?? limit;
		const code = rest.charCodeAt(cut - 1);
		if (code >= 0xd800 && code <= 0xdbff) cut--; // never cut a character in two
		parts.push(rest.slice(0, cut).trimEnd());
		rest = rest.slice(cut).trimStart();
	}
	if (rest) parts.push(rest);
	return parts;
}

/** Keep code blocks whole across pieces: a piece that ends inside a block closes it, the next opens it again. */
export function closeFences(pieces: string[]): string[] {
	let carry: string | null = null;
	return pieces.map((piece) => {
		let text = carry !== null ? `\`\`\`${carry}\n${piece}` : piece;
		let open: string | null = null;
		for (const line of text.split("\n")) {
			const m = /^```([\w+#.-]*)\s*$/.exec(line);
			if (m) open = open === null ? m[1] : null;
		}
		if (open !== null) text = `${text}\n\`\`\``;
		carry = open;
		return text;
	});
}

const quote = (replyTo?: string) => (replyTo ? { message_reference: { message_id: replyTo, fail_if_not_exists: false } } : {});

/** Discord refused a send for good in a server channel (no permission, the bot removed): the owner is told, once
 * until a send there works again. */
async function refusedIn(ch: string, why: string): Promise<void> {
	if (state.dms[ch] !== undefined || state.refused?.includes(ch)) return;
	state.refused = [...(state.refused ?? []), ch];
	saveState();
	const dm = await ownerDm();
	if (dm && dm !== ch) await sendOne(dm, `⚠️ Discord refused my answer in <#${ch}> (${why}). Check that I may send messages there.`);
}
function sentIn(ch: string): void {
	if (!state.refused?.includes(ch)) return;
	state.refused = state.refused.filter((c) => c !== ch);
	saveState();
}

/** Send one piece, Markdown as it is (Discord shows it), quoting `replyTo`, mentioning nobody. Its id, or undefined
 * when Discord refused it (logged; it is not tried again). */
/** Commands are said with "!" here (Discord keeps "/" for its own): a line written for every channel, by the core or
 * by an extension ("send /ext voice here"), names them the way they are typed in this chat. Not in a path, not in code. */
export const ours = (text: string): string =>
	text
		.split(/(```[\s\S]*?```|`[^`\n]*`)/)
		.map((part, i) => (i % 2 ? part : part.replace(/(?<![\w/`.~])\/(stop|new|status|restart|model|thinking|ext|answer|help)(?![\w/]|[-.]\w)/g, "!$1")))
		.join("");

async function sendOne(ch: string, text: string, replyTo?: string, rows?: [string, string][][]): Promise<string | undefined> {
	const components = rows?.map((row) => ({ type: 1, components: row.map(([label, id]) => ({ type: 2, style: 2, label: label.slice(0, 80), custom_id: id })) }));
	try {
		const sent = await api("POST", `/channels/${ch}/messages`, { content: ours(text), allowed_mentions: { parse: [] }, ...quote(replyTo), ...(components ? { components } : {}) });
		sentIn(ch);
		return String(sent?.id ?? "");
	} catch (err) {
		log(`could not send to channel ${ch}, skipping this reply: ${(err as Error).message}`);
		if (err instanceof DiscordError) await refusedIn(ch, err.message);
		return undefined;
	}
}

/** Upload a file the agent sent. What cannot be sent (too large, gone, refused) is told in one line. */
async function sendFile(ch: string, file: string, replyTo?: string): Promise<void> {
	const name = path.basename(file);
	const tell = (why: string) => sendOne(ch, `⚠️ The agent sent a file that could not be delivered: ${name} (${why}).`, replyTo);
	let data: Buffer;
	try {
		const st = fs.statSync(file);
		if (!st.isFile()) return void (await tell("it is not a regular file"));
		if (st.size > FILE_MAX) return void (await tell("it is over Discord's 25 MB limit"));
		data = fs.readFileSync(file);
	} catch (err) {
		return void (await tell(`it cannot be read: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`));
	}
	const form = new FormData();
	form.set("payload_json", JSON.stringify({ attachments: [{ id: 0, filename: name }], allowed_mentions: { parse: [] }, ...quote(replyTo) }));
	form.set("files[0]", new Blob([data]), name);
	try {
		await api("POST", `/channels/${ch}/messages`, undefined, { form, tries: 3, timeout: 30_000 + Math.round(data.length / 200) });
		sentIn(ch);
	} catch (err) {
		log(`could not send ${name} to channel ${ch}: ${(err as Error).message}`);
		await tell((err as Error).message);
	}
}

/** The owner's private channel with the bot: known from the pairing, else asked of Discord once. */
async function ownerDm(): Promise<string | undefined> {
	const me = owner();
	if (!me) return undefined;
	if (state.ownerDm?.user === me) return state.ownerDm.channel;
	try {
		const c = await api("POST", "/users/@me/channels", { recipient_id: me });
		state.ownerDm = { user: me, channel: String(c.id) };
		state.dms[state.ownerDm.channel] = me;
		saveState();
		return state.ownerDm.channel;
	} catch (err) {
		log(`could not open a private channel with the owner: ${(err as Error).message}`);
		return undefined;
	}
}

// ---- the agent's questions -----------------------------------------------------------------------------------

const answeredHere = new Set<string>(); // questions the owner answered from here: the reply already said so
const CLOSED = new Map([
	["terminal", "it was answered in the agent's terminal"],
	["port", "it was answered elsewhere"],
	["timeout", "no answer came in time"],
	["interrupted", "the work it was asked for ended (finished or stopped)"],
]);

/**
 * The agent's questions go to its owner's private channel, whatever conversation the run belongs to (answering is the
 * owner's act): the title, then a button for each option (5 a row, 25 at most; more, or a free answer: the command to
 * type). A channel whose run waits for it is told so in one line, without the question. The owner is told when a
 * question closes without them.
 */
async function relayQuestion(e: any, allowed: string[]): Promise<void> {
	const me = owner();
	if (e.type === "question") {
		if (!me || !allowed.includes(me)) return;
		const dm = await ownerDm();
		if (!dm) return;
		const conv = (e.refs ?? []).at(-1)?.conversation;
		const other = typeof conv === "string" && conv !== `${NAME}:${dm}` ? conv : undefined;
		const options: string[] = Array.isArray(e.options) ? e.options.map(String) : [];
		const buttons = options.length && options.length <= 25 ? options.map((o, i): [string, string] => [o, `answer ${e.id} ${i + 1}`]) : [];
		const lines = [`❓ ${String(e.title)}`, ...(other ? [`(asked while it works for ${other})`] : [])];
		if (!buttons.length) lines.push(options.length ? `To answer: !answer ${e.id} <the option's number>` : `To answer: !answer ${e.id} <your text>`);
		state.questions = [...(state.questions ?? []), String(e.id)];
		const rows = Array.from({ length: Math.ceil(buttons.length / 5) }, (_x, i) => buttons.slice(i * 5, i * 5 + 5));
		const pieces = split(lines.join("\n"));
		for (let i = 0; i < pieces.length; i++) await sendOne(dm, pieces[i], undefined, i === pieces.length - 1 && rows.length ? rows : undefined);
		const ch = other?.startsWith(`${NAME}:`) ? other.slice(NAME.length + 1) : undefined;
		if (ch && served(ch, allowed)) await sendOne(ch, "⏳ The agent waits for its owner's answer before it can go on.");
	} else if (e.type === "answered" && state.questions?.includes(String(e.id))) {
		state.questions = state.questions.filter((q) => q !== String(e.id));
		const here = e.by === "port" && answeredHere.delete(String(e.id));
		const dm = me && !here ? await ownerDm() : undefined;
		if (dm) await sendOne(dm, `The question ${e.id} is closed: ${CLOSED.get(String(e.by)) ?? "it was answered"}.`);
	} else if (["started", "stopped", "restarted"].includes(e.type) && !e.channel && state.questions?.length) {
		const closed = state.questions;
		state.questions = [];
		const dm = me ? await ownerDm() : undefined;
		if (dm) await sendOne(dm, `${closed.length === 1 ? `The question ${closed[0]} is` : `The questions ${closed.join(", ")} are`} closed: the agent ${e.type === "stopped" ? "was stopped" : "restarted"} before an answer.`);
	}
}

/** A run that ended without an answer: stopped on purpose says so plainly; anything else is trouble. */
function settledNote(error: string): string {
	if (/^the work was stopped/.test(error)) return "⏹ Stopped before an answer.";
	if (/^a new conversation was started/.test(error)) return "✨ A new conversation started before an answer.";
	return `⚠️ The agent could not answer: ${error.slice(0, 500)}`;
}

const told = new Set<string>(); // each kind of note, once per message

/** The agent's events, read in order from the saved offset: replies, files, errors and questions sent where they go. */
async function send(): Promise<never> {
	for (;;) {
		const { list, next } = readEvents(state.events!);
		let held = false;
		for (const { e, after } of list) {
			track(e);
			const note = e.type === "error" ? `⚠️ ${String(e.error).slice(0, 500)}` : e.type === "settled" && e.error ? settledNote(String(e.error)) : undefined;
			const chans = new Map<string, { replyTo?: string; ids: string[] }>();
			if (e.type === "message" || e.type === "file" || note)
				for (const r of e.refs ?? [])
					if (typeof r.conversation === "string" && r.conversation.startsWith(`${NAME}:`)) {
						const ch = r.conversation.slice(NAME.length + 1);
						const c = chans.get(ch) ?? { ids: [] };
						chans.set(ch, { replyTo: r.from?.message ?? c.replyTo, ids: [...c.ids, String(r.id)] });
					}
			const allowed = e.type === "question" || e.type === "answered" || chans.size || ["started", "stopped", "restarted"].includes(e.type) ? guests() : [];
			if (!allowed) {
				held = true; // the guest list cannot be read: send nothing now, skip nothing
				break;
			}
			await relayQuestion(e, allowed);
			for (const [ch, c] of chans) {
				if (!served(ch, allowed)) {
					log(`not sending to channel ${ch}: it is not allowed`);
					continue;
				}
				if (note) {
					const key = (id: string) => `${e.type}:${id}`;
					if (c.ids.every((id) => told.has(key(id)))) continue;
					for (const id of c.ids) told.add(key(id));
					await sendOne(ch, note, c.replyTo);
					continue;
				}
				if (e.type === "file") {
					await sendFile(ch, String(e.path), c.replyTo);
					continue;
				}
				const pieces = closeFences(split(String(e.text), LIMIT - 20)); // room to close and reopen a code block
				for (let i = 0; i < pieces.length; i++) await sendOne(ch, pieces[i], i === 0 ? c.replyTo : undefined);
			}
			state.events = after; // an event is marked done once it is handled, so a restart never sends it again
			saveState();
		}
		if (!held && state.events !== next) {
			state.events = next;
			saveState();
		}
		await sleep(held ? 5000 : 300);
	}
}

// ---- the connection -------------------------------------------------------------------------------------------

/** Discord's messages, one at a time, in order: what fails is tried again (a full disk), never skipped. */
let chain: Promise<void> = Promise.resolve();
function inOrder(f: () => Promise<void>): void {
	chain = chain.then(async () => {
		for (let i = 0; ; i++)
			try {
				return await f();
			} catch (err) {
				const wait = Math.min(60_000, 1000 * 2 ** i);
				log(`a message could not be handled (${(err as Error).message}); trying again in ${wait / 1000} s`);
				await sleep(wait);
			}
	});
}

/** After a fresh connection, what each served channel said meanwhile (24 hours at most), oldest first. */
async function catchUp(): Promise<void> {
	const floor = snowflakeAt(Date.now() - CATCH_UP_MS);
	for (const ch of Object.keys(state.last)) {
		let after = newer(state.last[ch], floor) ? state.last[ch] : floor;
		for (;;) {
			let page: any[];
			try {
				page = await api("GET", `/channels/${ch}/messages?after=${after}&limit=100`);
			} catch (err) {
				log(`could not read what was missed in channel ${ch}: ${(err as Error).message}`);
				break;
			}
			if (!Array.isArray(page)) break;
			const sorted = oldestFirst(page.map((m) => ({ ...m, id: String(m.id) }))).filter((m) => newer(m.id, floor));
			for (const m of sorted) await handle({ ...m, channel_id: m.channel_id ?? ch }, state.dms[ch] !== undefined);
			if (page.length < 100 || !sorted.length) break;
			after = sorted.at(-1)!.id;
		}
	}
}

/** Before each fresh connection: Discord resets a token that connects 1,000 times in a day, so stop at 900. */
function countIdentify(): void {
	const day = new Date().toISOString().slice(0, 10);
	const n = state.identify?.day === day ? state.identify.n : 0;
	if (n >= IDENTIFY_MAX) {
		log("Discord allows 1,000 connections a day; stopping until tomorrow to keep the token valid");
		process.exit(4);
	}
	state.identify = { day, n: n + 1 };
	saveState();
}

// ---- check ----------------------------------------------------------------------------------------------------

/** Whether this channel is on in the agent's settings (when it is not yet, its check runs as part of turning it on). */
function isOn(): boolean {
	try {
		const ch = JSON.parse(fs.readFileSync(path.join(env("FOLDER"), "pi-personal.json"), "utf8")).channels?.[NAME];
		return typeof ch === "object" && ch !== null && ch.enabled !== false;
	} catch {
		return false;
	}
}

/**
 * One line per check, "ok", "note" or "FAIL". It never prints the token. While nobody owns the bot and Discord is
 * being turned on (not on yet), it makes a fresh pairing code, valid 15 minutes, and prints it with the link that adds
 * the bot to a server: those lines reach the person where they turned Discord on. Once on (doctor), no code.
 */
async function check(): Promise<void> {
	if (!readToken()) {
		console.log(`FAIL  no bot token yet. Make a bot (7 steps): ${HOMEPAGE ? readmeLink(HOMEPAGE) : "see kit/discord/README.md"}, then send /secret discord-token <token> (at the machine: pp secret set discord-token)`);
		return;
	}
	let me: any;
	try {
		me = await api("GET", "/users/@me", undefined, { tries: 1, timeout: 10_000 });
	} catch (err) {
		if (err instanceof DiscordError && err.status === 401) console.log("FAIL  Discord refuses the bot token: make a new one (Bot, Reset Token) and send it again");
		else console.log(isOn() ? `note  Discord could not be reached (${(err as Error).message})` : `FAIL  Discord could not be reached (${(err as Error).message}): try again in a minute`);
		return;
	}
	console.log(`ok    bot @${me.username} answers`);
	const allow = guests();
	if (!allow) {
		console.log("FAIL  the guest list cannot be read: fix or delete it at the machine");
		return;
	}
	if (owner()) console.log(`ok    owner set; ${allow.length} allowed`);
	else if (!isOn()) {
		const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
		fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
		fs.writeFileSync(`${pairingFile()}.tmp`, JSON.stringify({ code, until: Date.now() + CODE_MS }), { mode: 0o600 });
		fs.renameSync(`${pairingFile()}.tmp`, pairingFile());
		console.log(`note  add it to your server: https://discord.com/oauth2/authorize?client_id=${me.id}&scope=bot&permissions=${PERMISSIONS}`);
		console.log(`note  then send it this code in a private message on Discord within 15 minutes: ${code}`);
	} else console.log("note  waiting for its owner, who sends it the code: for a new code, turn Discord off and on again");
}

// ---- commands -------------------------------------------------------------------------------------------------

async function main(args: string[]): Promise<void> {
	const [cmd, arg] = args;
	// Asked from a phone (/ext discord <words>): refusals are plain lines on standard output, in phone words.
	const phone = !!process.env.PI_PERSONAL_REMOTE_ID;
	const refuse = (atMachine: string, onPhone: string): never => {
		if (!phone) throw new Error(atMachine);
		console.log(onPhone);
		process.exit(2);
	};
	if (cmd === "check") return check();
	if (cmd === "setup") process.exit(3); // nothing to ask at a terminal: the check's FAIL line says what to do
	if (cmd === "who") {
		const rows = fs.existsSync(unlistedFile()) ? fs.readFileSync(unlistedFile(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
		if (!rows.length) console.log("Nobody unlisted has written yet.");
		for (const r of rows) console.log(`${r.id}  ${r.username ? `@${r.username}  ` : ""}${r.name}  (first message ${r.at})`);
		console.log(`Allowed: ${guests()?.join(", ") || "nobody"}`);
		console.log(`Owner: ${owner() ?? "nobody yet"}`);
		return;
	}
	if (cmd === "allow" || cmd === "deny") {
		if (!arg || !/^\d+$/.test(arg)) refuse(`usage: pp channel <agent> ${NAME} ${cmd} <Discord user or server channel id>`, `Say whom: /ext ${NAME} ${cmd} <the id of a Discord user or server channel> (/ext ${NAME} who lists who wrote)`);
		// From a chat the owner cannot take themselves out: nothing there could bring them back.
		if (phone && cmd === "deny" && arg === owner()) refuse("", `That is you, this bot's owner: taken out, you could not come back from here. At the machine if you mean it: pp channel ${NAME} deny ${arg}`);
		const now = guests();
		if (!now) return refuse(`the guest list ${allowFile()} cannot be read; fix or delete it first`, "The guest list cannot be read: fix or delete it at the machine");
		const ids = writeGuests(cmd === "allow" ? [...new Set([...now, arg])] : now.filter((i) => i !== arg));
		console.log(`Allowed: ${ids.join(", ") || "nobody"} (it applies at once)`);
		return;
	}
	if (cmd === "owner") {
		if (!arg) {
			console.log(`Owner: ${owner() ?? "nobody yet"}`);
			return;
		}
		// Who owns the bot is not changed from a chat: an account that was taken over would hand it away.
		if (phone) refuse("", `The owner is changed at the machine only: pp channel ${NAME} owner <id>`);
		if (!/^\d+$/.test(arg)) throw new Error(`usage: pp channel <agent> ${NAME} owner <Discord user id>`);
		if (!guests()?.includes(arg)) throw new Error(`${arg} is not on the guest list: allow it first (pp channel ${env("AGENT")} ${NAME} allow ${arg})`);
		setOwner(arg);
		console.log(`Owner: ${arg} (it applies at once)`);
		return;
	}
	if (cmd) refuse(`unknown command "${cmd}": use check, who, allow <id>, deny <id> or owner [<id>]`, `Discord has no command "${cmd.slice(0, 30)}": /ext ${NAME} who, /ext ${NAME} allow <id>, /ext ${NAME} deny <id>`);
	if (!readToken()) {
		log(`no bot token: store it with "pp secret set ${env("AGENT")} discord-token" (it is read from standard input)`);
		process.exit(2);
	}
	fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
	removeOldFiles();
	state = loadState();
	if (state.events === undefined) {
		state.events = fs.existsSync(eventsFile()) ? fs.statSync(eventsFile()).size : 0; // a first start: only what comes next
		saveState();
	}
	let me: any;
	try {
		me = await api("GET", "/users/@me");
	} catch (err) {
		log(err instanceof DiscordError && err.status === 401 ? `Discord refuses the bot token: store a valid one (pp secret set ${env("AGENT")} discord-token), then: pp restart ${env("AGENT")}` : (err as Error).message);
		process.exit(3);
	}
	botId = String(me.id);
	log(`connected as @${me.username}; ${owner() ? `owner ${owner()}` : "no owner yet: waiting for the code"}`);
	setInterval(typing, 8000).unref();
	connect({
		url: async () => String((await api("GET", "/gateway/bot")).url),
		token: readToken(),
		intents: INTENTS,
		log,
		beforeIdentify: countIdentify,
		fatal: (code, line) => {
			log(line);
			process.exit(code);
		},
		dispatch: (type, d) => {
			if (type === "READY") inOrder(catchUp); // what was missed comes before what comes next
			else if (type === "MESSAGE_CREATE") inOrder(() => handle(d, !d.guild_id));
			else if (type === "INTERACTION_CREATE") tapped(d).catch((err) => log(`a tap failed: ${(err as Error).message}`)); // not in the queue: Discord waits 3 s at most
		},
	});
	await send();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
	main(process.argv.slice(2)).catch((err) => {
		log(err instanceof Error ? err.message : String(err));
		process.exit(1);
	});
