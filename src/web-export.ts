import { Zip, ZipPassThrough } from "fflate";

// PNG is already compressed. Store streamed entries without recompression.
export class BrowserArchive {
  private parts: BlobPart[] = [];
  private names = new Set<string>();
  private done = false;
  private failure?: Error;
  private zip = new Zip((error, data, final) => {
    if (error) {
      this.failure = error;
      return;
    }
    this.parts.push(data as Uint8Array<ArrayBuffer>);
    if (final) this.done = true;
  });
  async add(blob: Blob, name: string) {
    if (this.done) throw Error("ZIP 已结束");
    if (
      !/^Rina_[a-zA-Z0-9_-]{1,115}\.(png|json)$/.test(name) ||
      this.names.has(name)
    )
      throw Error("导出文件名无效或重复");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const entry = new ZipPassThrough(name);
    this.zip.add(entry);
    entry.push(bytes, true);
    if (this.failure) throw this.failure;
    this.names.add(name);
  }
  finish() {
    if (this.done) throw Error("ZIP 已结束");
    this.zip.end();
    if (this.failure) throw this.failure;
    if (!this.done) throw Error("ZIP 未完成");
    const blob = new Blob(this.parts, { type: "application/zip" });
    this.parts = [];
    return blob;
  }
}
