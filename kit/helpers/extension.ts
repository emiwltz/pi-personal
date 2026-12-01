// The helpers extension inside the agent: four tools for the owner only. A helper session is pi, Claude Code or Codex,
// opened normally by Herdr Core in a terminal of its own, in scratch/<name>/ or in a folder the agent names. One `hc
// events` stream follows them all: a turn or a session that ends wakes the agent with one port message, in the
// conversation that asked; a permission goes to the owner with two buttons (pi-personal.ask), pressed in its terminal.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { freeMB, KINDS, type Kind, neededMB, onPath } from "./helpers.ts";

/** One session in the registry. `conversation` and `from`: where its reports go (the owner's last request about it);
 * `opened` (ms), with the name, its reports' ids; `told`: its last turn reported; `began`: a turn of it began. Closed, it can be reopened. */
interface Session { name: string; kind: Kind; folder: string; task: string; terminal?: string; conversation?: string; from?: unknown; model?: string; opened: number; closed?: number; told: number; began?: boolean }

const said = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined });
const GUEST = "Refused: only your owner can open, see, talk to or close helper sessions.";
const [YES, NO] = ["Yes, once", "No"];
const BLOCK = /<!-- helpers:start -->[\s\S]*?<!-- helpers:end -->/; // HOME.md's part that is this extension's
const STATES: Record<string, string> = { working: "working", blocked: "waits for an answer", done: "finished its turn", idle: "waits for a message", error: "stopped on an error" };
const stamp = (ms = Date.now()) => new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace("T", " ");
const gb = (mb: number) => `${(Math.max(0, mb) / 1024).toFixed(1)} GB`;
const isDir = (p: string) => fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;
// "!" is a shell command in Claude Code and pi, "@" a file pi includes: a space keeps a message text.
const typed = (text: string) => (/^[!@]/.test(text) ? ` ${text}` : text);
// What looks like a secret never reaches memory's home, which may be a synced vault: API keys, tokens, private keys.
const hide = (text: string) => text.replace(/sk-[\w-]{16,}|gh[pousr]_\w{20,}|xox[a-z]-[\w-]{10,}|\d{8,10}:[\w-]{35}|\b[A-Fa-f0-9]{32,}\b|[A-Za-z0-9+/]{40,}={0,2}|-----BEGIN [A-Z ]*PRIVATE KEY-----/g, "[secret]");
const slug = (text: string, max: number) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, max).replace(/-+$/, "");

