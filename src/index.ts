// omp 扩展入口：注册 /provider 斜杠命令

import { runProviderSubcommand } from "./cli-actions.ts";
import type { OmpCompletionItem, OmpExtensionApi } from "./types.ts";
import { runProviderManagerUI } from "./ui.ts";

const SUBCOMMANDS: readonly OmpCompletionItem[] = [
	{ label: "list", value: "list", description: "List custom providers" },
	{ label: "show", value: "show", description: "Show provider details" },
	{ label: "test", value: "test", description: "Test provider connectivity" },
	{ label: "refresh", value: "refresh", description: "Refresh omp model catalog" },
	{ label: "use", value: "use", description: "Switch active session model" },
	{ label: "role", value: "role", description: "Assign model role in config.yml" },
	{ label: "icon", value: "icon", description: "Set or auto-match Tern provider icons" },
	{ label: "reset-meta", value: "reset-meta", description: "Reset model metadata overrides to omp catalog defaults" },
	{ label: "remove", value: "remove", description: "Delete a custom provider" },
	{ label: "export", value: "export", description: "Export provider YAML without keys" },
	{ label: "help", value: "help", description: "Show /provider usage" },
];

export default function (pi: OmpExtensionApi): void {
	pi.setLabel?.("Provider Manager");

	pi.registerCommand("provider", {
		description: "Manage custom providers and models in models.yml",
		getArgumentCompletions(prefix) {
			if (prefix.includes(" ")) return null;
			const query = prefix.trim().toLowerCase();
			const matched = query
				? SUBCOMMANDS.filter((item) => item.label.startsWith(query))
				: [...SUBCOMMANDS];
			return matched.length > 0 ? matched : null;
		},
		handler: async (args, ctx) => {
			const trimmed = (args ?? "").trim();
			if (trimmed) {
				await runProviderSubcommand(pi, ctx, trimmed);
				return;
			}
			if (!ctx.hasUI) {
				await runProviderSubcommand(pi, ctx, "list");
				return;
			}
			await runProviderManagerUI(pi, ctx);
		},
	});
}
