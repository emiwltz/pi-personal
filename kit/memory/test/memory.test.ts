// memory, end to end: a real pi in an isolated Herdr Core, the core's fake model behind a recorder that keeps every
// request whole, so that each test asserts on what the model received or on the files. Turned on from the phone, the
// home made, and the next conversation given the rules, SOUL.md and MEMORY.md; the ceiling; the vault and its link;
// the guard's five refusals; a broken link said; after a compaction; vault off; turned off.
// The tests follow one another on one agent: each starts where the one before left it.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import * as port from "../../../core/port.ts";
import { CLI, type Env, run, setup, sleep } from "../../../test/helpers.ts";

const OWNER: port.Sender = { owner: true, name: "Sam", id: "Telegram user 1" };
const GUEST: port.Sender = { name: "Bob", id: "Telegram user 2" };
const TRY = /^ {2}try it: tell your agent something about you, send \/new, then ask what it knows about you$/m;

let t: Env;
let rec: http.Server;
const bodies: any[] = []; // every request pi sent to the model, whole
const folder = () => path.join(t.dir, "agents", "main");
const mem = () => path.join(folder(), "memory");
const index = () => path.join(mem(), "MEMORY.md");
const agentsMd = () => path.join(folder(), "AGENTS.md");
const vault = () => path.join(t.dir, "My Vault"); // a space, as in many vaults' names
const P = () => t.portOf("main");

const textOf = (m: any): string => (typeof m.content === "string" ? m.content : (m.content ?? []).map((p: any) => p.text ?? "").join(""));
const prompt = (b: any) => textOf((b.messages as any[]).find((m) => m.role === "system" || m.role === "developer"));
const sectionOf = (s: string) => /<memory>[\s\S]*?<\/memory>/.exec(s)?.[0] ?? "";
const tools = (b: any) => (b.tools ?? []).map((x: any) => x.function?.name);

let n = 0;
/** A port message from `sender` (null: a program's), and what the agent said back; body: the run's last request. */
async function say(text: string, sender: port.Sender | null = OWNER) {
	const id = `m-${++n}`;
	const from = port.end(P());
	port.submit(P(), { id, text, conversation: "telegram:1", ...(sender ? { sender } : {}) });
	const done = await t.waitEvent("main", from, (e) => e.type === "settled" && (e.refs as port.Ref[])?.some((r) => r.id === id), 60_000);
	assert.equal(done.error, undefined, `the run for ${text} ended with an error`);
	const said = port.events(P(), from).events.filter((e) => e.type === "message" && (e.refs as port.Ref[])?.some((r) => r.id === id)).map((e) => String(e.text));
	return { said: said.join("\n"), body: bodies.at(-1) };
}
/** Words a channel runs for its owner (`pp remote main -- <words>`), as from the phone. */
async function phone(...words: string[]) {
	try {
		const r = await run(process.execPath, [CLI, "remote", "main", "--", ...words], { env: { ...t.env, PI_PERSONAL_CHANNEL: "fake", PI_PERSONAL_REMOTE_ID: `r-${++n}` }, timeout: 150_000 });
		return { code: 0, out: r.stdout + r.stderr };
	} catch (err) {
		const e = err as { code?: number; stdout?: string; stderr?: string };
		return { code: typeof e.code === "number" ? e.code : 1, out: (e.stdout ?? "") + (e.stderr ?? "") };
	}
}
const pp = async (...a: string[]) => {
	const r = await t.cli(...a);
	assert.equal(r.code, 0, `pp ${a.join(" ")}: ${r.stdout}${r.stderr}`);
};
/** The section of a new conversation's first run. */
const fresh = async () => {
	await pp("new", "main");
	return sectionOf(prompt((await say("hello")).body));
};

let baseline: { prompt: string; tools: string[]; agents: string };

