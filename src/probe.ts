// Provider 连通性测试与远端模型列表拉取（兼容 OpenAI / Anthropic / Gemini / Ollama / OpenRouter）

import { resolveApiKeyValue, resolveHeaders } from "./secrets.ts";
import type { ModelCost, ProbeModel, ProbeResult, ProviderConfig } from "./types.ts";

export interface ProbeOptions {
	timeoutMs?: number;
	fetchFn?: typeof fetch;
	env?: Record<string, string | undefined>;
	platform?: NodeJS.Platform;
}

function trimTrailingSlash(url: string): string {
	return url.replace(/\/+$/, "");
}

function scrubSecret(message: string, secret?: string): string {
	if (!secret || secret.length < 6) return message;
	return message.split(secret).join("<redacted>");
}

interface ProbeTarget {
	url: string;
	headers: Record<string, string>;
	parser: "openai" | "anthropic" | "gemini" | "ollama";
}

function buildProbeTargets(
	provider: ProviderConfig,
	apiKey: string | undefined,
	extraHeaders: Record<string, string>,
): ProbeTarget[] {
	const base = trimTrailingSlash((provider.baseUrl ?? "").trim());
	const api = (provider.api ?? "").toLowerCase();
	const engineType = (provider.type ?? "").toLowerCase();
	const discoveryType = (provider.discovery?.type ?? "").toLowerCase();
	const targets: ProbeTarget[] = [];

	const baseHeaders: Record<string, string> = {
		Accept: "application/json",
		...extraHeaders,
	};

	const withBearer = (): Record<string, string> => {
		const h = { ...baseHeaders };
		if (apiKey && !h.Authorization && !h.authorization) {
			h.Authorization = `Bearer ${apiKey}`;
		}
		return h;
	};

	// 1. Anthropic Messages 协议
	if (api === "anthropic-messages") {
		const h: Record<string, string> = {
			...baseHeaders,
			"anthropic-version": baseHeaders["anthropic-version"] ?? "2023-06-01",
		};
		if (apiKey) {
			if (!h["x-api-key"] && !h["X-Api-Key"]) {
				h["x-api-key"] = apiKey;
			}
			if (provider.authHeader && !h.Authorization && !h.authorization) {
				h.Authorization = `Bearer ${apiKey}`;
			}
		}
		const endpoint = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
		targets.push({ url: endpoint, headers: h, parser: "anthropic" });
		if (!base.endsWith("/v1")) {
			targets.push({ url: `${base}/models`, headers: h, parser: "anthropic" });
		}
		return targets;
	}

	// 2. Google Gemini 协议（兼容原生 Gemini 与 OpenAI 兼容代理）
	if (api === "google-generative-ai") {
		const geminiHeaders: Record<string, string> = { ...baseHeaders };
		if (apiKey && !geminiHeaders["x-goog-api-key"]) {
			geminiHeaders["x-goog-api-key"] = apiKey;
		}
		if (provider.authHeader && apiKey && !geminiHeaders.Authorization) {
			geminiHeaders.Authorization = `Bearer ${apiKey}`;
		}

		const openaiTarget: ProbeTarget = {
			url: `${base}/models`,
			headers: withBearer(),
			parser: "openai",
		};
		const geminiTarget: ProbeTarget = {
			url: `${base}/models`,
			headers: geminiHeaders,
			parser: "gemini",
		};

		if (discoveryType === "openai-models-list") {
			targets.push(openaiTarget, geminiTarget);
		} else {
			targets.push(geminiTarget);
			if (!/\/v1beta(\/|$)/i.test(base)) {
				targets.push({
					url: `${base}/v1beta/models`,
					headers: geminiHeaders,
					parser: "gemini",
				});
			}
			targets.push(openaiTarget);
		}
		return targets;
	}

	// 3. Ollama（先试 OpenAI 兼容 /models，回退原生 /api/tags）
	if (engineType === "ollama" || discoveryType === "ollama") {
		targets.push({
			url: `${base}/models`,
			headers: withBearer(),
			parser: "openai",
		});
		try {
			const parsed = new URL(base);
			targets.push({
				url: `${parsed.origin}/api/tags`,
				headers: baseHeaders,
				parser: "ollama",
			});
		} catch {
			// URL 无效会在发起请求前拦截
		}
		return targets;
	}

	// 4. OpenAI 兼容 / OpenAI Responses / OpenRouter / DeepSeek / LM Studio / 其他
	const primaryHeaders = provider.authHeader === false ? baseHeaders : withBearer();
	targets.push({
		url: `${base}/models`,
		headers: primaryHeaders,
		parser: "openai",
	});
	if (!/\/v\d+(\/|$)/i.test(base)) {
		targets.push({
			url: `${base}/v1/models`,
			headers: primaryHeaders,
			parser: "openai",
		});
	}
	return targets;
}

