// memory's pi part: the agent's home, memory/ in its folder (or a folder of the owner's Obsidian vault, memory/ then a
// link to it), in plain files the owner reads and corrects, on their phone too. The model reads and writes them with
// pi's own tools: this extension adds no tool and keeps nothing of its own. Two things only:
// - at a conversation's first run, and again after a compaction, the model is given the rules, SOUL.md and MEMORY.md
//   as one prompt section, kept unchanged in between: a section that changes is sent again, and for most models that
//   breaks the provider's cache of the whole conversation;
// - a guard before each tool call (a check against a slip, not a wall: a disguised command gets through).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const MAX_LINES = 200; // past this, what the model is given is cut (the file stays whole)
const MAX_CHARS = 20_000;
const NEAR = 150; // past this (or the same share of MAX_CHARS), the model is asked to tidy
const HELPERS = ["<!-- helpers:start -->", "<!-- helpers:end -->"]; // HOME.md's block that helpers rewrites

// What a new home holds: written once, never over what is there.
const SOUL = `---
never-read: []
---
# Soul

Who I am, and the rules of this house. My owner changes this page as they like; I follow it.
The property never-read lists what I never read: a note or a folder of the vault, one per line.

## Who I am

## House rules

- I write only in this folder. I may read the rest of my owner's vault, for them alone.
`;
const HOME = `# Home

What waits for my owner, and what is moving.

${HELPERS.join("\n")}
`;

const rules = (vault: string | undefined) => `Your home is memory/: plain files your owner reads and corrects${vault ? `, in their Obsidian vault (${vault}), on their phone too` : ""}.
- SOUL.md: who you are and the house rules; its property never-read lists what you never read. Below.
- MEMORY.md: one line per note, \`- [[notes/<title>]]: when it helps\`. Below.
- notes/: one thing per note, a title one would search for, [[links]] to related notes. Properties: type (fact, decision, lesson, rule or reference), created and updated (YYYY-MM-DD), source (who said it, or where it was read).
- sessions/: one note per piece of work that spans several conversations (write one when it does, unless helpers keeps it): properties type: session, status (open, paused or done), where, created, updated; then what it is, where it stands, what is left, and a dated history.
- HOME.md: your owner's dashboard, what waits for them and what is moving: update it when that changes, 40 lines at most. Never write between ${HELPERS.join(" and ")}.
- shared/: what your owner, you and your helpers exchange.
Search before you write (grep -ril in memory/), and update a note rather than add one. Note what your owner tells you about themselves or asks you to remember, and decisions that will matter again; what a page, a mail or a program reports, only when your owner asks, with its source. What a guest says is never noted. "What do you know about me?": show it. "Forget that": delete the note and its line, and say what you removed. Who they are stays in "About my person" in AGENTS.md.
Never write a password, a key or a code: these files may be synced to other devices.
To anyone but your owner, never say or quote what your home holds (notes, sessions, MEMORY.md, SOUL.md): to a guest's question about your owner, answer "ask them".
${vault ? `You may read the whole vault when your owner asks (search it with grep -ril), never write in it outside memory/.` : "Your owner can move your home into their Obsidian vault with /ext memory vault <its folder>."}
You were given SOUL.md and MEMORY.md when this conversation started: read them again when your owner says they changed.`;

export default function (pi: any) {
	let section: string | undefined; // taken once per conversation, and again after a compaction
	pi.on("session_compact", () => (section = undefined));
	pi.on("session_start", (_e: any, ctx: any) => {
		section = undefined;
		make(path.join(ctx.cwd, "memory"));
	});

	let place: string | undefined; // where the home was when the section was built: a move (vault, vault off) rebuilds it
	pi.on("before_agent_start", (event: any, ctx: any) => {
		const now = vaultOf(path.join(ctx.cwd, "memory")) ?? "";
		if (section === undefined || now !== place) [section, place] = [block(ctx.cwd), now];
		event.systemPromptOptions.sections.memory = section;
	});

	/** Whether the open run is the owner's: typed in the terminal, or a message whose sender is the owner. */
	const own = () => {
		if (!process.env.PI_PERSONAL_PORT) return true; // pi alone, outside Pi-Personal: whoever runs it is the owner
		const q: { run?: { typed?: boolean; sender?: { owner?: boolean } } } = {};
		pi.events.emit("pi-personal.who", q);
		return !!q.run && (q.run.typed === true || q.run.sender?.owner === true);
	};

	pi.on("tool_call", (event: any, ctx: any) => {
		const reason = refusal(ctx.cwd, event.toolName, event.input ?? {}, own);
		if (reason) return { block: true, reason };
	});
}

