// The way in for `borgo reload`: a socket in .borgo/control, a folder that is
// the server's own user's and nobody else's. Whoever can write in it can order
// a reload and nothing more - the only order there is takes no argument, so
// nothing that is said here names a path, an address or a command.
//
// On Linux and macOS that is the folder's owner and its mode, 0700, asked again
// by both ends. On Windows a mode says nothing: the folder is made with an
// access list of its own, one line that names its owner and inherits nothing,
// and that list is read back; where it is not what was written - a disk that
// keeps no lists - there is no socket, and borgo start says so.
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { ownerOnly } from "./link";

const CONTROL_DIR = join(".borgo", "control");
const SOCKET = "reload.sock";
export const CONTROL_SOCKET = join(CONTROL_DIR, SOCKET);
const ORDER = "reload\n";
// an order is one word, said at once, by a few at a time
const HELD = 8;
const SAY_IT_WITHIN = 5_000;

const OWNER_ONLY = "D:P(A;OICI;FA;;;OW)";
const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

// what the folder's owner and mode are held to. `me` undefined is windows,
// where windowsList is asked instead
export function folderFault(info: { uid: number; mode: number; isDirectory(): boolean; isSymbolicLink(): boolean }, me: number | undefined, mask: number): string | null {
  if (info.isSymbolicLink() || !info.isDirectory()) return "is not a folder";
  if (me === undefined) return null;
  // root may order a reload of a server that runs as another user
  if (info.uid !== me && me !== 0) return `belongs to uid ${info.uid}, and this is uid ${me}`;
  if (info.mode & mask) return `is open to other users (mode ${(info.mode & 0o777).toString(8).padStart(4, "0")})`;
  return null;
}

// the access list of a folder as windows spells it, "" when it cannot be read;
// with `make`, of the folder this call makes with OWNER_ONLY
function windowsList(path: string, make = false): string {
  const { dlopen, FFIType, ptr, toArrayBuffer } = require("bun:ffi") as typeof import("bun:ffi");
  const [P, U, I] = [FFIType.ptr, FFIType.u32, FFIType.i32];
  const security = dlopen("advapi32.dll", {
    ConvertStringSecurityDescriptorToSecurityDescriptorW: { args: [P, U, P, P], returns: I },
    ConvertSecurityDescriptorToStringSecurityDescriptorW: { args: [P, U, U, P, P], returns: I },
    GetFileSecurityW: { args: [P, U, P, U, P], returns: I },
  }).symbols;
  const kernel = dlopen("kernel32.dll", { CreateDirectoryW: { args: [P, P], returns: I }, LocalFree: { args: [P], returns: P } }).symbols;
  type Pointer = import("bun:ffi").Pointer;
  const name = wide(path);
  if (make) {
    const list = wide(OWNER_ONLY);
    const descriptor = new BigUint64Array(1);
    if (!security.ConvertStringSecurityDescriptorToSecurityDescriptorW(ptr(list), 1, ptr(descriptor), null)) return "";
    // SECURITY_ATTRIBUTES: its length, the descriptor, and no handle inherited
    const attributes = new BigUint64Array([24n, descriptor[0]!, 0n]);
    const made = kernel.CreateDirectoryW(ptr(name), ptr(attributes));
    kernel.LocalFree(Number(descriptor[0]) as Pointer);
    if (!made) return "";
  }
  const DACL = 4;
  const raw = new Uint8Array(4096);
  const size = new Uint32Array(1);
  if (!security.GetFileSecurityW(ptr(name), DACL, ptr(raw), raw.length, ptr(size))) return "";
  const text = new BigUint64Array(1);
  if (!security.ConvertSecurityDescriptorToStringSecurityDescriptorW(ptr(raw), 1, DACL, ptr(text), ptr(size))) return "";
  const said = Buffer.from(toArrayBuffer(Number(text[0]) as Pointer, 0, size[0]! * 2)).toString("utf16le");
  kernel.LocalFree(Number(text[0]) as Pointer);
  return said.replace(/\0[\s\S]*$/, "");
}

