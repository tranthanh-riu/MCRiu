import os from 'node:os';

/** Loại mạng của một địa chỉ IP trên máy, để hướng dẫn người chơi vào server đúng cách */
export type AddressKind = 'lan' | 'radmin' | 'hamachi' | 'zerotier' | 'tailscale';

export interface LocalAddress {
  ip: string;
  kind: AddressKind;
  interfaceName: string;
}

// Card mạng ảo của máy ảo / WSL / Docker: người khác không vào được qua các IP này
const SKIP_IFACE_RE = /vEthernet|VirtualBox|VMware|Hyper-V|WSL|Docker|Loopback|Bluetooth/i;

function isPrivateLan(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function classifyAddress(interfaceName: string, ip: string): AddressKind | null {
  const [a, b] = ip.split('.').map(Number);
  if (/radmin/i.test(interfaceName) || a === 26) return 'radmin';
  if (/hamachi/i.test(interfaceName) || a === 25) return 'hamachi';
  if (/zerotier/i.test(interfaceName)) return 'zerotier';
  if (/tailscale/i.test(interfaceName) || (a === 100 && b >= 64 && b <= 127)) return 'tailscale';
  if (SKIP_IFACE_RE.test(interfaceName)) return null;
  if (isPrivateLan(ip)) return 'lan';
  return null;
}

export function getLocalAddresses(
  ifaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()
): LocalAddress[] {
  const out: LocalAddress[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const info of list || []) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const kind = classifyAddress(name, info.address);
      if (kind) out.push({ ip: info.address, kind, interfaceName: name });
    }
  }
  // Wi-Fi / Ethernet thật lên trước
  const rank = (n: string) => (/wi-?fi|wlan|wireless/i.test(n) ? 0 : /ethernet/i.test(n) ? 1 : 2);
  const kindRank = (k: AddressKind) => (k === 'lan' ? 0 : 1);
  return out.sort(
    (x, y) => kindRank(x.kind) - kindRank(y.kind) || rank(x.interfaceName) - rank(y.interfaceName)
  );
}

/** IP Internet của mạng nhà (chỉ gọi khi người dùng bấm nút, không tự gửi đi) */
export async function getPublicIp(timeoutMs = 6000): Promise<string> {
  const sources = ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json'];
  let lastErr: unknown;
  for (const url of sources) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { ip } = (await res.json()) as { ip?: string };
      if (ip && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
      throw new Error('Phản hồi không hợp lệ');
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(
    'Không lấy được IP Internet (máy đang mất mạng?). ' + (lastErr instanceof Error ? lastErr.message : '')
  );
}
