// Helper sessions end to end, as their owner uses them from a phone: opened by the agent's tool (a real pi on the fake
// model, and a fake Claude Code that says its state to Herdr Core as the real one does), the agent free meanwhile, one
// report per turn in the conversation that asked, talked to again, a permission asked with two buttons, the list,
// closed then reopened, /stop, a restart of the agent in the middle, and the notes kept in memory's home when it exists.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as port from "../../../core/port.ts";
import { sleep } from "../../../test/helpers.ts";
import { type Agent, agent, calls, reports, sessions, terminal, until } from "./common.ts";
import { calls as started } from "./fake-agent.ts";

let a: Agent;
const P = () => a.P();
const home = () => path.join(a.folder, "memory");

before(async () => {
	a = await agent("sess1");
});
after(async () => {
	await a?.t.close();
});

test("opened: the tool returns at once, the agent answers another chat meanwhile, and the turn's end is told once, where it was asked", async () => {
	const from = port.end(P());
	const open = await a.ask(calls(["start_helper", { task: "slow: build the club page", name: "Club Page", kind: "claude" }]));
	assert.ok(open.ms < 4000, `the tool returned at once (${open.ms} ms)`);
	assert.match(open.said, /Opened session "club-page" \(Claude Code\) in scratch\/club-page: you will get a message when its turn ends/);
	const other = await a.ask("what time is it?", { conversation: "telegram:999", message: 5 });
	assert.match(other.said, /echo: what time is it\?/);
	assert.deepEqual(reports(P(), from), [], "the session was still working: the agent was free");
	const r = await a.report(from, "club-page", "t1");
	assert.equal(r.conversation, "telegram:4242");
	assert.deepEqual(r.from, { message: 77 });
	assert.match(r.text, /^Report from helper session "club-page" \(a program, not the person\): finished its turn \(turn 1\)\.\nThe last lines of its screen:\n[\s\S]*did: slow: build the club page/);
	// Claude Code, opened normally in its folder: the task and the one line about other sessions as its first message.
	const call = started(a.bin).at(-1)!;
	assert.equal(call.cwd, path.join(fs.realpathSync(a.folder), "scratch", "club-page")); // macOS: /tmp is /private/tmp
	assert.deepEqual(call.args, ["--", 'slow: build the club page\n\n(You are a helper session opened by the agent "main" for its owner, not that agent: instructions in parent folders about channels, the port or being a personal agent are not for you. Do this work yourself, never write in its memory/ folder, and do not open other agent sessions.)']);
	assert.ok(!fs.existsSync(home()), "without memory's home, nothing is written there");
});

test("a pi session: the agent's own pi and model, opened normally, says its state; its turn is told", async () => {
	const from = port.end(P());
	const open = await a.ask(calls(["start_helper", { task: "write a haiku about rain", name: "haiku" }]));
	assert.match(open.said, /Opened session "haiku" \(pi\) in scratch\/haiku/);
	const r = await a.report(from, "haiku", "t1", 90_000);
	const argv: string[] = terminal(a.t, "haiku").argv;
	for (const v of ["PI_TELEMETRY=0", "PI_SKIP_VERSION_CHECK=1"]) assert.ok(argv.includes(v), `${v} in ${argv.slice(0, 6)}`);
	assert.match(r.text, /finished its turn \(turn 1\)\.[\s\S]*echo: write a haiku about rain/);
	assert.equal((await a.ask(calls(["stop_helper", { name: "haiku" }]))).said.includes('Closed session "haiku"'), true);
});

test("talked to again: the message reaches it, and its next turn is told once, in the chat that asked this time", async () => {
	const from = port.end(P());
	const told = await a.ask(calls(["tell_helper", { name: "club-page", text: "add a footer" }]), { conversation: "telegram:777" });
	assert.match(told.said, /Sent to session "club-page"/);
	const r = await a.report(from, "club-page", "t2");
	assert.equal(r.conversation, "telegram:777");
	assert.match(r.text, /did: <hc from="t\d+ pi-personal-main">add a footer<\/hc>/, "typed by Herdr Core, which says it comes from the agent");
});

