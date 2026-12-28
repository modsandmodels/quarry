/** Which of the files in a GitHub release suits this computer. */
export interface Asset { name: string; size: number; url: string; sha256: string | null }
export interface Package extends Asset { /** What it runs on, when the name says so: "CUDA 13.5", "Vulkan", "CPU". */ variant: string; kind: Accel; /** Libraries published apart, to be put beside it. */ extra: Asset | null }
export type Accel = "cuda" | "vulkan" | "rocm" | "metal" | "sycl" | "opencl" | "openvino" | "cpu" | "";
export interface Hardware { os: "linux" | "windows" | "macos"; arch: string; /** Driver version of an NVIDIA card. */ nvidia: number | null; /** Another card that Vulkan can use. */ gpu: boolean }

const ARCHIVE = /\.(tar\.gz|tgz|tar\.xz|tar\.zst|zip)$/i;
const word = (list: string) => new RegExp(`(?:^|[-_.])(?:${list})(?=$|[-_.\\d])`, "i");
const OS = { linux: word("linux|ubuntu|debian|manylinux"), windows: word("win|win32|win64|windows"), macos: word("macos|mac|darwin|osx") };
const ARM = word("arm64|aarch64"), X64 = word("x64|x86_64|x86-64|amd64|win64"), OTHER = word("android|ios|xcframework|s390x|riscv64|ppc64le|armv7|i686|x86(?!_64|-64)|loongarch64|snapdragon");
/** Libraries, sources and trials: not the program. */
const NOT_PROGRAM = word("lib|src|source|sources|sdk|dev|ui|debug|symbols|pdb|test|tests|examples|config");
const LIBRARIES = /(?:^|[-_.])cu(?:da)?rt(?=$|[-_.])/i;
const KINDS: [Accel, string, RegExp][] = [
  ["cuda", "CUDA", /(?:^|[-_.])cu(?:da)?[-_]?(\d+(?:\.\d+)*)?(?=$|[-_.])/i], ["vulkan", "Vulkan", word("vulkan|vk")], ["rocm", "ROCm", word("rocm|hip|radeon")], ["metal", "Metal", word("metal")],
  ["sycl", "SYCL", word("sycl")], ["openvino", "OpenVINO", word("openvino")], ["opencl", "OpenCL", word("opencl|adreno")], ["cpu", "CPU", word("cpu|avx|avx2|avx512|noavx|openblas")],
];
/** The oldest NVIDIA driver each CUDA generation runs on. */
const DRIVER: Record<number, number> = { 11: 450, 12: 525, 13: 580 };

function read(a: Asset): { name: string; kind: Accel; label: string; version: string } {
  const name = a.name.replace(ARCHIVE, "");
  for (const [kind, label, re] of KINDS) { const m = re.exec(name.replace(LIBRARIES, "")); if (m) return { name, kind, label, version: m[1] ?? "" }; }
  return { name, kind: "", label: "", version: "" };
}
const major = (v: string) => Number.parseInt(v, 10) || 0;

/** How well a package suits this computer: 0 is best, 99 will not run. */
export function rankOf(a: Asset, hw: Hardware, prefer: Accel[] = []): number {
  const { kind, version } = read(a);
  if (kind === "cuda" && !(hw.nvidia !== null && hw.nvidia >= (DRIVER[major(version)] ?? 0))) return 99;
  const own: Accel[] = hw.os === "macos" ? ["metal"] : hw.nvidia !== null ? ["cuda", "vulkan"] : hw.gpu ? ["vulkan"] : [];
  return [...(hw.gpu || hw.nvidia !== null ? prefer : []), ...own, "", "cpu", "vulkan", "rocm", "sycl", "opencl", "openvino", "metal", "cuda"].indexOf(kind);
}

/** The packages for this computer, best first. The first is the one to suggest. */
export function packagesFor(assets: Asset[], hw: Hardware, prefer: Accel[] = []): Package[] {
  const here = assets.filter((a) => {
    const n = a.name.replace(ARCHIVE, "");
    if (!ARCHIVE.test(a.name) || !OS[hw.os].test(n) || OTHER.test(n)) return false;
    if (hw.os !== "macos" && Object.entries(OS).some(([k, re]) => k !== hw.os && re.test(n))) return false;
    return hw.arch === "arm64" ? ARM.test(n) || (hw.os === "macos" && !X64.test(n)) : !ARM.test(n);
  });
  const libraries = here.filter((a) => LIBRARIES.test(a.name));
  return here.filter((a) => !LIBRARIES.test(a.name) && !NOT_PROGRAM.test(a.name.replace(ARCHIVE, ""))).map((a) => {
    const { kind, label, version } = read(a), same = libraries.filter((l) => major(read(l).version) === major(version)), extra = kind === "cuda" ? same.find((l) => read(l).version === version) ?? same[0] ?? null : null;
    return { p: { ...a, kind, variant: [label, version].filter(Boolean).join(" "), extra }, version, rank: rankOf(a, hw, prefer) };
  }).filter((x) => x.rank < 99).sort((a, b) => a.rank - b.rank || b.version.localeCompare(a.version, "en", { numeric: true }) || a.p.name.length - b.p.name.length || a.p.name.localeCompare(b.p.name)).map((x, _, all) => (!x.p.variant && all.some((o) => o.p.kind && o.p.kind !== "cpu") ? { ...x.p, variant: "CPU" } : x.p)); // beside those for graphics cards, the plain one is for the processor
}