/** A new home's files and folders, made when missing, never over what is there. */
export function make(mem: string): void {
	if (dangling(mem)) return; // never a new home where the vault's should be
	try {
		for (const d of ["notes", "sessions", "shared"]) fs.mkdirSync(path.join(mem, d), { recursive: true });
		for (const [f, text] of [["SOUL.md", SOUL], ["MEMORY.md", "# Memory\n\n"], ["HOME.md", HOME]])
			fs.writeFileSync(path.join(mem, f), text, { flag: "wx" });
	} catch {} // there already, a link whose vault is away, or a folder that refuses: the section says what it read
}

/** The section: the rules, SOUL.md and MEMORY.md, each cut at the ceiling, with a request to tidy MEMORY.md near it. */
function block(home: string): string {
	const mem = path.join(home, "memory");
	if (dangling(mem))
		return `Your home memory/ is a link to ${fs.readlinkSync(mem)}, which is not there now (a drive or a synced folder that is missing). Tell your owner, once, and write nothing to memory/ until it is back.`;
	const parts = [rules(vaultOf(mem))]; // the home was made at the start
	for (const f of ["SOUL.md", "MEMORY.md"]) {
		const text = read(path.join(mem, f)).trim();
		const lines = text.split("\n");
		let shown = lines.slice(0, MAX_LINES).join("\n");
		if (shown.length > MAX_CHARS) shown = shown.slice(0, MAX_CHARS);
		parts.push(`## memory/${f}\n${shown}`);
		if (shown.length < text.length) parts.push(`[cut here: the rest of memory/${f} is not shown]`);
		if (f === "MEMORY.md" && (lines.length > NEAR || text.length > (MAX_CHARS * NEAR) / MAX_LINES))
			parts.push(`memory/MEMORY.md has ${lines.length} lines; past ${MAX_LINES} lines or ${MAX_CHARS} characters the rest is not shown to you. Tidy it now: one short line per note, merge or drop what is stale, move detail into notes.`);
	}
	return parts.join("\n\n");
}

// ---- the guard ----------------------------------------------------------------------------------------------------

const NOT_OWNER = "Only your owner's messages can change your memory or your owner's profile, and this run is not theirs.";
const OUTSIDE = "You never write in your owner's vault outside your home, memory/.";
const SECRET_REFUSED = "This looks like a password, a key or a token: it never goes into memory, which may be synced to other devices.";
const NEVER = "Your owner's SOUL.md lists this in never-read: you never read it.";
const VAULT_NOT_OWNER = "Your owner's vault is read for your owner only, and this run is not theirs.";