function toFinitePositive(val: unknown): number | undefined {
	if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
	if (typeof val === "string" && val.trim()) {
		const n = Number(val);
		if (Number.isFinite(n) && n > 0) return n;
	}
	return undefined;
}

function toFiniteNonNegative(val: unknown): number | undefined {
	if (typeof val === "number" && Number.isFinite(val) && val >= 0) return val;
	if (typeof val === "string" && val.trim()) {
		const n = Number(val);
		if (Number.isFinite(n) && n >= 0) return n;
	}
	return undefined;
}

function parseOpenRouterCost(pricing: unknown): ModelCost | undefined {
	if (!pricing || typeof pricing !== "object") return undefined;
	const p = pricing as Record<string, unknown>;
	const promptPerToken = toFiniteNonNegative(p.prompt);
	const completionPerToken = toFiniteNonNegative(p.completion);
	if (promptPerToken === undefined || completionPerToken === undefined) {
		return undefined;
	}
	// OpenRouter 返回单 token 价格，omp cost 使用每百万 token 价格
	const cost: ModelCost = {
		input: Number((promptPerToken * 1_000_000).toFixed(6)),
		output: Number((completionPerToken * 1_000_000).toFixed(6)),
	};
	const cacheRead = toFiniteNonNegative(p.input_cache_read);
	const cacheWrite = toFiniteNonNegative(p.input_cache_write);
	if (cacheRead !== undefined) {
		cost.cacheRead = Number((cacheRead * 1_000_000).toFixed(6));
	}
	if (cacheWrite !== undefined) {
		cost.cacheWrite = Number((cacheWrite * 1_000_000).toFixed(6));
	}
	return cost;
}

function parseOpenAiModelItem(raw: unknown): ProbeModel | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const item = raw as Record<string, unknown>;
	const rawId = typeof item.id === "string" ? item.id.trim() : "";
	if (!rawId) return undefined;

	const model: ProbeModel = { id: rawId };
	if (typeof item.name === "string" && item.name.trim() && item.name.trim() !== rawId) {
		model.name = item.name.trim();
	}

	const topProvider =
		item.top_provider && typeof item.top_provider === "object"
			? (item.top_provider as Record<string, unknown>)
			: undefined;

	model.contextWindow =
		toFinitePositive(item.context_length) ??
		toFinitePositive(item.context_window) ??
		toFinitePositive(topProvider?.context_length);

	model.maxTokens =
		toFinitePositive(item.max_completion_tokens) ??
		toFinitePositive(item.max_output_tokens) ??
		toFinitePositive(topProvider?.max_completion_tokens);

	const arch =
		item.architecture && typeof item.architecture === "object"
			? (item.architecture as Record<string, unknown>)
			: undefined;
	if (Array.isArray(arch?.input_modalities)) {
		const modalities = (arch.input_modalities as unknown[])
			.filter((m): m is string => m === "text" || m === "image");
		if (modalities.length > 0) {
			model.input = modalities;
		}
	}

	if (Array.isArray(item.supported_parameters)) {
		if ((item.supported_parameters as unknown[]).includes("reasoning")) {
			model.reasoning = true;
		}
	}

	const cost = parseOpenRouterCost(item.pricing);
	if (cost) {
		model.cost = cost;
	}

	return model;
}

export function parseModelsPayload(
	payload: unknown,
	parser: ProbeTarget["parser"],
): ProbeModel[] {
	const results: ProbeModel[] = [];
	const seen = new Set<string>();

	const push = (m: ProbeModel | undefined): void => {
		if (!m || !m.id || seen.has(m.id)) return;
		seen.add(m.id);
		results.push(m);
	};

	if (Array.isArray(payload)) {
		for (const item of payload) {
			push(parseOpenAiModelItem(item));
		}
		return results;
	}

	if (!payload || typeof payload !== "object") {
		return results;
	}
	const obj = payload as Record<string, unknown>;

	// OpenAI / Anthropic / OpenRouter：{ data: [...] }
	if (Array.isArray(obj.data)) {
		for (const item of obj.data) {
			if (parser === "anthropic" && item && typeof item === "object") {
				const a = item as Record<string, unknown>;
				const id = typeof a.id === "string" ? a.id.trim() : "";
				if (id) {
					push({
						id,
						name: typeof a.display_name === "string" ? a.display_name.trim() : undefined,
						contextWindow: toFinitePositive(a.max_input_tokens),
						maxTokens: toFinitePositive(a.max_tokens),
					});
					continue;
				}
			}
			push(parseOpenAiModelItem(item));
		}
		if (results.length > 0) return results;
	}

	// Gemini / Ollama：{ models: [...] }
	if (Array.isArray(obj.models)) {
		for (const raw of obj.models) {
			if (!raw || typeof raw !== "object") continue;
			const item = raw as Record<string, unknown>;
			if (parser === "ollama") {
				const id =
					(typeof item.model === "string" && item.model.trim()) ||
					(typeof item.name === "string" && item.name.trim()) ||
					"";
				if (id) push({ id });
			} else {
				const rawName = typeof item.name === "string" ? item.name.trim() : "";
				const id = rawName.startsWith("models/")
					? rawName.slice("models/".length)
					: rawName || (typeof item.id === "string" ? item.id.trim() : "");
				if (!id) continue;
				push({
					id,
					name:
						typeof item.displayName === "string" && item.displayName.trim() !== id
							? item.displayName.trim()
							: undefined,
					contextWindow: toFinitePositive(item.inputTokenLimit),
					maxTokens: toFinitePositive(item.outputTokenLimit),
				});
			}
		}
	}

	return results.sort((a, b) => a.id.localeCompare(b.id));
}

