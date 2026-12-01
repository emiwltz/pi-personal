// voice's program, and what its pi part shares with it. A voice note becomes text either online, with Groq, or on
// this machine, with an engine fetched at the person's request. Nothing is settled in a settings file: what is
// present decides (an engine that is ready, else Groq's key). Words:
//   check    what is set up, as lines for the phone (never fails, never acts)
//   here     read notes on this machine: fetch its engine (about 685 MB, in a process of its own), check, try it
//   online   use Groq from now on (its key is the secret groq-key), and free the engine of this machine
//   fetch, read <file>   its own: the fetch `here` starts, and one note read by the pi part (never from a phone)
// Run as a program by Node (`node voice.ts <word>`), and imported by extension.ts inside the agent.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

// ---- where things are ---------------------------------------------------------------------------------------

/** Its own state folder: `engine/` (the engine of this machine, `ready` written last), `pending/<id>` (a transcript
 * until the agent's conversation holds its message), `log` (raw reasons, never shown on a phone). */
export const STATE = () => path.join(process.env.PI_PERSONAL_STATE ?? ".", "voice");
const keyFile = () => path.join(process.env.PI_PERSONAL_SECRETS ?? "", "groq-key");
/** Groq's address; a test points it at a fake (as the core's own PI_PERSONAL_*_MS, set only by tests). */
const GROQ = () => process.env.PI_PERSONAL_VOICE_GROQ ?? "https://api.groq.com/openai/v1";
export const engineDir = () => path.join(STATE(), "engine");

export function groqKey(): string | undefined {
	try {
		return fs.readFileSync(keyFile(), "utf8").trim() || undefined;
	} catch {
		return undefined;
	}
}