const windows = process.platform === "win32";
const stat = (path: string) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
};

// a server that is alive has the socket: not a fault, and it may end
class SocketHeld extends Error {}

type Line = { write(text: string): unknown; end(): unknown };
const dial = (path: string, heard: (text: string) => void, over: () => void) =>
  Bun.connect({ unix: path, socket: { data: (_, bytes) => heard(bytes.toString()), close: over, error: over } });

// the folder, made new at every start: one a process that is gone left behind
// goes first, and one that holds anything but its socket is not borgo's
async function ownFolder(): Promise<void> {
  const me = process.geteuid?.();
  // whoever may write beside the folder may put another in its place. A group
  // that may is the way many a system makes a user's folders, and gets no
  // further than that: the socket is its owner's alone, and both ends ask
  // whose the folder is
  if (me !== undefined && statSync(".borgo").mode & 0o002) throw new Error(".borgo can be written in by every user of the machine");
  const left = stat(CONTROL_DIR);
  if (left) {
    const fault = folderFault(left, me, 0);
    if (fault) throw new Error(`${CONTROL_DIR} ${fault}`);
    const answered = await dial(CONTROL_SOCKET, () => {}, () => {}).then((s) => (s.end(), true), () => false);
    if (answered) throw new SocketHeld("another borgo start of this folder has it");
    // listed and not looked at: windows does not let a socket's file be
    const there = readdirSync(CONTROL_DIR);
    const strange = there.find((name) => name !== SOCKET);
    if (strange) throw new Error(`${CONTROL_DIR} holds ${strange}, which is not borgo's`);
    if (there.length) unlinkSync(CONTROL_SOCKET);
    rmdirSync(CONTROL_DIR);
  }
  if (windows) {
    if (windowsList(CONTROL_DIR, true) !== OWNER_ONLY) {
      try {
        rmdirSync(CONTROL_DIR);
      } catch {}
      throw new Error(`${CONTROL_DIR} could not be made its owner's alone on this disk`);
    }
    return;
  }
  mkdirSync(CONTROL_DIR, { mode: 0o700 });
  const fault = folderFault(lstatSync(CONTROL_DIR), me, 0o077);
  if (fault) throw new Error(`${CONTROL_DIR} ${fault}`);
}

// listens for orders. `order` is run for one of them at a time, given where to
// say what it does, and answers whether the build is served; its caller sees
// that a second one is told no
export async function openControl(order: (say: (line: string) => void) => Promise<boolean>): Promise<() => void> {
  await ownFolder();
  type State = { said: string; late: Timer | null };
  const held = new Set<Line>();
  const listener = ownerOnly(CONTROL_SOCKET, () =>
    Bun.listen<State>({
      unix: CONTROL_SOCKET,
      socket: {
        open(socket) {
          socket.data = { said: "", late: null };
          if (held.size >= HELD) return void socket.end();
          held.add(socket);
          socket.data.late = setTimeout(() => socket.end(), SAY_IT_WITHIN);
        },
        async data(socket, bytes) {
          const state = socket.data;
          if (!state.late || !held.has(socket)) return;
          state.said += bytes.toString("latin1", 0, ORDER.length + 1);
          if (ORDER.startsWith(state.said) && state.said !== ORDER) return;
          clearTimeout(state.late);
          state.late = null;
          if (state.said !== ORDER) return void socket.end();
          const say = (line: string) => void (held.has(socket) && socket.write(`${line.replaceAll("\n", " ")}\n`));
          const served = await order(say).catch((error) => (say(String((error as Error)?.message ?? error)), false));
          if (held.has(socket)) socket.end(served ? "ok\n" : "no\n");
        },
        close(socket) {
          held.delete(socket);
          if (socket.data?.late) clearTimeout(socket.data.late);
        },
        error() {},
      },
    }),
  );
  // bound in the folder that was made, or in one that took its place meanwhile
  const swapped = folderFault(lstatSync(CONTROL_DIR), process.geteuid?.(), 0o077);
  if (swapped) {
    listener.stop(true);
    throw new Error(`${CONTROL_DIR} ${swapped}`);
  }
  // by the time this process ends another may have made the folder its own, one
  // that could not reach this socket: two containers on a shared disk
  const folder = () => {
    const { ino, mtimeMs } = statSync(CONTROL_DIR);
    return `${ino} ${mtimeMs}`;
  };
  const mine = folder();
  return () => {
    let still = false;
    try {
      still = folder() === mine;
    } catch {}
    // stopping a listener removes what is at its path, whosever it is
    if (!still) return;
    listener.stop(true);
    try {
      for (const name of readdirSync(CONTROL_DIR)) if (name === SOCKET) unlinkSync(CONTROL_SOCKET);
      rmdirSync(CONTROL_DIR);
    } catch {}
  };
}

