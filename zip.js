// PDFs already compress their contents. Store them as-is so the browser can
// keep the files as Blobs rather than holding the whole archive in JS memory.
const table = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let n = 0; n < 8; n++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});

async function checksum(blob) {
  let crc = -1;
  const reader = blob.stream().getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return ~crc;
    for (let i = 0; i < value.length; i++) crc = (crc >>> 8) ^ table[(crc ^ value[i]) & 255];
  }
}

const short = (n) => [n & 255, (n >>> 8) & 255];
const long = (n) => [...short(n), ...short(n >>> 16)];
const bytes = (...fields) => new Uint8Array(fields.flat());

export class Zip {
  #parts = [];
  #directory = [];
  #offset = 0;

  async add(path, file = new Blob()) {
    const name = new TextEncoder().encode(path), now = new Date();
    if (name.length > 65535 || this.#directory.length >= 65534 || this.#offset + file.size + 30 + name.length >= 2 ** 32) {
      throw new RangeError('Too large for a ZIP');
    }
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    // Both records use UTF-8 names (bit 11) and method 0 (stored).
    const common = [
      short(20), short(0x800), short(0), short(time), short(date), long(await checksum(file)),
      long(file.size), long(file.size), short(name.length), short(0),
    ];
    const header = bytes(long(0x04034b50), ...common);
    this.#parts.push(header, name, file);
    const entry = bytes(long(0x02014b50), short(20), ...common, short(0), short(0), short(0),
      long(path.endsWith('/') ? 16 : 0), long(this.#offset));
    this.#directory.push(new Blob([entry, name]));
    this.#offset += header.length + name.length + file.size;
  }

  finish() {
    const directory = new Blob(this.#directory), count = short(this.#directory.length);
    if (this.#offset + directory.size + 22 >= 2 ** 32) throw new RangeError('Too large for a ZIP');
    const end = bytes(long(0x06054b50), long(0), count, count, long(directory.size), long(this.#offset), short(0));
    return new Blob([...this.#parts, directory, end], { type: 'application/zip' });
  }
}
