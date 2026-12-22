// /provider 非交互子命令处理（list / show / test / refresh / use / role / remove / export / help）

import {
	describeProviderIcon,
	inferProviderIcon,
	normalizeIconValue,
} from "./icons.ts";
import { resolveConfigPath, resolveModelsPath } from "./paths.ts";
import { probeProvider } from "./probe.ts";
import { classifyApiKey } from "./secrets.ts";
import {
	autoMatchProviderIcons,
	exportProvidersYaml,
	readModelsFile,
	resetModelMetadataToCatalog,
	saveAndVerifyModels,
	withProviderIcon,
	writeModelRoleToConfig,
} from "./store.ts";
import type { OmpCommandContext, OmpExtensionApi } from "./types.ts";

const HELP_TEXT = [
	"Usage: /provider [subcommand]",
	"  /provider                     Open interactive provider manager",
	"  /provider list                List custom providers",
	"  /provider show <name>         Show provider details (keys redacted)",
	"  /provider test [name]         Test connectivity and count remote models",
	"  /provider refresh [name]      Refresh omp model registry",
	"  /provider use <provider/id>   Switch active session model",
	"  /provider role <role> <spec>  Assign model role in config.yml",
	"  /provider icon <name> <val>   Set Tern icon (or: /provider icon auto)",
	"  /provider reset-meta [name]   Reset model metadata overrides to omp catalog",
	"  /provider remove <name>       Delete a provider (backs up models.yml)",
	"  /provider export [name]       Export provider YAML with keys redacted",
].join("\n");

