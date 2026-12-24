import { promises as fs } from "node:fs";
import path from "node:path";
import { isFile, writeAtomic } from "./util.ts";

/** Starting Quarry with the computer. The system's own setting is the only record, so the two cannot disagree. */
export interface Autostart { get(): Promise<boolean>; set(on: boolean): Promise<void> }

const quote = (s: string) => `"${s.replace(/["`$\\]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%")}"`;

/** The XDG autostart entry that KDE, GNOME and the others read at login. */
export function xdgAutostart(program: string, configDir: string): Autostart {
  const file = path.join(configDir, "autostart", "quarry.desktop");
  const write = async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeAtomic(file, `[Desktop Entry]\nType=Application\nName=Quarry\nComment=Modelli locali, un solo indirizzo\nExec=${quote(program)} --hidden\nIcon=quarry\nTerminal=false\nStartupNotify=false\nX-Quarry-Program=${program}\n`);
  };
  return {
    async get() {
      const text = await fs.readFile(file, "utf8").catch(() => null);
      if (text === null || /^(Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/m.test(text)) return false;
      // The program was moved: point the entry here instead of failing silently at the next login.
      const old = /^X-Quarry-Program=(.*)$/m.exec(text)?.[1];
      if (old && old !== program && !(await isFile(old))) await write();
      return true;
    },
    set: (on) => (on ? write() : fs.rm(file, { force: true })),
  };
}
