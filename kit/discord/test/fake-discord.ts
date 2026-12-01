// A fake Discord for the Discord channel's tests: its HTTP API (the bot, private channels, messages sent, edited and
// read back from history, files both ways, "typing", button taps answered) and its Gateway (a WebSocket server written
// on node:http, no dependency): HELLO, heartbeats, IDENTIFY, READY, RESUME with the events missed meanwhile, and on
// request a drop, silence (no heartbeat answers), an invalid session, a reconnect, a 429, a 502, a refusal, a held
// answer.
import { createHash } from "node:crypto";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

export interface User {
	id: string;
	username: string;
	global_name?: string;
	bot?: boolean;
}
export interface Sent {
	channel: string;
	id: string;
	content: string;
	replyTo?: string;
	components?: any[];
	allowedMentions?: unknown;
	at: number;
}
export interface Upload {
	channel: string;
	name: string;
	bytes: Buffer;
	replyTo?: string;
	at: number;
}
export interface FakeDiscord {
	base: string; // the HTTP API, as the channel's endpoint file names it
	token: string;
	bot: User;
	sent: Sent[];
	uploads: Upload[];
	edits: { channel: string; message: string; content?: string; components?: any[]; at: number }[];
	typing: { channel: string; at: number }[];
	callbacks: { interaction: string; type: number; at: number }[];
	gateway: { identifies: number; resumes: number; connections: number; ops: number[]; identifiedAt: number[] }; // what the bot sent, and when it asked for each fresh session
	afters: string[]; // the `after` of each history read, in order
	limited: number[]; // when each 429 was given
	held: Sent[]; // messages sent while held: never answered
	user: (n: number, name?: string) => User;
	dmChannel: (u: User) => string;
	dm: (u: User, content: string, extra?: Record<string, unknown>) => any; // a private message to the bot
	post: (channel: string, u: User, content: string, extra?: Record<string, unknown>) => any; // in a server channel
	old: (channel: string, u: User, content: string, at: number) => any; // in history only, made at that time
	tap: (u: User, message: Sent, customId: string) => string; // a button tapped: the interaction's id
	drop: () => void; // the link cut, without a close frame
	silence: (on: boolean) => void; // heartbeats left unanswered
	noHelloOnce: () => void; // the next connection is accepted and told nothing: no hello
	invalidate: (resumable?: boolean) => void; // op 9: the session is gone (or, resumable, to be resumed)
	reconnect: () => void; // op 7: Discord asks the bot to connect again
	closeWith: (code: number, reason?: string) => void; // Discord closes the connection with this code
	tooFast: (seconds: number) => void; // the next message sent gets a 429
	refuse: (channel: string, status?: number) => void; // every send to that channel refused (403 by default; 0: accepted again)
	refuseUpload: () => void; // the next upload gets a 400
	serverErrorOnce: () => void; // the next message or upload sent gets a 502, as when Discord has a hiccup
	hold: () => void; // the next message sent is never answered
	ignoreAfterOnce: (...channels: string[]) => void; // the next history read of each returns all of it, ignoring `after`
	replayOlderOnce: (n?: number) => void; // the next RESUME also replays the last n events the bot already had
	snowflake: (ms?: number) => string;
	close: () => void;
}

const EPOCH = 1_420_070_400_000n;