/** Raw reasons for the owner at the machine, never for a phone (they may name a path). Kept under 100 KB. */
export function log(text: string): void {
	try {
		const file = path.join(STATE(), "log");
		fs.mkdirSync(STATE(), { recursive: true, mode: 0o700 });
		if ((fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 100_000) fs.writeFileSync(file, fs.readFileSync(file, "utf8").slice(-50_000), { mode: 0o600 });
		fs.appendFileSync(file, `${new Date().toISOString()} ${text.replace(/\s+/g, " ").slice(0, 2000)}\n`, { mode: 0o600 });
	} catch {} // a log that cannot be written changes nothing for the person
}

/** How voice notes become text now: on this machine once `/ext voice here` was sent (its engine there, being fetched,
 * or to be checked again: a note never goes online behind that choice), else Groq when its key is there. */
export function way(): "here" | "online" | undefined {
	if (fs.existsSync(engineDir())) return "here";
	if (groqKey()) return "online";
	return undefined;
}
/** The engine of this machine fetched, checked and tried: `ready` is written last. */
export const ready = () => fs.existsSync(path.join(engineDir(), "ready"));

// ---- what the person reads ----------------------------------------------------------------------------------

export const KEY_HOW = "make a key at console.groq.com/keys, then send /secret groq-key <key> in Telegram (or at the machine: pp secret set groq-key)";
const GROQ_WAY = "Online with Groq: about a second; each note is sent to Groq; about $0.04 per hour of speech";
/** The not-set-up lines: the two ways where the engine of this machine can run, else the online way alone. The size is
 * the one the fetch then says (`here`), computed the same way. */
function choice(): string[] {
	const e = canRunHere();
	if (!e) return ["Voice notes are not set up yet. They can be read online:", `${GROQ_WAY}. To use it, ${KEY_HOW}`];
	return [
		"Voice notes are not set up yet. Two ways, pick one:",
		`On this machine: nothing leaves it; a short note takes about 10 seconds, a 2-minute one about 40; ${mb(sizeOf(e))} fetched once. Send /ext voice here`,
		`${GROQ_WAY}. To use it, ${KEY_HOW}`,
	];
}
const ONLINE = "Voice notes become text online, with Groq: each note is sent to Groq";
const REFUSED = "Groq refused the key: make a new one at console.groq.com/keys and send /secret groq-key <key> in Telegram";

/** Why a voice note could not become text: `reason` and `fix` for its owner, `guest` instead of the fix for anyone
 * else (a fix names a command only the owner can send). `raw` goes to the log only. `said`: lines of their own. */
export class Trouble extends Error {
	reason: string;
	fix: string;
	guest: string;
	said?: { owner: string; guest: string };
	constructor(reason: string, fix: string, raw = "", guest = "Send it again later, or type it.", said?: { owner: string; guest: string }) {
		super(reason);
		this.reason = reason;
		this.fix = fix;
		this.guest = guest;
		this.said = said;
		if (raw) log(`${reason}: ${raw}`);
	}
	/** The one line its sender reads. */
	line(owner: boolean): string {
		if (this.said) return owner ? this.said.owner : this.said.guest;
		return `I could not turn this voice note into text: ${this.reason}. ${owner ? this.fix : this.guest}`;
	}
}
const NOT_YET = "I cannot read voice notes yet: type it, please.";
const FAILED = "The engine of this machine failed on a note: send /ext voice here to check it again";
/** Nothing set up yet, or the engine of this machine not ready: not a failure of a reading, so said as it is. */
export function notReady(): Trouble {
	const f = fetching();
	const owner = (said: string) => new Trouble("voice notes cannot be read yet", "", "", "", { owner: said, guest: NOT_YET });
	if (!fs.existsSync(engineDir())) return owner(canRunHere() ? "Voice notes are not set up yet: send /ext voice here, or /secret groq-key <key> in Telegram." : "Voice notes are not set up yet: send /secret groq-key <key> in Telegram.");
	if (f && !f.stopped) return owner(`The engine is still being fetched (${howFar(f)}): send it again then, or type it.`);
	if (f) return owner(f.stopped === NO_RUN ? `${stoppedLine(f.stopped)}, or type it.` : `Fetching the engine stopped: ${f.stopped}. Send /ext voice here to go on, or type it.`);
	return owner(`${FAILED}, or type it.`);
}
export const AGAIN = "Send it again in a minute, or type it.";
const TYPE_IT = "Type it, please.";

// ---- Groq ---------------------------------------------------------------------------------------------------

/** Groq's errors, as its documentation lists them (401 key, 413 too large, 429 limit with retry-after, 498 and 5xx
 * unavailable) and as its 401 was seen: `{"error":{"message":"Invalid API Key","type":"invalid_request_error","code":"invalid_api_key"}}`. */
function groqTrouble(status: number, body: string, retryAfter: string | null): Trouble {
	const raw = `HTTP ${status} ${body.slice(0, 500)}`;
	if (status === 401) return new Trouble("Groq refused the key", "Make a new one at console.groq.com/keys and send /secret groq-key <key> in Telegram, or type it.", raw, TYPE_IT);
	if (status === 413) return new Trouble("it is too large for Groq (25 MB at most)", "Send a shorter one, or type it.", raw, "Send a shorter one, or type it.");
	if (status === 429) {
		// Groq's free tier counts audio seconds per hour and per day: a long wait means the day's share is spent.
		if (Number(retryAfter) > 120) return new Trouble("Groq's limit for today is reached", "Type it, or send /ext voice here to read notes on this machine.", raw, TYPE_IT);
		return new Trouble("Groq is busy", AGAIN, raw, AGAIN);
	}
	if (status === 498 || status >= 500) return new Trouble("Groq is unavailable right now", AGAIN, raw, AGAIN);
	return new Trouble(`Groq refused it (error ${status})`, "Send it again, or type it.", raw);
}

const GROQ_MS = 60_000;

/** The words of a voice note, by Groq (POST audio/transcriptions, multipart: file voice.ogg as audio/ogg, model,
 * response_format json; the answer's `text`). Read in Groq's documentation, not seen with a real key. */
export async function online(file: string, signal: AbortSignal): Promise<string> {
	const key = groqKey();
	if (!key) throw new Trouble("Groq's key is gone", `Send it again with /secret groq-key <key> in Telegram, or type it.`, "", TYPE_IT);
	const form = new FormData();
	form.append("file", new Blob([fs.readFileSync(file)], { type: "audio/ogg" }), "voice.ogg");
	form.append("model", "whisper-large-v3-turbo");
	form.append("response_format", "json");
	const limit = AbortSignal.timeout(GROQ_MS);
	let r: Response;
	let body: string;
	try {
		r = await fetch(`${GROQ()}/audio/transcriptions`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.any([signal, limit]) });
		body = await r.text();
	} catch (err) {
		if (signal.aborted) throw err; // stopped on purpose: nothing to say
		if (limit.aborted) throw new Trouble("Groq did not answer within 60 seconds", "Send it again, or type it.", "timeout");
		throw new Trouble("Groq could not be reached", AGAIN, String((err as Error).cause ?? (err as Error).message), AGAIN);
	}
	if (!r.ok) throw groqTrouble(r.status, body, r.headers.get("retry-after"));
	try {
		const text = JSON.parse(body).text;
		if (typeof text === "string") return text.trim();
	} catch {}
	throw new Trouble("Groq's answer could not be read", "Send it again, or type it.", body.slice(0, 500));
}

/** Whether Groq takes the key: its list of models, 10 s. */
async function tryKey(key: string): Promise<"ok" | "refused" | "unreachable"> {
	try {
		const r = await fetch(`${GROQ()}/models`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000) });
		if (r.status === 401) return "refused";
		return r.ok ? "ok" : "unreachable";
	} catch {
		return "unreachable";
	}
}

// ---- the engine of this machine ----------------------------------------------------------------------------

/** One file to fetch: where from, its hash (Subresource Integrity form: `sha512-<base64>`), its size, and where it
 * goes in engine/ (a package is unpacked there). */
interface Source {
	url: string;
	pin: string;
	size: number;
	into: string;
	unpack?: boolean;
}
/** What the engine is and needs: its files, the memory of the machine (`total`), the memory free for one reading
 * (`free`: a reading peaks at 2.0 GB on a Pi 5), and the room to fetch it (`disk`). */
interface Engine {
	sources: Source[];
	total: number;
	free: number;
	disk: number;
}