export async function probeProvider(
	provider: ProviderConfig,
	options: ProbeOptions = {},
): Promise<ProbeResult> {
	const baseUrl = (provider.baseUrl ?? "").trim();
	if (!baseUrl) {
		return {
			ok: false,
			status: 0,
			latencyMs: 0,
			endpoint: "",
			keyKind: "missing",
			models: [],
			error: "Provider has no baseUrl configured.",
		};
	}

	const keyRes = await resolveApiKeyValue(provider, {
		env: options.env,
		timeoutMs: Math.min(options.timeoutMs ?? 10_000, 10_000),
		platform: options.platform,
	});
	if (!keyRes.ok) {
		return {
			ok: false,
			status: 0,
			latencyMs: 0,
			endpoint: baseUrl,
			keyKind: keyRes.kind,
			models: [],
			error: keyRes.error ?? "Failed to resolve API key.",
		};
	}

	const extraHeaders = await resolveHeaders(provider.headers, {
		env: options.env,
		timeoutMs: 5_000,
		platform: options.platform,
	});

	const targets = buildProbeTargets(provider, keyRes.value, extraHeaders);
	const fetchFn = options.fetchFn ?? fetch;
	const timeoutMs = options.timeoutMs ?? 12_000;

	let lastResult: ProbeResult = {
		ok: false,
		status: 0,
		latencyMs: 0,
		endpoint: targets[0]?.url ?? baseUrl,
		keyKind: keyRes.kind,
		models: [],
		error: "No probe endpoint available.",
	};

	for (const target of targets) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		const startedAt = Date.now();

		try {
			const response = await fetchFn(target.url, {
				method: "GET",
				headers: target.headers,
				signal: controller.signal,
			});
			const latencyMs = Date.now() - startedAt;
			const text = await response.text();

			if (!response.ok) {
				let snippet = text.trim().slice(0, 180).replace(/\s+/g, " ");
				snippet = scrubSecret(snippet, keyRes.value);
				lastResult = {
					ok: false,
					status: response.status,
					latencyMs,
					endpoint: target.url,
					keyKind: keyRes.kind,
					models: [],
					error: `HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`,
				};
				// 仅在 404/405 或协议回退场景继续尝试备用路径；401/403 直接返回
				if (response.status === 401 || response.status === 403) {
					return lastResult;
				}
				continue;
			}

			let parsed: unknown;
			try {
				parsed = JSON.parse(text);
			} catch {
				lastResult = {
					ok: false,
					status: response.status,
					latencyMs,
					endpoint: target.url,
					keyKind: keyRes.kind,
					models: [],
					error: "Endpoint returned HTTP 200 but body is not valid JSON.",
				};
				continue;
			}

			const models = parseModelsPayload(parsed, target.parser);
			return {
				ok: true,
				status: response.status,
				latencyMs,
				endpoint: target.url,
				keyKind: keyRes.kind,
				models,
			};
		} catch (err) {
			const latencyMs = Date.now() - startedAt;
			const isAbort = err instanceof Error && err.name === "AbortError";
			const rawMessage = isAbort
				? `Request timed out after ${timeoutMs} ms`
				: err instanceof Error
					? err.message
					: String(err);
			lastResult = {
				ok: false,
				status: 0,
				latencyMs,
				endpoint: target.url,
				keyKind: keyRes.kind,
				models: [],
				error: scrubSecret(rawMessage, keyRes.value),
			};
		} finally {
			clearTimeout(timer);
		}
	}

	return lastResult;
}
