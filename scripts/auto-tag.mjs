#!/usr/bin/env node
/**
 * package.json의 version을 읽어 vX.Y.Z 형식의 git 태그를 자동 생성/푸시합니다.
 *
 * - 이미 같은 태그가 있으면 아무것도 하지 않습니다. (기존 태그는 덮어쓰지 않음)
 * - 버전을 올리면(예: 1.0.0 -> 1.0.1) 새 태그(v1.0.1)가 자동으로 만들어집니다.
 *
 * 사용법:
 *   node scripts/auto-tag.mjs             # 태그 생성 후 origin으로 푸시
 *   node scripts/auto-tag.mjs --dry-run   # 확인만
 */
import { appendFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dryRun = process.argv.includes("--dry-run");

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function tagForVersion(version) {
  if (typeof version !== "string" || !SEMVER.test(version)) {
    throw new Error(
      `package.json version이 올바른 SemVer가 아닙니다: ${JSON.stringify(version)}`,
    );
  }
  return `v${version}`;
}

function run(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    ...options,
  });
  if (result.error) throw result.error;
  return result;
}

/** Exposes tag/created to later workflow jobs when running on GitHub Actions. */
function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  appendFileSync(file, `${name}=${value}\n`);
}

function main() {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const tag = tagForVersion(pkg.version);
  setOutput("tag", tag);
  setOutput("created", "false");

  const remote = run(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
  if (remote.status !== 0) {
    console.error(
      remote.stderr.trim() || "origin 원격 저장소를 확인할 수 없습니다.",
    );
    process.exit(remote.status ?? 1);
  }

  if (remote.stdout.trim() !== "") {
    console.log(`[auto-tag] 태그 ${tag}가 이미 원격에 있습니다. 건너뜁니다.`);
    return;
  }

  if (dryRun) {
    console.log(
      `[auto-tag] (dry-run) ${tag} 태그를 생성하고 푸시할 예정입니다.`,
    );
    return;
  }

  const created = run(["tag", "-a", tag, "-m", `Release ${tag}`]);
  if (created.status !== 0) {
    const stderr = created.stderr.trim();
    // 다른 실행이 먼저 같은 태그를 만든 경우는 성공으로 처리
    if (run(["rev-parse", "-q", "--verify", `refs/tags/${tag}`]).status === 0) {
      console.log(`[auto-tag] 태그 ${tag}가 이미 로컬에 있습니다.`);
    } else {
      console.error(stderr || `태그 ${tag} 생성 실패`);
      process.exit(created.status ?? 1);
    }
  }

  const pushed = run(["push", "origin", `refs/tags/${tag}`]);
  if (pushed.status !== 0) {
    // 이미 원격에 생성된 경우도 성공으로 처리
    const check = run(["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
    if (check.stdout.trim() !== "") {
      console.log(`[auto-tag] 태그 ${tag}가 이미 원격에 있습니다.`);
      return;
    }
    console.error(pushed.stderr.trim() || `태그 ${tag} 푸시 실패`);
    process.exit(pushed.status ?? 1);
  }

  console.log(`[auto-tag] ${tag} 태그를 생성하고 origin에 푸시했습니다.`);
  setOutput("created", "true");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
