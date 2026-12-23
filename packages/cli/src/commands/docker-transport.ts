import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createConnection, createServer, type Socket } from 'node:net';
import {
  defaultDockerSocket,
  type DockerClientOptions,
  type StitchError,
} from '@repo-stitcher/core';
import { err, ok, type Result } from 'neverthrow';

const HOST = '127.0.0.1';
const HEADER = 'x-stitch-docker-session';
const MAX_HEADER_BYTES = 16 * 1024;

interface DockerTransport {
  options: DockerClientOptions;
  close: () => Promise<void>;
}

function authorized(headers: string, token: string): boolean {
  const values = headers.split('\r\n').flatMap(line => {
    const colon = line.indexOf(':');
    return colon > 0 && line.slice(0, colon).toLowerCase() === HEADER
      ? [line.slice(colon + 1).trim()]
      : [];
  });
  const value = values[0];
  return (
    values.length === 1 &&
    value !== undefined &&
    value.length === token.length &&
    timingSafeEqual(Buffer.from(value, 'latin1'), Buffer.from(token, 'latin1'))
  );
}

function connectPipe(socket: Socket, token: string): void {
  let buffered = Buffer.alloc(0);
  socket.setTimeout(5000, () => socket.destroy());
  socket.on('error', () => socket.destroy());

  function authenticate(chunk: Buffer): void {
    buffered = Buffer.concat([buffered, chunk]);
    const end = buffered.indexOf('\r\n\r\n');
    if (end < 0 && buffered.length <= MAX_HEADER_BYTES) return;
    if (
      end < 0 ||
      end > MAX_HEADER_BYTES ||
      !authorized(buffered.toString('latin1', 0, end), token)
    ) {
      socket.destroy();
      return;
    }

    socket.off('data', authenticate);
    socket.setTimeout(0);
    socket.pause();
    const upstream = createConnection(defaultDockerSocket());
    upstream.on('error', () => socket.destroy());
    socket.once('close', () => upstream.destroy());
    upstream.once('close', () => socket.end());
    upstream.once('connect', () => {
      upstream.write(buffered);
      buffered = Buffer.alloc(0);
      upstream.pipe(socket);
      socket.pipe(upstream);
      socket.resume();
    });
  }

  socket.on('data', authenticate);
}

/**
 * Windows Bun's HTTP socketPath cannot address Docker's named pipe. Use its
 * working raw net pipe support behind a per-verification authenticated relay.
 */
export async function openDockerTransport(): Promise<Result<DockerTransport, StitchError>> {
  if (process.platform !== 'win32' || !process.versions['bun']) {
    return ok({ options: {}, close: async () => undefined });
  }

  const token = randomBytes(32).toString('hex');
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    connectPipe(socket, token);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, HOST, () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (cause) {
    return err({
      code: 'DOCKER_ERROR',
      message: `Cannot open the local Docker transport: ${cause instanceof Error ? cause.message : String(cause)}`,
    });
  }

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    return err({
      code: 'DOCKER_ERROR',
      message: 'Cannot determine the local Docker transport address.',
    });
  }
  return ok({
    options: { host: HOST, port: address.port, headers: { [HEADER]: token } },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  });
}
