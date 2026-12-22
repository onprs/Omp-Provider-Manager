import { describe, expect, test } from "bun:test";
import {
	classifyApiKey,
	maskSecret,
	normalizeKeyInput,
	redactProviderForExport,
	resolveApiKeyValue,
} from "../src/secrets.ts";

describe("secrets", () => {
	test("maskSecret 不泄露完整密钥", () => {
		expect(maskSecret("short")).toBe("****");
		const masked = maskSecret("sk-proj-1234567890abcdef");
		expect(masked).toBe("sk-p...cdef");
		expect(masked).not.toContain("1234567890");
	});

	test("normalizeKeyInput 将 $ENV_VAR 转为裸变量名", () => {
		expect(normalizeKeyInput("$OPENAI_API_KEY")).toBe("OPENAI_API_KEY");
		expect(normalizeKeyInput("  $MY_KEY_2  ")).toBe("MY_KEY_2");
		expect(normalizeKeyInput("sk-abc123456")).toBe("sk-abc123456");
		expect(normalizeKeyInput("!echo hi")).toBe("!echo hi");
	});

	test("classifyApiKey 正确区分 literal / env / command / none / oauth / missing", () => {
		expect(classifyApiKey({ auth: "none" }).kind).toBe("none");
		expect(classifyApiKey({ auth: "oauth" }).kind).toBe("oauth");
		expect(classifyApiKey({}).kind).toBe("missing");
		expect(classifyApiKey({ apiKey: "!jq -r .k f.json" }).kind).toBe("command");

		const envSet = classifyApiKey({ apiKey: "TEST_KEY" }, { TEST_KEY: "secret-val" });
		expect(envSet.kind).toBe("env");
		expect(envSet.envSet).toBe(true);

		const envUnset = classifyApiKey({ apiKey: "TEST_KEY" }, {});
		expect(envUnset.kind).toBe("env");
		expect(envUnset.envSet).toBe(false);

		const lit = classifyApiKey({ apiKey: "sk-1234567890abcdef" }, {});
		expect(lit.kind).toBe("literal");
		expect(lit.display).not.toContain("1234567890");
	});

	test("resolveApiKeyValue 解析环境变量、字面值与 !command", async () => {
		const envRes = await resolveApiKeyValue(
			{ apiKey: "MY_API_KEY" },
			{ env: { MY_API_KEY: "val-from-env" } },
		);
		expect(envRes).toEqual({ ok: true, kind: "env", value: "val-from-env" });

		const unsetEnv = await resolveApiKeyValue({ apiKey: "MY_API_KEY" }, { env: {} });
		expect(unsetEnv.ok).toBe(false);

		const cmdExpr =
			process.platform === "win32" ? "!echo tok-from-cmd" : "!printf 'tok-from-cmd'";
		const cmdRes = await resolveApiKeyValue({ apiKey: cmdExpr });
		expect(cmdRes).toEqual({ ok: true, kind: "command", value: "tok-from-cmd" });

		const litRes = await resolveApiKeyValue({ apiKey: "sk-literal-value" }, { env: {} });
		expect(litRes).toEqual({ ok: true, kind: "literal", value: "sk-literal-value" });
	});

	test("redactProviderForExport 去除明文 key、命令引用与敏感请求头，但保留环境变量名", () => {
		const redactedLiteral = redactProviderForExport({
			baseUrl: "https://api.example.com/v1",
			api: "openai-completions",
			apiKey: "sk-super-secret-token-9999",
			headers: {
				Authorization: "Bearer sk-secret",
				"X-Custom-Tag": "keep-me",
				"X-Dynamic": "!cat /etc/secret",
			},
			models: [
				{
					id: "m1",
					headers: { "x-api-key": "sk-model-secret", "X-Trace": "ok" },
				},
			],
		});
		expect(redactedLiteral.apiKey).toBe("YOUR_API_KEY");
		expect(redactedLiteral.headers?.Authorization).toBe("REDACTED");
		expect(redactedLiteral.headers?.["X-Dynamic"]).toBe("REDACTED");
		expect(redactedLiteral.headers?.["X-Custom-Tag"]).toBe("keep-me");
		expect(redactedLiteral.models?.[0]?.headers?.["x-api-key"]).toBe("REDACTED");
		expect(redactedLiteral.models?.[0]?.headers?.["X-Trace"]).toBe("ok");

		const redactedEnv = redactProviderForExport({
			baseUrl: "https://api.example.com/v1",
			apiKey: "DEEPSEEK_API_KEY",
		});
		expect(redactedEnv.apiKey).toBe("DEEPSEEK_API_KEY");
	});
});
