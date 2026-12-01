// The Telegram channel's rules for groups, pure (no Telegram call, no file): whether a group message is for this bot,
// its text without the bot's mention, where an answer goes (a group's forum topic), what the owner's two buttons carry,
// the questions put to the owner, and Telegram's rate in a group. telegram.ts does the rest.

export interface Bot {
	id: number;
	username: string;
}

/** A name chosen by someone (a person's, a group's title), safe to put between quotes on one line. */
export const clean = (s: unknown, max = 64): string =>
	String(s ?? "")
		.replace(/["“”«»()[\]{}\r\n\t]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);

/** A message's text and entities: its caption's when it has no text (a photo, a file). */
const partsOf = (m: any): { text: string; entities: any[] } =>
	typeof m.text === "string" ? { text: m.text, entities: m.entities ?? [] } : { text: String(m.caption ?? ""), entities: m.caption_entities ?? [] };

const ours = (handle: string, bot: Bot) => handle.toLowerCase() === `@${bot.username}`.toLowerCase();
/** The handles a message opens with (only spaces and `,:;` between them), and what follows them. */
const LEAD = /^(?:\s*@\w+[\s,:;]*)+/;
const leadOf = (text: string) => LEAD.exec(text)?.[0].match(/@\w+/g) ?? [];
/** A message that opens with handles is for them: when one is another bot's (a bot's username ends in "bot") and this
 * one is not among them, it is not for this bot, whatever follows. */
const forOthers = (text: string, bot: Bot) => {
	const lead = leadOf(text);
	return lead.some((h) => /bot$/i.test(h) && !ours(h, bot)) && !lead.some((h) => ours(h, bot));
};
/** Entities that address this bot by name: an @mention of its username, or a mention of its account without one. */
const mentionsOf = (text: string, entities: any[], bot: Bot) =>
	entities.filter((e) => (e.type === "mention" && ours(text.slice(e.offset, e.offset + e.length), bot)) || (e.type === "text_mention" && e.user?.id === bot.id));

/**
 * Whether a group message is for this bot, and how: a command to it (`/stop@thisbot`), a reply to one of its messages,
 * or a mention. Telegram's offsets count UTF-16 units, as a JavaScript string does. Not when it opens with another
 * bot's handle and not this one's.
 */
export function addressed(m: any, bot: Bot): "command" | "reply" | "mention" | undefined {
	const { text, entities } = partsOf(m);
	if (forOthers(text, bot)) return undefined;
	if (entities.some((e) => e.type === "bot_command" && text.slice(e.offset, e.offset + e.length).toLowerCase().endsWith(`@${bot.username.toLowerCase()}`))) return "command";
	const r = m.reply_to_message;
	// In a forum, every message of a topic is a "reply" to the topic's first message: that is not a reply to the bot.
	if (r?.from?.id === bot.id && !(m.is_topic_message && r.message_id === m.message_thread_id)) return "reply";
	return mentionsOf(text, entities, bot).length ? "mention" : undefined;
}

/** The text without this bot's mentions (and the comma or colon after one), kept whole if nothing else remains. */
export function withoutMention(m: any, bot: Bot): string {
	const { text, entities } = partsOf(m);
	let out = text;
	for (const e of mentionsOf(text, entities, bot).sort((a, b) => b.offset - a.offset)) {
		const before = out.slice(0, e.offset);
		const after = out.slice(e.offset + e.length).replace(/^[,:;]?[ \t]*/, "");
		out = !before || !after || /\s$/.test(before) ? before + after : `${before} ${after}`;
	}
	return out.trim() || text;
}

/** Whether a group message shows a key this bot takes (`/login`, `/secret`), addressed or not, since everyone there can
 * read it: the command after any handles the message opens with, with no `@bot` or this one's, in a message not opened
 * for another bot alone. */
export function showsKey(m: any, bot: Bot): boolean {
	const { text } = partsOf(m);
	const k = /^\/(?:login|secret)(?:@(\w+))?(?:\s|$)/i.exec(text.replace(LEAD, ""));
	return !!k && !forOthers(text, bot) && (!k[1] || ours(`@${k[1]}`, bot));
}

/** The text after the handles it opens with: where a command to the bot starts in `@a_bot @b_bot /stop`. */
export const afterHandles = (text: string): string => text.replace(LEAD, "");

/** Where a message was written, as the tail of its conversation: the chat, and the forum topic after a colon. */
export const whereOf = (m: any): string => (m.is_topic_message && m.message_thread_id ? `${m.chat.id}:${m.message_thread_id}` : String(m.chat.id));

/** The chat and the forum topic of a conversation's tail (`-1001234:56`); a private chat is its user's id. */
export function placeOf(where: string): { chat: string; thread?: number } {
	const m = /^(-?\d+):(\d+)$/.exec(where);
	return m ? { chat: m[1], thread: Number(m[2]) } : { chat: where };
}

/** What a button of the owner's question carries (Telegram allows 64 bytes): `allow|ignore <id>`, then, for a person,
 * where they wrote (a chat, and its forum topic after a colon) and the message, to tell them there once allowed. A
 * group's id is negative. */
export interface Decision {
	allow: boolean;
	id: string;
	chat?: string;
	message?: number;
}
export function decisionOf(data: unknown): Decision | undefined {
	const d = /^(allow|ignore) (-?\d+)(?: (-?\d+(?::\d+)?) (\d+))?$/.exec(typeof data === "string" ? data : "");
	return d ? { allow: d[1] === "allow", id: d[2], ...(d[3] ? { chat: d[3], message: Number(d[4]) } : {}) } : undefined;
}

type Buttons = { text: string; data: string }[][];

/** The owner's question about a group: who added the bot (a name already cleaned, with their id, and whether they are
 * on the list: a name can imitate anyone's), or someone mentioned it. */
export function groupQuestion(chat: string, title: string, by?: string): { text: string; buttons: Buttons } {
	const where = title ? `the group "${title}"` : "a group";
	return {
		text: `👥 ${by ? `${by} added me to ${where}` : `Someone mentioned me in ${where}`}. Should I answer there?`,
		buttons: [[{ text: "Yes", data: `allow ${chat}` }, { text: "No", data: `ignore ${chat}` }]],
	};
}

/** The owner's question about a person not on the guest list: who (as the agent reads it), where, the start of what
 * they wrote, and what Allow gives them: a tap gives what a terminal on the machine would. */
export function personQuestion(who: string, id: string, where: string, title: string | undefined, message: number, text: string): { text: string; buttons: Buttons } {
	const place = title === undefined ? "in private" : title ? `in "${title}"` : "in a group";
	const said = text.replace(/\s+/g, " ").trim();
	return {
		text: `👤 ${who} wants to talk to me ${place}${said ? `: "${said.slice(0, 200)}${said.length > 200 ? "…" : ""}"` : "."}\nAllow only someone you trust with your computer: they can make me do anything.`,
		buttons: [[{ text: "Allow", data: `allow ${id} ${where} ${message}` }, { text: "Ignore", data: `ignore ${id}` }]],
	};
}

/** Telegram's rate in a group: at most 20 messages in any minute. How long to wait before the next one, given the
 * times of the last ones sent there. */
export function groupWait(times: number[], now: number): number {
	const recent = times.filter((t) => now - t < 60_000);
	return recent.length < 20 ? 0 : recent[recent.length - 20] + 60_000 - now;
}
