import * as utils from "./utils.js";

const REPO = "apache/superset";
const CACHE_REPO = `${REPO}-cache`;
const BASE_PY_IMAGE = "3.10-slim-trixie";

async function getGitSha() {
  const { stdout } = await utils.runShellCommand({
    command: "git rev-parse HEAD",
    raiseOnError: true,
  });
  return stdout.trim();
}

function getBuildContextRef(buildContext) {
  const event = buildContext || process.env.GITHUB_EVENT_NAME;
  const githubRef = process.env.GITHUB_REF || "";

  if (event === "pull_request") {
    const githubHeadRef = process.env.GITHUB_HEAD_REF || "";
    return githubHeadRef.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 40);
  }
  if (event === "release") {
    return githubRef.replace("refs/tags/", "").slice(0, 40);
  }
  if (event === "push") {
    return githubRef
      .replace("refs/heads/", "")
      .replace(/[^a-zA-Z0-9]/g, "-")
      .slice(0, 40);
  }
  return "";
}

function makeDockerTag(parts) {
  return `${REPO}:${parts.filter((part) => part).join("-")}`;
}

export function getDockerTags({
  preset,
  platforms,
  sha,
  buildContext,
  buildContextRef,
  forceLatest = false,
  latestRelease = null,
}) {
  const tags = new Set();
  const tagChunks = [];
  const currentRelease = buildContext === "release" ? buildContextRef : null;
  const isLatest =
    currentRelease && latestRelease
      ? utils.compareSemVer(latestRelease, currentRelease) >= 0
      : false;

  if (preset !== "superset") {
    tagChunks.push(preset);
  }

  if (platforms.length === 1) {
    const platform = platforms[0];
    const shortBuildPlatform = platform.replace("linux/", "").replace("64", "");
    if (shortBuildPlatform !== "amd") {
      tagChunks.push(shortBuildPlatform);
    }
  }

  tags.add(makeDockerTag([sha, ...tagChunks]));
  tags.add(makeDockerTag([sha.slice(0, 7), ...tagChunks]));

  if (buildContext === "release") {
    tags.add(makeDockerTag([buildContextRef, ...tagChunks]));
  } else if (buildContext === "push" && buildContextRef === "master") {
    tags.add(makeDockerTag(["master", ...tagChunks]));
  } else if (buildContext === "pull_request") {
    tags.add(makeDockerTag([`pr-${buildContextRef}`, ...tagChunks]));
  }
  if (isLatest || forceLatest) {
    console.log(`Tags: ${[...tags].join(", ")}`);
    tags.add(makeDockerTag(["latest", ...tagChunks]));
    console.log("MAKE", makeDockerTag(["latest", ...tagChunks]));
  }
  if (process.env.GITHUB_RUN_ID) {
    tags.add(makeDockerTag([`GHA-${process.env.GITHUB_RUN_ID}`]));
  }

  return [...tags];
}

// Presets that are built from this repo's root Dockerfile and therefore
// share real ancestor stages (notably superset-node-ci/superset-node, which
// don't even depend on PY_VER). These are the only presets that gain any
// cache-sharing benefit from being built together via `bake` rather than as
// separate `docker buildx build` invocations; websocket/dockerize use their
// own, unrelated Dockerfiles.
export const DEFAULT_BAKE_PRESETS = ["dev", "lean", "py311", "py312"];

export function resolvePresetConfig(preset) {
  let buildTarget = "";
  let pyVer = BASE_PY_IMAGE;
  let dockerContext = ".";

  if (preset === "superset") {
    buildTarget = "superset";
  } else if (preset === "dev") {
    buildTarget = "dev";
  } else if (preset === "lean") {
    buildTarget = "lean";
  } else if (preset === "py310") {
    buildTarget = "lean";
    pyVer = "3.10-slim-trixie";
  } else if (preset === "python-base") {
    buildTarget = "python-base";
  } else if (preset === "superset-node") {
    buildTarget = "superset-node";
  } else if (preset === "superset-node-ci") {
    buildTarget = "superset-node-ci";
  } else if (preset === "py311") {
    buildTarget = "lean";
    pyVer = "3.11-slim-trixie";
  } else if (preset === "py312") {
    buildTarget = "lean";
    pyVer = "3.12-slim-trixie";
  } else if (preset === "websocket") {
    dockerContext = "superset-websocket";
  } else if (preset === "ci") {
    buildTarget = "ci";
  } else if (preset === "dockerize") {
    dockerContext = "-f dockerize.Dockerfile .";
  } else {
    console.error(`Invalid build preset: ${preset}`);
    process.exit(1);
  }

  return { buildTarget, pyVer, dockerContext };
}

