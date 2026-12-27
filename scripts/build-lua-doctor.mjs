import { execFileSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";

const target = "wasm32-unknown-unknown";
const manifest = "crates/lua-doctor/Cargo.toml";

execFileSync(
  "cargo",
  ["build", "--release", "--manifest-path", manifest, "--target", target],
  { stdio: "inherit" },
);

await mkdir("public/wasm", { recursive: true });
const built = `crates/lua-doctor/target/${target}/release/lua_doctor.wasm`;
await copyFile(built, "public/wasm/lua_doctor.wasm");
console.log("Built Lua Doctor wasm -> public/wasm/lua_doctor.wasm");
