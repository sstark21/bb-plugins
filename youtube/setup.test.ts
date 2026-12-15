import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { download, MODELS, modelUrl } from "./setup";

const body = "model bytes";
const sum = createHash("sha256").update(body).digest("hex");
const serve = (status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

describe("download", () => {
  test("keeps the file only when the checksum matches", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yt-model-"));
    const target = join(dir, "sub", "ggml-x.bin");
    await download("https://example.com/x", target, sum, undefined, serve());
    expect(await readFile(target, "utf8")).toBe(body);
    const other = join(dir, "ggml-y.bin");
    await expect(download("https://example.com/y", other, "0".repeat(64), undefined, serve())).rejects.toThrow("checksum");
    await expect(download("https://example.com/z", other, sum, undefined, serve(404))).rejects.toThrow("404");
    expect((await readdir(dir)).sort()).toEqual(["sub"]);
  });

  test("models are pinned to one revision", () => {
    for (const model of Object.values(MODELS)) expect(model.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(modelUrl("base")).toMatch(/\/resolve\/[0-9a-f]{40}\/ggml-base\.bin$/);
  });
});