// `resolvePresetConfig`'s dockerContext is a shell-ready fragment for the
// `docker buildx build` CLI (e.g. "-f dockerize.Dockerfile ."), which has no
// direct equivalent field in a bake file. Bake wants `context` and
// `dockerfile` as separate keys, so split it back apart here.
function splitDockerContext(dockerContext) {
  const dockerizeStyle = dockerContext.match(/^-f\s+(\S+)\s+(.+)$/);
  if (dockerizeStyle) {
    return { context: dockerizeStyle[2], dockerfile: dockerizeStyle[1] };
  }
  return { context: dockerContext };
}

export async function getBakeFile({
  presets = DEFAULT_BAKE_PRESETS,
  platform,
  buildContext,
  buildContextRef,
  forceLatest = false,
  latestRelease = null,
}) {
  const platforms = platform;
  let ref = buildContextRef;
  if (!ref) {
    ref = getBuildContextRef(buildContext);
  }
  const sha = await getGitSha();
  const isAuthenticated = !!process.env.DOCKERHUB_TOKEN;
  const actor = process.env.GITHUB_ACTOR;

  const target = {};
  presets.forEach((preset) => {
    const { buildTarget, pyVer, dockerContext } = resolvePresetConfig(preset);
    const { context: dockerCtx, dockerfile } = splitDockerContext(dockerContext);
    const tags = getDockerTags({
      preset,
      platforms,
      sha,
      buildContext,
      buildContextRef: ref,
      forceLatest,
      latestRelease,
    });
    const cacheRef = `${CACHE_REPO}:${pyVer}`;

    target[preset] = {
      context: dockerCtx,
      ...(dockerfile ? { dockerfile } : {}),
      ...(buildTarget ? { target: buildTarget } : {}),
      args: { PY_VER: pyVer },
      tags,
      "cache-from": [`type=registry,ref=${cacheRef}`],
      ...(isAuthenticated ? { "cache-to": [`type=registry,mode=max,ref=${cacheRef}`] } : {}),
      platforms,
      labels: {
        sha,
        target: buildTarget,
        build_trigger: ref,
        base: pyVer,
        ...(actor ? { build_actor: actor } : {}),
        ...(buildContext === "release" ? { version: ref } : {}),
      },
    };
  });

  return {
    group: { default: { targets: presets } },
    target,
  };
}

export async function getDockerCommand({
  preset,
  platform,
  buildContext,
  buildContextRef,
  forceLatest = false,
  latestRelease = null,
  extraFlags = "",
  push,
  load,
}) {
  const platforms = platform;
  const { buildTarget, pyVer, dockerContext } = resolvePresetConfig(preset);

  let ref = buildContextRef;
  if (!ref) {
    ref = getBuildContextRef(buildContext);
  }
  const sha = await getGitSha();
  const tags = getDockerTags({
    preset,
    platforms,
    sha,
    buildContext,
    buildContextRef: ref,
    forceLatest,
    latestRelease,
  })
    .map((tag) => `-t ${tag}`)
    .join(" \\\n        ");
  const isAuthenticated = !!process.env.DOCKERHUB_TOKEN;

  let dockerArgs = "";
  dockerArgs += push ? " --push " : "";
  dockerArgs += load ? " --load " : "";
  const targetArgument = buildTarget ? `--target ${buildTarget}` : "";
  const cacheRef = `${CACHE_REPO}:${pyVer}`;
  const platformArg = `--platform ${platforms.join(",")}`;
  const cacheFromArg = `--cache-from=type=registry,ref=${cacheRef}`;
  const cacheToArg = isAuthenticated ? `--cache-to=type=registry,mode=max,ref=${cacheRef}` : "";
  const buildArg = pyVer ? `--build-arg PY_VER=${pyVer}` : "";
  const actor = process.env.GITHUB_ACTOR;
  const versionLabel = buildContext === "release" ? `--label version=${buildContextRef}` : "";

  return `docker buildx build \\
      ${dockerArgs} \\
      ${tags} \\
      ${cacheFromArg} \\
      ${cacheToArg} \\
      ${targetArgument} \\
      ${buildArg} \\
      ${platformArg} \\
      --label sha=${sha} \\
      --label target=${buildTarget} \\
      --label build_trigger=${ref} \\
      --label base=${pyVer} \\
      --label build_actor=${actor} \\
      ${versionLabel} \\
      ${extraFlags} \\
      ${dockerContext}
  `;
}
