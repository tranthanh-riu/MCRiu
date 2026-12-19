import net from 'node:net';

export interface McPingResult {
  onlinePlayers: number;
  maxPlayers: number;
  players: Array<{ name: string; id: string }>;
  versionName?: string;
}

function encodeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buffer: Buffer, offset: number): { value: number; bytesRead: number } | null {
  let numRead = 0;
  let result = 0;
  let byte = 0;
  do {
    if (offset + numRead >= buffer.length) return null;
    byte = buffer[offset + numRead];
    result |= (byte & 0x7f) << (7 * numRead);
    numRead++;
    if (numRead > 5) throw new Error('VarInt too big');
  } while ((byte & 0x80) !== 0);
  return { value: result, bytesRead: numRead };
}

function createPacket(packetId: number, payload: Buffer): Buffer {
  const idBuf = encodeVarInt(packetId);
  const lengthBuf = encodeVarInt(idBuf.length + payload.length);
  return Buffer.concat([lengthBuf, idBuf, payload]);
}

/**
 * Lightweight Minecraft Server List Ping (SLP) to query online players on localhost.
 */
export function pingMinecraftServer(host: string, port: number, timeoutMs = 1500): Promise<McPingResult | null> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let chunks = Buffer.alloc(0);
    let done = false;

    const finish = (result: McPingResult | null) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(null));
    socket.on('error', () => finish(null));

    socket.connect(port, host, () => {
      const hostBuf = Buffer.from(host, 'utf8');
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port, 0);

      // Handshake packet (ID 0x00): protocol (-1 / 765), host, port, next state (1 = status)
      const handshakePayload = Buffer.concat([
        encodeVarInt(765),
        encodeVarInt(hostBuf.length),
        hostBuf,
        portBuf,
        encodeVarInt(1),
      ]);
      const handshake = createPacket(0x00, handshakePayload);
      const statusRequest = createPacket(0x00, Buffer.alloc(0));
      socket.write(Buffer.concat([handshake, statusRequest]));
    });

    socket.on('data', (data) => {
      chunks = Buffer.concat([chunks, data]);
      try {
        const packetLen = readVarInt(chunks, 0);
        if (!packetLen) return;
        const totalNeeded = packetLen.bytesRead + packetLen.value;
        if (chunks.length < totalNeeded) return;

        let offset = packetLen.bytesRead;
        const packetId = readVarInt(chunks, offset);
        if (!packetId || packetId.value !== 0x00) {
          finish(null);
          return;
        }
        offset += packetId.bytesRead;

        const strLen = readVarInt(chunks, offset);
        if (!strLen) {
          finish(null);
          return;
        }
        offset += strLen.bytesRead;

        const jsonStr = chunks.subarray(offset, offset + strLen.value).toString('utf8');
        const parsed = JSON.parse(jsonStr);
        finish({
          onlinePlayers: parsed?.players?.online ?? 0,
          maxPlayers: parsed?.players?.max ?? 0,
          players: Array.isArray(parsed?.players?.sample) ? parsed.players.sample : [],
          versionName: parsed?.version?.name,
        });
      } catch {
        finish(null);
      }
    });
  });
}
