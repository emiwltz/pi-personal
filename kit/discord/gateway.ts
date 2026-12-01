// The Discord channel's connection to Discord's Gateway: a WebSocket (Node's own) that says what happens, as it
// happens. This file only keeps the connection: the heartbeat, a resume after a drop, a fresh start when Discord
// forgets the session, and what each close code means. What the events mean is discord.ts's business.
//
// The session lives in memory only: after a restart of the program, a fresh one is made, and discord.ts fetches what
// was missed from each channel's history. That is the one way back after anything, so there is one thing to trust.

export interface GatewayOptions {
	url: () => Promise<string>; // where to connect for a fresh session (Discord's GET /gateway/bot)
	token: string;
	intents: number;
	log: (text: string) => void;
	beforeIdentify: () => void; // a fresh session is about to be asked for: counted (Discord allows 1,000 a day)
	dispatch: (type: string, data: any) => void; // each event, in the order Discord sent them
	fatal: (code: number, line: string) => void; // Discord refuses to go on: say it in one line and stop
}

/** Codes Discord closes with when no retry can help: the token (4004), or what the bot asked for (4010-4014). */
const FATAL: Record<number, [number, string]> = {
	4004: [3, "Discord refuses the bot token: make a new one (Bot, Reset Token) and store it again"],
	4010: [4, "Discord refused the connection (invalid shard)"],
	4011: [4, "Discord refused the connection (sharding required)"],
	4012: [4, "Discord refused the connection (invalid API version)"],
	4013: [4, "Discord refused the connection (invalid intents)"],
	4014: [4, "Discord refused the connection (disallowed intents)"],
};

const HELLO_MS = 20_000; // how long a new connection may stay silent

/** Connect, and stay connected: never returns. */
export function connect(o: GatewayOptions): void {
	let seq: number | null = null;
	let session: string | undefined;
	let resumeUrl: string | undefined;
	let delay = 1000; // the wait before the next try after a drop; doubles up to a minute
	let upSince = 0;

	const open = async (): Promise<void> => {
		const resuming = !!(session && resumeUrl && seq !== null);
		let base: string;
		try {
			base = resuming ? resumeUrl! : await o.url();
		} catch (err) {
			o.log(`could not reach Discord (${(err as Error).message}); trying again in ${delay / 1000} s`);
			setTimeout(open, delay);
			delay = Math.min(60_000, delay * 2);
			return;
		}
		const ws = new WebSocket(`${base.replace(/\/+$/, "")}/?v=10&encoding=json`);
		let beat: ReturnType<typeof setTimeout> | undefined;
		let acked = true;
		let finished = false;
		let nextWait: number | undefined; // set by an invalid session: Discord asks for 1 to 5 s
		const send = (op: number, d: unknown) => {
			try {
				ws.send(JSON.stringify({ op, d }));
			} catch {} // closing meanwhile: the close handler takes it from here
		};
		const heartbeat = () => send(1, seq);
		// Closed one way or another: a close frame, a dead link that never answers its close, an error. Once.
		const finish = (code: number, reason: string) => {
			if (finished) return;
			finished = true;
			clearTimeout(beat);
			clearTimeout(hello);
			if (FATAL[code]) {
				const [exit, line] = FATAL[code];
				o.fatal(exit, `${line}${reason ? ` (${reason})` : ""}`);
				return;
			}
			if (code === 4007 || code === 4009) {
				session = undefined; // Discord forgot the session: a fresh one
				seq = null;
			}
			if (upSince && Date.now() - upSince > 60_000) delay = 1000; // it had been up a while: a blip, not a pattern
			upSince = 0;
			const wait = nextWait ?? delay;
			if (nextWait === undefined) delay = Math.min(60_000, delay * 2);
			o.log(`the connection to Discord closed (${code}${reason ? ` ${reason}` : ""}); ${session ? "resuming" : "connecting again"} in ${(wait / 1000).toFixed(1)} s`);
			setTimeout(open, wait);
		};
		// We close with 4000, never 1000: Discord ends a session closed with 1000, and 4000 keeps it resumable. A link that
		// is dead may never answer the close: after 5 s it is given up all the same.
		const drop = (why: string) => {
			try {
				ws.close(4000, why);
			} catch {}
			setTimeout(() => finish(4000, why), 5000).unref();
		};
		// Discord says hello at once. A link that never does (stuck while connecting, or open and silent: seen once with
		// a real bot, right after a restart) would wait for ever, and nothing else ends it: given up after 20 s.
		const hello = setTimeout(() => drop("no hello from Discord"), HELLO_MS);
		ws.addEventListener("message", (ev) => {
			if (finished) return; // an old connection's last words: the next one is in charge
			let p: any;
			try {
				p = JSON.parse(String(ev.data));
			} catch {
				return;
			}
			if (typeof p.s === "number") seq = p.s;
			switch (p.op) {
				case 10: {
					clearTimeout(hello);
					const every = Number(p.d?.heartbeat_interval) || 41_250;
					const loop = (first: boolean) => {
						beat = setTimeout(
							() => {
								// A beat still unanswered when the next is due: the link is dead, though nothing said so.
								if (!acked) return drop("no heartbeat answer");
								acked = false;
								heartbeat();
								loop(false);
							},
							first ? every * Math.random() : every,
						);
					};
					loop(true);
					if (resuming) send(6, { token: o.token, session_id: session, seq });
					else {
						o.beforeIdentify();
						send(2, { token: o.token, intents: o.intents, properties: { os: process.platform, browser: "pi-personal", device: "pi-personal" } });
					}
					return;
				}
				case 11:
					acked = true;
					return;
				case 1:
					heartbeat();
					return;
				case 7:
					return drop("Discord asked to reconnect");
				case 9:
					// The session cannot be resumed (false) or can (true); either way after 1 to 5 s, as Discord asks.
					if (!p.d) {
						session = undefined;
						seq = null;
					}
					nextWait = 1000 + Math.random() * 4000;
					return drop("invalid session");
				case 0:
					if (p.t === "READY") {
						session = p.d?.session_id;
						resumeUrl = p.d?.resume_gateway_url;
					}
					if (p.t === "READY" || p.t === "RESUMED") upSince = Date.now();
					o.dispatch(p.t, p.d);
					return;
			}
		});
		ws.addEventListener("close", (ev) => finish(ev.code, ev.reason));
		ws.addEventListener("error", () => {}); // a close follows
	};
	open();
}

