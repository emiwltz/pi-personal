// A fake Telegram Bot API server: getMe, getUpdates (long polling with offsets), sendMessage, sendChatAction,
// getFile and file downloads (a 4-byte JPEG, or the bytes a test serves for a file_id), uploads (sendPhoto, sendDocument, sendVoice, sendAudio, sendVideo: multipart bodies,
// parsed as Telegram does), one of which can be refused on request, and deleteMessage, recorded or refused on request;
// a message refused on request (a chat that blocked the bot);
// the command menu (setMyCommands, deleteMyCommands), and buttons: their taps (callback queries) and their removal.
// Several bots on one server (addBot), each with its own updates: a group's message reaches every bot, as Telegram
// does for a bot that sees the whole group (privacy mode would only filter more); forum topics (message_thread_id);
// the bot added to a group or removed from it (my_chat_member).
import * as http from "node:http";
import type { AddressInfo } from "node:net";

export interface Sent {
	token: string; // the bot that sent it
	chat: string;
	thread?: number; // the forum topic it went to
	text: string; // what the user sees (formatting removed)
	raw: string; // what was sent
	parseMode?: string;
	replyTo?: number;
	buttons?: { text: string; data: string }[][]; // an inline keyboard under the message
	at: number;
}
export interface Upload {
	method: string; // sendPhoto, sendDocument...
	chat: string;
	thread?: number;
	name: string; // the file's name, as uploaded
	bytes: Buffer;
	replyTo?: number;
	at: number;
}
export const UPLOADS = ["sendPhoto", "sendDocument", "sendVoice", "sendAudio", "sendVideo"];
export interface FakeTelegram {
	base: string;
	token: string;
	sent: Sent[];
	polls: { offset: number; token: string }[];
	actions: { chat: string; thread?: number; action: string; at: number }[];
	uploads: Upload[];
	deleted: { chat: string; message: number; at: number }[]; // what deleteMessage removed, and when
	refuseDelete: () => void; // the next deleteMessage gets a 400, as a message too old to delete does
	refuseUpload: (method: string) => void; // the next upload by this method gets a 400, as a photo Telegram cannot process does
	dropUploads: (n: number) => void; // the next n uploads get no answer: the connection is cut, as a network blip does
	push: (message: Record<string, unknown>, token?: string) => number; // returns its update_id; a group's goes to every bot Telegram would show it to (see `shown`)
	privacy: (on: boolean, token?: string) => void; // a bot's privacy mode, as BotFather's /setprivacy sets it (on by default, as for a new bot)
	tap: (from: Record<string, unknown>, chat: Record<string, unknown>, message: number, data: string, token?: string) => number; // a button tapped
	member: (chat: Record<string, unknown>, from: Record<string, unknown>, status: string, old: string, token?: string) => number; // the bot's status in a chat changed
	again: (update: Record<string, unknown>, token?: string) => void; // an update given again, as Telegram does until it is confirmed
	addBot: (token: string, username: string, id: number) => void;
	menus: { scope: unknown; commands?: { command: string; description: string }[] }[]; // setMyCommands (commands) and deleteMyCommands (none), in order
	answered: string[]; // the taps answered (answerCallbackQuery)
	unbuttoned: number[]; // the messages whose buttons were removed
	tooFast: (seconds: number) => void; // the next sendMessage gets a 429 with retry_after
	refuseFormatting: () => void; // the next formatted sendMessage gets "can't parse entities"
	refuseSend: (when: (chat: string, text: string) => boolean) => void; // the next sendMessage that matches gets a 403, as a chat that blocked the bot does
	serve: (fileId: string, bytes: Buffer) => void; // getFile and the download give these bytes for this file_id (other ids: a 4-byte JPEG)
	close: () => void;
}

type Update = { update_id: number } & Record<string, unknown>;