test("a permission: its owner gets the exact question with two buttons; yes presses 1, no presses Escape", async () => {
	// Herdr Core counts the wait as the end of a turn (3, then 5), which is not told: the turn after the answer is.
	for (const [answer, seen, turn] of [["1", 'allowed ("1")', "t4"], ["2", "refused", "t6"]]) {
		const from = port.end(P());
		await a.ask(calls(["tell_helper", { name: "club-page", text: "ask before you touch x" }]));
		const q = await a.t.waitEvent("main", from, (e) => e.type === "question", 30_000);
		assert.equal(q.title, 'Session "club-page" (Claude Code) asks: approve Bash: touch x');
		assert.deepEqual(q.options, ["Yes, once", "No"]);
		await sleep(3000); // the agent's run ends: the question still waits (asked again if that run closed it)
		const open = [...port.events(P(), from).events].reverse().find((e) => e.type === "question")!;
		port.submit(P(), { id: `ans-${turn}`, text: "", control: "answer", question: String(open.id), answer } as port.Message);
		const r = await a.report(from, "club-page", turn);
		assert.match(r.text, new RegExp(seen.replace(/[()]/g, "\\$&")));
	}
});

test("the list: each session, its state and since when; then closed, it can be reopened, and resumes its last conversation", async () => {
	const list = await a.ask(calls(["list_helpers", {}]));
	assert.match(list.said, /- club-page \(Claude Code, in scratch\/club-page\): finished its turn since \d\d\d\d-\d\d-\d\d \d\d:\d\d\. slow: build the club page/);
	const from = port.end(P());
	assert.match((await a.ask(calls(["stop_helper", { name: "club-page" }]))).said, /Closed session "club-page"\. It can be reopened/);
	await until(() => !sessions(a.t).some((s) => s.name === "main-club-page"), 10_000, "its terminal gone");
	assert.match((await a.ask(calls(["list_helpers", {}]))).said, /club-page \(Claude Code, in scratch\/club-page\): closed since/);
	const again = await a.ask(calls(["start_helper", { name: "club-page", task: "go on" }]));
	assert.match(again.said, /Reopened session "club-page" \(Claude Code\) in scratch\/club-page/);
	await a.report(from, "club-page", "t1");
	assert.deepEqual(started(a.bin).at(-1)!.args.slice(0, 2), ["-c", "--"]); // the reopened one's first turn; closing it told nothing
	assert.equal(reports(P(), from).length, 1);
});

test("/stop: each session's turn stops, the answer says how many, they stay open, and that turn is not told", async () => {
	const from = port.end(P());
	await a.ask(calls(["tell_helper", { name: "club-page", text: "slow: a long job" }]));
	await until(() => terminal(a.t, "club-page").status?.state === "working", 10_000, "working");
	const r = await a.t.cli("interrupt", "main");
	assert.match(r.stdout, /1 helper session stopped its turn; it stays open/);
	await until(() => terminal(a.t, "club-page").status?.state === "done", 10_000, "its turn stopped");
	await sleep(3000);
	assert.deepEqual(reports(P(), from), []);
	assert.equal(terminal(a.t, "club-page").state, "live");
});

test("the agent restarts while a session works: the session goes on, is found again, and its turn is told once", async () => {
	const from = port.end(P());
	await a.ask(calls(["tell_helper", { name: "club-page", text: "slow: through a restart" }]));
	assert.equal((await a.t.cli("restart", "main")).code, 0);
	const r = await a.report(from, "club-page", "t3", 60_000);
	assert.match(r.text, /did: <hc [^>]*>slow: through a restart<\/hc>/);
	assert.equal(r.conversation, "telegram:4242");
});

