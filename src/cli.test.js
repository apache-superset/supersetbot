import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, expect, beforeEach, afterEach, describe, vi } from "vitest";
import getCLI from "./cli.js";
import Context from "./context.js";

describe("cli.js", () => {
  let program;
  let log;

  beforeEach(() => {
    vi.stubEnv("GITHUB_REPOSITORY", "apache/superset");
    vi.stubEnv("GITHUB_TOKEN", "github_token_used_for_test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input, { method } = {}) => {
        const url = new URL(input);
        if (
          method === "GET" &&
          url.origin === "https://api.github.com" &&
          url.pathname === "/repos/apache/superset/tags"
        ) {
          return Response.json([{ name: "4.1.2" }]);
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      }),
    );
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    program = getCLI(new Context("CLI")).exitOverride();
  });

  afterEach(() => {
    log.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe("docker", () => {
    test.each([
      ["dev", ["--preset", "dev"], "dev"],
      ["superset", ["--preset", "superset"], "superset"],
      ["lean", ["--preset", "lean"], "lean"],
      ["the default preset", [], "superset"],
    ])("dry-runs the build for %s", async (_name, args, target) => {
      await program.parseAsync(["docker", "--dry-run", ...args], { from: "user" });

      expect(log).toHaveBeenCalledWith(
        expect.stringMatching(
          new RegExp(`^dry-run: docker buildx build[\\s\\S]*--target ${target}\\b`),
        ),
      );
    });
  });

  describe("bake", () => {
    let outputDir;
    let bakeFileOutput;

    beforeEach(async () => {
      outputDir = await mkdtemp(join(tmpdir(), "supersetbot-bake-"));
      bakeFileOutput = join(outputDir, "bake.json");
    });

    afterEach(async () => {
      await rm(outputDir, { recursive: true, force: true });
    });

    test("writes a bake file covering the default presets and dry-runs the bake command", async () => {
      await program.parseAsync(["bake", "--dry-run", "--output", bakeFileOutput], { from: "user" });

      expect(log).toHaveBeenCalledWith(
        `Wrote bake file to ${bakeFileOutput} covering: dev, lean, py311, py312`,
      );
      expect(log).toHaveBeenCalledWith(`dry-run: docker buildx bake -f ${bakeFileOutput}`);

      const bakeFile = JSON.parse(await readFile(bakeFileOutput, "utf8"));
      expect(Object.keys(bakeFile.target)).toEqual(["dev", "lean", "py311", "py312"]);
    });

    test("--presets narrows which targets get written", async () => {
      await program.parseAsync(
        ["bake", "--dry-run", "--presets", "websocket", "dockerize", "--output", bakeFileOutput],
        { from: "user" },
      );

      expect(log).toHaveBeenCalledWith(
        `Wrote bake file to ${bakeFileOutput} covering: websocket, dockerize`,
      );

      const bakeFile = JSON.parse(await readFile(bakeFileOutput, "utf8"));
      expect(Object.keys(bakeFile.target)).toEqual(["websocket", "dockerize"]);
    });
  });
});

test("the supersetbot executable lists its commands in --help", async () => {
  const { stdout } = await promisify(execFile)("./src/supersetbot", ["--help"]);

  expect(stdout).toContain("Usage: supersetbot");
  expect(stdout).toMatch(/^\s+bake \[options\]/m);
});
