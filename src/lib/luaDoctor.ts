export interface LuaDoctorDiagnostic {
  code: string;
  severity: "error" | "warning" | "allow";
  message: string;
  notes: string[];
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  fixable: boolean;
}

export interface LuaDoctorResult {
  fixed: string;
  changed: boolean;
  fixedCount: number;
  errors: number;
  warnings: number;
  diagnostics: LuaDoctorDiagnostic[];
}

interface LuaDoctorExports {
  memory: WebAssembly.Memory;
  alloc(length: number): number;
  dealloc(pointer: number, capacity: number): void;
  run(pointer: number, length: number): void;
  result_ptr(): number;
  result_len(): number;
}

let enginePromise: Promise<LuaDoctorExports> | null = null;

function wasmUrl(): string {
  const base = import.meta.env.BASE_URL;
  return `${base.endsWith("/") ? base : `${base}/`}wasm/lua_doctor.wasm`;
}

async function loadEngine(): Promise<LuaDoctorExports> {
  const response = await fetch(wasmUrl(), { cache: "force-cache" });
  if (!response.ok) {
    throw new Error(`Lua Doctor wasm missing (${response.status})`);
  }
  const bytes = await response.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return instance.exports as unknown as LuaDoctorExports;
}

function getEngine(): Promise<LuaDoctorExports> {
  enginePromise ??= loadEngine().catch((error) => {
    enginePromise = null;
    throw error;
  });
  return enginePromise;
}

/**
 * Runs the Rust (selene + full-moon) checker in WebAssembly.
 * Returns the fixed source and the diagnostics that remain.
 */
export async function analyzeLua(code: string): Promise<LuaDoctorResult> {
  const engine = await getEngine();
  const source = new TextEncoder().encode(code);
  const pointer = source.length > 0 ? engine.alloc(source.length) : 0;

  try {
    if (source.length > 0) {
      new Uint8Array(engine.memory.buffer, pointer, source.length).set(source);
    }
    engine.run(pointer, source.length);
    const length = engine.result_len();
    const resultPtr = engine.result_ptr();
    if (length === 0 || resultPtr === 0) {
      throw new Error("Lua Doctor returned no result");
    }
    const bytes = new Uint8Array(engine.memory.buffer, resultPtr, length);
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text) as LuaDoctorResult;
  } finally {
    if (pointer !== 0) engine.dealloc(pointer, source.length);
  }
}
