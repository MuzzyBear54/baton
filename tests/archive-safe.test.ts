import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archive } from "../scripts/linux/pack.ts";

test("portable packaging never clears or copies from the supplied staging directory", () => {
  const root = mkdtempSync(join(tmpdir(), "baton-archive-"));
  try {
    const stage = join(root, "stage");
    mkdirSync(stage);
    writeFileSync(join(stage, "keep"), "unrelated");
    mkdirSync(join(root, "usr/lib/baton"), { recursive: true });
    mkdirSync(join(root, "usr/share"));
    const about = { version: "1", built: 1700000000000, arch: "x64" };
    const a = archive(root, stage, about);
    expect(readdirSync(stage)).toEqual(["keep"]);
    expect(readFileSync(join(stage, "keep"), "utf8")).toBe("unrelated");
    expect(Buffer.from(Bun.gunzipSync(new Uint8Array(a))).includes("unrelated")).toBe(false);
    expect(() => archive(join(root, "missing"), stage, about)).toThrow();
    expect(readdirSync(stage)).toEqual(["keep"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
