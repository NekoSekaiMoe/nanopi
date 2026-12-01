import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { enabledModules } from "../src/modules/index.ts";

describe("built-in module startup (issue #832)", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("loads the full built-in module set without extension errors", async () => {
		const loader = new DefaultResourceLoader({
			cwd: process.cwd(),
			agentDir: process.cwd(),
			settingsManager: SettingsManager.inMemory(),
			modules: enabledModules(),
		});
		await loader.reload();
		expect(loader.getModules().errors).toEqual([]);
	});

	// issue #952: settings.json controls which components run, not just tools.
	it("skips disabled modules even when --modules names them", async () => {
		const root = mkdtempSync(join(tmpdir(), "nanopi-disabled-modules-"));
		tempDirs.push(root);
		const agentDir = join(root, "agent");
		const cwd = join(root, "project");
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ modules: { enabled: { todo: false } } }));
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager: SettingsManager.create(cwd, agentDir),
			modules: [
				{
					name: "todo",
					factory: () => {
						throw new Error("disabled module must not load");
					},
				},
				{ name: "mcp", factory: () => {} },
			],
			disabledModules: ["todo"],
		});
		await loader.reload();
		expect(loader.getModules().modules.map((module) => module.name)).toEqual(["mcp"]);
		expect(loader.getModules().errors).toEqual([]);
	});

	it("keeps disk modules disabled by settings.json", async () => {
		const root = mkdtempSync(join(tmpdir(), "nanopi-disabled-disk-module-"));
		tempDirs.push(root);
		const agentDir = join(root, "agent");
		const cwd = join(root, "project");
		mkdirSync(join(agentDir, "extensions"), { recursive: true });
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ modules: { enabled: { "disk-tool": false } } }));
		writeFileSync(
			join(agentDir, "extensions", "disk-tool.ts"),
			`export default { name: "disk-tool", factory: (nanopi) => { nanopi.registerCommand("disk-tool", { description: "x", handler: async () => {} }); } };\n`,
		);
		const loader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: true }),
			modules: [],
			disabledModules: ["disk-tool"],
		});
		await loader.reload();
		expect(loader.getModules().modules).toEqual([]);
		expect(loader.getModules().errors).toEqual([]);
	});
});