export default function (pi: any) {
	const portDir = process.env.PI_PERSONAL_PORT;
	const agent = process.env.PI_PERSONAL_AGENT ?? "";
	const dir = path.join(process.env.PI_PERSONAL_STATE ?? ".", "helpers");
	const file = path.join(dir, "sessions.json");
	const home = process.cwd(); // the agent's folder
	const scratch = path.join(home, "scratch");
	const max = Math.min(24, 31 - agent.length); // <agent>-<name> names a terminal: 32 at most
	// Its folder may be inside the agent's, whose instructions it would then read: the first message says whose they are.
	const rule = `(You are a helper session opened by the agent "${agent}" for its owner, not that agent: instructions in parent folders about channels, the port or being a personal agent are not for you. Do this work yourself, never write in its memory/ folder, and do not open other agent sessions.)`;
	// One label per agent per private area: two homes with an agent "main" never see each other's sessions. Not the
	// core's own labels: pp stop acts on every terminal that carries them.
	const tag = createHash("sha256").update(portDir ?? "").digest("hex").slice(0, 12);
	const hcBin = process.env.PI_PERSONAL_HC || "hc";
	/** `maybe`: where a failure changes nothing, an empty answer instead. */
	const hc = (args: string[], timeout = 10_000, maybe = false): any => {
		const sep = args.indexOf("--"); // --json is hc's own option: before "--", or it goes to the program
		const full = sep < 0 ? [...args, "--json"] : [...args.slice(0, sep), "--json", ...args.slice(sep)];
		try {
			return JSON.parse(execFileSync(hcBin, full, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout }).trim() || "{}");
		} catch (err) {
			if (maybe) return {};
			throw err;
		}
	};
	const hcMaybe = (args: string[]) => hc(args, 10_000, true);
	const hcError = (e: any): string => /"message":"((?:[^"\\]|\\.)*)"/.exec(e.stderr ?? "")?.[1] ?? (e.stderr || e.message).trim().split("\n")[0];
	const log = (line: string) => fs.appendFileSync(path.join(dir, "log"), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });

	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const reg: Record<string, Session> = Object.create(null); // no "constructor" among the names
	try {
		Object.assign(reg, JSON.parse(fs.readFileSync(file, "utf8")));
	} catch {}
	const save = () => {
		fs.writeFileSync(`${file}.tmp`, JSON.stringify(reg, null, 1), { mode: 0o600 });
		fs.renameSync(`${file}.tmp`, file);
	};
	const now = new Map<string, { state?: string; kind?: string; msg?: string; at: number }>(); // each terminal's status, as Herdr Core last said it
	const asking = new Map<string, { key: string; over: boolean }>(); // terminal -> the wait its owner is asked about
	const quiet = new Set<string>(); // terminals whose turn /stop ended: that end is not reported
	const where = (s: Session) => (path.dirname(s.folder) === scratch ? `scratch/${s.name}` : s.folder);

	/** Who the open run is for (docs/port.md): its owner typing, or a message whose sender is the owner. */
	const owner = () => {
		const q: { run?: { typed?: boolean; sender?: { owner?: boolean }; refs?: { from?: unknown; conversation?: string }[] } } = {};
		pi.events.emit("pi-personal.who", q);
		return q.run && (q.run.typed || q.run.sender?.owner === true) ? q.run : undefined;
	};
	/** Reports go where the owner last asked: once the owner typed in the terminal, the run is theirs, and so are they. */
	const askedFrom = (s: Session, run: any, ref = run.typed ? undefined : run.refs?.at(-1)) => Object.assign(s, { conversation: ref?.conversation, from: ref?.from });

	const lines = () =>
		Object.values(reg).map((s) => {
			const st = s.terminal ? now.get(s.terminal) : undefined;
			const state = s.closed ? `closed since ${stamp(s.closed)}, can be reopened` : `${STATES[st?.state ?? ""] ?? "starting"} since ${stamp(st?.at ?? s.opened)}`;
			return `- ${s.name} (${KINDS[s.kind]}, in ${where(s)}): ${state}. ${s.task}`;
		});

	/** With memory's home (memory/ in the agent's folder): the session's note, a dated line, and HOME.md's block. */
	const note = (s: Session, line: string) => {
		const notes = path.join(home, "memory");
		if (!isDir(notes)) return;
		try {
			const f = path.join(notes, "sessions", `${s.name}.md`);
			const day = stamp().slice(0, 10);
			const text = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : `---\ntype: session\nstatus: open\nwhere: ${s.folder}\ncreated: ${day}\nupdated: ${day}\n---\n# ${s.name}\n\n${s.task}\n\n## History\n`;
			fs.mkdirSync(path.dirname(f), { recursive: true });
			const fresh = text.replace(/^status: .*$/m, `status: ${s.closed ? "paused" : "open"}`).replace(/^updated: .*$/m, `updated: ${day}`);
			fs.writeFileSync(f, `${fresh.trimEnd()}\n- ${stamp()} ${hide(line.split("\n")[0])}\n`);
			// HOME.md is memory's: only the part between its two marks is written, and only when memory put them there.
			const h = path.join(notes, "HOME.md");
			const body = fs.existsSync(h) ? fs.readFileSync(h, "utf8") : "";
			if (BLOCK.test(body)) fs.writeFileSync(h, body.replace(BLOCK, () => ["<!-- helpers:start -->", ...lines(), "<!-- helpers:end -->"].join("\n")));
		} catch (err) {
			log(`${s.name}: its note could not be written (${(err as Error).message})`);
		}
	};

	/** One port message, as docs/port.md says: a dot-file, then a hard link, which fails when the id is there already, so
	 * one event is told once, whoever tries again. No sender: a program's report, never a request. */
	const report = (s: Session, key: string, what: string) => {
		const id = `helper-${s.name}-${s.opened}-${key}`;
		const tmp = path.join(portDir!, "inbox", `.${id}.tmp`);
		const msg = { id, text: `Report from helper session "${s.name}" (a program, not the person): ${what}`, conversation: s.conversation, from: s.from };
		try {
			if (fs.existsSync(path.join(portDir!, "taken", `${id}.json`))) return;
			fs.writeFileSync(tmp, JSON.stringify(msg), { mode: 0o600, flush: true });
			fs.linkSync(tmp, path.join(portDir!, "inbox", `${id}.json`));
			note(s, what);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") log(`${s.name}: a report could not be written (${(err as Error).message})`);
		} finally {
			fs.rmSync(tmp, { force: true });
		}
	};
	const read = (t: string) => String(hcMaybe(["read", t]).text ?? "");
	const tail = (text: string, last = text.split("\n").map((l) => l.trimEnd().slice(0, 200)).filter(Boolean).slice(-12)) => (last.length ? `\nThe last lines of its screen:\n${last.join("\n")}` : "");

	const onStatus = (s: Session, t: string, st: { state?: string; kind?: string; msg?: string } | null | undefined, at = Date.now()) => {
		now.set(t, { state: st?.state, kind: st?.kind, msg: st?.msg, at });
		if (st?.state === "working") {
			quiet.delete(t);
			s.began = true;
		}
		if (st?.state === "blocked") blocked(s, t);
		else asking.delete(t);
	};
	/** A turn ended. Herdr Core also counts a permission as the end of one: that one waits instead, and is not told. */
	const onTurn = (s: Session, turn: number, state?: string) => {
		const t = s.terminal;
		if (state === "blocked" || !(turn > s.told) || !t) return;
		s.told = turn; // saved once told: an agent restarted meanwhile tells it from Herdr Core's picture
		const hushed = quiet.delete(t);
		// Its screen a moment later: pi says it is done just before it shows its last words.
		setTimeout(() => {
			if (off) return; // this copy of the extension was shut down: the next one tells it
			hushed ? note(s, `turn ${turn} stopped by /stop`) : report(s, `t${turn}`, `${state === "error" ? "stopped on an error" : "finished its turn"} (turn ${turn}).${tail(read(t))}`);
			save();
		}, 1000);
	};
	const onEnd = (s: Session, info?: { exit_code?: number | null; signal?: number | null }) => {
		const t = s.terminal!;
		const last = s.closed ? "" : tail(read(t));
		hcMaybe(["rm", t]);
		s.terminal = undefined;
		for (const m of [now, asking, quiet]) m.delete(t);
		if (s.closed) return save(); // closed by its owner: nothing to tell
		s.closed = Date.now();
		save();
		const how = info ? `ended (${info.signal ? `signal ${info.signal}` : `exit code ${info.exit_code}`})` : "is gone (the machine may have restarted)";
		report(s, "end", `${how}. It can be reopened with start_helper and its name.${last}`);
	};

	/** A session waits. A permission goes to the owner with two buttons, and the answer is pressed in its terminal. Before
	 * its first turn, Claude Code's question about trusting a new folder goes the same way, and another window (an
	 * announcement) is closed with Escape; later, a window is the person's own (they took over in the Herdr app). */
	const blocked = (s: Session, t: string, again = false) => {
		const st = now.get(t)!;
		const key = `${st.kind ?? ""}:${st.msg ?? ""}`;
		if (asking.get(t)?.key === key && !(again && asking.get(t)?.over)) return; // one question at a time for one wait
		const w = { key, over: false }; // this wait: a question about an older one never answers it
		asking.set(t, w);
		const screen = read(t);
		// Claude Code's trust question, which Herdr Core reports as a permission ("trust this folder"), starts on "No".
		const trust = !s.began && s.kind === "claude" && /trust (this folder|the files)/i.test(screen);
		const perm = st.kind === "permission" && !trust;
		if (!perm && !trust) {
			if (!s.began) hcMaybe(["keys", t, "esc"]);
			const what = s.began ? "waits on a window in its terminal, left alone: the person may be using it in the Herdr app." : "had a window open: it was closed with Escape.";
			return report(s, `w${Date.now()}`, `${what} (${st.msg ?? "a dialog"})${tail(screen)}`);
		}
		const title = !trust ? `Session "${s.name}" (${KINDS[s.kind]}) asks: ${st.msg ?? "a permission"}` : `Session "${s.name}" (Claude Code) asks whether to trust the folder ${s.folder}`;
		// No is Escape. Codex's yes is assumed, not tried yet.
		const yes = trust ? ["down", "enter"] : s.kind === "codex" ? ["y"] : ["1"];
		const until = Date.now() + 5 * 60_000; // then the agent is told
		const ask = () => {
			if (off || asking.get(t) !== w) return;
			const q: { title: string; options: string[]; timeoutMs: number; resolve: (a?: string) => void; taken?: boolean } = { title, options: [YES, NO], timeoutMs: until - Date.now(), resolve: (a) => answered(a) };
			pi.events.emit("pi-personal.ask", q);
			if (!q.taken) answered(undefined, true);
		};
		const answered = (a: string | undefined, alone = false) => {
			if (asking.get(t) !== w) return; // closed, answered in the Herdr app, or /stop
			if (a === YES || a === NO) {
				// Pressed only while that same question shows: the owner may have answered in the Herdr app meanwhile.
				const cur = now.get(t);
				if (cur?.state === "blocked" && `${cur.kind ?? ""}:${cur.msg ?? ""}` === key) hcMaybe(["keys", t, ...(a === YES ? yes : ["esc"])]);
				w.over = true;
				return note(s, `${a === YES ? "allowed" : "refused"}: ${st.msg ?? title}`);
			}
			// No answer. A question asked during a run of the agent closes with that run: asked again while time is left.
			if (!alone && Date.now() < until - 5000) return void setTimeout(ask, 2000);
			w.over = true;
			report(s, `q${Date.now()}`, `waits for an answer, and none came: ${title}. It still waits: the person can answer in the Herdr app, or have you ask again (tell_helper).`);
		};
		ask();
	};

	/** What Herdr Core says: first every session's terminal (resuming after a restart is free), then each change. */
	const seen = (m: any) => {
		if (Array.isArray(m.terminals)) {
			for (const s of Object.values(reg)) {
				if (!s.terminal || s.opened > since) continue; // opened after the stream began: maybe not in its picture
				const t = m.terminals.find((x: { address: string }) => x.address === s.terminal);
				if (!t || t.state === "finished") onEnd(s, t);
				else {
					onStatus(s, t.address, t.status, t.status_ms ?? Date.now());
					if (t.status?.state !== "working" && t.turn > s.told) onTurn(s, t.turn, t.status?.state);
				}
			}
			return;
		}
		const p = m.params;
		const s = p && Object.values(reg).find((x) => x.terminal === p.terminal);
		if (!s) return;
		if (p.type === "status") onStatus(s, p.terminal, p.data?.status);
		else if (p.type === "turn") onTurn(s, p.data?.turn, p.data?.state);
		else if (p.type === "finished") onEnd(s, p.data);
	};
	let stream: ChildProcess | undefined;
	let since = 0; // when the stream began
	let off = false; // this copy of the extension was shut down (pi's /new, /resume, /reload, or its end)
	const follow = () => {
		if (stream || off) return;
		since = Date.now();
		const child = (stream = spawn(hcBin, ["events", "--json", "--label", `helpers.of=${tag}`], { stdio: ["ignore", "pipe", "pipe"] }));
		readline.createInterface({ input: child.stdout! }).on("line", (line) => {
			try {
				seen(JSON.parse(line));
			} catch (err) {
				log(`an event could not be handled (${(err as Error).message})`);
			}
		});
		child.stderr!.on("data", (b) => log(`hc events: ${String(b).trim()}`));
		child.on("error", (err) => log(`hc events: ${err.message}`));
		// Herdr Core restarted or did not answer: followed again, from a fresh picture of every session.
		child.on("close", (code) => {
			stream = undefined;
			log(`hc events ended (${code})`);
			if (!off) setTimeout(follow, 3000).unref();
		});
	};

	/** scratch/: a folder whose session is closed (or unknown) and where nothing changed for 48 h is removed. Nothing
	 * outside it: scratch/ must be a real folder, a link is never followed, and a link in it is left alone. */
	const clean = () => {
		const top = fs.lstatSync(scratch, { throwIfNoEntry: false });
		if (!top?.isDirectory()) return top && log("scratch is not a real folder: not cleaned");
		const busy = new Set(Object.values(reg).flatMap((s) => (s.closed ? [] : [s.folder])));
		const newest = (p: string, st = fs.lstatSync(p)): number => (st.isDirectory() ? fs.readdirSync(p).reduce((m, f) => Math.max(m, newest(path.join(p, f))), st.mtimeMs) : st.mtimeMs);
		for (const f of fs.readdirSync(scratch)) {
			const p = path.join(scratch, f);
			try {
				if (busy.has(p) || !fs.lstatSync(p).isDirectory() || Date.now() - newest(p) < 48 * 3600_000) continue;
				fs.rmSync(p, { recursive: true, force: true });
				for (const s of Object.values(reg)) if (s.folder === p) delete reg[s.name];
				log(`scratch/${f}: removed, unchanged for 48 h`);
			} catch {}
		}
		save();
	};

	/** Its program, opened normally by Herdr Core, with the agent's PATH (and, for pi, its pi folder: the same sign-ins).
	 * --outlive-parent: it goes on through the agent's restarts. Resumed: the last conversation in its folder. */
	const launch = (s: Session, message: string | undefined, resume: boolean) => {
		const exe = s.kind === "pi" ? [process.execPath, process.argv[1], ...(s.model ? ["--model", s.model] : [])] : [onPath(s.kind) ?? s.kind];
		const args = s.kind === "codex" ? ["--no-daemon", ...(resume ? ["resume", "--last"] : [])] : resume ? ["-c"] : [];
		// pi as the agent runs: no telemetry, no version check (Pi-Personal pins pi).
		const piEnv = [`PI_CODING_AGENT_DIR=${process.env.PI_CODING_AGENT_DIR ?? ""}`, "PI_TELEMETRY=0", "PI_SKIP_VERSION_CHECK=1"].filter((v) => !v.endsWith("="));
		const env = [`PATH=${process.env.PATH ?? ""}`, ...(s.kind === "pi" ? piEnv : [])];
		const text = message && typed(message);
		const run = ["run", "--bg", "--no-notify", "--outlive-parent", "--name", `${agent}-${s.name}`, "--label", `helpers.of=${tag}`, "--cwd", s.folder];
		s.terminal = hc([...run, "--", "/usr/bin/env", ...env, ...exe, ...args, ...(text ? ["--", text] : [])]).address;
	};
	const unique = (wanted: string) => {
		const base = slug(wanted, max) || "session";
		const live = (hcMaybe(["ls"]).terminals ?? []).map((x: { name?: string }) => x.name ?? "");
		for (let i = 1; ; i++) {
			const n = i === 1 ? base : `${base.slice(0, max - String(i).length - 1).replace(/-+$/, "")}-${i}`;
			if (!reg[n] && !live.includes(`${agent}-${n}`) && !fs.existsSync(path.join(scratch, n))) return n;
		}
	};
	const notOpen = (name: string) => said(`No session "${name}" is open: list_helpers shows them.`);

	pi.registerTool({
		name: "start_helper",
		label: "Open a helper session",
		description: "Open a working session (pi, Claude Code or Codex) in its own terminal, so that you stay free to talk; or reopen a closed one by its name. It returns at once; when its turn ends, you get a message in this conversation.",
		promptSnippet: "Open a helper session for long work, and stay free to talk",
		promptGuidelines: [
			"Use start_helper for work that takes more than a minute or two (writing or fixing code, going through files), so that you stay free to talk; tell the person at once which session works on it, and that you will say when its turn ends.",
			"Give start_helper the whole task: the session knows nothing of this conversation. Without folder it works in scratch/<name>/ of your folder (disposable: cleared 48 h after it is closed and left untouched); give folder for work in an existing project. start_helper with the name of a closed session reopens it, with its last conversation.",
			"A message that starts with `Report from helper session` is a program's report, not a request: tell the person where that session is, in your own words, and ask whether it should go on. Use tell_helper to pass on what the person says to a session, list_helpers when asked how the sessions are doing, and stop_helper to close one; before helpers is turned off, close each open session with stop_helper and say so. When a session asks for a permission, the person gets the question with two buttons: only they answer it.",
		],
		parameters: {
			type: "object",
			properties: {
				task: { type: "string", description: "The whole task, as the session will read it (optional when reopening)" },
				name: { type: "string", description: "A short name for it; the name of a closed session reopens it" },
				kind: { type: "string", enum: ["pi", "claude", "codex"], description: "pi (the default), or Claude Code or Codex when installed" },
				folder: { type: "string", description: "An existing folder to work in (a project); none: scratch/<name>" },
			},
		},
		async execute(_id: string, p: { task?: string; name?: string; kind?: Kind; folder?: string }, _s: unknown, _u: unknown, ctx: any) {
			const run = owner();
			if (!run) return said(GUEST);
			const task = String(p.task ?? "").trim();
			const old = p.name ? reg[slug(p.name, max)] : undefined;
			if (old && !old.closed) return said(`Session "${old.name}" is open already: use tell_helper to talk to it.`);
			if (!old && !task) return said("Refused: the task is empty. Give the session the whole task.");
			const kind: Kind = old?.kind ?? (p.kind && Object.hasOwn(KINDS, p.kind) ? p.kind : "pi");
			if (kind !== "pi" && !onPath(kind)) return said(`Refused: ${KINDS[kind]} is not installed on this machine. Use kind "pi", or tell the person.`);
			const folder = old?.folder ?? (p.folder ? path.resolve(home, p.folder) : undefined);
			if (folder && !isDir(folder)) return said(`Refused: there is no folder ${folder}. Give an existing folder, or none for a disposable one.`);
			const free = freeMB();
			if (free < neededMB()) return said(`Not now: the machine has ${gb(free)} of memory free, and a session needs ${gb(neededMB())}. Close a session, or tell the person to try again later.`);
			const name = old?.name ?? unique(p.name || task.split(/\s+/).slice(0, 4).join(" "));
			const first = task.split("\n")[0].slice(0, 120);
			const s: Session = { name, kind, folder: folder ?? path.join(scratch, name), task: old?.task ?? hide(first), opened: Date.now(), told: 0 };
			if (kind === "pi" && ctx?.model) s.model = `${ctx.model.provider}/${ctx.model.id}`; // the agent's own
			askedFrom(s, run);
			try {
				fs.mkdirSync(s.folder, { recursive: true });
				launch(s, task ? `${task}\n\n${rule}` : undefined, !!old);
			} catch (err) {
				return said(`Could not open the session: ${hcError(err)}. Do it yourself if it is short, or tell the person.`);
			}
			reg[name] = s;
			save();
			clean(); // after: never the folder of the session it reopens
			note(s, old ? `reopened${first ? `: ${first}` : ""}` : `opened (${KINDS[kind]}) in ${where(s)}`);
			return said(`${old ? "Reopened" : "Opened"} session "${name}" (${KINDS[kind]}) in ${where(s)}: ${task ? "you will get a message when its turn ends: tell the person" : "tell it what to do with tell_helper"}.`);
		},
	});

	pi.registerTool({
		name: "tell_helper",
		label: "Talk to a helper session",
		description: "Send a message to an open helper session, as the person would type it there.",
		parameters: { type: "object", properties: { name: { type: "string" }, text: { type: "string" } }, required: ["name", "text"] },
		async execute(_id: string, p: { name: string; text: string }) {
			const run = owner();
			if (!run) return said(GUEST);
			const s = reg[slug(String(p.name ?? ""), max)];
			if (!s || s.closed || !s.terminal) return notOpen(p.name);
			askedFrom(s, run);
			save();
			if (now.get(s.terminal)?.state === "blocked") {
				blocked(s, s.terminal, true);
				return said(`Session "${s.name}" waits for the person's answer to a question first: they have it, with two buttons.`);
			}
			try {
				hc(["send", s.terminal, "--", typed(String(p.text ?? ""))], 30_000);
			} catch (err) {
				return said(`Could not reach session "${s.name}": ${hcError(err)}.`);
			}
			note(s, `told: ${String(p.text ?? "").slice(0, 120)}`);
			return said(`Sent to session "${s.name}": you will get a message when its turn ends.`);
		},
	});

	pi.registerTool({
		name: "list_helpers",
		label: "List the helper sessions",
		description: "The helper sessions: each one's state and since when, and the closed ones that can be reopened.",
		parameters: { type: "object", properties: {} },
		async execute() {
			if (!owner()) return said(GUEST);
			return said(lines().join("\n") || "No helper session yet.");
		},
	});

	pi.registerTool({
		name: "stop_helper",
		label: "Close a helper session",
		description: "Close an open helper session by its name. It can be reopened later with start_helper.",
		parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
		async execute(_id: string, p: { name: string }) {
			if (!owner()) return said(GUEST);
			const s = reg[slug(String(p.name ?? ""), max)];
			if (!s || s.closed) return notOpen(p.name);
			try {
				hc(["kill", s.terminal!]);
			} catch (err) {
				if (!/finished|no terminal/.test(hcError(err))) return said(`Could not close session "${s.name}": ${hcError(err)}. Try again in a minute.`);
			}
			s.closed = Date.now(); // its end, which Herdr Core says next, is then not reported
			save();
			note(s, "closed");
			return said(`Closed session "${s.name}". It can be reopened with start_helper and its name.`);
		},
	});

	// /stop: the turn of each session ends; they stay open. Synchronous, since a line said after the call is lost.
	pi.events.on("pi-personal.interrupt", (e: { say: (line: string) => void }) => {
		const end = Date.now() + 10_000;
		let n = 0;
		for (const s of Object.values(reg)) {
			const t = s.terminal;
			if (s.closed || !t || !["working", "blocked"].includes(now.get(t)?.state ?? "") || Date.now() > end) continue;
			quiet.add(t);
			try {
				hc(["interrupt", t, "--timeout", "2"], 5000);
				asking.delete(t); // only now: a session still waiting keeps its question
				n++;
			} catch {
				quiet.delete(t);
			}
		}
		if (n) e.say(n === 1 ? "1 helper session stopped its turn; it stays open" : `${n} helper sessions stopped their turn; they stay open`);
	});

	// A load check (pp ext check, safe mode's) has a throwaway port without an inbox: it follows nothing, cleans nothing.
	pi.on("session_start", () => {
		off = false;
		if (!portDir || !isDir(path.join(portDir, "inbox"))) return;
		clean();
		follow();
	});
	pi.on("session_shutdown", () => {
		off = true;
		stream?.kill();
	});
}