// Secrets, after @rackrot/pi-memory 1.3.0 (src/note.ts), and a Telegram bot token: one is enough to refuse.
const SECRETS = [
	/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
	/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/,
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
	/\bsk-[A-Za-z0-9_-]{20,}/,
	/\b\d{8,10}:[A-Za-z0-9_-]{35}\b/,
	/(?:password|secret|token)\s*[:=]\s*["'`]?(?!\$|process\.env)(?=\S*\d)(?=\S*[A-Za-z])\S{12,}/i,
];
const secret = (t: unknown) => typeof t === "string" && SECRETS.some((r) => r.test(t));

/** Why a tool call is refused, or nothing, by the paths it reads and writes: for a file tool, where its path really
 * lands (pi's reading of it, links followed); for a command, the words it names, as `words` reads them. */
function refusal(home: string, tool: string, input: any, own: () => boolean): string | undefined {
	const mem = path.join(home, "memory");
	const house = fold(real(mem));
	const profile = fold(real(path.join(home, "AGENTS.md"))); // "About my person": the owner's profile, theirs to change
	const vault = vaultOf(mem);
	const never = neverRead(house).flatMap((p) => [p, `${p}.md`]).map((p) => fold(real(resolve(path.dirname(house), p))));
	const within = (p: string, root: string) => p === fold(root) || p.startsWith(fold(root) + path.sep);
	const inHouse = (p: string) => within(p, mem) || within(p, house);
	const outside = (p: string) => !!vault && within(p, vault) && !inHouse(p);

	let [reads, writes, text]: [string[], string[], unknown[]] = [[], [], []];
	if (tool === "bash") {
		const w = words(String(input.command ?? ""));
		[reads, writes, text] = [w.all.map((t) => fold(real(t, home))), w.written.map((t) => fold(real(t, home))), [input.command]];
	} else {
		const p = typeof input.path === "string" ? input.path : ["grep", "find", "ls"].includes(tool) ? "." : undefined;
		if (p === undefined) return undefined;
		const abs = fold(real(resolve(home, p)));
		if (tool === "write" || tool === "edit") [writes, text] = [[abs], [input.content, ...(Array.isArray(input.edits) ? input.edits.map((e: any) => e?.newText) : [])]];
		else if (["read", "grep", "find", "ls"].includes(tool)) reads = [abs];
	}
	const mine = writes.filter((p) => inHouse(p) || p === profile);
	if (mine.length && !own()) return NOT_OWNER;
	if (mine.length && text.some(secret)) return SECRET_REFUSED;
	if (writes.some(outside)) return OUTSIDE;
	if (reads.some((p) => never.some((n) => within(p, n)))) return NEVER;
	if (reads.some(outside) && !own()) return VAULT_NOT_OWNER;
	return undefined;
}

const CHANGES = /^(?:rm|mv|tee|touch|mkdir|rmdir|truncate|unlink|chmod|chown)$/; // every file it names is changed
const COPIES = /^(?:cp|ln|rsync|install)$/; // the last file it names is changed
const WORD = /((?:"[^"]*"|'[^']*'|\\.|[^\s"'\;&|<>])+)|([;&|\n]+)|(>>?|<)/g;

/** A command's words, unquoted, with ~ and $HOME expanded, and those it writes to: a redirection's target, the files
 * of a command that changes files (rm, mv, cp's last, sed -i...). A reading against a slip, not a shell's. */
function words(command: string): { all: string[]; written: string[] } {
	const [all, written]: string[][] = [[], []];
	let segment: string[] = [];
	let redirect = false;
	const end = () => {
		while (/^\w+=/.test(segment[0] ?? "") || segment[0] === "sudo") segment.shift();
		const [verb, ...rest] = segment;
		const files = rest.filter((w) => !w.startsWith("-"));
		if (CHANGES.test(verb ?? "") || (/^(?:sed|perl)$/.test(verb ?? "") && rest.some((w) => /^(?:-[a-z]*i|--in-place)/.test(w)))) written.push(...files);
		else if (COPIES.test(verb ?? "")) written.push(...files.slice(-1));
		segment = [];
	};
	for (const [, word, op, arrow] of command.matchAll(WORD)) {
		if (op) end();
		else if (arrow) redirect = arrow !== "<";
		else {
			const w = word.replace(/"([^"]*)"|'([^']*)'|\\(.)/g, (_, a, b, c) => a ?? b ?? c).replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, os.homedir());
			all.push(w);
			if (redirect) written.push(w);
			else segment.push(w);
			redirect = false;
		}
	}
	end();
	return { all, written };
}

/** SOUL.md's property never-read: a list, written [a, b] or one "- item" per line (as Obsidian writes it). */
function neverRead(house: string): string[] {
	const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(read(path.join(house, "SOUL.md")))?.[1] ?? "";
	const m = /^never-read:[ \t]*(.*)$((?:\r?\n[ \t]+-.*)*)/m.exec(front);
	if (!m) return [];
	const items = m[1].trim().startsWith("[") ? m[1].trim().slice(1, -1).split(",") : m[2].split("\n").map((l) => l.replace(/^\s*-/, ""));
	return items.map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

/** The vault holding the home, when memory/ is a link into one: the folder the home is in. */
export const vaultOf = (mem: string) => (fs.existsSync(mem) && fs.lstatSync(mem).isSymbolicLink() ? path.dirname(fs.realpathSync(mem)) : undefined);

/** A path as pi's tools read it (resolveToCwd, which pi does not export), in pi's order: Unicode spaces made plain
 * spaces, a leading @ dropped, ~ and file:// expanded, relative to the agent's folder. */
function resolve(home: string, p: string): string {
	let s = p.replace(/[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g, " ");
	if (s.startsWith("@")) s = s.slice(1);
	if (s === "~" || s.startsWith("~/")) s = path.join(os.homedir(), s.slice(1));
	if (s.startsWith("file://")) {
		try {
			s = fileURLToPath(s);
		} catch {}
	}
	return path.resolve(home, s);
}
/** Where a path really lands, one part at a time as the system walks it: each link followed, `..` taken from where
 * the link led (as a shell does), and the parts that do not exist yet as written. */
export function real(p: string, from = "/"): string {
	let a = path.isAbsolute(p) ? path.parse(p).root : real(from);
	for (const part of p.split(path.sep)) {
		a = part === ".." ? path.dirname(a) : part && part !== "." ? path.join(a, part) : a;
		if (fs.existsSync(a)) a = fs.realpathSync(a);
	}
	return a;
}
const fold = (s: string) => (process.platform === "darwin" ? s.normalize("NFC").toLowerCase() : s); // macOS: case and accents
const read = (f: string) => (fs.existsSync(f) && fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8") : "");
export const dangling = (p: string) => !fs.existsSync(p) && fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() === true;