// Pinned on 1/12/2026: the npm packages by their registry's `dist.integrity` (npm view), Parakeet's files by their
// sha256 at a fixed revision of the repository (Hugging Face's x-linked-etag, and each file's sha256 computed after
// download).
const sri256 = (hex: string) => `sha256-${Buffer.from(hex, "hex").toString("base64")}`;
const npm = (name: string, version: string, pin: string, size: number): Source => ({ url: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, pin, size, into: `node_modules/${name}`, unpack: true });
const PARAKEET = "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/ed5d745623472f97cfc2e6c2916ee248798fc5a8";
const model = (file: string, sha256: string, size: number): Source => ({ url: `${PARAKEET}/${file}`, pin: sri256(sha256), size, into: `model/${file}` });
const NATIVE: Record<string, [string, number]> = {
	"linux-arm64": ["sha512-F4cciAFw4rrV39CR6o1yNLG1e/Gcd4Je2wGxi4Q+jl1NJh7VSvE3n4NCz4bQzBlvZWgU8ThhV9ggD6xC5iJWFQ==", 14_150_358],
	"linux-x64": ["sha512-cORrflhfgu/vD22UAfU4DvwCjKC6cSmVGM2o2fXnM6O9meN8Mpu5enqb/afIi+Nwweo9eS6YmaQcvmT+L6ia2A==", 11_339_333],
	"darwin-arm64": ["sha512-PuPsSgMvzKYYBG+/CwEZbbtl4kmztravlpN8KmsQy2jWGJ3WjEJ1NkPzUNgEbrq/9s5xnyd20FFlWJXOIcAHoA==", 10_321_951],
	"darwin-x64": ["sha512-ZFSsikOf0xrnvEl8Xj5Z8IpG0hqWGFDy3HwLFagwV1apftVgh/SVXbwQ+pIf0xFRBrAr+SaR3asvoCEc6DxOSg==", 11_513_279],
};

/** The engine for this machine, or none for a machine it does not run on. A test gives its own (fake sources) in the
 * file PI_PERSONAL_VOICE_SOURCES names. A source without a hash is a mistake in this file, never accepted. */
export function engine(): Engine | undefined {
	const test = process.env.PI_PERSONAL_VOICE_SOURCES;
	const plat = `${process.platform}-${process.arch}`;
	const e: Engine | undefined = test
		? JSON.parse(fs.readFileSync(test, "utf8"))
		: NATIVE[plat] && {
				sources: [
					npm("sherpa-onnx-node", "2.0.3", "sha512-aReA35w32vyoFvX6W1D7nfcN2E7ITOSvs7IU8hjSIN2GaiqIJnjpGhTECC+TwL37DqCTWHqWAMVCQdyBgIC2CA==", 15_082),
					npm(`sherpa-onnx-${plat}`, "2.0.3", ...NATIVE[plat]),
					npm("opus-decoder", "0.7.12", "sha512-6zpHFDi/MhYvMwyYiuJPqJ2lcRkfm7wHblSvT3lUtx/kLvHkunoe/rhTn1dLKxqVGLeQj3gQi7CnR0N2p3RuOg==", 142_208),
					model("encoder.int8.onnx", "1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479", 652_282_294),
					model("decoder.int8.onnx", "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5", 11_845_274),
					model("joiner.int8.onnx", "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98", 6_355_277),
					model("tokens.txt", "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d", 93_939),
				],
				total: 3.5e9, // a machine sold as 4 GB reports 3.7 to 3.98e9
				free: 2.2e9,
				disk: 750e6,
			};
	for (const s of e?.sources ?? []) if (!/^sha(256|384|512)-[A-Za-z0-9+/]{40,}={0,2}$/.test(s.pin ?? "")) throw new Error(`no hash recorded for ${s.url}`);
	return e;
}
const sizeOf = (e: Engine) => e.sources.reduce((n, s) => n + s.size, 0);
/** The engine, where it can run: a recorded one, on a machine with the memory it needs. */
function canRunHere(): Engine | undefined {
	try {
		const e = engine();
		return e && os.totalmem() >= e.total ? e : undefined;
	} catch {
		return undefined; // its list is broken: `here` says so
	}
}

const fetchFile = () => path.join(STATE(), "fetch.json");
/** Where a fetch is: written by it as it goes (at least every 10 s), its `error` a fixed phrase when it stopped. One
 * not written for 60 s stopped without saying (the machine restarted, say). */