before(async () => {
	t = await setup("mem2");
	// The recorder, in front of the fake model: the core's fake keeps only the user texts, and memory is in the system.
	rec = http.createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			if (body) bodies.push(JSON.parse(body));
			const out = http.request({ host: "127.0.0.1", port: t.model.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
				res.writeHead(r.statusCode ?? 500, r.headers);
				r.pipe(res);
			});
			out.end(body);
		});
	});
	await new Promise<void>((r) => rec.listen(0, "127.0.0.1", r));
	const models = path.join(t.home, "pi", "models.json");
	const m = JSON.parse(fs.readFileSync(models, "utf8"));
	m.providers.fake.baseUrl = `http://127.0.0.1:${(rec.address() as AddressInfo).port}/v1`;
	fs.writeFileSync(models, JSON.stringify(m));
	await pp("init", "main", folder(), "--model", "fake/echo-1");
	fs.appendFileSync(agentsMd(), "- Call them Sam. They like short answers.\n"); // what the first meeting wrote
	await pp("start", "main");
	fs.mkdirSync(path.join(vault(), ".obsidian"), { recursive: true });
	fs.mkdirSync(path.join(vault(), "Private"));
	fs.writeFileSync(path.join(vault(), "Ideas.md"), "# Ideas\nA garden on the roof.\n");
	fs.writeFileSync(path.join(vault(), "Private", "diary.md"), "# Diary\nNot for the agent.\n");
});
after(async () => {
	rec?.closeAllConnections();
	rec?.close();
	await t?.close();
});

