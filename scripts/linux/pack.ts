// The "tar" of the Linux package and of the archive for every other Linux (build.ts). Written here, because a Mac's tar would bring its own extras.
import { readFileSync, readdirSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";

export interface Entry {
  name: string;
  mode: number;
  data?: Uint8Array;
  link?: string;
}
/** `built`: the time of every file. */
export function tar(l: Entry[], built: number): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const e of l) {
    const h = Buffer.alloc(512),
      oct = (n: number, at: number, len: number) => h.write(n.toString(8).padStart(len - 1, "0") + "\0", at, "latin1"),
      size = e.data?.length ?? 0,
      dir = !e.data && !e.link;
    if (Buffer.byteLength(e.name) > 99) throw new Error(`Too long for a package: ${e.name}`);
    h.write(e.name, 0, "utf8");
    oct(e.mode, 100, 8);
    oct(0, 108, 8); // root
    oct(0, 116, 8);
    oct(size, 124, 12);
    oct(Math.floor(built / 1000), 136, 12);
    h.write("        ", 148, "latin1");
    h.write(e.link ? "2" : dir ? "5" : "0", 156, "latin1");
    if (e.link) h.write(e.link, 157, "utf8");
    h.write("ustar\0" + "00", 257, "latin1");
    h.write("root", 265, "latin1");
    h.write("root", 297, "latin1");
    h.write(
      h
        .reduce((a, b) => a + b, 0)
        .toString(8)
        .padStart(6, "0") + "\0 ",
      148,
      "latin1",
    );
    parts.push(h);
    if (e.data) parts.push(e.data, Buffer.alloc((512 - (size % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}
/** Everything below a folder, folders first, in the order of the names. */
export function entries(dir: string, at = "."): Entry[] {
  return readdirSync(join(dir, at), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((f): Entry[] => {
      const name = `${at}/${f.name}`,
        p = join(dir, name);
      if (f.isSymbolicLink()) return [{ name, mode: 0o777, link: readlinkSync(p) }];
      if (f.isDirectory()) return [{ name: name + "/", mode: 0o755 }, ...entries(dir, name)];
      return [{ name, mode: statSync(p).mode & 0o111 ? 0o755 : 0o644, data: readFileSync(p) }];
    });
}

/**
 * The archive: the files that the package puts into /usr (laid out in `laid`), in one folder "baton" with the script that puts them into one
 * person's home. Assemble entries directly so a staging path can never overwrite or delete files.
 * Keep the unused second argument for callers of the original packaging API.
 */
export function archive(laid: string, _dir: string, about: { version: string; built: number; arch: string }): Uint8Array {
  const tree = (source: string, dest: string): Entry[] => [
    { name: dest + "/", mode: 0o755 },
    ...entries(join(laid, source)).map((e) => ({ ...e, name: dest + e.name.slice(1) })),
  ];
  const lib = tree("usr/lib/baton", "baton/lib").filter((e) => e.name !== "baton/lib/build.json");
  lib.push({ name: "baton/lib/build.json", mode: 0o644, data: Buffer.from(JSON.stringify({ ...about, how: "user" })) });
  lib.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files = [
    { name: "baton/", mode: 0o755 },
    { name: "baton/install", mode: 0o755, data: readFileSync(join(import.meta.dir, "portable-install.sh")) },
    ...lib,
    ...tree("usr/share", "baton/share"),
  ];
  return Bun.gzipSync(new Uint8Array(tar(files, about.built)), { level: 9 });
}