export async function fakeDiscord(token = "FAKE.discord.token"): Promise<FakeDiscord> {
	let counter = 0;
	const snowflake = (ms = Date.now()) => String(((BigInt(Math.floor(ms)) - EPOCH) << 22n) | BigInt(counter++ & 0x3fffff));
	const bot: User = { id: snowflake(), username: "pi_test_bot", global_name: "Pi Test", bot: true };
	const sent: Sent[] = [];
	const uploads: Upload[] = [];
	const edits: FakeDiscord["edits"] = [];
	const typing: FakeDiscord["typing"] = [];
	const callbacks: FakeDiscord["callbacks"] = [];
	const gateway = { identifies: 0, resumes: 0, connections: 0, ops: [] as number[], identifiedAt: [] as number[] };
	const afters: string[] = [];
	const limited: number[] = [];
	const held: Sent[] = [];
	const history = new Map<string, any[]>();
	const dms = new Map<string, string>(); // user -> private channel
	const files = new Map<string, Buffer>(); // attachment path -> bytes
	const refusing = new Map<string, number>();
	let retryAfter = 0;
	let refuseUpload = false;
	let serverError = false;
	let holding = false;
	const ignoreAfter = new Set<string>();
	let replayOlder = 0;
	let silent = false;

	// ---- the Gateway ----
	interface Session {
		id: string;
		seq: number;
		events: { s: number; t: string; d: unknown }[];
	}
	let session: Session | undefined; // the bot's session, kept across drops until a fresh IDENTIFY or op 9
	let live: { socket: Duplex; session?: Session } | undefined;

	const frame = (op: number, payload: Buffer) => {
		const len = payload.length;
		const head = len < 126 ? Buffer.from([0x80 | op, len]) : len < 65536 ? Buffer.from([0x80 | op, 126, len >> 8, len & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => {
			const b = Buffer.alloc(8);
			b.writeBigUInt64BE(BigInt(len));
			return b;
		})()]);
		return Buffer.concat([head, payload]);
	};
	const sendWs = (socket: Duplex, value: unknown) => {
		if (!socket.destroyed) socket.write(frame(1, Buffer.from(JSON.stringify(value))));
	};
	const closeWs = (socket: Duplex, code: number, reason = "") => {
		const p = Buffer.alloc(2 + Buffer.byteLength(reason));
		p.writeUInt16BE(code);
		p.write(reason, 2);
		if (!socket.destroyed) socket.end(frame(8, p));
	};
	/** An event for the bot: kept in its session (replayed on RESUME), and sent at once if it is connected. */
	const dispatch = (t: string, d: unknown) => {
		if (!session) return; // no session: Discord has nobody to tell (the bot reads the history after it connects)
		const ev = { s: ++session.seq, t, d };
		session.events.push(ev);
		if (live?.session === session) sendWs(live.socket, { op: 0, ...ev });
	};
	const onMessage = (conn: { socket: Duplex; session?: Session }, p: any) => {
		gateway.ops.push(p.op);
		if (p.op === 1) {
			if (!silent) sendWs(conn.socket, { op: 11 });
		} else if (p.op === 2) {
			gateway.identifies++;
			gateway.identifiedAt.push(Date.now());
			if (p.d?.token !== token) return closeWs(conn.socket, 4004, "Authentication failed.");
			session = { id: `s${snowflake()}`, seq: 0, events: [] };
			conn.session = session;
			const s = ++session.seq;
			sendWs(conn.socket, { op: 0, s, t: "READY", d: { v: 10, user: bot, session_id: session.id, resume_gateway_url: `${wsBase}`, guilds: [] } });
		} else if (p.op === 6) {
			gateway.resumes++;
			if (!session || p.d?.session_id !== session.id || p.d?.token !== token) return sendWs(conn.socket, { op: 9, d: false });
			conn.session = session;
			const from = Number(p.d.seq) - replayOlder;
			replayOlder = 0;
			for (const ev of session.events.filter((e) => e.s > from)) sendWs(conn.socket, { op: 0, ...ev });
			sendWs(conn.socket, { op: 0, s: ++session.seq, t: "RESUMED", d: {} });
		}
	};
	let mute = false;
	const accept = (req: http.IncomingMessage, socket: Duplex) => {
		const key = String(req.headers["sec-websocket-key"] ?? "");
		const answer = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
		socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${answer}\r\n\r\n`);
		gateway.connections++;
		const conn: { socket: Duplex; session?: Session } = { socket };
		if (live) live.socket.destroy(); // one connection at a time, as a bot of one shard has
		live = conn;
		socket.on("error", () => {});
		socket.on("close", () => {
			if (live === conn) live = undefined;
		});
		let buf = Buffer.alloc(0);
		socket.on("data", (chunk: Buffer) => {
			buf = Buffer.concat([buf, chunk]);
			for (;;) {
				if (buf.length < 2) return;
				const op = buf[0] & 15;
				let len = buf[1] & 127;
				let at = 2;
				if (len === 126) {
					if (buf.length < 4) return;
					len = buf.readUInt16BE(2);
					at = 4;
				} else if (len === 127) {
					if (buf.length < 10) return;
					len = Number(buf.readBigUInt64BE(2));
					at = 10;
				}
				const masked = (buf[1] & 128) !== 0;
				const mask = masked ? buf.subarray(at, at + 4) : undefined;
				if (masked) at += 4;
				if (buf.length < at + len) return;
				const payload = Buffer.from(buf.subarray(at, at + len));
				if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
				buf = buf.subarray(at + len);
				if (op === 8) {
					closeWs(socket, payload.length >= 2 ? payload.readUInt16BE(0) : 1000);
					return;
				}
				if (op === 9) socket.write(frame(10, payload));
				if (op === 1)
					try {
						onMessage(conn, JSON.parse(payload.toString("utf8")));
					} catch {}
			}
		});
		if (mute) mute = false;
		else sendWs(socket, { op: 10, d: { heartbeat_interval: 1500 } });
	};

	// ---- messages ----
	const remember = (m: any) => {
		const list = history.get(m.channel_id) ?? [];
		list.push(m);
		history.set(m.channel_id, list);
	};
	const message = (channel: string, author: User, content: string, extra: Record<string, unknown> = {}, at = Date.now()) => ({
		id: snowflake(at),
		channel_id: channel,
		type: 0,
		author,
		content,
		mentions: [],
		attachments: [],
		timestamp: new Date(at).toISOString(),
		...extra,
	});
	const dmChannel = (u: User) => {
		if (!dms.has(u.id)) dms.set(u.id, snowflake());
		return dms.get(u.id)!;
	};

	// ---- the HTTP API ----
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", async () => {
			const body = Buffer.concat(chunks);
			const reply = (status: number, value?: unknown) => {
				res.writeHead(status, value === undefined ? {} : { "content-type": "application/json" });
				res.end(value === undefined ? undefined : JSON.stringify(value));
			};
			const url = new URL(req.url ?? "/", "http://x");
			const file = /^\/cdn\/(.+)$/.exec(url.pathname);
			if (file) {
				const bytes = files.get(file[1]);
				if (!bytes) return reply(404, { message: "Not Found" });
				res.writeHead(200);
				return res.end(bytes);
			}
			const route = url.pathname.replace(/^\/api\/v10/, "");
			const tap = /^\/interactions\/(\d+)\/([^/]+)\/callback$/.exec(route);
			if (tap && req.method === "POST") {
				callbacks.push({ interaction: tap[1], type: JSON.parse(body.toString("utf8") || "{}").type, at: Date.now() });
				return reply(204);
			}
			if (req.headers.authorization !== `Bot ${token}`) return reply(401, { message: "401: Unauthorized", code: 0 });
			let args: any = {};
			const type = String(req.headers["content-type"] ?? "");
			let upload: { name: string; bytes: Buffer } | undefined;
			if (type.startsWith("multipart/form-data")) {
				for (const [k, v] of await new Response(body, { headers: { "content-type": type } }).formData())
					if (k === "payload_json") args = JSON.parse(String(v));
					else if (typeof v !== "string") upload = { name: v.name, bytes: Buffer.from(await v.arrayBuffer()) };
			} else if (body.length) args = JSON.parse(body.toString("utf8"));
			if (req.method === "GET" && route === "/gateway/bot") return reply(200, { url: wsBase, shards: 1 });
			if (req.method === "GET" && route === "/users/@me") return reply(200, bot);
			if (req.method === "POST" && route === "/users/@me/channels") return reply(200, { id: dmChannel({ id: String(args.recipient_id), username: "" }), type: 1 });
			let m = /^\/channels\/(\d+)\/typing$/.exec(route);
			if (m && req.method === "POST") {
				typing.push({ channel: m[1], at: Date.now() });
				return reply(204);
			}
			m = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(route);
			if (m && req.method === "PATCH") {
				edits.push({ channel: m[1], message: m[2], content: args.content, components: args.components, at: Date.now() });
				return reply(200, { id: m[2], channel_id: m[1] });
			}
			m = /^\/channels\/(\d+)\/messages$/.exec(route);
			if (m && req.method === "GET") {
				const after = url.searchParams.get("after") ?? "0";
				const limit = Number(url.searchParams.get("limit") ?? 50);
				afters.push(after);
				const all = [...(history.get(m[1]) ?? [])].sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
				const page = ignoreAfter.has(m[1]) ? all : all.filter((x) => BigInt(x.id) > BigInt(after)).slice(0, limit);
				ignoreAfter.delete(m[1]);
				return reply(200, page.reverse()); // newest first, as Discord gives them
			}
			if (m && req.method === "POST") {
				const ch = m[1];
				if (holding) {
					holding = false;
					held.push({ channel: ch, id: "", content: String(args.content ?? ""), replyTo: args.message_reference?.message_id, at: Date.now() });
					return; // never answered
				}
				if (retryAfter) {
					const s = retryAfter;
					retryAfter = 0;
					limited.push(Date.now());
					return reply(429, { message: "You are being rate limited.", retry_after: s, global: false });
				}
				if (serverError) {
					serverError = false;
					return reply(502, { message: "Bad Gateway" });
				}
				if (refusing.has(ch)) return reply(refusing.get(ch)!, { message: "Missing Permissions", code: 50013 });
				const replyTo = args.message_reference?.message_id;
				if (upload) {
					if (refuseUpload) {
						refuseUpload = false;
						return reply(400, { message: "Cannot send an empty message", code: 50006 });
					}
					uploads.push({ channel: ch, name: upload.name, bytes: upload.bytes, replyTo, at: Date.now() });
				} else {
					if (typeof args.content !== "string" || !args.content) return reply(400, { message: "Cannot send an empty message", code: 50006 });
					if (args.content.length > 2000) return reply(400, { message: "Invalid Form Body: content must be 2000 or fewer in length.", code: 50035 });
				}
				const out = message(ch, bot, args.content ?? "", { components: args.components ?? [], ...(replyTo ? { message_reference: { message_id: replyTo } } : {}) });
				if (!upload) sent.push({ channel: ch, id: out.id, content: out.content, replyTo, components: args.components, allowedMentions: args.allowed_mentions, at: Date.now() });
				remember(out);
				dispatch("MESSAGE_CREATE", out);
				return reply(200, out);
			}
			return reply(404, { message: "404: Not Found", code: 0 });
		});
	});
	server.on("upgrade", (req, socket) => {
		if (new URL(req.url ?? "/", "http://x").pathname.startsWith("/gateway")) accept(req, socket);
		else socket.destroy();
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const origin = `127.0.0.1:${(server.address() as AddressInfo).port}`;
	const wsBase = `ws://${origin}/gateway`;
	const users = new Map<number, User>();

	return {
		base: `http://${origin}/api/v10`,
		token,
		bot,
		sent,
		uploads,
		edits,
		typing,
		callbacks,
		gateway,
		afters,
		limited,
		held,
		user: (n, name = `user${n}`) => {
			if (!users.has(n)) users.set(n, { id: snowflake(), username: name, global_name: name[0].toUpperCase() + name.slice(1) });
			return users.get(n)!;
		},
		dmChannel,
		dm: (u, content, extra = {}) => {
			const { files: attached, ...rest } = extra as { files?: { name: string; bytes: Buffer; size?: number }[] };
			const attachments = (attached ?? []).map((f) => {
				const id = snowflake();
				files.set(`${id}/${f.name}`, f.bytes);
				return { id, filename: f.name, size: f.size ?? f.bytes.length, url: `http://${origin}/cdn/${id}/${f.name}` };
			});
			const m = message(dmChannel(u), u, content, { attachments, ...rest });
			remember(m);
			dispatch("MESSAGE_CREATE", m);
			return m;
		},
		post: (channel, u, content, extra = {}) => {
			const m = message(channel, u, content, { guild_id: "900", member: { roles: [] }, ...extra });
			remember(m);
			dispatch("MESSAGE_CREATE", m);
			return m;
		},
		old: (channel, u, content, at) => {
			const m = message(channel, u, content, {}, at);
			remember(m);
			return m;
		},
		tap: (u, msg, customId) => {
			const id = snowflake();
			const dm = [...dms.values()].includes(msg.channel);
			dispatch("INTERACTION_CREATE", {
				id,
				token: `tok${id}`,
				type: 3,
				channel_id: msg.channel,
				...(dm ? { user: u } : { guild_id: "900", member: { user: u } }),
				data: { custom_id: customId, component_type: 2 },
				message: { id: msg.id, channel_id: msg.channel, content: msg.content, components: msg.components ?? [] },
			});
			return id;
		},
		drop: () => live?.socket.destroy(),
		silence: (on) => {
			silent = on;
		},
		noHelloOnce: () => {
			mute = true;
		},
		invalidate: (resumable = false) => {
			if (live) sendWs(live.socket, { op: 9, d: resumable });
			if (!resumable) session = undefined;
		},
		reconnect: () => {
			if (live) sendWs(live.socket, { op: 7, d: null });
		},
		closeWith: (code, reason = "") => {
			if (live) closeWs(live.socket, code, reason);
		},
		tooFast: (s) => {
			retryAfter = s;
		},
		refuse: (channel, status = 403) => {
			if (status) refusing.set(channel, status);
			else refusing.delete(channel);
		},
		refuseUpload: () => {
			refuseUpload = true;
		},
		serverErrorOnce: () => {
			serverError = true;
		},
		hold: () => {
			holding = true;
		},
		ignoreAfterOnce: (...channels) => {
			for (const c of channels) ignoreAfter.add(c);
		},
		replayOlderOnce: (n = 1) => {
			replayOlder = n;
		},
		snowflake,
		close: () => {
			live?.socket.destroy();
			server.closeAllConnections();
			server.close();
		},
	};
}