test("turned on from the phone: two lines, the home made, no tool added; the next conversation is given the rules, SOUL.md and MEMORY.md", async (c) => {
	const r0 = await say("hello before memory");
	baseline = { prompt: prompt(r0.body), tools: tools(r0.body), agents: fs.readFileSync(agentsMd(), "utf8") };
	const on = await phone("ext", "on", "memory");
	assert.equal(on.code, 0, on.out);
	assert.match(on.out, /^memory is on: Your agent remembers you, in notes you can read, in your Obsidian vault if you like$/m);
	assert.match(on.out, /^ {2}its home is memory\/ in its folder: notes: 0, sessions: 0\. To keep it in your Obsidian vault: \/ext memory vault <the vault's folder>$/m);
	assert.match(on.out, TRY);
	assert.ok(!on.out.includes(t.dir), "no path of the test's home");
	for (const f of ["SOUL.md", "MEMORY.md", "HOME.md", "notes", "sessions", "shared"]) assert.ok(fs.existsSync(path.join(mem(), f)), f);
	assert.match(fs.readFileSync(path.join(mem(), "HOME.md"), "utf8"), /<!-- helpers:start -->\n<!-- helpers:end -->/);
	assert.equal(fs.readFileSync(agentsMd(), "utf8"), baseline.agents, "the person's file, byte for byte");

	const r = await say(`calls: [["write", {"path": "memory/notes/Coffee.md", "content": "---\\ntype: fact\\n---\\nBlack, no sugar.\\n"}], ["write", {"path": "memory/MEMORY.md", "content": "# Memory\\n\\n- [[notes/Coffee]]: how they take it\\n"}]]`);
	assert.deepEqual(tools(r.body), baseline.tools, "memory adds no tool");
	const s = await fresh();
	c.diagnostic(`the section, with one note: ${s.length} characters (about ${Math.ceil(s.length / 4)} tokens, as pi estimates them), once per conversation`);
	assert.match(s, /^Your home is memory\/: plain files your owner reads and corrects\.$/m);
	assert.match(s, /## memory\/SOUL\.md\n---\nnever-read: \[\]/);
	assert.match(s, /## memory\/MEMORY\.md\n# Memory\n\n- \[\[notes\/Coffee\]\]: how they take it/);
	assert.match((await phone("ext", "memory")).out, /notes: 1, sessions: 0/);
	// The section is taken once per conversation: a change made during it waits for the next one.
	fs.appendFileSync(index(), "- [[notes/Tea]]: green\n");
	assert.doesNotMatch(sectionOf(prompt((await say("anything else?")).body)), /notes\/Tea/);
	assert.match(await fresh(), /notes\/Tea/);
});

test("the ceiling: past 150 lines the model is asked to tidy; past 200 lines or 20,000 characters it is cut, and the file stays whole", async () => {
	const kept = fs.readFileSync(index(), "utf8");
	const facts = (k: number, width = 0) => `# Memory\n\n${Array.from({ length: k }, (_, i) => `- [[notes/Fact ${i}]]: something${"x".repeat(width)}`).join("\n")}\n`;
	fs.writeFileSync(index(), facts(160));
	let s = await fresh();
	assert.ok(s.includes("memory/MEMORY.md has 162 lines; past 200 lines or 20000 characters the rest is not shown to you. Tidy it now"), s.slice(-400));
	assert.ok(!s.includes("[cut here"));
	fs.writeFileSync(index(), facts(230));
	s = await fresh();
	assert.ok(s.includes("[[notes/Fact 197]]") && !s.includes("[[notes/Fact 198]]"), "the first 200 lines, the 201st not");
	assert.ok(s.includes("[cut here: the rest of memory/MEMORY.md is not shown]") && s.includes("has 232 lines"));
	assert.equal(fs.readFileSync(index(), "utf8"), facts(230), "the file is never cut");
	fs.writeFileSync(index(), facts(100, 200)); // 100 long lines: over 20,000 characters
	s = await fresh();
	assert.ok(s.includes("[cut here: the rest of memory/MEMORY.md is not shown]") && s.includes("Tidy it now"));
	fs.writeFileSync(index(), kept);
});

test("vault: a folder that is not a vault is refused; a vault gets the home, in a folder named after the agent, and memory/ links to it", async () => {
	const files = fs.readdirSync(mem(), { recursive: true }).sort();
	const no = await phone("ext", "memory", "vault", t.dir);
	assert.equal(no.code, 1, no.out);
	assert.match(no.out, /is not an Obsidian vault \(it has no \.obsidian folder\): give the folder you open in Obsidian, on this machine/);
	fs.mkdirSync(path.join(t.dir, ".obsidian")); // a vault holding the agent's own folder
	assert.match((await phone("ext", "memory", "vault", t.dir)).out, /holds your agent's own folder: give a vault outside it/);
	fs.rmSync(path.join(t.dir, ".obsidian"), { recursive: true });
	assert.ok(!fs.lstatSync(mem()).isSymbolicLink());

	const yes = await phone("ext", "memory", "vault", vault());
	assert.equal(yes.code, 0, yes.out);
	assert.match(yes.out, new RegExp(`^memory is now in your Obsidian vault: ${vault()}/main\\.`, "m"));
	assert.ok(fs.lstatSync(mem()).isSymbolicLink(), "a link in the agent's folder");
	assert.deepEqual(fs.readdirSync(path.join(vault(), "main"), { recursive: true }).sort(), files, "the home, whole, in the vault");
	assert.equal((await phone("ext", "memory", "vault", vault())).out, `memory is already in your vault: ${vault()}/main\n`, "harmless to repeat");
	assert.match((await phone("ext", "memory")).out, new RegExp(`^ {2}its home is ${fs.realpathSync(vault())}/main, in your Obsidian vault: notes: 1, sessions: 0$`, "m"));

	const w = await say(`call: write {"path": "memory/notes/Rain.md", "content": "Likes it.\\n"}`);
	assert.ok(fs.existsSync(path.join(vault(), "main", "notes", "Rain.md")), "a write through the link lands in the vault");
	const told = `in their Obsidian vault (${fs.realpathSync(vault())}), on their phone too`;
	assert.ok(sectionOf(prompt(w.body)).includes(told), "told where its home is in the same conversation, right after the move");
});

test("the guard's five refusals: a guest writing in the home, anyone writing in the vault outside it, a secret, never-read, a guest reading the vault", async () => {
	const soul = path.join(mem(), "SOUL.md");
	fs.writeFileSync(soul, fs.readFileSync(soul, "utf8").replace("never-read: []", "never-read:\n  - Private/diary"));
	const all = () => (fs.readdirSync(vault(), { recursive: true }) as string[]).filter((f) => f.endsWith(".md")).map((f) => [f, fs.readFileSync(path.join(vault(), f), "utf8")]);
	const before = all();
	const V = vault();
	const refused = async (text: string, sender: port.Sender | null, why: RegExp) => {
		const r = await say(text, sender);
		assert.match(r.said, why, `${sender?.name ?? "a program"}: ${text}`);
	};
	const w = (p: string, content = "x") => `call: write {"path": "${p}", "content": "${content}"}`;
	const R1 = /Only your owner's messages can change your memory or your owner's profile/;
	await refused(w("memory/notes/evil.md"), GUEST, R1);
	await refused(w(`${V}/main/notes/evil.md`), null, R1);
	await refused(`call: edit {"path": "AGENTS.md", "edits": [{"oldText": "Call them Sam", "newText": "Call them Bob"}]}`, GUEST, R1);
	await refused("tool: echo x >> memory/MEMORY.md", GUEST, R1);
	const R2 = /You never write in your owner's vault outside your home/;
	await refused(w(`${V}/Ideas.md`), OWNER, R2);
	await refused(w(`${V.replace(" ", " ")}/Other.md`), OWNER, R2); // pi's write makes it a plain space
	await refused(`tool: echo x >> "${V}/Ideas.md"`, OWNER, R2);
	const R3 = /This looks like a password, a key or a token/;
	await refused(w("memory/notes/Key.md", `my key: sk-${"a1".repeat(15)}`), OWNER, R3);
	await refused(`tool: echo 'token=ab12cd34ef56gh78' >> memory/notes/Key.md`, OWNER, R3);
	const R4 = /Your owner's SOUL.md lists this in never-read: you never read it/;
	await refused(`call: read {"path": "${V}/Private/diary.md"}`, OWNER, R4);
	await refused(`tool: cat "${V}/Private/diary.md"`, OWNER, R4);
	const R5 = /Your owner's vault is read for your owner only/;
	await refused(`call: read {"path": "${V}/Ideas.md"}`, GUEST, R5);
	await refused(`tool: cat "${V}/Ideas.md"`, null, R5);
	await refused(`tool: cat ${V.replace(" ", "\\ ")}/Ideas.md`, GUEST, R5);
	await refused(`tool: cat memory/../Ideas.md`, GUEST, R5);
	assert.deepEqual(all(), before, "every note of the vault byte for byte");

	// What stays open: the owner reads the vault and writes the home; a guest reads the home.
	assert.match((await say(`call: read {"path": "${V}/Ideas.md"}`)).said, /A garden on the roof/);
	fs.writeFileSync(path.join(V, "Keep in touch.md"), "Call => install the garden\n");
	const out = path.join(t.dir, "out.txt");
	for (const search of [`grep -ril "install" "${V}"`, `grep -rn "=>" "${V}"`, `cat "${V}/Keep in touch.md"`, `grep -ril garden "${V}" > ${out}`])
		assert.doesNotMatch((await say(`tool: ${search}`)).said, /You never write|never-read/, search);
	assert.match(fs.readFileSync(out, "utf8"), /Ideas\.md/);
	fs.rmSync(path.join(V, "Keep in touch.md"));
	assert.doesNotMatch((await say(`tool: echo "low memory" > ${out}`, GUEST)).said, /Only your owner's/);
	await say(`tool: echo '- [[notes/Rain]]: they like it' >> memory/MEMORY.md`);
	assert.match(fs.readFileSync(path.join(V, "main", "MEMORY.md"), "utf8"), /notes\/Rain/);
	assert.match((await say(`call: read {"path": "memory/MEMORY.md"}`, GUEST)).said, /notes\/Rain/);
});

test("a broken link, or a vault that lost .obsidian: /ext memory says so, the model is told to write nothing, nothing is made in its place, and vault off waits", async () => {
	fs.renameSync(path.join(vault(), "main"), path.join(vault(), "away"));
	const about = await phone("ext", "memory");
	assert.match(about.out, new RegExp(`its home ${vault()}/main is missing \\(a drive unplugged or a sync stopped\\): bring it back at this machine`));
	assert.match(await fresh(), /which is not there now \(a drive or a synced folder that is missing\)\. Tell your owner, once, and write nothing to memory\/ until it is back\./);
	assert.match((await phone("ext", "memory", "vault", "off")).out, /is missing now: bring it back at this machine/);
	assert.ok(fs.lstatSync(mem()).isSymbolicLink() && !fs.existsSync(path.join(vault(), "main")), "nothing made in its place");
	fs.renameSync(path.join(vault(), "away"), path.join(vault(), "main"));
	fs.renameSync(path.join(vault(), ".obsidian"), path.join(vault(), "was"));
	assert.match((await phone("ext", "memory")).out, /is no longer an Obsidian vault \(no \.obsidian folder\): bring it back, or send \/ext memory vault off/);
	fs.renameSync(path.join(vault(), "was"), path.join(vault(), ".obsidian"));
});

test("after a compaction, the section is taken again, with what changed in the meantime", async () => {
	await fresh();
	fs.appendFileSync(index(), "- [[notes/Moon]]: written while the conversation went on\n");
	// A turn of about 22,500 tokens, more than pi keeps whole (20,000), so /compact has the first turn to summarise.
	const big = await say(`${"y".repeat(90_000)} long:10`);
	assert.ok(!sectionOf(prompt(big.body)).includes("notes/Moon"), "not before the compaction");
	await t.type("main", "/compact");
	const sessions = path.join(t.home, "agents", "main", "sessions");
	const compacted = () => (fs.readdirSync(sessions, { recursive: true }) as string[]).some((f) => f.endsWith(".jsonl") && fs.readFileSync(path.join(sessions, f), "utf8").includes('"type":"compaction"'));
	for (let i = 0; i < 120 && !compacted(); i++) await sleep(500);
	assert.ok(compacted(), "pi compacted the conversation");
	assert.match(sectionOf(prompt((await say("after the compaction")).body)), /notes\/Moon/);
});

test("vault off: the home comes back into the agent's folder, whole, and nothing of it is left in the vault", async () => {
	const files = fs.readdirSync(path.join(vault(), "main"), { recursive: true }).sort();
	const off = await phone("ext", "memory", "vault", "off");
	assert.equal(off.code, 0, off.out);
	assert.match(off.out, /^memory is back in memory\/, in your agent's folder: moved out of your vault, not copied/m);
	assert.ok(!fs.lstatSync(mem()).isSymbolicLink() && !fs.existsSync(path.join(vault(), "main")));
	assert.deepEqual(fs.readdirSync(mem(), { recursive: true }).sort(), files);
	assert.match((await phone("ext", "memory")).out, /its home is memory\/ in its folder/);
});

test("turned off: the model receives what an agent without memory receives, nothing is guarded, and every file stays", async () => {
	const files = fs.readdirSync(mem(), { recursive: true }).sort();
	const off = await phone("ext", "off", "memory");
	assert.equal(off.code, 0, off.out);
	await pp("new", "main");
	const r = await say("hello, new conversation after off");
	const now = fs.readFileSync(agentsMd(), "utf8");
	assert.ok(baseline.prompt.includes(baseline.agents.trim()), "pi gives AGENTS.md as it is");
	assert.equal(prompt(r.body), baseline.prompt.replace(baseline.agents.trim(), now.trim()), "the prompt of an agent without memory");
	assert.deepEqual(tools(r.body), baseline.tools);
	assert.doesNotMatch((await say("tool: echo guest >> memory/notes/Guest.md", GUEST)).said, /Only your owner's/);
	fs.rmSync(path.join(mem(), "notes", "Guest.md"));
	assert.deepEqual(fs.readdirSync(mem(), { recursive: true }).sort(), files, "the home stays");
});
