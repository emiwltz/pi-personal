// A fake Groq for voice's tests: its speech-to-text endpoint and its list of models, behind one key.
// What it does as Groq does, and how that is known:
// - POST /openai/v1/audio/transcriptions, multipart (`file`, `model`, `response_format`), answering `{"text": ...}`;
//   errors `{"error":{"message","type","code"}}` with 401 (a wrong key), 413, 429 (with `retry-after`), 498, 5xx: READ
//   in Groq's documentation (speech-to-text, errors, rate limits), NOT SEEN with a real key.
// - A wrong key: SEEN on 1/12/2026, the same 401 body for both endpoints without a valid key (below, word for word).
// - GET /openai/v1/models with the key: a list (READ).
import * as http from "node:http";
import type { AddressInfo } from "node:net";

export interface GroqCall {
	auth?: string;
	model?: string;
	format?: string;
	language?: string;
	name?: string; // the file's name, as sent
	type?: string; // its content type
	bytes?: Buffer;
	at: number;
	dropped?: boolean; // the caller went away before the answer
}
/** How the next request is answered: a status and body (JSON), its headers, after a delay, or the connection cut. */
export interface Answer {
	status?: number;
	body?: unknown;
	headers?: Record<string, string>;
	delayMs?: number;
	cut?: boolean;
}
export interface FakeGroq {
	base: string; // what PI_PERSONAL_VOICE_GROQ takes
	key: string;
	calls: GroqCall[];
	text: string; // what the next good answer says
	next: (...answers: Answer[]) => void;
	close: () => void;
}

export const REFUSED = { error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" } };

export async function fakeGroq(key = "gsk_fake_key_for_tests"): Promise<FakeGroq> {
	const calls: GroqCall[] = [];
	const plan: Answer[] = [];
	const g: FakeGroq = { base: "", key, calls, text: "Rappelle-moi le dentiste demain à 10 h.", next: (...a) => plan.push(...a), close: () => server.close() };
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", async () => {
			const json = (status: number, body: unknown, headers: Record<string, string> = {}) => {
				res.writeHead(status, { "content-type": "application/json", ...headers });
				res.end(JSON.stringify(body));
			};
			const good = req.headers.authorization === `Bearer ${key}`;
			if (req.method === "GET" && req.url === "/openai/v1/models") return good ? json(200, { object: "list", data: [{ id: "whisper-large-v3-turbo", object: "model" }] }) : json(401, REFUSED);
			if (req.method !== "POST" || req.url !== "/openai/v1/audio/transcriptions") return json(404, { error: { message: "Unknown request URL", type: "invalid_request_error", code: "unknown_url" } });
			const call: GroqCall = { auth: req.headers.authorization, at: Date.now() };
			try {
				const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers["content-type"] ?? "" } }).formData();
				call.model = form.get("model")?.toString();
				call.format = form.get("response_format")?.toString();
				call.language = form.get("language")?.toString();
				const f = form.get("file");
				if (f && typeof f !== "string") Object.assign(call, { name: f.name, type: f.type, bytes: Buffer.from(await f.arrayBuffer()) });
			} catch {}
			calls.push(call);
			res.on("close", () => (call.dropped = !res.writableEnded));
			const a = plan.shift() ?? {};
			if (a.delayMs) await new Promise((r) => setTimeout(r, a.delayMs));
			if (call.dropped) return;
			if (a.cut) return void req.socket.destroy();
			if (!good) return json(401, REFUSED);
			if (!call.bytes || !call.model) return json(400, { error: { message: "file and model are required", type: "invalid_request_error" } });
			json(a.status ?? 200, a.body ?? { text: g.text, x_groq: { id: "req_fake" } }, a.headers);
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	g.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/openai/v1`;
	return g;
}
