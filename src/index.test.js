import { it, vi, describe, afterEach, beforeEach, expect } from "vitest";
import Context from "./context.js";
import Github from "./github.js";
import { runCommandFromGithubAction } from "./index.js";

describe("runCommandFromGithubAction", () => {
  const labelSpy = vi.spyOn(Github.prototype, "label").mockImplementation(vi.fn());
  // mocking some of the Context object
  const onDoneSpy = vi.spyOn(Context.prototype, "onDone");
  const doneCommentSpy = vi.spyOn(Context.prototype, "doneComment");
  const parseArgsSpy = vi.spyOn(Context.prototype, "parseArgs");
  vi.spyOn(Github.prototype, "createComment").mockImplementation(vi.fn());

  beforeEach(() => {
    vi.stubEnv("GITHUB_REPOSITORY", "apache/superset");
    vi.stubEnv("GITHUB_ISSUE_NUMBER", "666");
    vi.stubEnv("GITHUB_TOKEN", "github_token_used_for_test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("should strip the command", async () => {
    await runCommandFromGithubAction("  @supersetbot label test-label  ");
    expect(parseArgsSpy).toHaveBeenCalledWith("supersetbot label test-label");

    await runCommandFromGithubAction("  \n  @supersetbot label test-label  \n \n   \n");
    expect(parseArgsSpy).toHaveBeenCalledWith("supersetbot label test-label");

    await runCommandFromGithubAction("  \n \t@supersetbot label test-label \t  \n \n\t   \n");
    expect(parseArgsSpy).toHaveBeenCalledWith("supersetbot label test-label");
  });

  it("should parse the raw command correctly and call commands.label and context.onDone", async () => {
    await runCommandFromGithubAction("@supersetbot label test-label");

    expect(labelSpy).toHaveBeenCalled();
    expect(onDoneSpy).toHaveBeenCalled();
  });

  it("should generate a good comment message", async () => {
    await runCommandFromGithubAction("@supersetbot label test-label");
    const comment = doneCommentSpy.mock.results[0].value;
    expect(comment).toContain("> `supersetbot label test-label`");
  });
});
