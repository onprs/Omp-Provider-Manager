// 基于 omp 内置 Bun.YAML 的序列化与解析封装

interface BunYamlApi {
	parse(input: string): unknown;
	stringify(value: unknown, replacer?: null, space?: number): string;
}

function getBunYaml(): BunYamlApi {
	const bunRuntime = (globalThis as { Bun?: { YAML?: BunYamlApi } }).Bun;
	if (!bunRuntime?.YAML) {
		throw new Error(
			"Bun.YAML is unavailable in the current runtime. This extension requires omp (Bun runtime).",
		);
	}
	return bunRuntime.YAML;
}

// 递归移除对象中的 undefined 字段，避免序列化出多余空键
function stripUndefined(value: unknown): unknown {
	if (Array.isArray(value)) {
		return value.map((item) => stripUndefined(item));
	}
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
			if (item !== undefined) {
				out[key] = stripUndefined(item);
			}
		}
		return out;
	}
	return value;
}

export function parseYaml<T = unknown>(content: string): T {
	if (!content.trim()) {
		return {} as T;
	}
	return getBunYaml().parse(content) as T;
}

export function stringifyYaml(value: unknown): string {
	const cleaned = stripUndefined(value);
	const rendered = getBunYaml().stringify(cleaned, null, 2);
	return rendered.endsWith("\n") ? rendered : `${rendered}\n`;
}
