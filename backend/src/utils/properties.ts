import fs from 'node:fs';

export function readPropertiesFile(filePath: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!fs.existsSync(filePath)) return result;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    result[key] = val;
  }
  return result;
}

export function updatePropertiesFile(filePath: string, updates: Record<string, string>): void {
  const remaining = { ...updates };
  const outLines: string[] = [];

  if (fs.existsSync(filePath)) {
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        outLines.push(line);
        continue;
      }
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) {
        outLines.push(line);
        continue;
      }
      const key = trimmed.slice(0, eqIdx).trim();
      if (Object.prototype.hasOwnProperty.call(remaining, key)) {
        outLines.push(`${key}=${remaining[key]}`);
        delete remaining[key];
      } else {
        outLines.push(line);
      }
    }
  } else {
    outLines.push('# Minecraft server properties');
  }

  for (const [k, v] of Object.entries(remaining)) {
    outLines.push(`${k}=${v}`);
  }

  fs.writeFileSync(filePath, outLines.join('\n') + '\n', 'utf8');
}