interface Progress {
	bytes: number;
	total: number;
	from: number; // bytes already there when it started, for the time left
	at: number; // when it started
	error?: string;
}
export function fetching(): (Progress & { stopped?: string }) | undefined {
	try {
		const p: Progress = JSON.parse(fs.readFileSync(fetchFile(), "utf8"));
		if (p.error) return { ...p, stopped: p.error };
		if (Date.now() - fs.statSync(fetchFile()).mtimeMs > 60_000) return { ...p, stopped: "it stopped before the end" };
		return p;
	} catch {
		return undefined;
	}
}
/** "310 of 685 MB, about 1 minute left" */
export function howFar(p: Progress): string {
	const rate = (p.bytes - p.from) / Math.max(1, (Date.now() - p.at) / 1000);
	const left = rate > 0 ? (p.total - p.bytes) / rate : Infinity;
	const time = !Number.isFinite(left) ? "" : left < 60 ? ", less than a minute left" : `, about ${Math.round(left / 60)} minute${Math.round(left / 60) > 1 ? "s" : ""} left`;
	return `${Math.round(p.bytes / 1e6)} of ${mb(p.total)}${time}`;
}
/** The trial reading failed: sending `here` again would only fail again, so the other way is named. */
const NO_RUN = "the engine does not run on this machine";
const stoppedLine = (why: string) =>
	why === NO_RUN
		? `Fetching the engine stopped: ${why}. Use the online way: ${KEY_HOW}, then send /ext voice online`
		: `Fetching the engine stopped: ${why}. Send /ext voice here to go on where it stopped`;

/** Rounded up: the floor sits under what a machine sold with that much memory reports. */
const gb = (bytes: number) => `${Math.ceil(bytes / 1e9)} GB`;

/** `here`: fetch the engine of this machine, in a process of its own (a phone command must answer within 20 s); what
 * was fetched and checked already is not fetched again. After a failed note the trial reading runs again; when it
 * fails with every file here, the engine is fetched whole once more (files gone or damaged); if it still does not
 * read, that is said, and a later `here` runs the trial reading alone. */
async function here(): Promise<string[]> {
	if (ready()) return ["Voice notes become text on this machine."];
	let e: Engine | undefined;
	try {
		e = engine();
	} catch (err) {
		log(`the engine's list: ${(err as Error).message}`);
		return [`This version of voice cannot fetch its engine (its list of files is broken): use the online way. To use Groq, ${KEY_HOW}`];
	}
	if (!e) return [`Voice notes cannot be read on this kind of machine yet: use the online way. To use Groq, ${KEY_HOW}`];
	const f = fetching();
	if (f && !f.stopped) return [`Fetching the engine: ${howFar(f)}.`];
	if (os.totalmem() < e.total) return [`This machine has too little memory to read voice notes (it needs a machine with ${gb(e.total)} of memory): use the online way. To use Groq, ${KEY_HOW}`];
	// Nothing made before these checks pass: the engine's folder is the choice of this machine (`way`).
	fs.mkdirSync(STATE(), { recursive: true, mode: 0o700 });
	const there = du(engineDir());
	const st = fs.statfsSync(STATE());
	const free = st.bavail * st.bsize;
	if (free < e.disk - there) return [`Not enough room on this machine: the engine needs ${mb(e.disk - there)} free, ${mb(free)} are free. Free some space, then send /ext voice here again`];
	fs.mkdirSync(engineDir(), { recursive: true, mode: 0o700 });
	const total = sizeOf(e);
	const done = doneList();
	const have = e.sources.filter((s) => done.includes(s.url)).reduce((n, s) => n + s.size, 0);
	fs.writeFileSync(fetchFile(), JSON.stringify({ bytes: have, total, from: have, at: Date.now() } satisfies Progress), { mode: 0o600 });
	// Its own process group, no pipes: a phone command is killed with its group, and Telegram waits for its pipes.
	const { PI_PERSONAL_REMOTE_ID: _, ...env } = process.env;
	// After a fetch that ended with an engine that does not run here: the trial reading alone, nothing fetched a third time.
	const child = spawn(process.execPath, [PROGRAM, "fetch", ...(f?.stopped === NO_RUN ? ["again"] : [])], { detached: true, stdio: "ignore", env });
	// A process that cannot be started (no more processes allowed, Node replaced on disk) is said as an event: waited
	// for, so that the person reads what happened, not "Fetching…".
	const failed = await new Promise<Error | undefined>((ok) => child.once("spawn", () => ok(undefined)).once("error", ok));
	child.unref();
	if (failed) {
		log(`fetch not started: ${failed.message}`);
		fs.writeFileSync(fetchFile(), JSON.stringify({ bytes: have, total, from: have, at: Date.now(), error: "it could not be started" } satisfies Progress), { mode: 0o600 });
		return ["The fetch could not be started just now: send /ext voice here again in a minute."];
	}
	if (have === total) return ["Checking the engine of this machine again: /ext voice says when it is ready."];
	return [`Fetching the engine for this machine: ${mb(total)}. Your voice notes are read here once it is done; /ext voice says how far it is.`];
}

/** `fetch`: every file, resumed where a fetch before stopped, each checked against its hash; then one trial reading;
 * only then `ready`. Removed meanwhile (`online`): it stops, saying nothing. */
