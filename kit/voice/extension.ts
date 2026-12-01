// voice's pi part: a voice note sent to the agent reaches the model as the words that were said, in the same run (pi
// awaits before_agent_start before the run's first model request: no extra request), and the sender sees, as one
// quoted line, what was understood. When it cannot be read, the sender is told why in plain words, and the model is
// told not to guess. A voice note is Opus in Ogg, the format of Telegram's, Discord's and WhatsApp's voice notes: other
// audio files pass as files, as before.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { AGAIN, LONGEST_S, log, notReady, online, PROGRAM, ready, seconds, STATE, Trouble, way } from "./voice.ts";

const QUOTE_MAX = 200; // the quoted line is cut there; the model gets every word
const PENDING_DAYS_MS = 24 * 3600_000;

/** Opus in Ogg: "OggS", then its first packet "OpusHead" (RFC 7845), within the first 36 bytes. */
export function isVoiceNote(file: string): boolean {
	let fd: number | undefined;
	try {
		fd = fs.openSync(file, "r");
		const b = Buffer.alloc(64);
		const n = fs.readSync(fd, b, 0, 64, 0);
		if (n < 36 || b.toString("latin1", 0, 4) !== "OggS") return false;
		const at = 27 + b[26];
		return b.toString("latin1", at, at + 8) === "OpusHead";
	} catch {
		return false;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

interface Details {
	id: string;
	from?: unknown;
	conversation?: string;
	attachments?: string[];
	sender?: { owner?: boolean };
}

export default function (pi: any) {
	const PORT = process.env.PI_PERSONAL_PORT ?? "";
	const pending = () => path.join(STATE(), "pending");
	let stop: AbortController | undefined;

	// An interrupt during a reading stops it; the channel already tells the sender the run was stopped.
	pi.events.on("pi-personal.interrupt", () => stop?.abort());

	pi.on("before_agent_start", async (event: any) => {
		const m = event.message;
		if (event.messageType !== "custom" || m?.customType !== "pi-personal.message") return;
		const d = m.details as Details;
		tidy();
		const notes = (d.attachments ?? []).filter(isVoiceNote);
		if (!notes.length) return;
		const owner = d.sender?.owner === true || !d.sender; // a program's message: whoever runs it is at the machine
		const saved = path.join(pending(), d.id); // ids are file names already (docs/port.md)
		let text: string;
		const ac = (stop = new AbortController());
		try {
			if (fs.existsSync(saved)) text = fs.readFileSync(saved, "utf8"); // read before a restart: never twice
			else {
				text = (await read(notes, ac.signal, d)).join(" ").trim();
				fs.mkdirSync(pending(), { recursive: true, mode: 0o700 });
				fs.writeFileSync(saved, text, { mode: 0o600 });
			}
		} catch (err) {
			if (ac.signal.aborted) return; // stopped: the run ends, nothing to say
			const t = err instanceof Trouble ? err : new Trouble("something went wrong while reading it", "Send it again, or type it.", String((err as Error)?.stack ?? err));
			await say(d, `🎙 ${t.line(owner)}`);
			return told(d, `(The sender sent a voice note, which could not be turned into text: ${t.reason}. They were told so. Do not guess what it says: answer in one short sentence.)`);
		} finally {
			if (stop === ac) stop = undefined;
		}
		if (ac.signal.aborted) return;
		if (!text) {
			await say(d, "🎙 (I heard no words in this voice note.)");
			return told(d, "(The sender sent a voice note in which no words were heard. They were told so. Answer in one short sentence.)");
		}
		const cut = [...text].length > QUOTE_MAX ? `${[...text].slice(0, QUOTE_MAX - 1).join("").trimEnd()}…` : text;
		await say(d, `🎙 "${cut}"`);
		// In quotes, after a line of ours: a guest's words never pass for what the bridge or the owner writes.
		// Who spoke is not said: a forwarded note is someone else's, as the message above says.
		return told(d, `(This was a voice note. The sender already sees its start quoted: answer it, do not repeat it. Its words, said by whoever the message above says wrote it:) "${text}"`);
	});

	/** What the model reads with the run's message. */
	const told = (d: Details, content: string) => ({ message: { customType: "voice.transcript", content, display: true, details: { id: d.id } } });

	/** The words of each voice note, with what is set up. */
	async function read(files: string[], signal: AbortSignal, d: Details): Promise<string[]> {
		const w = way();
		if (!w || (w === "here" && !ready())) throw notReady();
		const out: string[] = [];
		for (const f of files) out.push(await (w === "here" ? local(f, signal, d) : online(f, signal)));
		return out;
	}

	/** One note read on this machine, by a process of its own (`voice.ts read`): its memory is given back after each
	 * note, and a crash of the engine cannot take pi down. Its input stays open: it ends with pi. */
	async function local(file: string, signal: AbortSignal, d: Details): Promise<string> {
		let secs: number;
		try {
			secs = seconds(file);
		} catch (err) {
			throw new Trouble("its file is damaged", "Send it again, or type it.", `length: ${(err as Error).message}`, "Send it again, or type it.");
		}
		if (secs > LONGEST_S) {
			const said = `This voice note is ${Math.round(secs / 60)} minutes long; on this machine I read notes up to ${LONGEST_S / 60} minutes. Send a shorter one, or type it.`;
			throw new Trouble("it is longer than 10 minutes", "", "", "", { owner: said, guest: said });
		}
		// Measured on a Pi 5 with the real engine (notes of 4, 30 and 120 s: 9, 14 and 36 s): about 8 s to load, then a
		// quarter of the note's length. No "typing…" shows meanwhile.
		const expect = Math.round(8 + 0.24 * secs);
		if (expect > 10) await say(d, `🎙 Listening… (about ${expect} s)`, "listening");
		const { PI_PERSONAL_REMOTE_ID: _, ...env } = process.env;
		const child = spawn(process.execPath, [PROGRAM, "read", file], { stdio: ["pipe", "pipe", "pipe"], env });
		// A process that cannot be started (no more processes or open files allowed, Node replaced on disk) is said as an
		// event, heard first: unheard, it would end pi. With no more open files it also has no pipes. It is not the
		// engine's fault: `ready` stays.
		let failed: Error | undefined;
		child.on("error", (e) => (failed = e));
		let out = "";
		let err = "";
		child.stdout?.on("data", (b) => (out += b));
		child.stderr?.on("data", (b) => (err += b));
		const kill = () => child.kill("SIGKILL");
		signal.addEventListener("abort", kill);
		// The reading's only time limit: a kill ends the reader even inside the engine's native work.
		let late = false;
		const timer = setTimeout(() => ((late = true), kill()), (60 + secs) * 1000);
		const [code, killedBy] = await new Promise<[number | null, string | null]>((done) => child.on("close", (c, s) => done([c, s])));
		clearTimeout(timer);
		signal.removeEventListener("abort", kill);
		child.stdin?.destroy();
		if (signal.aborted) throw new Error("stopped");
		if (failed) throw new Trouble("the engine of this machine could not be started just now", AGAIN, `reader not started: ${failed.message}`, AGAIN);
		let r: { text?: string; error?: string } = {};
		try {
			r = JSON.parse(out.trim().split("\n").pop() || "{}");
		} catch {}
		if (typeof r.text === "string") return r.text;
		// The note itself cannot be read (a damaged file): the engine is fine, and stays ready.
		if (r.error === "note") throw new Trouble("its file is damaged", "Send it again, or type it.", "", "Send it again, or type it.");
		// Killed by the system and not by us: the kernel's out-of-memory guard takes the reader first (it asks to be).
		if (r.error === "memory" || (killedBy === "SIGKILL" && !late)) throw new Trouble("this machine has not enough free memory right now", "Send it again later, or switch: /ext voice online.", r.error ? "" : "reader killed by the system", "Send it again later, or type it.");
		if (late) throw new Trouble("reading it took too long", "Send it again, or type it.", `reader stopped after ${secs} s of audio`);
		// The engine failed: it is tried again (a trial reading; fetched once more if that fails) at the next /ext voice here. Its
		// folder stays: notes wait for it, and never go online behind the person's choice.
		fs.rmSync(path.join(STATE(), "engine", "ready"), { force: true });
		throw new Trouble("the engine of this machine failed", "Send /ext voice here to check it again, or type it.", `exit ${code}: ${err.slice(-1500)}`);
	}

	/**
	 * One line to the sender, told without waking (docs/port.md): said at once, kept nowhere. Its id is the message's,
	 * with ".voice": after a restart the same line is dropped as a duplicate, so it is said once. Waits (3 s at most)
	 * until the bridge has said it or dropped it, so that it comes before the answer.
	 */
	async function say(d: Details, text: string, kind = "voice"): Promise<void> {
		if (!d.conversation || !PORT) return; // nobody to say it to
		const id = `${d.id.length > 116 ? crypto.createHash("sha256").update(d.id).digest("hex").slice(0, 32) : d.id}.${kind}`;
		const events = path.join(PORT, "events.jsonl");
		let offset = fs.statSync(events, { throwIfNoEntry: false })?.size ?? 0;
		try {
			const inbox = path.join(PORT, "inbox");
			const tmp = path.join(inbox, `.${id}.${process.pid}.tmp`);
			fs.writeFileSync(tmp, JSON.stringify({ id, text, wake: false, note: "", conversation: d.conversation, ...(d.from ? { from: d.from } : {}) }), { mode: 0o600 });
			try {
				fs.linkSync(tmp, path.join(inbox, `${id}.json`));
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err; // there already: written
			} finally {
				fs.rmSync(tmp, { force: true });
			}
		} catch (err) {
			return log(`the line for ${d.id} could not be written: ${(err as Error).message}`);
		}
		for (const end = Date.now() + 3000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
			const fd = fs.openSync(events, "r");
			try {
				const size = fs.fstatSync(fd).size;
				if (size <= offset) continue;
				const buf = Buffer.alloc(size - offset);
				fs.readSync(fd, buf, 0, buf.length, offset);
				const text = buf.toString("utf8");
				const last = text.lastIndexOf("\n");
				if (last < 0) continue;
				offset += Buffer.byteLength(text.slice(0, last + 1));
				for (const line of text.slice(0, last).split("\n")) {
					try {
						const e = JSON.parse(line);
						if (e.id === id || (e.type === "message" && e.refs?.some((r: { id: string }) => r.id === id))) return;
					} catch {}
				}
			} finally {
				fs.closeSync(fd);
			}
		}
	}

	/** Transcripts kept for a restart, removed once the conversation holds their message (its file moved to taken/,
	 * which the bridge does only then), or after a day. */
	function tidy(): void {
		try {
			for (const f of fs.readdirSync(pending())) {
				const file = path.join(pending(), f);
				if (fs.existsSync(path.join(PORT, "taken", `${f}.json`)) || Date.now() - fs.statSync(file).mtimeMs > PENDING_DAYS_MS) fs.rmSync(file, { force: true });
			}
		} catch {} // none yet
	}
}

