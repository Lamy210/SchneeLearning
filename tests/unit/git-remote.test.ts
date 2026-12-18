import { describe, expect, it } from "vitest";
import { parseGitRemoteUrl } from "../../src/shared/git-remote.js";

describe("parseGitRemoteUrl", () => {
  it("parses HTTPS remotes", () => {
    expect(parseGitRemoteUrl("https://github.com/Lamy210/SchneeLearning.git")).toEqual({
      organizationId: "Lamy210",
      repositoryId: "SchneeLearning",
    });
  });

  it("parses SSH remotes", () => {
    expect(parseGitRemoteUrl("git@github.com:Lamy210/SchneeLearning.git")).toEqual({
      organizationId: "Lamy210",
      repositoryId: "SchneeLearning",
    });
  });
});
