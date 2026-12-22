--!strict
-- Tern 窗口侧插件：命令面板入口、Carly 模型切换、端点连通性测试与 Carly 导出工具

local omp = require("./lib/omp")

-- 缓存的精简上下文摘要（满足 tern.carly.context 4ms 预算与 400 字符上限）
local cached_context: string? = nil

local function get_active_cwd(cx: WindowCx): string
	local ok, panes = pcall(function()
		return cx.session:panes()
	end)
	if ok and type(panes) == "table" then
		for _, pane in ipairs(panes) do
			if pane.focused and pane.cwd and pane.cwd ~= "" then
				return pane.cwd
			end
		end
	end
	return "~"
end

local function read_carly_model(cx: WindowCx): string
	local ok, val = pcall(function()
		return cx.settings:get("carly.model")
	end)
	if ok and type(val) == "string" then
		return val
	end
	return ""
end

local function rebuild_cached_context(cx: WindowCx?)
	local scanned = omp.scan_models_file(nil)
	local names: { string } = {}
	for _, item in ipairs(scanned) do
		table.insert(names, item.name)
	end

	local carly_model = ""
	if cx then
		carly_model = read_carly_model(cx)
	end

	local provider_part = if #names > 0
		then "OMP custom providers (" .. tostring(#names) .. "): " .. table.concat(names, ", ")
		else "OMP custom providers: none"
	local carly_part = if carly_model ~= ""
		then "Carly model: " .. carly_model
		else "Carly model: default (@smol)"

	local summary = provider_part .. " | " .. carly_part
	if #summary > 380 then
		summary = string.sub(summary, 1, 377) .. "..."
	end
	cached_context = summary
end

-- 启动 omp 会话并直接运行 /provider 命令（写入操作统一交给 omp 扩展处理）
local function launch_omp_provider_manager(cx: WindowCx, subcommand: string?): (boolean, number?, string?)
	local prompt = "/provider"
	if subcommand and subcommand ~= "" then
		prompt = "/provider " .. subcommand
	end
	local cwd = get_active_cwd(cx)
	local ok, pane_or_err = pcall(function()
		return cx.agents:start({
			prompt = prompt,
			cwd = cwd,
			command = "omp",
			how = "tab",
		})
	end)
	if not ok then
		return false, nil, tostring(pane_or_err)
	end
	return true, pane_or_err :: number, nil
end

-- 窗口启动时初始化 Carly 上下文缓存
tern.on("window_start", function(cx: WindowCx)
	rebuild_cached_context(cx)
end)

-- 命令 1：打开 omp 的 /provider 管理界面
tern.command({
	id = "manage",
	title = "OMP Provider: Manage Providers…",
	icon = "sparkle",
	run = function(cx: WindowCx)
		local ok, _pane, err = launch_omp_provider_manager(cx, nil)
		if not ok then
			cx:toast("error", "Could not open OMP Provider Manager", err or "Start omp failed")
		end
	end,
})

-- 命令 2：选择自定义 provider 并测试连通性
tern.command({
	id = "test",
	title = "OMP Provider: Test Provider…",
	icon = "plug",
	run = function(cx: WindowCx)
		local scanned, scan_err = omp.scan_models_file(nil)
		if scan_err then
			cx:toast("error", "Failed to read models.yml", scan_err)
			return
		end
		if #scanned == 0 then
			cx:toast("info", "No custom providers found", "Run 'OMP Provider: Manage Providers…' to add one")
			return
		end

		local provider_icons = omp.scan_provider_icons(nil)
		local items: { PickItem } = {}
		local by_name: { [string]: omp.ScannedProvider } = {}
		for _, entry in ipairs(scanned) do
			by_name[entry.name] = entry
			table.insert(items, {
				label = entry.name,
				detail = (entry.api or "per-model") .. " · " .. (entry.baseUrl or ""),
				group = entry.keyKind,
				icon = omp.resolve_provider_icon(entry.name, provider_icons, entry),
			})
		end

		cx:pick({
			items = items,
			placeholder = "Select a provider to test…",
			icon = "plug",
			action = "test",
		}):next(function(choice: PickItem?, err: string?, next_cx: WindowCx?)
			if err or not choice or not next_cx then
				return
			end
			local target = by_name[choice.label]
			if not target then
				return
			end
			next_cx:toast("info", "Testing " .. target.name .. "…", target.baseUrl or "")
			omp.probe_provider(target, function(summary, done_cx)
				if not done_cx then
					return
				end
				if summary.ok then
					done_cx:toast(
						"success",
						summary.name .. ": OK (HTTP " .. tostring(summary.status) .. ")",
						tostring(summary.remote_models) .. " remote models · " .. summary.endpoint
					)
				else
					done_cx:toast(
						"error",
						summary.name .. ": Failed",
						summary.error or ("HTTP " .. tostring(summary.status))
					)
				end
			end, next_cx)
		end)
	end,
})

-- 命令 3：从 omp 模型目录选择并设置 Carly 模型
tern.command({
	id = "carly-model",
	title = "OMP Provider: Set Carly Model…",
	icon = "sparkle",
	run = function(cx: WindowCx)
		local current = read_carly_model(cx)
		cx:toast("info", "Loading omp models…")
		omp.fetch_omp_models(function(models, _counts, err, next_cx)
			if not next_cx then
				return
			end
			if err or not models then
				next_cx:toast("error", "Failed to load omp models", err or "Unknown error")
				return
			end

			local provider_icons = omp.scan_provider_icons(nil)
			local scanned_list = omp.scan_models_file(nil)
			local scanned_by_name: { [string]: omp.ScannedProvider } = {}
			for _, entry in ipairs(scanned_list) do
				scanned_by_name[entry.name] = entry
			end

			local items: { PickItem } = {
				{
					label = "(Use default: @smol)",
					detail = if current == "" then "current" else "clear carly.model",
					group = "Default",
					icon = "sparkle",
					current = (current == ""),
					selector = "",
				} :: any,
			}

			for _, m in ipairs(models) do
				local selector = m.selector or (m.provider .. "/" .. m.id)
				local is_current = (selector == current)
				local detail = m.provider
				if m.contextWindow then
					detail = detail .. " · " .. tostring(math.floor(m.contextWindow / 1000)) .. "k"
				end
				table.insert(items, {
					label = selector,
					detail = detail,
					group = m.provider,
					icon = omp.resolve_model_icon(m.id, m.provider, provider_icons, scanned_by_name[m.provider]),
					current = is_current,
					selector = selector,
				} :: any)
			end

			next_cx:pick({
				items = items,
				placeholder = "Pick model for Carly (current: " .. (current ~= "" and current or "@smol") .. ")",
				icon = "sparkle",
				action = "set",
			}):next(function(choice: PickItem?, pick_err: string?, done_cx: WindowCx?)
				if pick_err or not choice or not done_cx then
					return
				end
				local selector = (choice :: any).selector
				if type(selector) ~= "string" then
					return
				end
				local ok, set_err = pcall(function()
					done_cx.settings:set("carly.model", selector)
				end)
				if not ok then
					done_cx:toast("error", "Failed to update carly.model", tostring(set_err))
					return
				end
				rebuild_cached_context(done_cx)
				local display = if selector == "" then "default (@smol)" else selector
				done_cx:toast("success", "Carly model updated", display)
			end)
		end, cx)
	end,
})

-- 命令 4：刷新 omp 模型目录缓存
tern.command({
	id = "refresh",
	title = "OMP Provider: Refresh Model Catalog",
	icon = "refresh",
	run = function(cx: WindowCx)
		cx:toast("info", "Refreshing omp model catalog…")
		omp.run_omp({ "models", "refresh" }, 30000, function(res, err, next_cx)
			if not next_cx then
				return
			end
			if err or not res then
				next_cx:toast("error", "Refresh failed", err or "Unknown error")
				return
			end
			if res.status ~= 0 then
				next_cx:toast("error", "omp models refresh failed", res.stderr ~= "" and res.stderr or ("exit " .. tostring(res.status)))
				return
			end
			rebuild_cached_context(next_cx)
			next_cx:toast("success", "OMP model catalog refreshed")
		end, cx)
	end,
})

-- ===== Carly 集成：导出结构化管理工具（密钥不暴露给 Carly）=====

-- tern.carly.export 总是把位置参数放在前面，随后追加 fresh cx 与 ExportCall
local function unpack_export_args(...: any): ({ any }, WindowCx?, ExportCall?)
	local n = select("#", ...)
	if n < 2 then
		return {}, nil, nil
	end
	local cx = select(n - 1, ...) :: WindowCx
	local call = select(n, ...) :: ExportCall
	local pos: { any } = {}
	for i = 1, n - 2 do
		pos[i] = select(i, ...)
	end
	return pos, cx, call
end

tern.carly.export("list_providers", {
	sig = "() -> { ok: boolean, carly_model: string, providers: { any }, error: string? }",
	doc = "List omp custom providers from models.yml merged with loaded model counts from omp models --json. Never exposes API keys.",
}, function(...: any)
	local _args, cx, call = unpack_export_args(...)
	if not cx or not call then
		return { ok = false, carly_model = "", providers = {}, error = "Missing window context" }
	end
	local scanned, scan_err = omp.scan_models_file(nil)
	if scan_err then
		return { ok = false, carly_model = read_carly_model(cx), providers = {}, error = scan_err }
	end
	local carly_model = read_carly_model(cx)

	omp.fetch_omp_models(function(_models, counts, err, next_cx)
		if call.cancelled then
			return
		end
		if next_cx then
			rebuild_cached_context(next_cx)
		end
		call:reply({
			ok = true,
			carly_model = carly_model,
			providers = omp.to_public_summaries(scanned, counts),
			error = err,
		})
	end)

	return call:wait(20000)
end)

tern.carly.export("test_provider", {
	sig = "(name: string) -> { ok: boolean, name: string, status: number, endpoint: string, key_kind: string, remote_models: number, error: string? }",
	doc = "Test connectivity and count remote models for a configured custom provider in omp models.yml. Resolves credentials internally without exposing API keys.",
}, function(...: any)
	local args, _cx, call = unpack_export_args(...)
	local name = args[1]
	if type(name) ~= "string" or name == "" then
		return { ok = false, name = "", status = 0, endpoint = "", key_kind = "missing", remote_models = 0, error = "Provider name is required" }
	end
	if not call then
		return { ok = false, name = name, status = 0, endpoint = "", key_kind = "missing", remote_models = 0, error = "Missing export call context" }
	end
	local scanned, scan_err = omp.scan_models_file(nil)
	if scan_err then
		return { ok = false, name = name, status = 0, endpoint = "", key_kind = "missing", remote_models = 0, error = scan_err }
	end

	local target: omp.ScannedProvider? = nil
	for _, entry in ipairs(scanned) do
		if entry.name == name then
			target = entry
			break
		end
	end
	if not target then
		return { ok = false, name = name, status = 0, endpoint = "", key_kind = "missing", remote_models = 0, error = "Provider not found in models.yml" }
	end

	omp.probe_provider(target, function(summary)
		if call.cancelled then
			return
		end
		call:reply(summary)
	end)

	return call:wait(25000)
end)

tern.carly.export("set_carly_model", {
	sig = "(selector: string) -> { ok: boolean, carly_model: string, error: string? }",
	doc = "Set Tern's carly.model setting to an omp model selector (such as provider/model-id or @smol), or empty string to reset to default.",
}, function(...: any)
	local args, cx = unpack_export_args(...)
	if not cx then
		return { ok = false, carly_model = "", error = "Missing window context" }
	end
	local selector = args[1]
	if type(selector) ~= "string" then
		return { ok = false, carly_model = read_carly_model(cx), error = "selector must be a string" }
	end
	local ok, err = pcall(function()
		cx.settings:set("carly.model", selector)
	end)
	if not ok then
		return { ok = false, carly_model = read_carly_model(cx), error = tostring(err) }
	end
	rebuild_cached_context(cx)
	return { ok = true, carly_model = selector }
end)

tern.carly.export("refresh_models", {
	sig = "() -> { ok: boolean, total_models: number?, error: string? }",
	doc = "Run 'omp models refresh' and return the refreshed total model count.",
}, function(...: any)
	local _args, _cx, call = unpack_export_args(...)
	if not call then
		return { ok = false, error = "Missing export call context" }
	end
	omp.run_omp({ "models", "refresh" }, 30000, function(res, err)
		if call.cancelled then
			return
		end
		if err or not res then
			call:reply({ ok = false, error = err or "Failed to run omp models refresh" })
			return
		end
		if res.status ~= 0 then
			call:reply({ ok = false, error = res.stderr ~= "" and res.stderr or ("exit " .. tostring(res.status)) })
			return
		end
		omp.fetch_omp_models(function(models, _counts, list_err, next_cx)
			if call.cancelled then
				return
			end
			if next_cx then
				rebuild_cached_context(next_cx)
			end
			call:reply({
				ok = true,
				total_models = if models then #models else nil,
				error = list_err,
			})
		end)
	end)

	return call:wait(45000)
end)

tern.carly.export("open_manager", {
	sig = "(subcommand: string?) -> { ok: boolean, pane: number?, error: string? }",
	doc = "Open an omp agent tab running /provider (or /provider <subcommand>) so the user can add, edit, or remove custom providers.",
}, function(...: any)
	local args, cx = unpack_export_args(...)
	if not cx then
		return { ok = false, pane = nil, error = "Missing window context" }
	end
	local raw_sub = args[1]
	local subcommand: string? = if type(raw_sub) == "string" then raw_sub else nil
	local ok, pane, err = launch_omp_provider_manager(cx, subcommand)
	return { ok = ok, pane = pane, error = err }
end)

-- 向 Carly 提供精简、零阻塞的自定义 provider 上下文摘要
tern.carly.context(function(_cx: WindowCx): string?
	return cached_context
end)