// the disk has no room for a way in because it is read-only, as the root of a
// container may be: nothing is wrong there, and a server need not speak of it
export const readOnly = (error: unknown): boolean => (error as { code?: string }).code === "EROFS";

// openControl for as long as this process lives. While another borgo start of
// the folder has the socket - the redeploy of docs/deploy.md runs two for a
// moment - it is left to that one, and asked for again until it is free
export async function keepControl(order: Parameters<typeof openControl>[0], stopping: () => boolean, said: (line: string) => void): Promise<void> {
  const open = async () => void process.on("exit", await openControl(order));
  const later = async () => {
    for (let wait = 1_000; ; wait = Math.min(wait * 2, 15_000)) {
      await Bun.sleep(wait);
      if (stopping()) return;
      try {
        await open();
        return said("borgo reload: it answers for this server from now on, the other borgo start has ended");
      } catch (error) {
        if (!(error instanceof SocketHeld)) return said(`borgo reload will not find this server: ${(error as Error).message}`);
      }
    }
  };
  try {
    await open();
  } catch (error) {
    if (!(error instanceof SocketHeld)) throw error;
    said("borgo reload: it goes to another borgo start of this folder, which was here first. This server answers it once that one has ended");
    void later();
  }
}

// the other end: says the word and hands on what is answered. An error is a
// server that is not there, or a folder that is not to be believed
export async function sendOrder(heard: (line: string) => void): Promise<boolean> {
  let none = `no borgo start is serving this folder (${CONTROL_SOCKET} answers nobody): run it where the app is, on the machine or in the container that serves it`;
  try {
    accessSync(".borgo", constants.W_OK);
  } catch (error) {
    if (readOnly(error)) none = "the files here are read-only, so the server has no way in for borgo reload and no build can take the place of its own: start the new build as a container (or a folder) of its own, in the place of this one. Where a reload is wanted, .borgo has to be writable";
  }
  const folder = stat(CONTROL_DIR);
  if (!folder) throw new Error(none);
  const fault = folderFault(folder, process.geteuid?.(), 0o077) ?? (windows && windowsList(CONTROL_DIR) !== OWNER_ONLY ? "is open to other users, or another user's" : null);
  if (fault) throw new Error(`${CONTROL_DIR} ${fault}: nothing was asked of it. Run borgo reload as the user the server runs as`);
  let rest = "";
  let verdict: boolean | null = null;
  const { promise: over, resolve } = Promise.withResolvers<void>();
  const socket = await dial(
    CONTROL_SOCKET,
    (text) => {
      const lines = (rest + text).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (line === "ok" || line === "no") verdict = line === "ok";
        // a terminal obeys some characters, and these came from a socket
        else heard(line.replace(/[\x00-\x1f\x7f-\x9f]/g, ""));
      }
    },
    resolve,
  ).catch(() => {
    throw new Error(none);
  });
  socket.write(ORDER);
  await over;
  if (verdict === null) throw new Error("the server ended the call without an answer: see its log for what it serves now");
  return verdict;
}