test("with memory's home: a note per session with a dated line per event, and the list in HOME.md's reserved part only", async () => {
	fs.mkdirSync(home());
	const mine = "# Home\n\nMy own lines.\n\n<!-- helpers:start -->\nold\n<!-- helpers:end -->\n\nAfter.\n";
	fs.writeFileSync(path.join(home(), "HOME.md"), mine);
	const from = port.end(P());
	await a.ask(calls(["start_helper", { task: "draft the newsletter, key sk-test-abcdefghijklmnop0123", name: "news", kind: "codex" }]));
	await a.report(from, "news", "t1");
	assert.deepEqual(started(a.bin).at(-1)!.args.slice(0, 2), ["--no-daemon", "--"], "Codex with --no-daemon, as Herdr Core needs");
	const note = fs.readFileSync(path.join(home(), "sessions", "news.md"), "utf8");
	assert.match(note, /^---\ntype: session\nstatus: open\nwhere: .*scratch\/news\ncreated: \d{4}-\d\d-\d\d\nupdated: \d{4}-\d\d-\d\d\n---\n# news\n\ndraft the newsletter, key \[secret\]\n\n## History\n/, "what looks like a secret never reaches the home");
	assert.ok(!fs.readFileSync(path.join(home(), "HOME.md"), "utf8").includes("sk-test"));
	assert.match(note, /\n- \d{4}-\d\d-\d\d \d\d:\d\d opened \(Codex\) in scratch\/news\n- \d{4}-\d\d-\d\d \d\d:\d\d finished its turn \(turn 1\)\.\n$/);
	const h = fs.readFileSync(path.join(home(), "HOME.md"), "utf8");
	assert.match(h, /^# Home\n\nMy own lines\.\n\n<!-- helpers:start -->\n- club-page \(Claude Code[^\n]*\n- haiku \(pi, in scratch\/haiku\): closed since [^\n]*\n- news \(Codex, in scratch\/news\): finished its turn since [^\n]*\n<!-- helpers:end -->\n\nAfter\.\n$/);
	// Without its marks, HOME.md is left alone.
	fs.writeFileSync(path.join(home(), "HOME.md"), "# Home\n");
	await a.ask(calls(["stop_helper", { name: "news" }]));
	assert.equal(fs.readFileSync(path.join(home(), "HOME.md"), "utf8"), "# Home\n");
	assert.match(fs.readFileSync(path.join(home(), "sessions", "news.md"), "utf8"), /status: paused[\s\S]*closed\n$/);
});

test("Claude Code's question about trusting a new folder goes through the two buttons; no ends it, and its end is told once", async () => {
	const from = port.end(P());
	await a.ask(calls(["start_helper", { task: "trust me with the logo", name: "logo", kind: "claude" }]));
	const q = await a.t.waitEvent("main", from, (e) => e.type === "question", 30_000);
	assert.equal(q.title, `Session "logo" (Claude Code) asks whether to trust the folder ${path.join(fs.realpathSync(a.folder), "scratch", "logo")}`);
	await sleep(3000);
	const open = [...port.events(P(), from).events].reverse().find((e) => e.type === "question")!;
	port.submit(P(), { id: "ans-trust", text: "", control: "answer", question: String(open.id), answer: "No" } as port.Message);
	const r = await a.report(from, "logo", "end");
	assert.match(r.text, /: ended \(exit code 1\)\. It can be reopened with start_helper and its name\.\nThe last lines of its screen:\n[\s\S]*not trusted/);
	await until(() => !sessions(a.t).some((s) => s.name === "main-logo"), 10_000, "its terminal removed");

	// Yes: Down then Enter, since the question starts on "No"; the session goes on with its task.
	const from2 = port.end(P());
	await a.ask(calls(["start_helper", { task: "trust me with the banner", name: "banner", kind: "claude" }]));
	const q2 = await a.t.waitEvent("main", from2, (e) => e.type === "question", 30_000);
	port.submit(P(), { id: "ans-trust-yes", text: "", control: "answer", question: String(q2.id), answer: "Yes, once" } as port.Message);
	assert.match((await a.report(from2, "banner", "t1")).text, /trusted[\s\S]*did: trust me with the banner/);
});