async function fetchEngine(again = false): Promise<number> {
	const e = engine()!;
	const dir = engineDir();
	const total = sizeOf(e);
	let bytes = e.sources.filter((s) => doneList().includes(s.url)).reduce((n, s) => n + s.size, 0);
	const start: Progress = { bytes, total, from: bytes, at: Date.now() };
	let last = 0;
	const progress = (now: number, force = false) => {
		if (!force && Date.now() - last < 1000) return;
		last = Date.now();
		if (!fs.existsSync(dir)) throw new Removed();
		fs.writeFileSync(fetchFile(), JSON.stringify({ ...start, bytes: Math.min(now, total) }), { mode: 0o600 });
	};
	// Written at least every 10 s, also while a server is slow to answer or a file is checked: one not written for 60 s
	// is a fetch that stopped without saying (the machine restarted), and `here` takes it up again.
	let now = bytes;
	const beat = setInterval(() => {
		try {
			progress(now, true);
		} catch {} // removed meanwhile: the fetch itself stops at its next step
	}, 10_000);
	try {
		for (const s of e.sources) {
			if (doneList().includes(s.url)) continue;
			const part = path.join(dir, `${path.basename(s.into)}.part`);
			await download(s, part, (n) => progress((now = bytes + n)));
			if (s.unpack) {
				const into = path.join(dir, s.into);
				fs.rmSync(into, { recursive: true, force: true });
				fs.mkdirSync(into, { recursive: true });
				const t = spawnSync("tar", ["-xzf", part, "-C", into, "--strip-components=1"], { encoding: "utf8" });
				if (t.status !== 0) throw new Trouble("a fetched file could not be unpacked", "", `tar: ${t.stderr || t.error}`);
				fs.rmSync(part);
			} else {
				fs.mkdirSync(path.dirname(path.join(dir, s.into)), { recursive: true });
				fs.renameSync(part, path.join(dir, s.into));
			}
			if (!fs.existsSync(dir)) throw new Removed();
			fs.writeFileSync(doneFile(), JSON.stringify([...doneList(), s.url]));
			bytes += s.size;
			progress((now = bytes), true);
		}
		// One reading of a second of silence, the decoder loaded first (a note with no sound in it): an engine that
		// cannot read here, or has lost a part, is never said to be ready.
		let r: string;
		takeMeFirst();
		try {
			await decode([Buffer.alloc(19)]);
			r = await recognize(new Float32Array(48_000), e);
		} catch (err) {
			// Every file was here already and it does not read: some may be gone or damaged since (a disk cleaned up, a
			// backup restored in part; seen in a real trial). Fetched whole once more: only then does it "not run here".
			if (!again && start.from === total) {
				log(`trial reading failed with every file marked fetched: fetching the engine again (${(err as Error).message})`);
				clearInterval(beat);
				fs.rmSync(doneFile(), { force: true });
				// The old copies go first: beside them, the new ones would need the room twice.
				for (const s of e.sources) fs.rmSync(path.join(dir, s.into), { recursive: true, force: true });
				return fetchEngine(true);
			}
			throw new Trouble(NO_RUN, "", `trial reading: ${(err as Error).stack ?? err}`);
		}
		if (r === "memory") throw new Trouble("not enough free memory on this machine to try it", "", "trial reading refused: free memory");
		if (!fs.existsSync(dir)) throw new Removed();
		fs.writeFileSync(path.join(dir, "ready"), JSON.stringify({ free: e.free, at: new Date().toISOString() }));
		fs.rmSync(fetchFile(), { force: true });
		return 0;
	} catch (err) {
		if (err instanceof Removed || !fs.existsSync(dir)) return 0; // `online` removed it meanwhile
		const why = err instanceof Trouble ? err.reason : (err as NodeJS.ErrnoException).code === "ENOSPC" ? ROOM : "something went wrong on this machine";
		if (!(err instanceof Trouble)) log(`fetch: ${(err as Error).stack ?? err}`);
		fs.writeFileSync(fetchFile(), JSON.stringify({ ...start, bytes, error: why }), { mode: 0o600 });
		return 1;
	} finally {
		clearInterval(beat);
	}
}
class Removed extends Error {}
const ROOM = "this machine ran out of room";

/** One fetch at a time: `/ext voice here` may be sent twice, even at once (kit/README.md). The lock holds the fetch's
 * pid; it is outside engine/, so that `online` finds the fetch to stop. */
const lockFile = () => path.join(STATE(), "fetch.lock");
/** The fetch running now: the lock's pid, if that process is this program's fetch (a pid is reused after a restart). */
function fetcher(): number | undefined {
	let pid = 0;
	try {
		pid = Number(fs.readFileSync(lockFile(), "utf8"));
	} catch {}
	if (!(pid > 0)) return undefined;
	const args = spawnSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "";
	return args.includes(PROGRAM) && / fetch( again)?$/.test(args.trim()) ? pid : undefined;
}
/** Take the lock, written whole at once (a link), or say that another fetch holds it; one left by a fetch that is gone
 * is taken over. */
