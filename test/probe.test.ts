import { describe, expect, test } from "bun:test";
import { probeProvider } from "../src/probe.ts";

function makeMockFetch(
	handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
	return ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		return Promise.resolve(handler(url, init));
	}) as typeof fetch;
}

describe("probe", () => {
	test("OpenAI 兼容端点探测与 OpenRouter 元数据解析", async () => {
		let seenAuth = "";
		const mockFetch = makeMockFetch((url, init) => {
			const headers = (init?.headers ?? {}) as Record<string, string>;
			seenAuth = headers.Authorization ?? "";
			expect(url).toBe("https://relay.test/v1/models");
			return new Response(
				JSON.stringify({
					data: [
						{
							id: "gpt-demo",
							name: "GPT Demo",
							context_length: 256000,
							max_completion_tokens: 32000,
							architecture: { input_modalities: ["text", "image"] },
							supported_parameters: ["reasoning"],
							pricing: {
								prompt: "0.000002",
								completion: "0.00001",
								input_cache_read: null,
								input_cache_write: "",
							},
						},
					],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			);
		});

		const res = await probeProvider(
			{
				baseUrl: "https://relay.test/v1",
				api: "openai-completions",
				apiKey: "sk-test-token-1234",
				authHeader: true,
			},
			{ fetchFn: mockFetch },
		);

		expect(res.ok).toBe(true);
		expect(res.status).toBe(200);
		expect(seenAuth).toBe("Bearer sk-test-token-1234");
		expect(res.models).toEqual([
			{
				id: "gpt-demo",
				name: "GPT Demo",
				contextWindow: 256000,
				maxTokens: 32000,
				input: ["text", "image"],
				reasoning: true,
				cost: { input: 2, output: 10 },
			},
		]);
	});

	test("Anthropic 端点使用 x-api-key 并避免重复 /v1/v1", async () => {
		let seenKey = "";
		let seenUrl = "";
		const mockFetch = makeMockFetch((url, init) => {
			seenUrl = url;
			const headers = (init?.headers ?? {}) as Record<string, string>;
			seenKey = headers["x-api-key"] ?? "";
			return new Response(
				JSON.stringify({
					data: [{ id: "claude-sonnet-4", display_name: "Claude Sonnet 4" }],
				}),
				{ status: 200 },
			);
		});

		const res = await probeProvider(
			{
				baseUrl: "https://anthropic.test",
				api: "anthropic-messages",
				apiKey: "sk-ant-secret",
			},
			{ fetchFn: mockFetch },
		);

		expect(res.ok).toBe(true);
		expect(seenUrl).toBe("https://anthropic.test/v1/models");
		expect(seenKey).toBe("sk-ant-secret");
		expect(res.models[0]?.id).toBe("claude-sonnet-4");
	});

	test("Gemini 端点使用 x-goog-api-key 并去除 models/ 前缀", async () => {
		const mockFetch = makeMockFetch((url, init) => {
			const headers = (init?.headers ?? {}) as Record<string, string>;
			expect(url).toBe("https://gemini.test/v1beta/models");
			expect(headers["x-goog-api-key"]).toBe("AIza-secret");
			return new Response(
				JSON.stringify({
					models: [
						{
							name: "models/gemini-2.5-pro",
							displayName: "Gemini 2.5 Pro",
							inputTokenLimit: 1048576,
							outputTokenLimit: 65536,
						},
					],
				}),
				{ status: 200 },
			);
		});

		const res = await probeProvider(
			{
				baseUrl: "https://gemini.test/v1beta",
				api: "google-generative-ai",
				apiKey: "AIza-secret",
			},
			{ fetchFn: mockFetch },
		);

		expect(res.ok).toBe(true);
		expect(res.models[0]).toEqual({
			id: "gemini-2.5-pro",
			name: "Gemini 2.5 Pro",
			contextWindow: 1048576,
			maxTokens: 65536,
		});
	});

	test("Ollama /models 失败时自动回退 /api/tags", async () => {
		const seenUrls: string[] = [];
		const mockFetch = makeMockFetch((url) => {
			seenUrls.push(url);
			if (url.endsWith("/models")) {
				return new Response("Not Found", { status: 404 });
			}
			return new Response(
				JSON.stringify({ models: [{ name: "qwen3:8b" }] }),
				{ status: 200 },
			);
		});

		const res = await probeProvider(
			{
				baseUrl: "http://127.0.0.1:11434/v1",
				api: "openai-completions",
				auth: "none",
				type: "ollama",
			},
			{ fetchFn: mockFetch },
		);

		expect(res.ok).toBe(true);
		expect(seenUrls).toEqual([
			"http://127.0.0.1:11434/v1/models",
			"http://127.0.0.1:11434/api/tags",
		]);
		expect(res.models[0]?.id).toBe("qwen3:8b");
	});

	test("401 错误立即返回且错误消息脱敏不包含 key 明文", async () => {
		const secret = "sk-do-not-leak-me-12345";
		const mockFetch = makeMockFetch(
			() => new Response(`Invalid token: ${secret}`, { status: 401 }),
		);

		const res = await probeProvider(
			{
				baseUrl: "https://relay.test/v1",
				api: "openai-completions",
				apiKey: secret,
			},
			{ fetchFn: mockFetch },
		);

		expect(res.ok).toBe(false);
		expect(res.status).toBe(401);
		expect(res.error).toContain("HTTP 401");
		expect(res.error).not.toContain(secret);
	});
});