export async function fakeTelegram(token = "123:FAKE"): Promise<FakeTelegram> {
	const bots = new Map<string, { id: number; username: string; updates: Update[]; privacy: boolean; admin: Set<string> }>([[token, { id: 1, username: "pi_personal_test_bot", updates: [], privacy: true, admin: new Set() }]]);
	/**
	 * Whether Telegram shows a group's message to a bot, as seen with real bots (December 2026): everything to a bot
	 * with privacy mode off or that is an admin of the group; otherwise only service messages, replies to its own
	 * messages and commands (with its name, or with none). A plain @mention is NOT shown to a bot in privacy mode,
	 * whatever BotFather's own text says.
	 */
	const shown = (b: { id: number; username: string; privacy: boolean; admin: Set<string> }, m: Record<string, any>): boolean => {
		if (!b.privacy || b.admin.has(String(m.chat?.id))) return true;
		const text: string | undefined = m.text ?? m.caption;
		if (text === undefined && !m.photo && !m.document && !m.voice) return true; // a service message
		if (m.reply_to_message?.from?.id === b.id) return true;
		return (m.entities ?? m.caption_entities ?? []).some((e: any) => {
			if (e.type !== "bot_command" || text === undefined) return false;
			const at = text.slice(e.offset, e.offset + e.length).split("@")[1];
			return at === undefined || at.toLowerCase() === b.username.toLowerCase();
		});
	};
	const menus: FakeTelegram["menus"] = [];
	const answered: string[] = [];
	const unbuttoned: number[] = [];
	const sent: Sent[] = [];
	const polls: FakeTelegram["polls"] = [];
	const actions: FakeTelegram["actions"] = [];
	const uploads: Upload[] = [];
	const deleted: FakeTelegram["deleted"] = [];
	const served = new Map<string, Buffer>();
	let refuseDelete = false;
	const refusing = new Set<string>();
	let dropping = 0;
	let next = 1000;
	let retryAfter = 0;
	let refuse = false;
	let blocked: ((chat: string, text: string) => boolean) | undefined;
	const visible = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
	const waiters = new Set<() => void>();
	const wake = () => {
		for (const w of waiters) w();
		waiters.clear();
	};
	const add = (update: Update, to: string[]) => {
		for (const t of to) bots.get(t)!.updates.push(structuredClone(update));
		wake();
		return update.update_id;
	};
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", async () => {
			const body = Buffer.concat(chunks);
			const reply = (result: unknown) => {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, result }));
			};
			const fail = (code: number, description: string, parameters?: unknown) => {
				res.writeHead(code, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: false, error_code: code, description, ...(parameters ? { parameters } : {}) }));
			};
			const file = /^\/file\/bot([^/]+)\/(photos\/p1\.jpg|served\/(.+))$/.exec(req.url ?? "");
			if (file && bots.has(file[1]) && (!file[3] || served.has(file[3]))) {
				res.writeHead(200);
				res.end(file[3] ? served.get(file[3]) : Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
				return;
			}
			const m = /^\/bot([^/]+)\/(\w+)$/.exec(req.url ?? "");
			const bot = m ? bots.get(m[1]) : undefined;
			if (!m || !bot) return fail(401, "Unauthorized");
			let args: Record<string, any> = {};
			const type = req.headers["content-type"] ?? "";
			if (type.startsWith("multipart/form-data")) {
				// Text fields as strings (JSON ones parsed, as Telegram reads them), files as their name and bytes.
				for (const [k, v] of await new Response(body, { headers: { "content-type": type } }).formData())
					if (typeof v === "string") args[k] = /^[[{]/.test(v) ? JSON.parse(v) : v;
					else args[k] = { name: v.name, bytes: Buffer.from(await v.arrayBuffer()) };
			} else if (body.length) args = JSON.parse(body.toString("utf8"));
			const thread = args.message_thread_id === undefined ? {} : { thread: Number(args.message_thread_id) };
			if (UPLOADS.includes(m[2])) {
				const field = m[2].slice(4).toLowerCase(); // sendPhoto: photo
				if (dropping > 0) {
					dropping--;
					return req.socket.destroy();
				}
				if (refusing.delete(m[2])) return fail(400, "Bad Request: IMAGE_PROCESS_FAILED");
				const f = args[field];
				if (!f?.bytes) return fail(400, `Bad Request: there is no ${field} in the request`);
				uploads.push({ method: m[2], chat: String(args.chat_id), ...thread, name: f.name, bytes: f.bytes, replyTo: args.reply_parameters?.message_id, at: Date.now() });
				return reply({ message_id: 10_000 + uploads.length });
			}
			switch (m[2]) {
				case "getMe":
					return reply({ id: bot.id, is_bot: true, username: bot.username, can_read_all_group_messages: !bot.privacy });
				case "getChatMember":
					return reply({ status: bot.admin.has(String(args.chat_id)) ? "administrator" : "member", user: { id: bot.id, is_bot: true, username: bot.username } });
				case "getUpdates": {
					const updates = bot.updates;
					const offset = args.offset ?? 0;
					polls.push({ offset, token: m[1] });
					const ready = () => updates.filter((u) => u.update_id >= offset);
					// Confirming: an offset forgets every earlier update, as Telegram does.
					for (let i = updates.length - 1; i >= 0; i--) if (updates[i].update_id < offset) updates.splice(i, 1);
					if (!ready().length) {
						await new Promise<void>((r) => {
							const t = setTimeout(r, Math.min((args.timeout ?? 0) * 1000, 1500));
							waiters.add(() => {
								clearTimeout(t);
								r();
							});
						});
					}
					return reply(ready().sort((a, b) => a.update_id - b.update_id));
				}
				case "sendMessage":
					if (retryAfter) {
						const s = retryAfter;
						retryAfter = 0;
						return fail(429, `Too Many Requests: retry after ${s}`, { retry_after: s });
					}
					if (blocked?.(String(args.chat_id), String(args.text))) {
						blocked = undefined;
						return fail(403, "Forbidden: bot was blocked by the user");
					}
					if (refuse && args.parse_mode) {
						refuse = false;
						return fail(400, "Bad Request: can't parse entities: unsupported start tag");
					}
					if (typeof args.text !== "string") return fail(400, "Bad Request: message text is empty");
					const shown = args.parse_mode === "HTML" ? visible(args.text) : args.text;
					if (shown.length > 4096) return fail(400, "Bad Request: message is too long"); // counted after entities parsing
					sent.push({ token: m[1], chat: String(args.chat_id), ...thread, text: shown, raw: args.text, parseMode: args.parse_mode, replyTo: args.reply_parameters?.message_id, ...(args.reply_markup?.inline_keyboard ? { buttons: args.reply_markup.inline_keyboard.map((row: any[]) => row.map((b) => ({ text: b.text, data: b.callback_data }))) } : {}), at: Date.now() });
					return reply({ message_id: sent.length });
				case "sendChatAction":
					actions.push({ chat: String(args.chat_id), ...thread, action: String(args.action), at: Date.now() });
					return reply(true);
				case "deleteMessage":
					if (refuseDelete) {
						refuseDelete = false;
						return fail(400, "Bad Request: message can't be deleted");
					}
					// Deleted already (by another bot of the group, say): Telegram says so.
					if (deleted.some((d) => d.chat === String(args.chat_id) && d.message === Number(args.message_id))) return fail(400, "Bad Request: message to delete not found");
					deleted.push({ chat: String(args.chat_id), message: Number(args.message_id), at: Date.now() });
					return reply(true);
				case "setMyCommands":
					if (!Array.isArray(args.commands) || args.commands.some((c: any) => !/^[a-z0-9_]{1,32}$/.test(c.command) || !c.description)) return fail(400, "Bad Request: BOT_COMMAND_INVALID");
					menus.push({ scope: args.scope, commands: args.commands });
					return reply(true);
				case "deleteMyCommands":
					menus.push({ scope: args.scope });
					return reply(true);
				case "answerCallbackQuery":
					answered.push(String(args.callback_query_id));
					return reply(true);
				case "editMessageReplyMarkup":
					unbuttoned.push(Number(args.message_id));
					return reply(true);
				case "getFile":
					return reply({ file_id: args.file_id, file_path: served.has(args.file_id) ? `served/${args.file_id}` : "photos/p1.jpg" });
				default:
					return fail(404, "Not Found");
			}
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return {
		base,
		token,
		sent,
		polls,
		actions,
		uploads,
		deleted,
		refuseDelete: () => {
			refuseDelete = true;
		},
		refuseUpload: (method) => refusing.add(method),
		dropUploads: (n) => {
			dropping = n;
		},
		menus,
		answered,
		unbuttoned,
		tap: (from, chat, message, data, to = token) => {
			const update_id = next++;
			return add({ update_id, callback_query: { id: `q${update_id}`, from, data, message: { message_id: message, date: 0, chat } } }, [to]);
		},
		push: (message, to) => {
			const update_id = next++;
			const group = ["group", "supergroup"].includes((message.chat as { type?: string })?.type ?? "");
			const full = { message_id: update_id, date: 0, ...message };
			return add({ update_id, message: full }, to ? [to] : group ? [...bots.keys()].filter((t) => shown(bots.get(t)!, full)) : [token]);
		},
		privacy: (on, t = token) => {
			bots.get(t)!.privacy = on;
		},
		member: (chat, from, status, old, to = token) => {
			const update_id = next++;
			const user = { id: bots.get(to)!.id, is_bot: true, username: bots.get(to)!.username };
			const id = String((chat as { id?: unknown }).id);
			if (status === "administrator") bots.get(to)!.admin.add(id);
			else bots.get(to)!.admin.delete(id);
			return add({ update_id, my_chat_member: { chat, from, date: 0, old_chat_member: { status: old, user }, new_chat_member: { status, user } } }, [to]);
		},
		again: (update, to = token) => {
			add(update as Update, [to]);
		},
		addBot: (t, username, id) => {
			bots.set(t, { id, username, updates: [], privacy: true, admin: new Set() });
		},
		tooFast: (s) => (retryAfter = s),
		refuseFormatting: () => (refuse = true),
		refuseSend: (when) => {
			blocked = when;
		},
		serve: (fileId, bytes) => served.set(fileId, bytes),
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}