function takeLock(): boolean {
	const tmp = `${lockFile()}.${process.pid}`;
	fs.writeFileSync(tmp, String(process.pid), { mode: 0o600 });
	try {
		for (let i = 0; ; i++) {
			try {
				fs.linkSync(tmp, lockFile());
				return true;
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
				if (i || fetcher()) return false;
				fs.rmSync(lockFile(), { force: true }); // its fetch is gone
			}
		}
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}
function dropLock(): void {
	try {
		if (fs.readFileSync(lockFile(), "utf8") === String(process.pid)) fs.rmSync(lockFile());
	} catch {}
}

/** The sources fetched and checked already, by url. */
const doneFile = () => path.join(engineDir(), "done.json");
const doneList = (): string[] => (fs.existsSync(doneFile()) ? JSON.parse(fs.readFileSync(doneFile(), "utf8")) : []);

/** One file into `part`, resumed from what is there (a range request), checked against its hash at the end; a wrong
 * one is removed, so that the next fetch takes it again whole. Waits 60 s at most for each piece of the answer. */
async function download(s: Source, part: string, onBytes: (n: number) => void): Promise<void> {
	let have = fs.statSync(part, { throwIfNoEntry: false })?.size ?? 0;
	const stall = new AbortController();
	let timer = setTimeout(() => stall.abort(), 60_000);
	try {
		let r: Response;
		try {
			r = await fetch(s.url, { headers: have ? { range: `bytes=${have}-` } : {}, signal: stall.signal, redirect: "follow" });
		} catch (err) {
			throw new Trouble("the connection was lost", "", `${s.url}: ${(err as Error).cause ?? (err as Error).message}`);
		}
		if (r.status === 416 && have) r = new Response(""); // complete already
		else if (r.status === 200) have = 0; // no resume offered: from the start
		else if (r.status !== 206) throw new Trouble("a server would not give a file", "", `${s.url}: HTTP ${r.status}`);
		// A pipeline: a write that fails (a full disk) stops it with its reason, instead of ending the process unheard.
		const body = r.body ?? new Response("").body!;
		try {
			await pipeline(
				body,
				async function* (chunks: AsyncIterable<Uint8Array>) {
					for await (const chunk of chunks) {
						clearTimeout(timer);
						timer = setTimeout(() => stall.abort(), 60_000);
						yield chunk;
						have += chunk.length;
						onBytes(have);
					}
				},
				fs.createWriteStream(part, { flags: have ? "a" : "w", mode: 0o600 }),
			);
		} catch (err) {
			if (err instanceof Removed) throw err;
			if ((err as NodeJS.ErrnoException).code === "ENOSPC") throw new Trouble(ROOM, "", `${s.url}: ${(err as Error).message}`);
			throw new Trouble("the connection was lost", "", `${s.url}: ${(err as Error).cause ?? (err as Error).message}`);
		}
	} finally {
		clearTimeout(timer);
	}
	const [algo] = s.pin.split("-");
	const hash = crypto.createHash(algo);
	for await (const chunk of fs.createReadStream(part)) hash.update(chunk);
	if (`${algo}-${hash.digest("base64")}` !== s.pin) {
		fs.rmSync(part, { force: true });
		throw new Trouble("a fetched file was not the expected one", "", `${s.url}: wrong hash`);
	}
}

// ---- reading a voice note on this machine ---------------------------------------------------------------------

/** This program, which the pi part runs to read a note on this machine. */
export const PROGRAM = fileURLToPath(import.meta.url);
const RATE = 48_000; // Opus decodes at 48 kHz; Parakeet takes it as it is
export const LONGEST_S = 600; // 10 minutes: about 3.5 minutes of reading and 2 GB held that long

/** A voice note's length in seconds, from its last Ogg page's granule position (48 kHz samples), less the pre-skip:
 * nothing is decoded. */
export function seconds(file: string): number {
	const fd = fs.openSync(file, "r");
	try {
		const size = fs.fstatSync(fd).size;
		const head = Buffer.alloc(Math.min(64, size));
		fs.readSync(fd, head, 0, head.length, 0);
		const preSkip = head.readUInt16LE(27 + head[26] + 10);
		const tail = Buffer.alloc(Math.min(65_536, size));
		fs.readSync(fd, tail, 0, tail.length, size - tail.length);
		const at = tail.lastIndexOf("OggS");
		if (at < 0 || at + 14 > tail.length) return 0;
		return Math.max(0, Number(tail.readBigInt64LE(at + 6)) - preSkip) / RATE;
	} finally {
		fs.closeSync(fd);
	}
}

/** Ogg pages to packets (RFC 3533): each page's lacing table cuts its body; a segment under 255 bytes ends a packet. */
function packets(buf: Buffer): Buffer[] {
	const out: Buffer[] = [];
	let cur: Buffer[] = [];
	for (let i = 0; i + 27 <= buf.length; ) {
		if (buf.toString("latin1", i, i + 4) !== "OggS") throw new Error("not an Ogg file");
		const n = buf[i + 26];
		let at = i + 27 + n;
		for (const l of buf.subarray(i + 27, i + 27 + n)) {
			cur.push(buf.subarray(at, at + l));
			at += l;
			if (l < 255) {
				out.push(Buffer.concat(cur));
				cur = [];
			}
		}
		i = at;
	}
	return out;
}

/** A voice note's Opus packets, its header first; a file that is not one throws, here and not in the decoder: there,
 * it would read as a broken engine. */
function opus(file: string): Buffer[] {
	const all = packets(fs.readFileSync(file));
	// RFC 7845: the header is 19 bytes at least; its pre-skip is read at 10.
	if (!all[0] || all[0].length < 19 || all[0].toString("latin1", 0, 8) !== "OpusHead") throw new Error("not Opus");
	return all;
}

/** A voice note as samples at 48 kHz, mono, with the fetched Opus decoder (WebAssembly, in one file). */
class BadNote extends Error {}

async function decode(all: Buffer[]): Promise<Float32Array> {
	const code = fs.readFileSync(path.join(engineDir(), "node_modules", "opus-decoder", "dist", "opus-decoder.min.js"), "utf8");
	const mod = { exports: {} as any };
	// Its CommonJS part asks for a Worker class, used only by a decoder in a worker, which is not used here.
	new Function("exports", "module", "require", code)(mod.exports, mod, () => class {});
	const dec = new mod.exports.OpusDecoder({ channels: 1 });
	await dec.ready;
	// From here on what fails is the note's own bytes (the decoder loaded): a packet longer than the decoder's 3,840
	// bytes makes it throw, for one. Told as a damaged note, never as a broken engine. The length checked before is the
	// one the file states: a note that holds far more (many tiny packets) is stopped here, before it fills the memory.
	const most = (LONGEST_S + 1) * RATE;
	const chunks: Float32Array[] = [];
	let n = 0;
	try {
		for (const p of all.slice(2)) {
			const c = dec.decodeFrame(new Uint8Array(p)).channelData[0];
			if ((n += c.length) > most) throw new BadNote("longer than it says");
			chunks.push(c);
		}
	} catch (err) {
		throw err instanceof BadNote ? err : new BadNote((err as Error).message);
	}
	const samples = new Float32Array(n);
	let at = 0;
	for (const c of chunks) samples.set(c, at), (at += c.length);
	return samples.subarray(all[0].readUInt16LE(10)); // the pre-skip
}

/** Asks the kernel's out-of-memory guard to take this process first (Linux; no privilege needed): a squeeze then
 * ends a reading, not pi or another agent. Both readings ask it: a note's, and the fetch's trial. */
function takeMeFirst(): void {
	try {
		fs.writeFileSync("/proc/self/oom_score_adj", "1000");
	} catch {}
}

/** The words in these samples, by Parakeet through sherpa-onnx, in pieces of at most 30 s each cut at the quietest
 * 0.2 s between 20 and 30 s (memory grows with a piece's length: 2 minutes at once was killed on a Pi 5). Refused
 * ("memory") when the machine has too little memory free right now. */
async function recognize(pcm: Float32Array, e: { free: number }): Promise<string | "memory"> {
	if (freeBytes() < e.free) return "memory";
	const m = (f: string) => path.join(engineDir(), "model", f);
	const sherpa = createRequire(path.join(engineDir(), "node_modules", "x.js"))("sherpa-onnx-node");
	const rec = new sherpa.OfflineRecognizer({
		featConfig: { sampleRate: 16000, featureDim: 80 },
		modelConfig: { transducer: { encoder: m("encoder.int8.onnx"), decoder: m("decoder.int8.onnx"), joiner: m("joiner.int8.onnx") }, tokens: m("tokens.txt"), numThreads: Math.min(4, os.availableParallelism()), provider: "cpu", modelType: "nemo_transducer", debug: 0 },
		decodingMethod: "greedy_search",
	});
	const MAX = 30 * RATE;
	const MIN = 20 * RATE;
	const F = RATE / 5;
	const texts: string[] = [];
	for (let at = 0; at < pcm.length; ) {
		let end = pcm.length;
		if (pcm.length - at > MAX) {
			let low = Infinity;
			end = at + MAX;
			for (let f = at + MIN; f + F <= at + MAX; f += F / 2) {
				let energy = 0;
				for (let i = f; i < f + F; i++) energy += pcm[i] * pcm[i];
				if (energy < low) (low = energy), (end = f + F / 2);
			}
		}
		const s = rec.createStream();
		s.acceptWaveform({ samples: pcm.slice(at, end), sampleRate: RATE });
		rec.decode(s);
		texts.push(rec.getResult(s).text.trim());
		at = end;
		await new Promise((ok) => setImmediate(ok)); // let a closed input (pi gone) be seen between pieces
	}
	return texts.filter(Boolean).join(" ");
}

/** The memory a reading could use now. On Linux Node's freemem is MemAvailable. On macOS it counts free pages only
 * (libuv before 1.52), which macOS keeps low on purpose: vm_stat's free, inactive and purgeable pages are what the
 * system gives back when asked. (The same as helpers' own: each extension stands alone.) */
function freeBytes(): number {
	if (process.platform === "darwin") {
		try {
			return vmStatBytes(execFileSync("vm_stat", { encoding: "utf8", timeout: 3000 }));
		} catch {}
	}
	return os.freemem();
}
/** vm_stat's output: "Mach Virtual Memory Statistics: (page size of 16384 bytes)" then "Pages free:  12345." lines. */
export function vmStatBytes(text: string): number {
	const page = Number(/page size of (\d+) bytes/.exec(text)?.[1] ?? 4096);
	const pages = (label: string) => Number(new RegExp(`^Pages ${label}:\\s+(\\d+)\\.`, "m").exec(text)?.[1] ?? 0);
	return (pages("free") + pages("inactive") + pages("purgeable")) * page;
}

/** `read <file>`, run by the pi part for each note: one line of JSON, `{"text"}`, `{"error":"memory"}`, or
 * `{"error":"note"}` for a file that is not a readable voice note (a fault of the note, not of the engine). It guards
 * itself: the first one taken when memory runs out, and gone when its input closes (pi died). Its time limit is the pi
 * part's, which kills it whatever it is doing: a timer of its own could not fire while the engine reads a piece. */
async function readNote(file: string): Promise<number> {
	// Then gone at once: its open input would keep it waiting otherwise.
	const said = (r: object) => (process.stdout.write(`${JSON.stringify(r)}\n`, () => process.exit(0)), new Promise<number>(() => {}));
	takeMeFirst();
	process.stdin.on("end", () => process.exit(3));
	process.stdin.on("error", () => process.exit(3));
	process.stdin.resume();
	let all: Buffer[];
	try {
		all = opus(file);
	} catch (err) {
		log(`a voice note that cannot be read: ${(err as Error).message}`);
		return said({ error: "note" });
	}
	const ready = JSON.parse(fs.readFileSync(path.join(engineDir(), "ready"), "utf8"));
	let pcm: Float32Array;
	try {
		pcm = await decode(all);
	} catch (err) {
		if (!(err instanceof BadNote)) throw err; // the decoder itself: the engine's fault
		log(`a voice note that cannot be decoded: ${err.message}`);
		return said({ error: "note" });
	}
	const r = await recognize(pcm, ready);
	return said(r === "memory" ? { error: "memory" } : { text: r });
}

// ---- the program --------------------------------------------------------------------------------------------

/** What is set up, as `note` lines: `pp ext on` says them, and `/ext voice` shows them. Never a FAIL: voice is on at
 * once, and the way is chosen just after. */
async function check(): Promise<string[]> {
	if (way() === "here") {
		if (ready()) return ["Voice notes become text on this machine"];
		const f = fetching();
		return [f ? (f.stopped ? stoppedLine(f.stopped) : `Fetching the engine: ${howFar(f)}.`) : FAILED];
	}
	const key = groqKey();
	if (!key) return choice();
	const k = await tryKey(key);
	if (k === "refused") return [REFUSED];
	if (k === "unreachable") return [`${ONLINE}; Groq could not be reached just now, so the key was not tried`];
	return [ONLINE];
}

/** `online`: Groq from now on; the engine of this machine, if any, is removed (711 MB), and a fetch of it stopped
 * first: left running, it would go on into the folder a `here` sent just after makes again. */
async function goOnline(): Promise<string[]> {
	if (!groqKey()) return [`To use Groq, ${KEY_HOW}. Nothing was changed.`];
	const pid = fetcher();
	if (pid) {
		process.kill(pid, "SIGKILL");
		for (const end = Date.now() + 2000; Date.now() < end && fetcher(); ) await new Promise((ok) => setTimeout(ok, 50));
	}
	fs.rmSync(lockFile(), { force: true });
	const size = du(engineDir());
	fs.rmSync(engineDir(), { recursive: true, force: true });
	fs.rmSync(fetchFile(), { force: true });
	return [size ? `Voice notes now go to Groq. The engine for this machine was removed: ${mb(size)} freed (/ext voice here fetches it again).` : "Voice notes now go to Groq."];
}

const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
/** The size of a folder's files, 0 when it is not there. */
function du(dir: string): number {
	let n = 0;
	if (!fs.existsSync(dir)) return 0;
	for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true }) as fs.Dirent[]) if (e.isFile()) n += fs.statSync(path.join(e.parentPath, e.name)).size;
	return n;
}

async function main(words: string[]): Promise<number> {
	const [word, arg] = words;
	// Words for its own use: a channel never runs them (a phone command carries its request's id).
	if ((word === "fetch" || word === "read") && process.env.PI_PERSONAL_REMOTE_ID) {
		console.log("That word is for voice itself: send /ext voice here, or /ext voice online");
		return 2;
	}
	const say = (lines: string[]) => lines.forEach((l) => console.log(l));
	if (word === "check") say((await check()).map((l) => `note  ${l}`));
	else if (word === "here") say(await here());
	else if (word === "online") say(await goOnline());
	else if (word === "fetch") return takeLock() ? fetchEngine(arg === "again").finally(dropLock) : 0; // one already runs: it goes on
	else if (word === "read" && arg) return readNote(arg);
	else {
		console.log("Words: /ext voice (how it is), /ext voice here (read notes on this machine), /ext voice online (use Groq)");
		return 2;
	}
	return 0;
}

// Run as a program; imported by the pi part, it does nothing (and no top-level await: pi loads it as CommonJS).
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)))
	main(process.argv.slice(2)).then((code) => (process.exitCode = code));
