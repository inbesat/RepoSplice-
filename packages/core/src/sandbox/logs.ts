// Bounds apply during ingestion, including unterminated lines and Docker frames.
const MAX_LINE_BYTES = 16 * 1024;
const MAX_STREAM_BYTES = 1024 * 1024;

class LogTail {
  readonly lines: string[] = [];
  #sizes: number[] = [];
  #bytes = 0;
  #pending = Buffer.alloc(0);

  constructor(readonly maxLines: number) {}

  append(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      const part = chunk.subarray(Math.max(offset, end - MAX_LINE_BYTES), end);
      // Copy only a bounded tail; never retain a view into a giant source chunk.
      const tail = Buffer.concat([this.#pending, part]);
      this.#pending = Buffer.from(tail.subarray(-MAX_LINE_BYTES));
      if (newline === -1) break;
      this.flush();
      offset = newline + 1;
    }
  }

  flush(): void {
    if (this.#pending.length === 0) return;
    const line = this.#pending.toString('utf8');
    const bytes = Buffer.byteLength(line);
    this.#pending = Buffer.alloc(0);
    this.lines.push(line);
    this.#sizes.push(bytes);
    this.#bytes += bytes;
    while (this.lines.length > this.maxLines || this.#bytes > MAX_STREAM_BYTES) {
      this.lines.shift();
      this.#bytes -= this.#sizes.shift() ?? 0;
    }
  }
}

/** Incremental Docker demux; headers and payloads can span arbitrary chunks. */
export class DockerLogTail {
  readonly #stdout: LogTail;
  readonly #stderr: LogTail;
  #header = Buffer.alloc(0);
  #remaining = 0;
  #stream = 1;
  #raw = false;

  constructor(maxLines: number) {
    this.#stdout = new LogTail(maxLines);
    this.#stderr = new LogTail(maxLines);
  }

  append(chunk: Buffer): void {
    if (this.#raw) {
      this.#stdout.append(chunk);
      return;
    }
    let offset = 0;
    while (offset < chunk.length) {
      if (this.#remaining > 0) {
        const size = Math.min(this.#remaining, chunk.length - offset);
        (this.#stream === 1 ? this.#stdout : this.#stderr).append(
          chunk.subarray(offset, offset + size)
        );
        offset += size;
        this.#remaining -= size;
        continue;
      }
      const size = Math.min(8 - this.#header.length, chunk.length - offset);
      this.#header = Buffer.concat([this.#header, chunk.subarray(offset, offset + size)]);
      offset += size;
      if (this.#header.length < 8) continue;
      const stream = this.#header[0];
      if ((stream !== 1 && stream !== 2) || !this.#header.subarray(1, 4).equals(Buffer.alloc(3))) {
        this.#raw = true;
        this.#stdout.append(this.#header);
        this.#header = Buffer.alloc(0);
        this.#stdout.append(chunk.subarray(offset));
        return;
      }
      this.#stream = stream;
      this.#remaining = this.#header.readUInt32BE(4);
      this.#header = Buffer.alloc(0);
    }
  }

  finish(): { stdout: string[]; stderr: string[] } {
    if (this.#header.length > 0) this.#stdout.append(this.#header);
    this.#stdout.flush();
    this.#stderr.flush();
    return { stdout: this.#stdout.lines, stderr: this.#stderr.lines };
  }
}

/** Production uses a streaming HTTP response; buffered fakes remain supported. */
export async function collectDockerLogs(
  source: Buffer | string | NodeJS.ReadableStream,
  maxLines: number
): Promise<{ stdout: string[]; stderr: string[] }> {
  const tail = new DockerLogTail(maxLines);
  if (Buffer.isBuffer(source) || typeof source === 'string') {
    tail.append(Buffer.isBuffer(source) ? source : Buffer.from(source));
    return tail.finish();
  }
  return new Promise((resolve, reject) => {
    const data = (chunk: Buffer | string): void =>
      tail.append(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const cleanup = (): void => {
      source.removeListener('data', data);
      source.removeListener('end', end);
      source.removeListener('error', error);
      source.removeListener('close', end);
    };
    const end = (): void => {
      cleanup();
      resolve(tail.finish());
    };
    const error = (cause: unknown): void => {
      cleanup();
      reject(cause);
    };
    source.on('data', data);
    source.once('end', end);
    source.once('error', error);
    source.once('close', end);
  });
}