export async function runProviderSubcommand(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
	rawArgs: string,
): Promise<void> {
	const tokens = rawArgs.trim().split(/\s+/).filter(Boolean);
	const sub = (tokens[0] ?? "").toLowerCase();
	const modelsPath = resolveModelsPath({ ctx });

	if (sub === "help" || sub === "-h" || sub === "--help") {
		ctx.ui.notify(HELP_TEXT, "info");
		return;
	}

	if (sub === "list" || sub === "ls") {
		const { data } = await readModelsFile(modelsPath);
		const entries = Object.entries(data.providers ?? {});
		if (entries.length === 0) {
			ctx.ui.notify(`No custom providers in ${modelsPath}.`, "info");
			return;
		}
		const lines = entries.map(([name, cfg]) => {
			const keyInfo = classifyApiKey(cfg);
			const count = cfg.models?.length ?? 0;
			return `- ${name}: ${cfg.api ?? "per-model"} | ${count} models | ${keyInfo.display} | ${cfg.baseUrl ?? "-"}`;
		});
		ctx.ui.notify(lines.join("\n"), "info");
		return;
	}

	if (sub === "show") {
		const name = tokens[1];
		if (!name) {
			ctx.ui.notify("Usage: /provider show <name>", "warning");
			return;
		}
		const { data } = await readModelsFile(modelsPath);
		const cfg = data.providers?.[name];
		if (!cfg) {
			ctx.ui.notify(`Provider "${name}" not found.`, "warning");
			return;
		}
		const keyInfo = classifyApiKey(cfg);
		const modelIds = (cfg.models ?? []).map((m) => m.id);
		const discoveryLabel = cfg.discovery?.type
			? modelIds.length > 0
				? `${cfg.discovery.type} (also loads extra remote models)`
				: cfg.discovery.type
			: "off";
		const lines = [
			`Provider: ${name}`,
			`Base URL: ${cfg.baseUrl ?? "(unset)"}`,
			`API: ${cfg.api ?? "(per-model)"}`,
			`Auth / Key: ${keyInfo.display}`,
			`Discovery: ${discoveryLabel}`,
			`Tern Icon: ${describeProviderIcon(name, data.providerIcons?.[name])}`,
			`Models (${modelIds.length}): ${modelIds.length > 0 ? modelIds.join(", ") : "(none)"}`,
		];
		ctx.ui.notify(lines.join("\n"), "info");
		return;
	}

	if (sub === "test") {
		const targetName = tokens[1];
		const { data } = await readModelsFile(modelsPath);
		const providers = data.providers ?? {};
		const names = targetName ? [targetName] : Object.keys(providers);

		if (names.length === 0) {
			ctx.ui.notify("No custom providers configured.", "info");
			return;
		}

		const lines: string[] = [];
		let failures = 0;
		for (const name of names) {
			const cfg = providers[name];
			if (!cfg) {
				lines.push(`- ${name}: not found`);
				failures++;
				continue;
			}
			const res = await probeProvider(cfg);
			if (res.ok) {
				lines.push(`- ${name}: OK (${res.status}, ${res.latencyMs} ms, ${res.models.length} models)`);
			} else {
				lines.push(`- ${name}: FAIL (${res.latencyMs} ms) — ${res.error}`);
				failures++;
			}
		}
		ctx.ui.notify(lines.join("\n"), failures > 0 ? "warning" : "info");
		return;
	}

	if (sub === "refresh") {
		const targetName = tokens[1];
		try {
			if (targetName && ctx.modelRegistry?.refreshProvider) {
				await ctx.modelRegistry.refreshProvider(targetName, "online", {
					refreshCommandCredentials: true,
				});
			} else if (ctx.modelRegistry?.refresh) {
				await ctx.modelRegistry.refresh("online", {
					refreshCommandCredentials: true,
				});
			}
			const err = ctx.modelRegistry?.getError?.();
			if (err) {
				ctx.ui.notify(`Refresh warning: ${err}`, "warning");
			} else {
				ctx.ui.notify(
					targetName
						? `Refreshed provider "${targetName}".`
						: "Refreshed omp model catalog.",
					"info",
				);
			}
		} catch (err) {
			ctx.ui.notify(
				`Refresh failed: ${err instanceof Error ? err.message : String(err)}`,
				"error",
			);
		}
		return;
	}

	if (sub === "use") {
		const selector = tokens[1];
		if (!selector) {
			ctx.ui.notify("Usage: /provider use <provider/model-id>", "warning");
			return;
		}
		const target =
			ctx.models?.resolve(selector) ??
			ctx.modelRegistry
				?.getAll?.("all")
				?.find((m) => `${m.provider}/${m.id}` === selector);
		if (!target) {
			ctx.ui.notify(`Model "${selector}" not found.`, "warning");
			return;
		}
		const ok = await pi.setModel(target);
		ctx.ui.notify(
			ok
				? `Switched active model to ${target.provider}/${target.id}.`
				: `Failed to switch to ${selector}: credential unavailable.`,
			ok ? "info" : "error",
		);
		return;
	}

	if (sub === "role") {
		const role = tokens[1];
		const selector = tokens[2];
		if (!role || !selector) {
			ctx.ui.notify("Usage: /provider role <role> <provider/model-id>", "warning");
			return;
		}
		if (typeof pi.pi?.settings?.setModelRole === "function") {
			pi.pi.settings.setModelRole(role, selector);
		} else {
			const configPath = resolveConfigPath({ ctx });
			await writeModelRoleToConfig(configPath, role, selector);
		}
		ctx.ui.notify(`Role "${role}" set to ${selector}.`, "info");
		return;
	}

	if (sub === "icon" || sub === "icons") {
		const target = tokens[1];
		const rawValue = tokens.slice(2).join(" ").trim();
		const { data } = await readModelsFile(modelsPath);
		const providers = data.providers ?? {};

		if (!target) {
			ctx.ui.notify(
				"Usage: /provider icon auto | /provider icon <name> <provider:id|icon|path|auto|clear>",
				"warning",
			);
			return;
		}

		if (
			(target.toLowerCase() === "auto" || target.toLowerCase() === "sync") &&
			!providers[target]
		) {
			const overwrite = rawValue.toLowerCase() === "--force";
			const { nextData, updated } = autoMatchProviderIcons(data, { overwrite });
			const entries = Object.entries(updated);
			if (entries.length === 0) {
				ctx.ui.notify("All custom providers already have matching Tern icons.", "info");
				return;
			}
			await saveAndVerifyModels(modelsPath, nextData, {
				modelRegistry: ctx.modelRegistry,
			});
			const summary = entries.map(([k, v]) => `- ${k} -> ${v}`).join("\n");
			ctx.ui.notify(`Updated ${entries.length} Tern provider icon(s):\n${summary}`, "info");
			return;
		}

		const cfg = providers[target];
		if (!cfg) {
			ctx.ui.notify(`Provider "${target}" not found.`, "warning");
			return;
		}

		if (!rawValue) {
			ctx.ui.notify(
				`Tern icon for "${target}": ${describeProviderIcon(target, data.providerIcons?.[target])}`,
				"info",
			);
			return;
		}

		const lowerVal = rawValue.toLowerCase();
		let nextIcon: string | undefined;
		if (lowerVal === "clear" || lowerVal === "default" || lowerVal === "reset") {
			nextIcon = undefined;
		} else if (lowerVal === "auto") {
			nextIcon = inferProviderIcon(target, cfg);
			if (!nextIcon) {
				ctx.ui.notify(`Could not infer a Tern logo for "${target}".`, "warning");
				return;
			}
		} else {
			nextIcon = normalizeIconValue(rawValue);
		}

		const nextData = withProviderIcon(data, target, nextIcon);
		await saveAndVerifyModels(modelsPath, nextData, {
			modelRegistry: ctx.modelRegistry,
			verifyProvider: target,
		});
		ctx.ui.notify(
			nextIcon
				? `Set Tern icon for "${target}" to ${nextIcon}.`
				: `Reset Tern icon for "${target}" to default.`,
			"info",
		);
		return;
	}

	if (sub === "reset-meta") {
		const targetName = tokens[1];
		const { data } = await readModelsFile(modelsPath);
		const providers = data.providers ?? {};
		if (targetName && !providers[targetName]) {
			ctx.ui.notify(`Provider "${targetName}" not found.`, "warning");
			return;
		}
		const names = targetName ? [targetName] : Object.keys(providers);
		const nextProviders = { ...providers };
		let resetCount = 0;

		for (const name of names) {
			const cfg = providers[name];
			if (!cfg?.models || cfg.models.length === 0) continue;
			const nextModels = cfg.models.map((m) => {
				const cleaned = resetModelMetadataToCatalog(m);
				if (Object.keys(cleaned).length !== Object.keys(m).length) {
					resetCount++;
				}
				return cleaned;
			});
			nextProviders[name] = { ...cfg, models: nextModels };
		}

		if (resetCount === 0) {
			ctx.ui.notify("No custom model metadata overrides found.", "info");
			return;
		}
		await saveAndVerifyModels(
			modelsPath,
			{ ...data, providers: nextProviders },
			{ modelRegistry: ctx.modelRegistry, verifyProvider: targetName },
		);
		ctx.ui.notify(
			`Reset metadata overrides on ${resetCount} model(s) to inherit from omp catalog.`,
			"info",
		);
		return;
	}

	if (sub === "remove" || sub === "rm" || sub === "delete") {
		const name = tokens[1];
		if (!name) {
			ctx.ui.notify("Usage: /provider remove <name>", "warning");
			return;
		}
		const { data } = await readModelsFile(modelsPath);
		if (!data.providers?.[name]) {
			ctx.ui.notify(`Provider "${name}" not found.`, "warning");
			return;
		}
		if (ctx.hasUI) {
			const confirmed = await ctx.ui.confirm(
				"Delete provider?",
				`Delete "${name}" from models.yml?`,
			);
			if (!confirmed) return;
		}
		const nextProviders = { ...(data.providers ?? {}) };
		delete nextProviders[name];
		const nextData = withProviderIcon({ ...data, providers: nextProviders }, name, undefined);
		await saveAndVerifyModels(modelsPath, nextData, {
			modelRegistry: ctx.modelRegistry,
		});
		ctx.ui.notify(`Deleted provider "${name}".`, "info");
		return;
	}

	if (sub === "export") {
		const name = tokens[1];
		const { data } = await readModelsFile(modelsPath);
		const providers = data.providers ?? {};
		if (name && !providers[name]) {
			ctx.ui.notify(`Provider "${name}" not found.`, "warning");
			return;
		}
		const subset = name ? { [name]: providers[name]! } : providers;
		const yaml = exportProvidersYaml(subset, data.providerIcons);
		if (ctx.hasUI) {
			await ctx.ui.editor(
				name ? `Exported YAML (redacted) — ${name}` : "Exported YAML (redacted)",
				yaml,
			);
		} else {
			ctx.ui.notify(yaml, "info");
		}
		return;
	}

	ctx.ui.notify(`Unknown subcommand "${sub}".\n${HELP_TEXT}`, "warning");
}
